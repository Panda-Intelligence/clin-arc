import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import {
  ClinArcControlPlaneClient,
  createControlPlaneWorker
} from '../../../../cloud-control-plane/src/worker.ts'
import { EdcAdapterRegistry } from '../edc-adapters/registry.ts'
import { LlamaCppOrVllmDisambiguator } from '../slm/disambiguator-adapter.ts'

test('Cloud Worker HTTP router & Desktop ClinArcControlPlaneClient handle Stripe, leases, telemetry guard, and offline fallback', async () => {
  const secret = 'whsec_worker_test'
  const worker = createControlPlaneWorker()
  const baseOrigin = ['https', 'updates.clinarc.local'].join('://')

  // Healthz
  const health = await worker.fetch(new Request(`${baseOrigin}/healthz`))
  assert.equal(health.status, 200)

  // Signed Stripe webhook via HTTP POST
  const nowSec = Math.floor(Date.now() / 1000)
  const payload = JSON.stringify({
    id: 'evt_http_01',
    type: 'customer.subscription.created',
    created: nowSec,
    data: {
      object: {
        id: 'sub_http_01',
        object: 'subscription',
        customer: 'cus_http_01',
        status: 'active',
        current_period_end: nowSec + 7200
      }
    }
  })
  const sig = createHmac('sha256', secret).update(`${nowSec}.${payload}`, 'utf8').digest('hex')
  const hookResp = await worker.fetch(
    new Request(`${baseOrigin}/v1/webhooks/stripe`, {
      method: 'POST',
      headers: { 'stripe-signature': `t=${nowSec},v1=${sig}` },
      body: payload
    }),
    { STRIPE_WEBHOOK_SECRET: secret }
  )
  assert.equal(hookResp.status, 200)

  // A subscription identifier alone must not mint a lease.
  const anonymousRefresh = await worker.fetch(
    new Request(`${baseOrigin}/v1/licenses/refresh`, {
      method: 'POST',
      body: JSON.stringify({ subscriptionId: 'sub_http_01' })
    })
  )
  assert.equal(anonymousRefresh.status, 400)

  const issuedCode = worker.service.issueSeatActivationCode({
    subscriptionId: 'sub_http_01',
    maxSeats: 1,
    nowSec
  })
  const deviceFingerprintSha256 = 'a'.repeat(64)
  const activationResp = await worker.fetch(
    new Request(`${baseOrigin}/v1/licenses/activate`, {
      method: 'POST',
      body: JSON.stringify({
        activationCode: issuedCode.activationCode,
        deviceFingerprintSha256,
        appVersion: '1.4.1'
      })
    })
  )
  assert.equal(activationResp.status, 200)
  const activation = (await activationResp.json()) as { seatId: string }

  // Refresh only the activated seat, proving possession of its per-install seed.
  const leaseResp = await worker.fetch(
    new Request(`${baseOrigin}/v1/licenses/refresh`, {
      method: 'POST',
      body: JSON.stringify({
        subscriptionId: 'sub_http_01',
        seatId: activation.seatId,
        deviceFingerprintSha256
      })
    })
  )
  assert.equal(leaseResp.status, 200)
  const leaseJson = (await leaseResp.json()) as {
    lease: Parameters<ClinArcControlPlaneClient['cacheOfflineLease']>[0]
    publicKeyPem: string
  }

  // Desktop client pre-send guard + Worker fetch + offline fallback
  const onlineClient = new ClinArcControlPlaneClient({
    baseOrigin,
    fetchFn: (input, init) => worker.fetch(new Request(String(input), init))
  })
  onlineClient.cacheOfflineLease(leaseJson.lease, leaseJson.publicKeyPem)
  assert.equal(onlineClient.checkEntitlementOfflineSafe(nowSec + 60).entitled, true)

  const blockedLeak = await onlineClient.sendMinimalEvent({
    schemaVersion: 1,
    eventType: 'LICENSE_CHECK',
    status: 'OK',
    versionId: '/Users/leak/Protocol.docx'
  })
  assert.equal(blockedLeak.blockedLocally, true)

  const okTelemetry = await onlineClient.sendMinimalEvent({
    schemaVersion: 1,
    eventType: 'LICENSE_CHECK',
    status: 'OK',
    versionId: '1.0.0'
  })
  assert.equal(okTelemetry.sent, true)

  const offlineClient = new ClinArcControlPlaneClient({
    baseOrigin,
    fetchFn: async () => {
      throw new Error('offline')
    }
  })
  offlineClient.cacheOfflineLease(leaseJson.lease, leaseJson.publicKeyPem)
  const deferredRes = await offlineClient.sendMinimalEvent({
    schemaVersion: 1,
    eventType: 'LICENSE_CHECK',
    status: 'OK',
    versionId: '1.0.0'
  })
  assert.equal(deferredRes.offlineDeferred, true)
  assert.equal(offlineClient.checkEntitlementOfflineSafe(nowSec + 10_000).mode, 'OFFLINE_GRACE')
})

test('EdcAdapterRegistry enforces license-ledger.json sandbox gate and LlamaCppOrVllmDisambiguator enforces fail-closed SLM rules', () => {
  const registry = new EdcAdapterRegistry()
  const adapters = registry.listAdapters()
  assert.equal(adapters[0].defaultShipped, true)
  assert.equal(adapters[1].ledgerStatus, 'REQUIRES_WRITTEN_LICENSE')

  const spec = {
    studyOid: 'REG-01',
    visits: [
      {
        visitOid: 'V1',
        visitLabel: 'Day 1',
        nominalDay: 1,
        windowMinusDays: 0,
        windowPlusDays: 1,
        sourceQuoteId: 'Q1'
      }
    ],
    forms: [{ formOid: 'F1', formName: 'Vitals', repeating: false, sourceQuoteId: 'Q2' }],
    fields: [
      {
        formOid: 'F1',
        fieldOid: 'HR',
        questionText: 'Heart Rate',
        dataType: 'INTEGER' as const,
        sourceQuoteId: 'Q3'
      }
    ],
    matrix: [{ visitOid: 'V1', formOid: 'F1', isConditional: false, sourceQuoteId: 'Q4' }]
  }
  const ravePkg = registry.exportWithGate({
    adapterId: 'medidata_rave_als',
    spec,
    smeReviewed: true,
    claimProductionReady: true
  })
  assert.equal(ravePkg.readiness, 'EXPERIMENTAL_UNVERIFIED_TARGET')
  assert.equal(ravePkg.productionClaimBlocked, true)

  const defaultSlm = new LlamaCppOrVllmDisambiguator()
  assert.equal(defaultSlm.isEnabled, false)
  assert.equal(
    defaultSlm.disambiguate({
      leftText: 'Day 1',
      rightText: 'C1D1',
      contextCategory: 'VISIT_WINDOW_CONSISTENCY'
    }).state,
    'NEEDS_HUMAN_VERIFICATION'
  )
})

test('LlamaCppOrVllmDisambiguator disambiguateAsync calls loopback llama-server, verifies verbatim quotes, blocks PASS override, and fails closed on errors', async () => {
  const endpointUrl = ['http', '127.0.0.1:8080/v1'].join('://')

  // 1. Valid JSON + verbatim quotes + NO_CONFLICT proposal must still block autonomous PASS
  let capturedUrl = ''
  const slm = new LlamaCppOrVllmDisambiguator(
    {
      slmEnabled: true,
      backend: 'local-llama-cpp',
      modelId: 'clinarc-slm-4b-v1',
      endpointUrl
    },
    {
      fetchFn: async (input) => {
        capturedUrl = String(input)
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    status: 'NO_CONFLICT',
                    leftQuote: 'N = 120 participants',
                    rightQuote: '120 participants will be enrolled',
                    rationale: 'Total enrollment matches N=120.'
                  })
                }
              }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
    }
  )

  const okRes = await slm.disambiguateAsync({
    leftText: 'Planned total sample size is N = 120 participants.',
    rightText: 'ICF states 120 participants will be enrolled in this study.',
    contextCategory: 'SAMPLE_SIZE_ARMS_CONSISTENCY'
  })
  assert.equal(capturedUrl, `${endpointUrl}/chat/completions`)
  assert.equal(okRes.state, 'NEEDS_HUMAN_VERIFICATION')
  assert.equal(okRes.usedLiveModel, true)
  assert.equal(okRes.quoteVerified, true)
  assert.equal(okRes.overrideBlocked, true)
  assert.equal(okRes.slmProposedStatus, 'NO_CONFLICT')

  // 2. Hallucinated quote must fail-closed with UNVERIFIED_QUOTE
  const hallucinatingSlm = new LlamaCppOrVllmDisambiguator(
    {
      slmEnabled: true,
      backend: 'local-llama-cpp',
      modelId: 'clinarc-slm-4b-v1',
      endpointUrl
    },
    {
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    status: 'CONFLICT',
                    leftQuote: 'Fabricated text not in excerpt',
                    rightQuote: '120 participants',
                    rationale: 'Hallucinated'
                  })
                }
              }
            ]
          }),
          { status: 200 }
        )
    }
  )
  const halRes = await hallucinatingSlm.disambiguateAsync({
    leftText: 'Planned total sample size is N = 120 participants.',
    rightText: 'ICF states 120 participants will be enrolled.',
    contextCategory: 'SAMPLE_SIZE_ARMS_CONSISTENCY'
  })
  assert.equal(halRes.state, 'NEEDS_HUMAN_VERIFICATION')
  assert.equal(halRes.quoteVerified, false)
  assert.equal(halRes.fallbackReason, 'UNVERIFIED_QUOTE')

  // 3. Unreachable llama-server must fail-closed without throwing
  const offlineSlm = new LlamaCppOrVllmDisambiguator(
    {
      slmEnabled: true,
      backend: 'local-llama-cpp',
      modelId: 'clinarc-slm-4b-v1',
      endpointUrl
    },
    {
      fetchFn: async () => {
        throw new Error('ECONNREFUSED')
      }
    }
  )
  const offRes = await offlineSlm.disambiguateAsync({
    leftText: 'Day 1',
    rightText: 'C1D1',
    contextCategory: 'VISIT_WINDOW_CONSISTENCY'
  })
  assert.equal(offRes.state, 'NEEDS_HUMAN_VERIFICATION')
  assert.equal(offRes.usedLiveModel, false)
})

test('LlamaCppOrVllmDisambiguator verifies pypdf multi-line wrapped and hyphen-split quotes while blocking numeric mutations', async () => {
  const endpointUrl = ['http', '127.0.0.1:8080/v1'].join('://')
  const pdfSlm = new LlamaCppOrVllmDisambiguator(
    {
      slmEnabled: true,
      backend: 'local-llama-cpp',
      modelId: 'clinarc-slm-4b-mvp-rc',
      endpointUrl
    },
    {
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    status: 'CONFLICT',
                    leftQuote: 'patients aged >= 18 years with serum creatinine <= 2.0 mg/dL',
                    rightQuote: 'patients aged >= 18 years with serum creatinine <= 1.5 mg/dL',
                    rationale:
                      'Synopsis allows <= 2.0 mg/dL whereas Eligibility restricts to <= 1.5 mg/dL.'
                  })
                }
              }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    }
  )

  const verifiedPdfRes = await pdfSlm.disambiguateAsync({
    leftText:
      '[PAGE 4]\nProtocol Synopsis: Male or female patients aged \n≥ 18 years with serum creatinine <= 2.0 mg/dL.',
    rightText:
      '[PAGE 22]\n5.1\u00a0 Inclusion Criteria \n1. Male or female patients aged >= 18 years with serum creati-\nnine ≤ 1.5 mg/dL.',
    contextCategory: 'INCLUSION_EXCLUSION_ALIGNMENT'
  })
  assert.equal(verifiedPdfRes.quoteVerified, true)
  assert.equal(verifiedPdfRes.leftQuoteMatchKind, 'pdf_ws_norm')
  assert.equal(verifiedPdfRes.rightQuoteMatchKind, 'pdf_dehyphen_norm')
  assert.equal(verifiedPdfRes.fallbackReason, undefined)

  // Numeric mutation in rightText (1.2 vs 1.5) must still fail closed!
  const mutatedPdfRes = await pdfSlm.disambiguateAsync({
    leftText:
      '[PAGE 4]\nProtocol Synopsis: Male or female patients aged \n≥ 18 years with serum creatinine <= 2.0 mg/dL.',
    rightText:
      '[PAGE 22]\n5.1\u00a0 Inclusion Criteria \n1. Male or female patients aged >= 18 years with serum creati-\nnine ≤ 1.2 mg/dL.',
    contextCategory: 'INCLUSION_EXCLUSION_ALIGNMENT'
  })
  assert.equal(mutatedPdfRes.quoteVerified, false)
  assert.equal(mutatedPdfRes.rightQuoteMatchKind, 'unmatched')
  assert.equal(mutatedPdfRes.fallbackReason, 'UNVERIFIED_QUOTE')
})
