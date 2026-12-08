import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  MinimalControlPlaneService, MAX_FINETUNE_CORPUS_QUEUE_RECORDS, generatePinnedEd25519KeyPairPem,
  verifySignedRulePackBytes, validateMinimalTelemetryAtIngress,
  type ControlPlaneAdminOverview
} from '../src/control-plane-core.ts'
import { CloudflareD1AndR2Store, type D1PreparedStatementLike } from '../src/d1-r2-storage.ts'
import { LocalMemoryR2BucketAdapter, LocalSqliteD1Adapter } from '../src/local-sqlite-d1-adapter.ts'
import {
  DEFAULT_RULE_PACK_VERSION, buildCanonicalRulePackJsonString, validateAndNormalizeRulePackJson
} from '../src/rule-pack-validator.ts'
import { createControlPlaneWorker, type ControlPlaneEnv } from '../src/worker.ts'

const origin = 'https://control.clinarc.test'
const adminToken = 'clinarc-admin-contract-tests'
const subscriptionId = 'sub_contract_test'
const fingerprint = (name: string): string => createHash('sha256').update(name).digest('hex')
type Worker = ReturnType<typeof createControlPlaneWorker>

function request(
  worker: Worker,
  env: ControlPlaneEnv,
  path: string,
  body: unknown,
  authorized = true
): Promise<Response> {
  return worker.fetch(new Request(origin + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(authorized ? { authorization: `Bearer ${adminToken}` } : {})
    },
    body: JSON.stringify(body)
  }), env)
}
async function overview(worker: Worker, env: ControlPlaneEnv): Promise<ControlPlaneAdminOverview> {
  const response = await worker.fetch(new Request(origin + '/v1/admin/overview', {
    headers: { authorization: `Bearer ${adminToken}` }
  }), env)
  assert.equal(response.status, 200)
  return response.json() as Promise<ControlPlaneAdminOverview>
}
async function setup(mode: 'memory' | 'd1'): Promise<{
  worker: Worker
  service: MinimalControlPlaneService
  store: CloudflareD1AndR2Store | undefined
  env: ControlPlaneEnv
  d1: LocalSqliteD1Adapter | undefined
  r2: LocalMemoryR2BucketAdapter
  keys: ReturnType<typeof generatePinnedEd25519KeyPairPem>
}> {
  const keys = generatePinnedEd25519KeyPairPem()
  const service = new MinimalControlPlaneService({ ed25519PrivateKeyPem: keys.privateKeyPem })
  const worker = createControlPlaneWorker(service)
  const d1 = mode === 'd1' ? new LocalSqliteD1Adapter() : undefined
  d1?.applyMigrations()
  const r2 = new LocalMemoryR2BucketAdapter()
  const store = d1 ? new CloudflareD1AndR2Store(d1, r2) : undefined
  const sub = { subscriptionId, customerId: 'cus_contract_test', status: 'active' as const,
    currentPeriodEndSec: Math.floor(Date.now() / 1000) + 86400 }
  if (store) await store.upsertSubscription({ ...sub, nowSec: Math.floor(Date.now() / 1000) })
  else service.upsertSubscriptionDirect(sub)
  const env: ControlPlaneEnv = {
    CONTROL_PLANE_ADMIN_TOKEN: adminToken,
    ...(d1 ? { CONTROL_PLANE_DB: d1, RULE_PACK_BUCKET: r2,
      ED25519_PRIVATE_KEY_PEM: keys.privateKeyPem, REQUIRE_PINNED_ED25519: '1' as const } : {})
  }
  return { worker, service, store, env, d1, r2, keys }
}
async function mint(
  worker: Worker,
  env: ControlPlaneEnv,
  maxSeats = 1
): Promise<{ activationCode: string; codePrefix: string }> {
  const response = await request(worker, env, '/v1/admin/activations/create',
    { subscriptionId, maxSeats, ttlDays: 30 })
  assert.equal(response.status, 201)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  return response.json() as Promise<{ activationCode: string; codePrefix: string }>
}
async function activate(
  worker: Worker,
  env: ControlPlaneEnv,
  code: string,
  name: string
): Promise<Response> {
  return request(worker, env, '/v1/licenses/activate', {
    activationCode: code, deviceFingerprintSha256: fingerprint(name), appVersion: '1.4.1'
  }, false)
}

for (const mode of ['memory', 'd1'] as const) {
  test(`${mode}: authenticated admin operations restore the original code and released seats cannot refresh`, async (t) => {
    const { worker, env, d1 } = await setup(mode)
    t.after(() => d1?.close())
    const first = await mint(worker, env)
    const second = await mint(worker, env, 2)
    const seatAResp = await activate(worker, env, first.activationCode, 'A')
    const seatBResp = await activate(worker, env, second.activationCode, 'B')
    assert.equal(seatAResp.status, 200)
    assert.equal(seatBResp.status, 200)
    const seatA = await seatAResp.json() as { seatId: string }
    const seatB = await seatBResp.json() as { seatId: string }
    const bindA = { subscriptionId, seatId: seatA.seatId, deviceFingerprintSha256: fingerprint('A') }
    assert.equal((await request(worker, env, '/v1/licenses/refresh', bindA, false)).status, 200)
    const missing = await request(worker, env, '/v1/licenses/refresh', { subscriptionId }, false)
    assert.equal(missing.status, 400)
    assert.deepEqual(await missing.json(), { error: 'SEAT_BINDING_REQUIRED' })
    assert.equal((await request(worker, env, '/v1/licenses/refresh',
      { ...bindA, deviceFingerprintSha256: fingerprint('wrong') }, false)).status, 403)

    const released = await request(worker, env, '/v1/admin/seats/release', { seatId: seatA.seatId })
    assert.equal(released.status, 200)
    assert.equal((await request(worker, env, '/v1/admin/seats/release', { seatId: seatA.seatId })).status, 404)
    assert.equal((await request(worker, env, '/v1/licenses/refresh', bindA, false)).status, 403)
    let state = await overview(worker, env)
    assert.equal(state.seatActivations.find((row) => row.codePrefix === first.codePrefix)?.redeemedSeats, 0)
    assert.equal(state.seatActivations.find((row) => row.codePrefix === second.codePrefix)?.redeemedSeats, 1)
    assert.equal((await activate(worker, env, first.activationCode, 'C')).status, 200)
    assert.equal((await request(worker, env, '/v1/admin/activations/revoke', { codePrefix: second.codePrefix })).status, 200)
    assert.equal((await activate(worker, env, second.activationCode, 'D')).status, 403)
    // Revocation stops future activation; existing seats require explicit release.
    assert.equal((await request(worker, env, '/v1/licenses/refresh', {
      subscriptionId, seatId: seatB.seatId, deviceFingerprintSha256: fingerprint('B')
    }, false)).status, 200)
    assert.equal((await request(worker, env, '/v1/admin/leases/issue',
      { subscriptionId, offlineGraceHours: 72 })).status, 200)
    state = await overview(worker, env)
    assert.ok(state.adminAuditEvents.some((row) => row.actionType === 'RELEASE_DEVICE_SEAT'))
    assert.ok(state.adminAuditEvents.some((row) => row.actionType === 'REVOKE_SEAT_CODE'))
    assert.ok(state.adminAuditEvents.some((row) => row.actionType === 'ISSUE_LEASE'))
    const serialized = JSON.stringify(state)
    for (const secret of [adminToken, first.activationCode, second.activationCode, fingerprint('B')]) {
      assert.equal(serialized.includes(secret), false)
    }
  })

  test(`${mode}: admin payloads fail closed and cannot echo secrets into audit`, async (t) => {
    const { worker, env, d1 } = await setup(mode)
    t.after(() => d1?.close())
    const paths = ['leases/issue', 'activations/create', 'activations/revoke', 'seats/release', 'rules/sign', 'ledger/upsert']
    for (const path of paths) {
      assert.equal((await request(worker, env, '/v1/admin/' + path, {}, false)).status, 401)
      assert.equal((await request(worker, env, '/v1/admin/' + path, null)).status, 400)
      const invalid = await worker.fetch(new Request(origin + '/v1/admin/' + path, {
        method: 'POST', headers: { authorization: `Bearer ${adminToken}` }, body: '{not json'
      }), env)
      assert.equal(invalid.status, 400)
      assert.deepEqual(await invalid.json(), { error: 'INVALID_JSON' })
    }
    for (const maxSeats of [0, -1, 501, 1.5, '2', null]) {
      assert.equal((await request(worker, env, '/v1/admin/activations/create',
        { subscriptionId, maxSeats })).status, 400)
    }
    for (const offlineGraceHours of [0, 169, 1.2, '72', null]) {
      assert.equal((await request(worker, env, '/v1/admin/leases/issue',
        { subscriptionId, offlineGraceHours })).status, 400)
    }
    assert.equal((await request(worker, env, '/v1/admin/activations/create',
      { subscriptionId, maxSeats: 1, documentQuote: 'DO_NOT_PERSIST_CLINICAL_TEXT' })).status, 400)
    const tooLarge = await request(worker, env, '/v1/admin/leases/issue',
      { subscriptionId, extra: 'x'.repeat(40000) })
    assert.equal(tooLarge.status, 413)
    assert.equal((await request(worker, env, '/v1/admin/seats/release', { seatId: 'seat_missing' })).status, 404)
    assert.equal((await request(worker, env, '/v1/admin/activations/revoke',
      { codePrefix: 'CLINARC-ACT-AAAA' })).status, 404)
    const state = await overview(worker, env)
    assert.equal(state.adminAuditEvents.length, 0)
    assert.equal(JSON.stringify(state).includes('DO_NOT_PERSIST_CLINICAL_TEXT'), false)
  })

  test(`${mode}: publication delivers complete signed rules and rejects corrupt, mutable or canary defaults`, async (t) => {
    const { worker, env, d1, keys } = await setup(mode)
    t.after(() => d1?.close())
    const canary = await request(worker, env, '/v1/admin/rules/sign', { version: '8.0.0-rc.1', channel: 'canary' })
    assert.equal(canary.status, 201)
    const manifestResp = await worker.fetch(new Request(origin + '/v1/updates/manifest'), env)
    assert.equal(manifestResp.status, 200)
    const manifestBody = await manifestResp.json() as { rulePack: { channel: string; version: string } }
    assert.equal(manifestBody.rulePack.channel, 'stable')
    assert.notEqual(manifestBody.rulePack.version, '8.0.0-rc.1')

    const signed = await request(worker, env, '/v1/admin/rules/sign', { version: '9.0.0', channel: 'stable' })
    assert.equal(signed.status, 201)
    const result = await signed.json() as { ruleCount: number }
    assert.equal(result.ruleCount, 8)
    const download = await worker.fetch(new Request(origin + '/v1/updates/rule-pack/9.0.0'), env)
    assert.equal(download.status, 200)
    const bytes = new Uint8Array(await download.arrayBuffer())
    assert.equal(verifySignedRulePackBytes('9.0.0', bytes,
      download.headers.get('x-clinarc-sha256')!, download.headers.get('x-clinarc-ed25519-signature')!,
      keys.publicKeyPem), true)
    const json = new TextDecoder().decode(bytes)
    assert.equal(validateAndNormalizeRulePackJson(json, '9.0.0').ok, true)
    assert.equal(JSON.parse(json).rules.length, 8)
    assert.equal((await request(worker, env, '/v1/admin/rules/sign', { version: '9.0.0' })).status, 409)
    assert.equal((await request(worker, env, '/v1/admin/rules/sign', { version: '9.0.1', channel: 'beta' })).status, 400)
    for (const rulePackJson of ['{}', '{bad', JSON.stringify({ packId: 'clinarc-core-consistency', rulePackVersion: '9.0.1' })]) {
      assert.equal((await request(worker, env, '/v1/admin/rules/sign', { version: '9.0.1', rulePackJson })).status, 400)
    }
    const pack = JSON.parse(buildCanonicalRulePackJsonString('9.0.1'))
    pack.rules[0].documentQuote = 'NO_CLINICAL_TEXT'
    assert.equal((await request(worker, env, '/v1/admin/rules/sign',
      { version: '9.0.1', rulePackJson: JSON.stringify(pack) })).status, 400)
    const state = await overview(worker, env)
    assert.equal(JSON.stringify(state).includes('NO_CLINICAL_TEXT'), false)
    assert.equal(state.signedRulePacks.some((row) => row.version === '9.0.1'), false)
  })
}

test('Rule validator rejects duplicate IDs, mismatched versions/comparators, and invalid synonym shapes', () => {
  type TestPack = { rulePackVersion: string; rules: Record<string, unknown>[]; synonyms: unknown }
  const changeCases = [
    (pack: TestPack) => { pack.rulePackVersion = 'different' },
    (pack: TestPack) => { pack.rules[1].ruleId = pack.rules[0].ruleId },
    (pack: TestPack) => { pack.rules[0].rulePackVersion = '1.0.0' },
    (pack: TestPack) => { pack.rules[0].comparator = 'VISIT_WINDOW_MATCH' },
    (pack: TestPack) => { pack.synonyms = [] },
    (pack: TestPack) => { (pack.synonyms as Record<string, unknown>).ecg = 'ecg' },
    (pack: TestPack) => { (pack.synonyms as Record<string, unknown>).ecg = [42] }
  ]
  for (const change of changeCases) {
    const pack = JSON.parse(buildCanonicalRulePackJsonString('10.0.0'))
    change(pack)
    assert.equal(validateAndNormalizeRulePackJson(JSON.stringify(pack), '10.0.0').ok, false)
  }
  for (const value of [null, [], 'text', 1]) {
    assert.equal(validateMinimalTelemetryAtIngress(value).statusHttp, 400)
  }
})

test('Rule text keeps tabs/newlines and rejects the same remaining C0 control characters', () => {
  for (let code = 0; code < 0x20; code += 1) {
    const pack = JSON.parse(buildCanonicalRulePackJsonString('10.0.0'))
    pack.rules[0].description = `Rule text${String.fromCharCode(code)}continued`
    assert.equal(
      validateAndNormalizeRulePackJson(JSON.stringify(pack), '10.0.0').ok,
      code === 0x09 || code === 0x0a || code === 0x0d,
      `Control character ${code}`
    )
  }
})

test('D1 concurrent claims and duplicate release preserve exact capacity; ambiguous prefixes cannot revoke', async (t) => {
  const { worker, env, d1, store } = await setup('d1')
  t.after(() => d1?.close())
  const code = await mint(worker, env)
  const claims = await Promise.all(Array.from({ length: 10 }, (_, i) =>
    activate(worker, env, code.activationCode, 'concurrent-' + i)))
  assert.equal(claims.filter((response) => response.status === 200).length, 1)
  assert.equal(claims.filter((response) => response.status === 409).length, 9)
  let state = await overview(worker, env)
  assert.equal(state.seatActivations[0].redeemedSeats, 1)
  const releases = await Promise.all([1, 2].map(() =>
    request(worker, env, '/v1/admin/seats/release', { seatId: state.activatedSeats[0].seatId })))
  assert.deepEqual(releases.map((response) => response.status).sort(), [200, 404])
  state = await overview(worker, env)
  assert.equal(state.seatActivations[0].redeemedSeats, 0)
  const sameDevice = await Promise.all([1, 2].map(() =>
    activate(worker, env, code.activationCode, 'same-device')))
  assert.deepEqual(sameDevice.map((response) => response.status), [200, 200])
  assert.equal((await overview(worker, env)).seatActivations[0].redeemedSeats, 1)

  for (const suffix of ['one', 'two']) {
    await store!.createSeatActivationCode({
      codeHashSha256: fingerprint(suffix), codePrefix: 'CLINARC-ACT-AAAA',
      subscriptionId, maxSeats: 1, expiresAtSec: 2_000_000_000, createdAtSec: 1_800_000_000
    })
  }
  const ambiguous = await request(worker, env, '/v1/admin/activations/revoke', { codePrefix: 'CLINARC-ACT-AAAA' })
  assert.equal(ambiguous.status, 409)
  const matching = (await overview(worker, env)).seatActivations.filter((row) => row.codePrefix === 'CLINARC-ACT-AAAA')
  assert.equal(matching.every((row) => !row.revoked), true)
})

test('D1/R2 publish failure never advertises missing content; concurrent version writes retain the winning bytes', async (t) => {
  const { worker, env, d1, r2, keys } = await setup('d1')
  t.after(() => d1?.close())
  const failedEnv = { ...env, RULE_PACK_BUCKET: {
    put: async () => { throw new Error('provider secret must never leak') },
    get: r2.get.bind(r2), delete: r2.delete.bind(r2)
  } }
  const failed = await request(worker, failedEnv, '/v1/admin/rules/sign', { version: '11.0.0' })
  assert.equal(failed.status, 503)
  assert.equal((await failed.text()).includes('provider secret'), false)
  assert.equal((await overview(worker, env)).signedRulePacks.length, 0)
  assert.equal((await request(worker, { ...env, RULE_PACK_BUCKET: undefined },
    '/v1/admin/rules/sign', { version: '11.0.0' })).status, 503)

  const pack = JSON.parse(buildCanonicalRulePackJsonString('11.0.1'))
  pack.rules[0].title = 'Alternate publication'
  const contenders = await Promise.all([
    request(createControlPlaneWorker(), env, '/v1/admin/rules/sign', { version: '11.0.1' }),
    request(createControlPlaneWorker(), env, '/v1/admin/rules/sign',
      { version: '11.0.1', rulePackJson: JSON.stringify(pack) })
  ])
  assert.deepEqual(contenders.map((response) => response.status).sort(), [201, 409])
  const state = await overview(createControlPlaneWorker(), env)
  assert.equal(state.signedRulePacks.length, 1)
  const response = await worker.fetch(new Request(origin + '/v1/updates/rule-pack/11.0.1'), env)
  const bytes = new Uint8Array(await response.arrayBuffer())
  assert.equal(verifySignedRulePackBytes('11.0.1', bytes, state.signedRulePacks[0].sha256,
    state.signedRulePacks[0].signatureBase64, keys.publicKeyPem), true)
})

test('Migration and audit persist across SQLite reopen; legacy release does not guess an issuing code', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'clinarc-w11-d1-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = join(directory, 'control.sqlite')
  let d1 = new LocalSqliteD1Adapter(file)
  // Existing databases have migrations 0001–0004 but no local migration ledger.
  for (const name of ['0001_init_control_plane.sql', '0002_admin_dashboard_ledger.sql',
    '0003_seat_activations_and_leases.sql', '0004_admin_audit_events.sql']) {
    // Use SQLite's exec only for historical fixture preparation through a temporary adapter method-free connection.
    const { DatabaseSync } = await import('node:sqlite')
    const fixture = new DatabaseSync(file)
    fixture.exec(readFileSync(join(import.meta.dirname, '../migrations', name), 'utf8'))
    fixture.close()
  }
  await d1.prepare("INSERT INTO subscriptions VALUES (?1, ?2, 'active', ?3, ?4)")
    .bind(subscriptionId, 'cus_legacy', 2_000_000_000, '2026-12-03T00:00:00.000Z').run()
  await d1.prepare("INSERT INTO seat_activation_codes VALUES (?1, ?2, ?3, 2, 1, ?4, 0, ?5)")
    .bind(fingerprint('legacy'), 'CLINARC-ACT-BBBB', subscriptionId, 2_000_000_000, 1_800_000_000).run()
  await d1.prepare("INSERT INTO activated_device_seats VALUES (?1, ?2, ?3, '1.4.1', ?4, ?4)")
    .bind('seat_legacy', subscriptionId, fingerprint('legacy-device'), 1_800_000_000).run()
  d1.applyMigrations()
  let store = new CloudflareD1AndR2Store(d1)
  const released = await store.releaseActivatedDeviceSeat('seat_legacy')
  assert.deepEqual(released, { released: true, subscriptionId, capacityRestored: false })
  const counts = await d1.prepare('SELECT redeemed_seats FROM seat_activation_codes').first<{ redeemed_seats: number }>()
  assert.equal(counts?.redeemed_seats, 1)
  await store.recordAdminAuditEvent({ actionType: 'RELEASE_DEVICE_SEAT', targetId: 'seat_legacy',
    summary: 'Legacy release without attributing capacity', nowSec: 1_800_000_000 })
  d1.close()
  d1 = new LocalSqliteD1Adapter(file)
  t.after(() => d1.close())
  d1.applyMigrations()
  store = new CloudflareD1AndR2Store(d1)
  const persisted = await d1.prepare('SELECT COUNT(*) AS count FROM admin_audit_events').first<{ count: number }>()
  assert.equal(persisted?.count, 1)
  assert.deepEqual(await store.releaseActivatedDeviceSeat('seat_legacy'), { released: false })
})

test('D1 audit failures roll back mint, revoke, release, lease and ledger; unpublished objects are cleaned safely', async (t) => {
  const { worker, env, d1, r2 } = await setup('d1')
  t.after(() => d1?.close())
  const code = await mint(worker, env)
  const seatResponse = await activate(worker, env, code.activationCode, 'audit-device')
  const seat = await seatResponse.json() as { seatId: string }
  const uploaded = new Set<string>()
  const trackingBucket = {
    async put(key: string, value: Uint8Array | ArrayBuffer | string, options?: Parameters<typeof r2.put>[2]) {
      uploaded.add(key)
      return r2.put(key, value, options)
    },
    get: r2.get.bind(r2),
    async delete(key: string) { uploaded.delete(key); await r2.delete(key) }
  }
  const envWithTracking = { ...env, RULE_PACK_BUCKET: trackingBucket }
  await d1!.prepare(`CREATE TRIGGER reject_test_audit BEFORE INSERT ON admin_audit_events
    BEGIN SELECT RAISE(ABORT, 'injected audit failure secret'); END`).run()
  assert.equal((await request(worker, env, '/v1/admin/activations/create', { subscriptionId, maxSeats: 2 })).status, 503)
  assert.equal((await request(worker, env, '/v1/admin/activations/revoke', { codePrefix: code.codePrefix })).status, 503)
  assert.equal((await request(worker, env, '/v1/admin/seats/release', { seatId: seat.seatId })).status, 503)
  assert.equal((await request(worker, env, '/v1/admin/leases/issue', { subscriptionId, offlineGraceHours: 120 })).status, 503)
  assert.equal((await request(worker, envWithTracking, '/v1/admin/rules/sign', { version: '12.0.0' })).status, 503)
  assert.equal(uploaded.size, 0)
  const ledger = {
    sourceId: 'SYNTHETIC', source: 'Synthetic test fixture', rightsHolder: 'Test suite',
    version: '1', canDownload: 'PERMITTED', canProcess: 'PERMITTED',
    canUploadThirdParty: 'PROHIBITED', canTrain: 'PROHIBITED', canRedistribute: 'PROHIBITED',
    signingRequirementsAndEvidence: 'Synthetic test only'
  }
  assert.equal((await request(worker, env, '/v1/admin/ledger/upsert', ledger)).status, 503)
  const state = await overview(worker, env)
  assert.equal(state.seatActivations.length, 1)
  assert.equal(state.seatActivations[0].revoked, false)
  assert.equal(state.seatActivations[0].redeemedSeats, 1)
  assert.equal(state.activatedSeats.length, 1)
  assert.equal(state.signedRulePacks.length, 0)
  assert.equal(state.ledger.entries.length, 0)
  const lease = await d1!.prepare('SELECT offline_grace_until_sec, valid_until_sec FROM issued_license_leases')
    .first<{ offline_grace_until_sec: number; valid_until_sec: number }>()
  assert.equal(lease!.offline_grace_until_sec - lease!.valid_until_sec, 72 * 3600)
})

test('Same-byte concurrent publication and cold manifest bootstrap preserve the winner object', async (t) => {
  const { env, d1, r2, keys } = await setup('d1')
  t.after(() => d1?.close())
  const objects = new Set<string>()
  const tracked = {
    async put(key: string, value: Uint8Array | ArrayBuffer | string, options?: Parameters<typeof r2.put>[2]) {
      objects.add(key)
      return r2.put(key, value, options)
    },
    get: r2.get.bind(r2),
    async delete(key: string) { objects.delete(key); await r2.delete(key) }
  }
  const trackedEnv = { ...env, RULE_PACK_BUCKET: tracked }
  const bootstraps = await Promise.all([1, 2, 3].map(() => createControlPlaneWorker()
    .fetch(new Request(origin + '/v1/updates/manifest'), trackedEnv)))
  assert.deepEqual(bootstraps.map((response) => response.status), [200, 200, 200])
  assert.equal(objects.size, 1)
  const published = await Promise.all([1, 2, 3].map(() => request(createControlPlaneWorker(),
    trackedEnv, '/v1/admin/rules/sign', { version: '13.0.0' })))
  assert.deepEqual(published.map((response) => response.status).sort(), [201, 409, 409])
  assert.equal(objects.size, 2)
  const worker = createControlPlaneWorker()
  const state = await overview(worker, trackedEnv)
  const manifest = state.signedRulePacks.find((row) => row.version === '13.0.0')!
  const download = await worker.fetch(new Request(origin + '/v1/updates/rule-pack/13.0.0'), trackedEnv)
  assert.equal(download.status, 200)
  assert.equal(verifySignedRulePackBytes('13.0.0', new Uint8Array(await download.arrayBuffer()),
    manifest.sha256, manifest.signatureBase64, keys.publicKeyPem), true)
})

test('Canonical server pack uses the exact bundled desktop definitions and synonyms', () => {
  const bundled = JSON.parse(readFileSync(join(import.meta.dirname, '../../resources/clinarc-rules/core-consistency-v1.json'), 'utf8'))
  assert.deepEqual(JSON.parse(buildCanonicalRulePackJsonString(bundled.rulePackVersion)), bundled)
})

for (const mode of ['memory', 'd1'] as const) {
  test(`${mode}: a canary owning the bootstrap version is never overwritten or auto-promoted`, async (t) => {
    const { worker, env, d1 } = await setup(mode)
    t.after(() => d1?.close())
    const signed = await request(worker, env, '/v1/admin/rules/sign',
      { version: DEFAULT_RULE_PACK_VERSION, channel: 'canary' })
    assert.equal(signed.status, 201)
    const before = await overview(worker, env)
    const response = await worker.fetch(new Request(origin + '/v1/updates/manifest'), env)
    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), { error: 'STABLE_RULE_PACK_NOT_AVAILABLE' })
    const after = await overview(worker, env)
    assert.deepEqual(after.signedRulePacks, before.signedRulePacks)
  })
}

test('Concurrent identical publication with one failed audit cannot delete the successful object', async (t) => {
  const { env, d1, r2, keys } = await setup('d1')
  t.after(() => d1?.close())
  const objects = new Set<string>()
  const tracked = {
    async put(key: string, value: Uint8Array | ArrayBuffer | string, options?: Parameters<typeof r2.put>[2]) {
      objects.add(key)
      return r2.put(key, value, options)
    },
    get: r2.get.bind(r2),
    async delete(key: string) { objects.delete(key); await r2.delete(key) }
  }
  const trackedEnv = { ...env, RULE_PACK_BUCKET: tracked }
  const failingEnv = { ...trackedEnv, CONTROL_PLANE_DB: {
    prepare: d1!.prepare.bind(d1),
    async batch() { throw new Error('injected failed audit transaction') }
  } }
  const responses = await Promise.all([
    request(createControlPlaneWorker(), failingEnv, '/v1/admin/rules/sign', { version: '14.0.0' }),
    request(createControlPlaneWorker(), trackedEnv, '/v1/admin/rules/sign', { version: '14.0.0' })
  ])
  assert.deepEqual(responses.map((response) => response.status), [503, 201])
  assert.equal(objects.size, 1)
  const worker = createControlPlaneWorker()
  const state = await overview(worker, trackedEnv)
  const manifest = state.signedRulePacks[0]
  const response = await worker.fetch(new Request(origin + '/v1/updates/rule-pack/14.0.0'), trackedEnv)
  assert.equal(response.status, 200)
  assert.equal(verifySignedRulePackBytes('14.0.0', new Uint8Array(await response.arrayBuffer()),
    manifest.sha256, manifest.signatureBase64, keys.publicKeyPem), true)
})

test('Release between existing-device lookup and refresh cannot return a successful untracked activation', async (t) => {
  const { worker, env, d1, store } = await setup('d1')
  t.after(() => d1?.close())
  const code = await mint(worker, env, 1)
  const original = await (await activate(worker, env, code.activationCode, 'interleaved')).json() as { seatId: string }
  let interleave = true
  const wrap = (statement: D1PreparedStatementLike): D1PreparedStatementLike => ({
    bind: (...values) => wrap(statement.bind(...values)),
    async first<T>(column?: string): Promise<T | null> {
      const row = await statement.first<T>(column)
      if (row && interleave) {
        interleave = false
        await store!.releaseActivatedDeviceSeat(original.seatId)
      }
      return row
    },
    all: statement.all.bind(statement),
    run: statement.run.bind(statement)
  })
  const interleavedEnv = { ...env, CONTROL_PLANE_DB: {
    prepare(query: string) {
      const statement = d1!.prepare(query)
      return query.includes('SELECT seat_id FROM activated_device_seats') ? wrap(statement) : statement
    },
    batch: d1!.batch.bind(d1)
  } }
  const response = await activate(createControlPlaneWorker(), interleavedEnv, code.activationCode, 'interleaved')
  assert.equal(response.status, 200)
  const activated = await response.json() as { seatId: string }
  const state = await overview(worker, env)
  assert.equal(state.activatedSeats.length, 1)
  assert.equal(state.activatedSeats[0].seatId, activated.seatId)
  assert.notEqual(activated.seatId, original.seatId)
  assert.equal(state.seatActivations[0].redeemedSeats, 1)
})

for (const mode of ['memory', 'd1'] as const) {
  test(`${mode}: public corpus queue requires operator authorization, bounded identifiers and cleared training rights`, async (t) => {
    const { worker, env, d1, service } = await setup(mode)
    t.after(() => d1?.close())
    if (d1) {
      await d1.prepare("INSERT INTO public_corpus_ledger VALUES ('PMC-CC0', 'PERMITTED', 'Synthetic permission fixture')").run()
      await d1.prepare("INSERT INTO public_corpus_ledger VALUES ('BLOCKED', 'PENDING_COUNSEL_REVIEW', 'Synthetic fixture')").run()
    } else {
      service.registerLedgerSource('PMC-CC0', 'PERMITTED')
      service.registerLedgerSource('BLOCKED', 'PENDING_COUNSEL_REVIEW')
    }
    const paths = ['/v1/public-trials/finetune-export', '/v1/admin/public-trials/finetune-export']
    const body = { sourceId: 'PMC-CC0', recordId: 'PMC1234' }
    for (const path of paths) {
      const anonymous = await worker.fetch(new Request(origin + path, {
        method: 'POST', body: '{invalid-json'
      }), { ...env, REQUIRE_PINNED_ED25519: '1', ED25519_PRIVATE_KEY_PEM: undefined })
      assert.equal(anonymous.status, 401)
      assert.deepEqual(await anonymous.json(), { error: 'UNAUTHORIZED_ADMIN' })
      assert.equal((await request(worker, env, path, body, false)).status, 401)
      const wrongToken = await worker.fetch(new Request(origin + path, {
        method: 'POST', headers: { authorization: 'Bearer incorrect-token' }, body: JSON.stringify(body)
      }), env)
      assert.equal(wrongToken.status, 401)
      const wrongMethod = await worker.fetch(new Request(origin + path, {
        headers: { authorization: `Bearer ${adminToken}` }
      }), env)
      assert.equal(wrongMethod.status, 405)
      for (const invalid of [
        {}, [], null, { ...body, documentQuote: 'DO_NOT_PERSIST_CLINICAL_TEXT' },
        { ...body, recordId: '../private-document' }, { ...body, recordId: 'source:collision' },
        { ...body, recordId: 'a'.repeat(129) }, { ...body, sourceId: 'a'.repeat(65) },
        { ...body, recordId: '' }, { ...body, recordId: 123 }
      ]) {
        assert.equal((await request(worker, env, path, invalid)).status, 400)
      }
      assert.equal((await request(worker, env, path, { ...body, extra: 'x'.repeat(40000) })).status, 413)
      assert.equal((await request(worker, env, path, { ...body, sourceId: 'BLOCKED' })).status, 403)
      assert.equal((await request(worker, env, path, { ...body, sourceId: 'UNKNOWN' })).status, 403)
    }
    assert.equal((await overview(worker, env)).ledger.finetuneQueueLength, 0)
    for (const path of paths) {
      const accepted = await request(worker, env, path, body)
      assert.equal(accepted.status, 200)
      assert.equal(accepted.headers.get('cache-control'), 'no-store')
    }
    const state = await overview(worker, env)
    assert.equal(state.ledger.finetuneQueueLength, 1)
    assert.equal(state.adminAuditEvents.filter((row) => row.actionType === 'ENQUEUE_PUBLIC_CORPUS').length, 1)
    assert.equal(JSON.stringify(state).includes('DO_NOT_PERSIST_CLINICAL_TEXT'), false)
  })

  test(`${mode}: public corpus queue bounds unique records and permits idempotent replay at capacity`, async (t) => {
    const { worker, env, d1, service } = await setup(mode)
    t.after(() => d1?.close())
    if (d1) {
      await d1.prepare("INSERT INTO public_corpus_ledger VALUES ('PMC-CC0', 'PERMITTED', 'Synthetic fixture')").run()
      await d1.prepare(`WITH RECURSIVE numbers(n) AS (
        SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < ?1
      ) INSERT INTO finetune_corpus_queue (queue_key, source_id, record_id, enqueued_at_sec)
        SELECT 'PMC-CC0:PMC' || n, 'PMC-CC0', 'PMC' || n, 1 FROM numbers`)
        .bind(MAX_FINETUNE_CORPUS_QUEUE_RECORDS).run()
    } else {
      service.registerLedgerSource('PMC-CC0', 'PERMITTED')
      for (let i = 1; i <= MAX_FINETUNE_CORPUS_QUEUE_RECORDS; i += 1) {
        assert.equal(service.enqueueFinetuneCorpus('PMC-CC0', `PMC${i}`).statusHttp, 200)
      }
    }
    const path = '/v1/admin/public-trials/finetune-export'
    const full = await request(worker, env, path, { sourceId: 'PMC-CC0', recordId: 'NEW_RECORD' })
    assert.equal(full.status, 429)
    assert.deepEqual(await full.json(), { error: 'PUBLIC_CORPUS_QUEUE_FULL' })
    assert.equal((await request(worker, env, path, { sourceId: 'PMC-CC0', recordId: 'PMC1' })).status, 200)
    const state = await overview(worker, env)
    assert.equal(state.ledger.finetuneQueueLength, MAX_FINETUNE_CORPUS_QUEUE_RECORDS)
    assert.equal(state.adminAuditEvents.length, 0)
  })
}

test('D1 public corpus insertion rolls back when its operator audit cannot commit', async (t) => {
  const { worker, env, d1 } = await setup('d1')
  assert.ok(d1)
  t.after(() => d1.close())
  await d1.prepare("INSERT INTO public_corpus_ledger VALUES ('PMC-CC0', 'PERMITTED', 'Synthetic fixture')").run()
  await d1.prepare(`CREATE TRIGGER reject_corpus_audit BEFORE INSERT ON admin_audit_events
    WHEN NEW.action_type = 'ENQUEUE_PUBLIC_CORPUS'
    BEGIN SELECT RAISE(ABORT, 'fixture audit failure'); END`).run()
  const response = await request(worker, env, '/v1/admin/public-trials/finetune-export',
    { sourceId: 'PMC-CC0', recordId: 'PMC1234' })
  assert.equal(response.status, 503)
  assert.deepEqual(await response.json(), { error: 'CONTROL_PLANE_UNAVAILABLE' })
  assert.equal((await d1.prepare('SELECT * FROM finetune_corpus_queue').all()).results.length, 0)
})
