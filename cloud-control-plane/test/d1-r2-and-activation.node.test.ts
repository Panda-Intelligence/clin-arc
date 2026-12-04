import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { join } from 'node:path'
import {
  generatePinnedEd25519KeyPairPem,
  type ControlPlaneAdminOverview
} from '../src/control-plane-core.ts'
import { buildCanonicalRulePackJsonString } from '../src/rule-pack-validator.ts'
import { LocalMemoryR2BucketAdapter, LocalSqliteD1Adapter } from '../src/local-sqlite-d1-adapter.ts'
import { ClinArcControlPlaneClient, createControlPlaneWorker } from '../src/worker.ts'

const baseOrigin = ['https', 'control-d1.clinarc.local'].join('://')

function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex')
}

test('Cloudflare D1 + R2 persistence, pinned Ed25519 key across Worker cold restarts, and /v1/licenses/activate seat redemption', async () => {
  const d1 = new LocalSqliteD1Adapter(':memory:')
  d1.applyMigrations(join(import.meta.dirname, '../migrations'))
  const r2 = new LocalMemoryR2BucketAdapter()
  const pinnedKeyPair = generatePinnedEd25519KeyPairPem()
  const adminToken = 'clinarc_d1_admin_token_2026'
  const stripeSecret = 'whsec_d1_production_secret'

  const prodEnv = {
    CONTROL_PLANE_DB: d1,
    RULE_PACK_BUCKET: r2,
    ED25519_PRIVATE_KEY_PEM: pinnedKeyPair.privateKeyPem,
    REQUIRE_PINNED_ED25519: '1' as const,
    CONTROL_PLANE_ADMIN_TOKEN: adminToken,
    STRIPE_WEBHOOK_SECRET: stripeSecret
  }

  // 1. Fail-closed check when REQUIRE_PINNED_ED25519='1' and key secret is missing
  const worker1 = createControlPlaneWorker()
  const missingKeyResp = await worker1.fetch(new Request(`${baseOrigin}/v1/updates/manifest`), {
    ...prodEnv,
    ED25519_PRIVATE_KEY_PEM: undefined
  })
  assert.equal(missingKeyResp.status, 503)

  // 2. Checkout return endpoint validates session_id format
  const badCheckout = await worker1.fetch(
    new Request(`${baseOrigin}/v1/checkout/return?session_id=bad`),
    prodEnv
  )
  assert.equal(badCheckout.status, 400)
  const okCheckout = await worker1.fetch(
    new Request(`${baseOrigin}/v1/checkout/return?session_id=cs_live_uk_pilot_001`),
    prodEnv
  )
  assert.equal(okCheckout.status, 200)

  // 3. Deliver signed Stripe customer.subscription.created webhook into D1 on Worker #1
  const nowSec = Math.floor(Date.now() / 1000)
  const stripeBody = JSON.stringify({
    id: 'evt_d1_checkout_01',
    type: 'customer.subscription.created',
    created: nowSec,
    data: {
      object: {
        id: 'sub_uk_d1_pilot_01',
        object: 'subscription',
        customer: 'cus_uk_d1_01',
        status: 'active',
        current_period_end: nowSec + 14 * 86400
      }
    }
  })
  const sig = createHmac('sha256', stripeSecret)
    .update(`${nowSec}.${stripeBody}`, 'utf8')
    .digest('hex')
  const hook1 = await worker1.fetch(
    new Request(`${baseOrigin}/v1/webhooks/stripe`, {
      method: 'POST',
      headers: { 'stripe-signature': `t=${nowSec},v1=${sig}` },
      body: stripeBody
    }),
    prodEnv
  )
  assert.equal(hook1.status, 200)
  assert.deepEqual(await hook1.json(), { statusHttp: 200, duplicate: false })

  // Mint 2-seat activation code and sign Rule Pack v1.2.0 into D1 + R2 on Worker #1
  const createActResp = await worker1.fetch(
    new Request(`${baseOrigin}/v1/admin/activations/create`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${adminToken}`
      },
      body: JSON.stringify({
        subscriptionId: 'sub_uk_d1_pilot_01',
        maxSeats: 2,
        ttlDays: 30
      })
    }),
    prodEnv
  )
  assert.equal(createActResp.status, 201)
  const createdCode = (await createActResp.json()) as {
    activationCode: string
    codePrefix: string
  }
  assert.match(createdCode.activationCode, /^CLINARC-ACT-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/)

  // Verify raw plaintext activation code is NEVER stored in SQLite/D1
  const rawCodeCheck = await d1
    .prepare('SELECT code_hash_sha256, code_prefix FROM seat_activation_codes')
    .all<{ code_hash_sha256: string; code_prefix: string }>()
  assert.equal(rawCodeCheck.results.length, 1)
  assert.equal(JSON.stringify(rawCodeCheck.results).includes(createdCode.activationCode), false)

  const signPackResp = await worker1.fetch(
    new Request(`${baseOrigin}/v1/admin/rules/sign`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${adminToken}`
      },
      body: JSON.stringify({
        version: '1.2.0',
        channel: 'stable',
        rulePackJson: buildCanonicalRulePackJsonString('1.2.0')
      })
    }),
    prodEnv
  )
  assert.equal(signPackResp.status, 201)

  // 4. Simulate cold Worker restart (Worker #2 has zero in-memory state, relies 100% on D1 + R2 + pinned key)
  const worker2 = createControlPlaneWorker()

  // Replaying same Stripe event on Worker #2 hits D1 idempotency guard
  const hookReplay = await worker2.fetch(
    new Request(`${baseOrigin}/v1/webhooks/stripe`, {
      method: 'POST',
      headers: { 'stripe-signature': `t=${nowSec},v1=${sig}` },
      body: stripeBody
    }),
    prodEnv
  )
  assert.deepEqual(await hookReplay.json(), { statusHttp: 200, duplicate: true })

  // Desktop client with pinned public key activates Seat 1, idempotently re-activates Seat 1, activates Seat 2, and blocks Seat 3
  const desktopA = new ClinArcControlPlaneClient({
    baseOrigin,
    pinnedPublicKeyPem: pinnedKeyPair.publicKeyPem,
    fetchFn: (input, init) => worker2.fetch(new Request(String(input), init), prodEnv)
  })
  const fpA = sha256Hex('workstation-mac-arm64-A')
  const fpB = sha256Hex('workstation-win-x64-B')
  const fpC = sha256Hex('workstation-mac-arm64-C')

  const actA1 = await desktopA.activateDeviceSeat({
    activationCode: createdCode.activationCode,
    deviceFingerprintSha256: fpA,
    appVersion: '1.4.1',
    nowSec
  })
  assert.equal(actA1.ok, true)
  if (actA1.ok) {
    assert.equal(actA1.seatsUsed, 1)
    assert.equal(actA1.maxSeats, 2)
  }
  assert.equal(desktopA.checkEntitlementOfflineSafe(nowSec + 60).mode, 'ACTIVE')

  // Idempotent re-activation on same workstation fpA must NOT burn seat #2
  const actA2 = await desktopA.activateDeviceSeat({
    activationCode: createdCode.activationCode,
    deviceFingerprintSha256: fpA,
    appVersion: '1.4.1',
    nowSec
  })
  assert.equal(actA2.ok, true)
  if (actA1.ok && actA2.ok) {
    assert.equal(actA2.seatId, actA1.seatId)
    assert.equal(actA2.seatsUsed, 1)
  }

  // Workstation B claims seat #2
  const actB = await desktopA.activateDeviceSeat({
    activationCode: createdCode.activationCode,
    deviceFingerprintSha256: fpB,
    appVersion: '1.4.1',
    nowSec
  })
  assert.equal(actB.ok, true)
  if (actB.ok) {
    assert.equal(actB.seatsUsed, 2)
  }

  // Workstation C exceeds maxSeats=2 -> 409 SEAT_LIMIT_EXCEEDED
  const actC = await desktopA.activateDeviceSeat({
    activationCode: createdCode.activationCode,
    deviceFingerprintSha256: fpC,
    appVersion: '1.4.1',
    nowSec
  })
  assert.deepEqual(actC, { ok: false, error: 'SEAT_LIMIT_EXCEEDED' })

  // 5. Desktop client downloads signed Rule Pack v1.2.0 from R2 and verifies SHA-256 + Ed25519
  const verifiedPack = await desktopA.fetchVerifiedRulePack('1.2.0')
  assert.equal(verifiedPack.ok, true)

  // Tampering R2 object bytes must fail Ed25519/SHA-256 verification on client
  const storedObject = await d1
    .prepare('SELECT r2_object_key FROM signed_rule_packs WHERE version = ?1')
    .bind('1.2.0')
    .first<{ r2_object_key: string }>()
  assert.ok(storedObject)
  await r2.put(storedObject.r2_object_key, '{"tampered":true}')
  const tamperedPack = await desktopA.fetchVerifiedRulePack('1.2.0')
  assert.equal(tamperedPack.ok, false)
  assert.equal(tamperedPack.error, 'RULE_PACK_SIGNATURE_VERIFICATION_FAILED')

  // 6. Admin overview reports cloudflare-d1-r2 storageMode, pinned-secret signingKeyMode, and 2/2 redeemed seats
  const overviewResp = await worker2.fetch(
    new Request(`${baseOrigin}/v1/admin/overview`, {
      headers: { authorization: `Bearer ${adminToken}` }
    }),
    prodEnv
  )
  assert.equal(overviewResp.status, 200)
  const overview = (await overviewResp.json()) as ControlPlaneAdminOverview
  assert.equal(overview.isolationBoundary.storageMode, 'cloudflare-d1-r2')
  assert.equal(overview.isolationBoundary.signingKeyMode, 'pinned-secret')
  assert.equal(overview.seatActivations[0]?.redeemedSeats, 2)

  d1.close()
})
