import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlPlaneWorker } from '../src/worker.ts'
import type { D1RunResult } from '../src/d1-r2-storage.ts'
import { LocalSqliteD1Adapter } from '../src/local-sqlite-d1-adapter.ts'

const origin = 'https://admin.clinarc.test'
interface WorkspaceInvitation {
  orgId: string
  memberId: string
  inviteUrl: string
}
type SessionHeaders = { cookie: string; 'x-clinarc-sponsor-csrf': string }
interface WorkspaceFixture {
  db: LocalSqliteD1Adapter
  admin: { authorization: string }
  call(path: string, body?: unknown, headers?: Record<string, string>): Promise<Response>
  create(): Promise<WorkspaceInvitation>
  redeem(inviteUrl: string): Promise<Response>
  login(link: string): Promise<SessionHeaders>
}
function setup(): WorkspaceFixture {
  const db = new LocalSqliteD1Adapter()
  db.applyMigrations()
  const worker = createControlPlaneWorker()
  const env = {
    ADMIN_PUBLIC_ORIGIN: origin,
    CONTROL_PLANE_ADMIN_TOKEN: 'local-test-admin-token',
    CONTROL_PLANE_DB: db
  }
  const admin = { authorization: 'Bearer local-test-admin-token' }
  const call: WorkspaceFixture['call'] = (path, body, headers = {}) =>
    worker.fetch(
      new Request(origin + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { origin, 'content-type': 'application/json', ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      }),
      env
    )
  const create = async (): Promise<WorkspaceInvitation> => {
    const res = await call('/v1/admin/sponsor/organizations', {}, admin)
    assert.equal(res.status, 201)
    return res.json() as Promise<WorkspaceInvitation>
  }
  const redeem = (inviteUrl: string): Promise<Response> =>
    call('/v1/sponsor/redeem', {
      invite: new URLSearchParams(new URL(inviteUrl).hash.slice(1)).get('invite')
    })
  const login = async (link: string): Promise<SessionHeaders> => {
    const r = await redeem(link)
    assert.equal(r.status, 200)
    const set = r.headers.get('set-cookie')!
    assert.match(set, /HttpOnly; Secure; SameSite=Strict/)
    const cookie = set.split(';')[0]
    const session = await call('/v1/sponsor/session', undefined, { cookie })
    assert.equal(session.status, 200)
    const acc = (await session.json()) as { csrf: string; orgId: string }
    return { cookie, 'x-clinarc-sponsor-csrf': acc.csrf }
  }
  return { db, call, admin, create, redeem, login }
}

test('one-use invitation claims, operator isolation, CSRF, expiration, and logout', async (t) => {
  const { db, call, admin, create, redeem, login } = setup()
  t.after(() => db.close())
  assert.equal((await call('/v1/admin/sponsor/organizations', {})).status, 401)
  const org = await create()
  const claims = await Promise.all([redeem(org.inviteUrl), redeem(org.inviteUrl)])
  assert.deepEqual(claims.map((r) => r.status).sort(), [200, 403])
  const newLink = (await (
    await call('/v1/admin/sponsor/owner-invites', { orgId: org.orgId }, admin)
  ).json()) as { inviteUrl: string }
  const owner = await login(newLink.inviteUrl)
  assert.equal((await call('/v1/admin/sponsor/organizations', {}, owner)).status, 401)
  assert.equal((await call('/v1/sponsor/session', undefined, admin)).status, 401)
  assert.equal(
    (
      await call(
        '/v1/sponsor/studies',
        { registryId: 'NCT00000001', phase: 'PHASE1' },
        { cookie: owner.cookie }
      )
    ).status,
    403
  )
  assert.equal(
    (
      await call(
        '/v1/sponsor/studies',
        { registryId: 'NCT00000001', phase: 'PHASE1' },
        { ...owner, origin: 'https://other.test' }
      )
    ).status,
    403
  )
  const first = (await (
    await call('/v1/admin/sponsor/owner-invites', { orgId: org.orgId }, admin)
  ).json()) as { inviteUrl: string }
  const latest = (await (
    await call('/v1/admin/sponsor/owner-invites', { orgId: org.orgId }, admin)
  ).json()) as { inviteUrl: string }
  assert.equal((await redeem(first.inviteUrl)).status, 403)
  await db.prepare('UPDATE sponsor_invites SET expires_at=0').run()
  assert.equal((await redeem(latest.inviteUrl)).status, 403)
  assert.equal((await call('/v1/sponsor/session', undefined, owner)).status, 401)
  const reissued = (await (
    await call('/v1/admin/sponsor/owner-invites', { orgId: org.orgId }, admin)
  ).json()) as { inviteUrl: string }
  const signedIn = await login(reissued.inviteUrl)
  assert.equal((await call('/v1/sponsor/logout', {}, signedIn)).status, 200)
  assert.equal((await call('/v1/sponsor/studies', undefined, owner)).status, 401)
  await db.prepare('UPDATE sponsor_sessions SET expires_at=0').run()
  const winner = claims.find((r) => r.ok)!
  assert.equal(
    (
      await call('/v1/sponsor/session', undefined, {
        cookie: winner.headers.get('set-cookie')!.split(';')[0]
      })
    ).status,
    401
  )
})

test('tenant-scoped study metadata, revision conflicts and immediate changes to member access', async (t) => {
  const { db, call, create, login } = setup()
  t.after(() => db.close())
  const alpha = await create(),
    beta = await create()
  const a = await login(alpha.inviteUrl),
    b = await login(beta.inviteUrl)
  const add = async (id: string, h: Record<string, string>): Promise<string> => {
    const r = await call('/v1/sponsor/studies', { registryId: id, phase: 'PHASE2' }, h)
    assert.equal(r.status, 201)
    return ((await r.json()) as { studyId: string }).studyId
  }
  const first = await add('NCT12345678', a),
    other = await add('NCT12345678', b),
    second = await add('NCT87654321', a)
  type StudySummary = { studyId: string; phase: string }
  const studies = async (h: Record<string, string>): Promise<StudySummary[]> =>
    (
      (await (await call('/v1/sponsor/studies', undefined, h)).json()) as {
        studies: StudySummary[]
      }
    ).studies
  assert.deepEqual(
    (await studies(b)).map((s) => s.studyId),
    [other]
  )
  assert.equal(
    (
      await call(
        '/v1/sponsor/studies',
        { registryId: 'NCT12345678', phase: 'PHASE2', document: 'clinical content' },
        a
      )
    ).status,
    400
  )
  assert.equal(
    (await call('/v1/sponsor/studies', { registryId: 'NCT12345678', phase: 'PHASE2' }, a)).status,
    409
  )
  const invite = (await (
    await call('/v1/sponsor/invites', { studyId: first, role: 'viewer' }, a)
  ).json()) as { inviteUrl: string; memberId: string }
  const member = await login(invite.inviteUrl)
  assert.deepEqual(
    (await studies(member)).map((s) => s.studyId),
    [first]
  )
  const edit = (studyId: string, rev: number, h: Record<string, string>): Promise<Response> =>
    call('/v1/sponsor/studies/update', { studyId, revision: rev, phase: 'PHASE3' }, h)
  assert.equal((await edit(first, 1, member)).status, 404)
  assert.equal((await edit(other, 1, a)).status, 404)
  assert.equal(
    (await call('/v1/sponsor/invites', { studyId: other, role: 'editor' }, a)).status,
    404
  )
  assert.equal(
    (
      await call(
        '/v1/sponsor/access',
        { memberId: invite.memberId, studyId: other, role: 'editor' },
        b
      )
    ).status,
    404
  )
  assert.equal(
    (
      await call(
        '/v1/sponsor/access',
        { memberId: invite.memberId, studyId: first, role: 'editor' },
        a
      )
    ).status,
    200
  )
  assert.deepEqual(
    (await Promise.all([edit(first, 1, member), edit(first, 1, a)])).map((r) => r.status).sort(),
    [200, 409]
  )
  const history = (await (
    await call('/v1/sponsor/studies/' + first + '/versions', undefined, member)
  ).json()) as { versions: { phase: string; revision: number }[] }
  assert.deepEqual(
    history.versions.map((v) => [v.revision, v.phase]),
    [
      [2, 'PHASE3'],
      [1, 'PHASE2']
    ]
  )
  assert.equal(
    (await call('/v1/sponsor/studies/' + other + '/versions', undefined, member)).status,
    404
  )
  assert.equal((await edit(second, 1, member)).status, 404)
  assert.equal(
    (
      await call(
        '/v1/sponsor/access',
        { memberId: invite.memberId, studyId: second, role: 'viewer' },
        a
      )
    ).status,
    200
  )
  assert.equal((await studies(member)).length, 2)
  assert.equal(
    (
      await call(
        '/v1/sponsor/access',
        { memberId: invite.memberId, studyId: first, role: 'none' },
        a
      )
    ).status,
    200
  )
  assert.deepEqual(
    (await studies(member)).map((s) => s.studyId),
    [second]
  )
  const reissue = (await (
    await call('/v1/sponsor/members/reissue', { memberId: invite.memberId }, a)
  ).json()) as { inviteUrl: string }
  assert.equal(
    (await call('/v1/sponsor/members/revoke', { memberId: invite.memberId }, b)).status,
    404
  )
  assert.equal(
    (await call('/v1/sponsor/members/revoke', { memberId: invite.memberId }, a)).status,
    200
  )
  assert.equal((await call('/v1/sponsor/session', undefined, member)).status, 401)
  assert.equal(
    (await call('/v1/sponsor/redeem', { invite: reissue.inviteUrl.split('=')[1] })).status,
    403
  )
  assert.equal(
    (await call('/v1/sponsor/members/revoke', { memberId: alpha.memberId }, a)).status,
    404
  )
})

test('membership audit and recovery share atomic tenant-scoped transactions', async (t) => {
  const { db, call, create, login, redeem } = setup()
  t.after(() => db.close())
  const org = await create(),
    other = await create()
  const owner = await login(org.inviteUrl),
    outsider = await login(other.inviteUrl)
  interface Event {
    sequence: number
    eventType: string
    actorId: string
    memberId: string
    studyId: string | null
    previousRole: string | null
    newRole: string | null
    occurredAt: number
  }
  interface HistoryPage {
    events: Event[]
    nextBefore: number | null
  }
  const history = async (credentials: Record<string, string>, query = ''): Promise<HistoryPage> =>
    (await (await call('/v1/sponsor/audit' + query, undefined, credentials)).json()) as HistoryPage
  const addStudy = async (registryId: string): Promise<string> => {
    const r = await call('/v1/sponsor/studies', { registryId, phase: 'PHASE2' }, owner)
    return ((await r.json()) as { studyId: string }).studyId
  }
  const alpha = await addStudy('NCT12345678'),
    beta = await addStudy('NCT12345679')
  const block = async (event: string): Promise<D1RunResult> =>
    db
      .prepare(
        "CREATE TRIGGER fail_audit BEFORE INSERT ON sponsor_access_audit WHEN NEW.event_type='" +
          event +
          "' BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END;"
      )
      .run()
  const unblock = async (): Promise<D1RunResult> => db.prepare('DROP TRIGGER fail_audit').run()
  const issue = (): Promise<Response> =>
    call('/v1/sponsor/invites', { studyId: alpha, role: 'viewer' }, owner)
  await block('INVITE_ISSUED')
  assert.equal((await issue()).status, 503)
  assert.equal(
    await db
      .prepare("SELECT COUNT(*) AS n FROM sponsor_members WHERE org_role='member'")
      .first('n'),
    0
  )
  await unblock()
  const invited = (await (await issue()).json()) as { memberId: string; inviteUrl: string }
  await block('INVITE_REDEEMED')
  assert.equal((await redeem(invited.inviteUrl)).status, 503)
  await unblock()
  const reader = await login(invited.inviteUrl)
  assert.equal((await redeem(invited.inviteUrl)).status, 403)
  assert.equal((await call('/v1/sponsor/audit', undefined, reader)).status, 404)
  const set = (studyId: string, role: string): Promise<Response> =>
    call('/v1/sponsor/access', { memberId: invited.memberId, studyId, role }, owner)
  await block('STUDY_ACCESS_CHANGED')
  assert.equal((await set(alpha, 'editor')).status, 503)
  assert.equal(
    await db.prepare('SELECT role FROM sponsor_grants WHERE study_id=?').bind(alpha).first('role'),
    'viewer'
  )
  await unblock()
  assert.equal((await set(alpha, 'editor')).status, 200)
  assert.equal((await set(alpha, 'editor')).status, 200)
  assert.equal((await set(beta, 'viewer')).status, 200)
  assert.equal((await call('/v1/sponsor/logout', {}, reader)).status, 200)
  const replace = async (): Promise<string> =>
    (
      (await (
        await call('/v1/sponsor/members/reissue', { memberId: invited.memberId }, owner)
      ).json()) as { inviteUrl: string }
    ).inviteUrl
  const superseded = await replace(),
    fresh = await replace()
  assert.equal((await redeem(superseded)).status, 403)
  const recovered = await login(fresh)
  const studies = (await (await call('/v1/sponsor/studies', undefined, recovered)).json()) as {
    studies: { role: string }[]
  }
  assert.deepEqual(studies.studies.map((s) => s.role).sort(), ['editor', 'viewer'])
  const revoke = (): Promise<Response> =>
    call('/v1/sponsor/members/revoke', { memberId: invited.memberId }, owner)
  await block('MEMBER_REVOKED')
  assert.equal((await revoke()).status, 503)
  assert.equal((await call('/v1/sponsor/session', undefined, recovered)).status, 200)
  assert.equal(
    (await history(owner)).events.filter((e) => e.eventType === 'STUDY_ACCESS_CHANGED').length,
    2
  )
  await unblock()
  assert.equal((await revoke()).status, 200)
  assert.equal((await call('/v1/sponsor/session', undefined, recovered)).status, 401)
  const ordered = (await history(owner)).events.reverse()
  assert.deepEqual(
    ordered.map((e) => e.sequence),
    ordered.map((_, i) => i + 1)
  )
  assert.ok(ordered.every((e) => Number.isSafeInteger(e.occurredAt)))
  assert.equal(ordered[0].actorId, 'service:control-plane-admin')
  assert.equal(ordered[1].actorId, org.memberId)
  const events = ordered.filter((e) => e.memberId === invited.memberId)
  assert.deepEqual(
    events.filter((e) => e.eventType === 'INVITE_REDEEMED').map((e) => e.actorId),
    [invited.memberId, invited.memberId]
  )
  assert.ok(
    events.filter((e) => e.eventType !== 'INVITE_REDEEMED').every((e) => e.actorId === org.memberId)
  )
  assert.deepEqual(
    events
      .filter((e) => e.eventType === 'STUDY_ACCESS_CHANGED')
      .map((e) => [e.studyId, e.previousRole, e.newRole])
      .sort(),
    [
      [alpha, 'viewer', 'editor'],
      [beta, null, 'viewer'],
      [alpha, 'editor', null],
      [beta, 'viewer', null]
    ].sort()
  )
  assert.equal(events.at(-1)?.eventType, 'MEMBER_REVOKED')
  assert.ok(
    !(await history(outsider)).events.some(
      (e) => e.memberId === invited.memberId || e.memberId === org.memberId
    )
  )
  for (const link of [invited.inviteUrl, superseded, fresh]) {
    const secret = new URLSearchParams(new URL(link).hash.slice(1)).get('invite')!
    assert.ok(!JSON.stringify(events).includes(secret))
  }
  assert.ok(!JSON.stringify(events).includes(recovered.cookie))
  assert.ok(!JSON.stringify(events).includes(recovered['x-clinarc-sponsor-csrf']))
  for (let i = 0; i < 51; i++) assert.equal((await issue()).status, 201)
  const recent = await history(owner)
  assert.equal(recent.events.length, 50)
  assert.equal(recent.nextBefore, recent.events[49].sequence)
  const older = await history(owner, '?before=' + recent.nextBefore)
  assert.equal(older.nextBefore, null)
  assert.equal(
    new Set([...recent.events, ...older.events].map((e) => e.sequence)).size,
    ordered.length + 51
  )
  const firstPage = await history(owner, '?before=' + ordered[3].sequence)
  assert.deepEqual(
    firstPage.events.map((e) => e.sequence),
    [3, 2, 1]
  )
  assert.equal((await call('/v1/sponsor/audit?before=-1', undefined, owner)).status, 400)
  await assert.rejects(
    db.prepare('UPDATE sponsor_access_audit SET actor_id=?').bind('rewrite').run(),
    /append-only/
  )
  await assert.rejects(db.prepare('DELETE FROM sponsor_access_audit').run(), /append-only/)
})
