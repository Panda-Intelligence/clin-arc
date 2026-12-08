import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { createControlPlaneWorker } from '../src/worker.ts'
import { LocalSqliteD1Adapter } from '../src/local-sqlite-d1-adapter.ts'
import { pilotReleaseManifest } from '../src/pilot-accounts.ts'

const origin = 'https://app.clinarc.test'
const admin = { authorization: 'Bearer pilot-test-administrator' }
interface Delivery {
  orgId: string
  memberId: string
  subscriptionId: string
  activationCode: string
  startsAt: number
  endsAt: number
  inviteUrl: string
  inviteExpiresAt: number
  release: { state: string; manifest: unknown }
  deliveryStatus: string
}
function setup() {
  const db = new LocalSqliteD1Adapter()
  db.applyMigrations()
  const worker = createControlPlaneWorker()
  const env = {
    ADMIN_PUBLIC_ORIGIN: origin,
    CONTROL_PLANE_DB: db,
    CONTROL_PLANE_ADMIN_TOKEN: 'pilot-test-administrator',
    STRIPE_WEBHOOK_SECRET: 'whsec_pilot_fixture'
  }
  const call = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
    worker.fetch(
      new Request(origin + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { origin, 'content-type': 'application/json', ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      }),
      env
    )
  const payload = (maxSeats = 1) => ({
    requestId: randomUUID(),
    organizationLabel: 'Example Sponsor',
    contactEmail: 'owner@example.test',
    maxSeats
  })
  const create = async (maxSeats = 1): Promise<Delivery> => {
    const r = await call('/v1/admin/sponsor/pilots', payload(maxSeats), admin)
    assert.equal(r.status, 201, await r.clone().text())
    return r.json() as Promise<Delivery>
  }
  const login = async (inviteUrl: string) => {
    const r = await call('/v1/sponsor/redeem', { invite: new URL(inviteUrl).hash.split('=')[1] })
    assert.equal(r.status, 200)
    const cookie = r.headers.get('set-cookie')!.split(';')[0]
    const session = (await (await call('/v1/sponsor/session', undefined, { cookie })).json()) as {
      csrf: string
    }
    return { cookie, 'x-clinarc-sponsor-csrf': session.csrf }
  }
  const activate = (code: string, digit = 'a') =>
    call('/v1/licenses/activate', {
      activationCode: code,
      deviceFingerprintSha256: digit.repeat(64),
      appVersion: '1.4.1'
    })
  return { db, worker, env, call, payload, create, login, activate }
}

test('manual pilot is authenticated, bounded, idempotent and discloses no invented release', async (t) => {
  const f = setup()
  t.after(() => f.db.close())
  const body = f.payload(3)
  assert.equal((await f.call('/v1/admin/sponsor/pilots', body)).status, 401)
  for (const invalid of [
    { ...body, maxSeats: 26 },
    { ...body, maxSeats: 1.5 },
    { ...body, contactEmail: 'bad\n@example.test' },
    { ...body, protocol: 'private' }
  ])
    assert.equal((await f.call('/v1/admin/sponsor/pilots', invalid, admin)).status, 400)
  const attempts = await Promise.all([
    f.call('/v1/admin/sponsor/pilots', body, admin),
    f.call('/v1/admin/sponsor/pilots', body, admin)
  ])
  assert.deepEqual(attempts.map((r) => r.status).sort(), [201, 409])
  const res = attempts.find((r) => r.status === 201)!
  assert.equal(res.headers.get('cache-control'), 'no-store')
  const d = (await res.json()) as Delivery
  assert.equal(d.endsAt - d.startsAt, 30 * 86400)
  assert.equal(d.inviteExpiresAt - d.startsAt, 1800)
  assert.equal(d.deliveryStatus, 'PREPARED_NOT_SENT')
  assert.deepEqual(d.release, { state: 'unconfigured', manifest: null })
  assert.match(d.subscriptionId, /^pilot_/)
  assert.equal((await f.call('/v1/admin/sponsor/pilots', body, admin)).status, 409)
  const list = await (await f.call('/v1/admin/sponsor/pilots', undefined, admin)).text()
  assert.equal(JSON.parse(list).pilots.length, 1)
  assert.ok(!list.includes(d.activationCode))
  assert.ok(!list.includes(d.inviteUrl))
  const counts = await f.db
    .prepare(
      'SELECT (SELECT COUNT(*) FROM sponsor_organizations) AS orgs,(SELECT COUNT(*) FROM subscriptions) AS subscriptions'
    )
    .first()
  assert.deepEqual({ ...counts }, { orgs: 1, subscriptions: 1 })
  const audit = JSON.stringify(
    (await f.db.prepare('SELECT * FROM admin_audit_events').all()).results
  )
  assert.ok(!audit.includes(d.activationCode))
  assert.ok(!audit.includes('owner@example.test'))
})

test('failed pilot audit rolls back organization, invitation, entitlement and activation code', async (t) => {
  const f = setup()
  t.after(() => f.db.close())
  await f.db
    .prepare(
      "CREATE TRIGGER fail_pilot_audit BEFORE INSERT ON admin_audit_events WHEN NEW.action_type='PILOT_CREATED' BEGIN SELECT RAISE(ABORT,'fixture failure'); END"
    )
    .run()
  const body = f.payload()
  assert.equal((await f.call('/v1/admin/sponsor/pilots', body, admin)).status, 503)
  for (const table of [
    'sponsor_organizations',
    'sponsor_members',
    'sponsor_invites',
    'subscriptions',
    'seat_activation_codes',
    'pilot_accounts',
    'sponsor_access_audit'
  ])
    assert.equal(await f.db.prepare('SELECT COUNT(*) AS n FROM ' + table).first('n'), 0)
  await f.db.prepare('DROP TRIGGER fail_pilot_audit').run()
  assert.equal((await f.call('/v1/admin/sponsor/pilots', body, admin)).status, 201)
})

test('pilot leases stop at 30 days on activation, refresh and administrative grace requests', async (t) => {
  const f = setup()
  t.after(() => f.db.close())
  const d = await f.create()
  const activated = await f.activate(d.activationCode)
  assert.equal(activated.status, 200)
  const a = (await activated.json()) as {
    seatId: string
    lease: { validUntilSec: number; offlineGraceUntilSec: number }
  }
  assert.equal(a.lease.validUntilSec, d.endsAt)
  assert.equal(a.lease.offlineGraceUntilSec, d.endsAt)
  const refresh = await f.call('/v1/licenses/refresh', {
    subscriptionId: d.subscriptionId,
    seatId: a.seatId,
    deviceFingerprintSha256: 'a'.repeat(64)
  })
  assert.equal(refresh.status, 200)
  assert.equal(
    ((await refresh.json()) as { lease: { offlineGraceUntilSec: number } }).lease
      .offlineGraceUntilSec,
    d.endsAt
  )
  const issue = await f.call(
    '/v1/admin/leases/issue',
    { subscriptionId: d.subscriptionId, offlineGraceHours: 168 },
    admin
  )
  assert.equal(issue.status, 200)
  assert.equal(
    ((await issue.json()) as { lease: { offlineGraceUntilSec: number } }).lease
      .offlineGraceUntilSec,
    d.endsAt
  )
  await assert.rejects(
    f.db
      .prepare(
        'UPDATE subscriptions SET current_period_end_sec=current_period_end_sec+1 WHERE subscription_id=?'
      )
      .bind(d.subscriptionId)
      .run(),
    /PILOT_GRANT_IMMUTABLE/
  )
  await assert.rejects(
    f.db.prepare('UPDATE pilot_accounts SET ends_at=ends_at+1').run(),
    /PILOT_GRANT_IMMUTABLE/
  )
})

test('owner seat management is tenant scoped, CSRF protected, exact-code-accounted and atomically audited', async (t) => {
  const f = setup()
  t.after(() => f.db.close())
  const d = await f.create(),
    other = await f.create()
  const owner = await f.login(d.inviteUrl),
    outsider = await f.login(other.inviteUrl)
  const a = (await (await f.activate(d.activationCode)).json()) as { seatId: string }
  const additional = await f.call(
    '/v1/admin/activations/create',
    { subscriptionId: d.subscriptionId, maxSeats: 25 },
    admin
  )
  assert.equal(additional.status, 201)
  const newer = (await additional.json()) as { activationCode: string }
  assert.equal((await f.activate(newer.activationCode, 'b')).status, 409)
  const snapshot = await (await f.call('/v1/sponsor/account', undefined, owner)).text()
  assert.ok(snapshot.includes(a.seatId))
  assert.ok(!snapshot.includes('a'.repeat(64)))
  const foreign = await (await f.call('/v1/sponsor/account', undefined, outsider)).text()
  assert.ok(!foreign.includes(a.seatId))
  assert.equal(
    (await f.call('/v1/sponsor/seats/release', { seatId: a.seatId }, outsider)).status,
    404
  )
  assert.equal(
    (await f.call('/v1/sponsor/seats/release', { seatId: a.seatId }, { cookie: owner.cookie }))
      .status,
    403
  )
  assert.equal(
    (
      await f.call(
        '/v1/sponsor/seats/release',
        { seatId: a.seatId },
        { ...owner, origin: 'https://evil.test' }
      )
    ).status,
    403
  )
  await f.db
    .prepare(
      "CREATE TRIGGER fail_seat_audit BEFORE INSERT ON admin_audit_events WHEN NEW.action_type='SPONSOR_SEAT_RELEASED' BEGIN SELECT RAISE(ABORT,'fixture failure'); END"
    )
    .run()
  assert.equal((await f.call('/v1/sponsor/seats/release', { seatId: a.seatId }, owner)).status, 503)
  assert.equal(await f.db.prepare('SELECT COUNT(*) AS n FROM activated_device_seats').first('n'), 1)
  await f.db.prepare('DROP TRIGGER fail_seat_audit').run()
  const released = await f.call('/v1/sponsor/seats/release', { seatId: a.seatId }, owner)
  assert.equal(released.status, 200)
  assert.equal(((await released.json()) as { capacityRestored: boolean }).capacityRestored, true)
  assert.equal((await f.call('/v1/sponsor/seats/release', { seatId: a.seatId }, owner)).status, 404)
  assert.equal(
    await f.db
      .prepare(
        "SELECT COUNT(*) AS n FROM admin_audit_events WHERE action_type='SPONSOR_SEAT_RELEASED'"
      )
      .first('n'),
    1
  )
  const oldCode = await f.db
    .prepare('SELECT redeemed_seats FROM seat_activation_codes WHERE code_prefix=?')
    .bind(d.activationCode.slice(0, 16))
    .first('redeemed_seats')
  assert.equal(oldCode, 0)
  assert.equal((await f.activate(newer.activationCode, 'b')).status, 200)
  assert.equal(
    (
      await f.call('/v1/licenses/refresh', {
        subscriptionId: d.subscriptionId,
        seatId: a.seatId,
        deviceFingerprintSha256: 'a'.repeat(64)
      })
    ).status,
    403
  )
})

test('ordinary sponsor member and concurrently revoked owner cannot release a seat', async (t) => {
  const f = setup()
  t.after(() => f.db.close())
  const d = await f.create(),
    owner = await f.login(d.inviteUrl)
  const study = (await (
    await f.call('/v1/sponsor/studies', { registryId: 'NCT12345678', phase: 'PHASE2' }, owner)
  ).json()) as { studyId: string }
  const memberInvite = (await (
    await f.call('/v1/sponsor/invites', { studyId: study.studyId, role: 'editor' }, owner)
  ).json()) as { inviteUrl: string }
  const member = await f.login(memberInvite.inviteUrl)
  const a = (await (await f.activate(d.activationCode)).json()) as { seatId: string }
  assert.equal((await f.call('/v1/sponsor/account', undefined, member)).status, 404)
  assert.equal(
    (await f.call('/v1/sponsor/seats/release', { seatId: a.seatId }, member)).status,
    404
  )
  const prepare = f.db.prepare.bind(f.db)
  f.db.prepare = (sql: string) => {
    if (sql.startsWith('DELETE FROM activated_device_seats'))
      void prepare('DELETE FROM sponsor_sessions').run()
    return prepare(sql)
  }
  assert.equal((await f.call('/v1/sponsor/seats/release', { seatId: a.seatId }, owner)).status, 404)
  assert.equal(await prepare('SELECT COUNT(*) AS n FROM activated_device_seats').first('n'), 1)
  assert.equal(
    await prepare(
      "SELECT COUNT(*) AS n FROM admin_audit_events WHERE action_type='SPONSOR_SEAT_RELEASED'"
    ).first('n'),
    0
  )
})

test('signed Stripe events cannot convert or extend a manual pilot', async (t) => {
  const f = setup()
  t.after(() => f.db.close())
  const d = await f.create(),
    now = Math.floor(Date.now() / 1000)
  const body = JSON.stringify({
    id: 'evt_pilot_override',
    object: 'event',
    type: 'customer.subscription.updated',
    created: now,
    data: {
      object: {
        id: d.subscriptionId,
        object: 'subscription',
        customer: 'cus_paid',
        status: 'active',
        current_period_end: d.endsAt + 86400
      }
    }
  })
  const signature = createHmac('sha256', f.env.STRIPE_WEBHOOK_SECRET)
    .update(`${now}.${body}`)
    .digest('hex')
  const r = await f.worker.fetch(
    new Request(origin + '/v1/webhooks/stripe', {
      method: 'POST',
      body,
      headers: { 'stripe-signature': `t=${now},v1=${signature}` }
    }),
    f.env
  )
  assert.equal(r.status, 400)
  assert.deepEqual(await r.json(), { error: 'INVALID_STRIPE_EVENT' })
  assert.equal(await f.db.prepare('SELECT COUNT(*) AS n FROM billing_events').first('n'), 0)
  assert.equal(
    await f.db
      .prepare('SELECT status FROM subscriptions WHERE subscription_id=?')
      .bind(d.subscriptionId)
      .first('status'),
    'trialing'
  )
})

test('release descriptors accept only explicit reviewed metadata on approved HTTPS hosts', () => {
  const artifact = {
    platform: 'macos-arm64',
    url: 'https://github.com/Panda-Intelligence/clin-arc/releases/download/v1.4.1/ClinArc.zip',
    sha256: 'a'.repeat(64),
    signing: 'internal-unsigned'
  }
  const wrap = (a = artifact) => JSON.stringify({ version: '1.4.1', artifacts: [a] })
  assert.equal(pilotReleaseManifest(wrap()).state, 'configured')
  for (const url of [
    'javascript:alert(1)',
    'https://evil.test/app.zip',
    'https://app.clinarc.io.evil.test/app.zip',
    'https://user:pass@app.clinarc.io/a',
    'https://app.clinarc.io/a?token=secret',
    'https://github.com/other/repo/releases/download/v1/app.zip'
  ])
    assert.equal(pilotReleaseManifest(wrap({ ...artifact, url })).state, 'invalid')
  assert.equal(
    pilotReleaseManifest(wrap({ ...artifact, signing: 'authenticode' })).state,
    'invalid'
  )
  assert.equal(pilotReleaseManifest('{bad').state, 'invalid')
  assert.equal(pilotReleaseManifest().state, 'unconfigured')
})
