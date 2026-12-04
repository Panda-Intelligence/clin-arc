import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MinimalControlPlaneService, verifyLicenseLeaseOffline } from '../src/control-plane-core.ts'

function signStripe(body: string, secret: string, tsSec: number): string {
  const sig = createHmac('sha256', secret).update(`${tsSec}.${body}`, 'utf8').digest('hex')
  return `t=${tsSec},v1=${sig}`
}

test('Stripe webhook verifies HMAC + anti-replay window, guarantees idempotency, and issues 72h offline grace leases', () => {
  const sql = readFileSync(
    join(import.meta.dirname, '../migrations/0001_init_control_plane.sql'),
    'utf8'
  )
  assert.ok(sql.includes('stripe_event_id TEXT PRIMARY KEY'))

  const svc = new MinimalControlPlaneService()
  const secret = 'whsec_clinarc_test_secret'
  const nowSec = 1_800_000_000
  const body = JSON.stringify({
    id: 'evt_stripe_001',
    type: 'customer.subscription.created',
    created: nowSec,
    data: {
      object: {
        id: 'sub_uk_01',
        object: 'subscription',
        customer: 'cus_uk_01',
        status: 'active',
        current_period_end: nowSec + 3600
      }
    }
  })

  // Forged signature & replay outside 300s window must return 401
  assert.equal(
    svc.handleStripeWebhook(body, 't=1800000000,v1=deadbeef', secret, nowSec).statusHttp,
    401
  )
  assert.equal(
    svc.handleStripeWebhook(body, signStripe(body, secret, nowSec - 600), secret, nowSec)
      .statusHttp,
    401
  )

  // First valid delivery -> 200 duplicate:false; replay -> 200 duplicate:true
  const first = svc.handleStripeWebhook(body, signStripe(body, secret, nowSec), secret, nowSec)
  assert.deepEqual(first, { statusHttp: 200, duplicate: false })
  const second = svc.handleStripeWebhook(body, signStripe(body, secret, nowSec), secret, nowSec)
  assert.deepEqual(second, { statusHttp: 200, duplicate: true })

  // Verify active -> 72h offline grace -> expired
  const lease = svc.issueLicenseLease('sub_uk_01', 72)
  assert.equal(verifyLicenseLeaseOffline(lease, svc.publicKeyPem, nowSec + 1800).mode, 'ACTIVE')
  assert.equal(
    verifyLicenseLeaseOffline(lease, svc.publicKeyPem, nowSec + 3600 + 24 * 3600).mode,
    'OFFLINE_GRACE'
  )
  assert.equal(
    verifyLicenseLeaseOffline(lease, svc.publicKeyPem, nowSec + 3600 + 80 * 3600).entitled,
    false
  )
})

test('Minimal telemetry intake returns 400 on any non-whitelisted field or path leak, and License Ledger gates fine-tune queue', () => {
  const svc = new MinimalControlPlaneService()

  assert.equal(
    svc.ingestMinimalEvent({
      schemaVersion: 1,
      eventType: 'RULE_STATUS_COUNTER',
      ruleId: 'CA-VISIT-WINDOW-002',
      status: 'CONFLICT',
      versionId: '1.0.0'
    }).statusHttp,
    202
  )
  assert.equal(svc.telemetryCount, 1)

  assert.equal(
    svc.ingestMinimalEvent({
      schemaVersion: 1,
      eventType: 'RULE_STATUS_COUNTER',
      status: 'CONFLICT',
      versionId: '1.0.0',
      documentQuote: 'Patient biopsy at Screening'
    }).statusHttp,
    400
  )
  assert.equal(
    svc.ingestMinimalEvent({
      schemaVersion: 1,
      eventType: 'LICENSE_CHECK',
      status: 'OK',
      versionId: '/Users/doctor/Protocol.pdf'
    }).statusHttp,
    400
  )
  assert.equal(svc.telemetryCount, 1)

  svc.registerLedgerSource('CTIS-EU', 'PROHIBITED')
  svc.registerLedgerSource('PMC-CC0', 'PERMITTED')
  assert.equal(svc.enqueueFinetuneCorpus('CTIS-EU', 'NCT0001').statusHttp, 403)
  assert.equal(svc.finetuneQueueLength, 0)
  assert.equal(svc.enqueueFinetuneCorpus('PMC-CC0', 'PMC9999').statusHttp, 200)
  assert.equal(svc.finetuneQueueLength, 1)
})
