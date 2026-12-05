import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlPlaneWorker } from '../src/worker.ts'
import { LocalSqliteD1Adapter } from '../src/local-sqlite-d1-adapter.ts'

const origin = 'https://admin.clinarc.test'
function setup() {
  const db = new LocalSqliteD1Adapter()
  db.applyMigrations()
  const worker = createControlPlaneWorker()
  const env = {
    ADMIN_PUBLIC_ORIGIN: origin,
    CONTROL_PLANE_ADMIN_TOKEN: 'local-test-admin-token',
    CONTROL_PLANE_DB: db
  }
  const admin = { authorization: 'Bearer local-test-admin-token' }
  const call = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
    worker.fetch(
      new Request(origin + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { origin, 'content-type': 'application/json', ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      }),
      env
    )
  const create = async () => {
    const res = await call('/v1/admin/sponsor/organizations', {}, admin)
    assert.equal(res.status, 201)
    return res.json() as Promise<{ orgId: string; memberId: string; inviteUrl: string }>
  }
  const redeem = async (inviteUrl: string) =>
    call('/v1/sponsor/redeem', {
      invite: new URLSearchParams(new URL(inviteUrl).hash.slice(1)).get('invite')
    })
  const login = async (link: string) => {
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
  const add = async (id: string, h: Record<string, string>) => {
    const r = await call('/v1/sponsor/studies', { registryId: id, phase: 'PHASE2' }, h)
    assert.equal(r.status, 201)
    return ((await r.json()) as { studyId: string }).studyId
  }
  const first = await add('NCT12345678', a),
    other = await add('NCT12345678', b),
    second = await add('NCT87654321', a)
  const studies = async (h: Record<string, string>) =>
    (
      (await (await call('/v1/sponsor/studies', undefined, h)).json()) as {
        studies: { studyId: string; phase: string }[]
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
  const edit = (studyId: string, rev: number, h: Record<string, string>) =>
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
