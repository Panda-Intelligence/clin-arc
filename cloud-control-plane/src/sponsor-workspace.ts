import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { sponsorAccessAudit } from './sponsor-access-audit.ts'
import { adminPilotAccounts, sponsorPilotAccount, type PilotRelease } from './pilot-accounts.ts'
import type { D1DatabaseLike, D1PreparedStatementLike, D1RunResult } from './d1-r2-storage.ts'

const COOKIE = '__Host-clinarc_sponsor'
const INVITE_SECONDS = 30 * 60
const SESSION_SECONDS = 8 * 60 * 60
const phases = new Set(['NA', 'EARLY_PHASE1', 'PHASE1', 'PHASE2', 'PHASE3', 'PHASE4'])
// D1 includes foreign-key cascades and version-history triggers in its mutation count.
const changed = (result?: D1RunResult): boolean => (result?.meta?.changes ?? 0) > 0
const token = (): string => randomBytes(32).toString('base64url')
const digest = (value: string): string => createHash('sha256').update(value).digest('hex')
const tokenString = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(value)
const uuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)
const reply = (data: unknown, status = 200, cookie?: string): Response =>
  Response.json(data, {
    status,
    headers: { 'cache-control': 'no-store', ...(cookie ? { 'set-cookie': cookie } : {}) }
  })
const reject = (error: string, status: number): Response => reply({ error }, status)
const cookieFor = (value: string, age: number): string =>
  COOKIE + '=' + value + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=' + age
type Body = Record<string, unknown>
const exact = (body: Body, ...keys: string[]): boolean =>
  Object.keys(body).length === keys.length && keys.every((key) => Object.hasOwn(body, key))

interface Actor {
  orgId: string
  memberId: string
  orgRole: 'owner' | 'member'
  csrf: string
  expiresAt: number
}
interface Context {
  db: D1DatabaseLike
  now: number
  origin: string
  auditActor: string
  release: PilotRelease
  readBody: (
    r: Request,
    size: number
  ) => Promise<{ ok: true; body: Body } | { ok: false; response: Response }>
}

export async function sponsorWorkspace(request: Request, ctx: Context): Promise<Response> {
  const url = new URL(request.url)
  const { db, now, origin } = ctx
  const audit = sponsorAccessAudit(db, now)
  const query = (sql: string, ...values: unknown[]): D1PreparedStatementLike =>
    db.prepare(sql).bind(...values)
  const action = url.pathname
  const post = request.method === 'POST'
  const admin = action.startsWith('/v1/admin/sponsor/')
  if (url.origin !== origin) return reject('SPONSOR_ORIGIN_MISMATCH', 403)
  // Browser sessions use a separate host-only cookie and an exact origin plus session-bound CSRF token.
  // Operator authorization (including cookie CSRF) is checked by the normal Admin router.
  if (post && (!admin || request.headers.has('origin')) && request.headers.get('origin') !== origin)
    return reject('SPONSOR_ORIGIN_MISMATCH', 403)
  const code = token()
  const inviteValue = (memberId: string): D1PreparedStatementLike =>
    query(
      'INSERT OR REPLACE INTO sponsor_invites(token_hash,member_id,expires_at) SELECT ?,member_id,? FROM sponsor_members WHERE member_id=?',
      digest(code),
      now + INVITE_SECONDS,
      memberId
    )
  const invitation = (extra: Body = {}): Response =>
    reply(
      { ...extra, inviteUrl: origin + '/sponsor/#invite=' + code, expiresAt: now + INVITE_SECONDS },
      201
    )
  const malformed = (): Response => reject('INVALID_SPONSOR_INPUT', 400)
  const hidden = (): Response => reject('STUDY_OR_MEMBER_NOT_FOUND', 404)
  let body: Body = {}
  if (post) {
    const parsed = await ctx.readBody(request, 2048)
    if (!parsed.ok) return parsed.response
    body = parsed.body
  } else if (request.method !== 'GET') return reject('METHOD_NOT_ALLOWED', 405)

  if (admin) {
    const pilot = await adminPilotAccounts(request, body, ctx)
    if (pilot) return pilot
    const orgPath = '/v1/admin/sponsor/organizations'
    if (!post && action === orgPath)
      return reply({
        organizations: (
          await query(
            'SELECT org_id AS orgId,created_at AS createdAt FROM sponsor_organizations ORDER BY created_at,org_id'
          ).all()
        ).results
      })
    const orgId = randomUUID()
    const memberId = randomUUID()
    const record = (id: string, event: string): D1PreparedStatementLike =>
      query(
        'INSERT INTO admin_audit_events(action_type,target_id,summary,recorded_at_sec) VALUES(?,?,?,?)',
        event,
        id,
        ctx.auditActor,
        now
      )
    if (post && action === orgPath && exact(body)) {
      await db.batch([
        query('INSERT INTO sponsor_organizations VALUES(?,?)', orgId, now),
        query("INSERT INTO sponsor_members VALUES(?,?,'owner')", memberId, orgId),
        inviteValue(memberId),
        audit.invitation('INVITE_ISSUED', ctx.auditActor, digest(code)),
        record(orgId, 'SPONSOR_ORGANIZATION_CREATED')
      ])
      return invitation({ orgId, memberId })
    }
    if (
      post &&
      action === '/v1/admin/sponsor/owner-invites' &&
      exact(body, 'orgId') &&
      uuid(body.orgId)
    ) {
      const owner = await query(
        "SELECT member_id FROM sponsor_members WHERE org_id=? AND org_role='owner'",
        body.orgId
      ).first<string>('member_id')
      if (!owner) return hidden()
      await db.batch([
        query('DELETE FROM sponsor_sessions WHERE member_id=?', owner),
        inviteValue(owner),
        audit.invitation('INVITE_REISSUED', ctx.auditActor, digest(code)),
        record(body.orgId, 'SPONSOR_OWNER_ACCESS_REISSUED')
      ])
      return invitation({ orgId: body.orgId })
    }
    return malformed()
  }

  if (post && action === '/v1/sponsor/redeem') {
    if (!exact(body, 'invite') || !tokenString(body.invite)) return malformed()
    const fresh = token(),
      csrf = token(),
      invitationHash = digest(body.invite)
    const [, inserted] = await db.batch([
      query('DELETE FROM sponsor_sessions WHERE expires_at<=?', now),
      query(
        'INSERT INTO sponsor_sessions(token_hash,member_id,csrf,expires_at) SELECT ?,i.member_id,?,? FROM sponsor_invites i JOIN sponsor_members m ON m.member_id=i.member_id WHERE i.token_hash=? AND i.expires_at>?',
        digest(fresh),
        csrf,
        now + SESSION_SECONDS,
        invitationHash,
        now
      ),
      audit.redemption(digest(fresh)),
      query('DELETE FROM sponsor_invites WHERE token_hash=? OR expires_at<=?', invitationHash, now)
    ])
    if (!changed(inserted)) return reject('INVITE_EXPIRED_OR_USED', 403)
    return reply({ authenticated: true }, 200, cookieFor(fresh, SESSION_SECONDS))
  }

  const raw = request.headers
    .get('cookie')
    ?.split(';')
    .map((s) => s.trim())
    .find((v) => v.startsWith(COOKIE + '='))
    ?.slice(COOKIE.length + 1)
  if (!tokenString(raw)) return reject('UNAUTHENTICATED_SPONSOR', 401)
  const sessionHash = digest(raw)
  const actor = await query(
    'SELECT m.org_id AS orgId,m.member_id AS memberId,m.org_role AS orgRole,s.csrf,s.expires_at AS expiresAt FROM sponsor_sessions s JOIN sponsor_members m ON m.member_id=s.member_id WHERE s.token_hash=? AND s.expires_at>?',
    sessionHash,
    now
  ).first<Actor>()
  if (!actor) return reject('UNAUTHENTICATED_SPONSOR', 401)
  if (
    (post || request.headers.has('x-clinarc-sponsor-csrf')) &&
    request.headers.get('x-clinarc-sponsor-csrf') !== actor.csrf
  )
    return reject('SPONSOR_SESSION_CHANGED', 403)
  const pilot = await sponsorPilotAccount(request, body, ctx, actor, sessionHash)
  if (pilot) return pilot
  if (!post && action === '/v1/sponsor/session') return reply(actor)
  if (post && action === '/v1/sponsor/logout' && exact(body)) {
    await query('DELETE FROM sponsor_sessions WHERE token_hash=?', sessionHash).run()
    return reply({ signedOut: true }, 200, cookieFor('', 0))
  }
  if (!post && action === '/v1/sponsor/studies') {
    const rows = await query(
      'SELECT study_id AS studyId,registry_id AS registryId,phase,revision,access_role AS role FROM sponsor_study_access WHERE org_id=? AND member_id=? ORDER BY registry_id',
      actor.orgId,
      actor.memberId
    ).all()
    return reply({ studies: rows.results })
  }
  const versionPath = action.match(/^\/v1\/sponsor\/studies\/([a-f0-9-]+)\/versions$/)
  if (!post && versionPath && uuid(versionPath[1])) {
    const rows = await query(
      'SELECT v.revision,v.registry_id AS registryId,v.phase,v.changed_by AS changedBy,v.changed_at AS changedAt FROM sponsor_study_versions v JOIN sponsor_study_access a ON a.org_id=v.org_id AND a.study_id=v.study_id WHERE a.org_id=? AND a.member_id=? AND v.study_id=? ORDER BY v.revision DESC',
      actor.orgId,
      actor.memberId,
      versionPath[1]
    ).all()
    return rows.results.length > 0 ? reply({ versions: rows.results }) : hidden()
  }
  if (post && action === '/v1/sponsor/studies/update') {
    if (
      !exact(body, 'studyId', 'revision', 'phase') ||
      !uuid(body.studyId) ||
      typeof body.revision !== 'number' ||
      !Number.isSafeInteger(body.revision) ||
      body.revision < 1 ||
      typeof body.phase !== 'string' ||
      !phases.has(body.phase)
    )
      return malformed()
    const access =
      "SELECT a.study_id FROM sponsor_study_access a JOIN sponsor_sessions s ON s.member_id=a.member_id WHERE s.token_hash=? AND s.expires_at>? AND a.access_role IN ('owner','editor')"
    const updated = await query(
      'UPDATE sponsor_studies SET phase=?,changed_by=?,changed_at=?,revision=revision+1 WHERE study_id=? AND org_id=? AND revision=? AND study_id IN (' +
        access +
        ')',
      body.phase,
      actor.memberId,
      now,
      body.studyId,
      actor.orgId,
      body.revision,
      sessionHash,
      now
    ).run()
    if (changed(updated)) return reply({ updated: true })
    const visible = await query(
      'SELECT role.access_role AS role FROM sponsor_study_access role WHERE org_id=? AND member_id=? AND study_id=?',
      actor.orgId,
      actor.memberId,
      body.studyId
    ).first<string>('role')
    return visible === 'owner' || visible === 'editor' ? reject('REVISION_CHANGED', 409) : hidden()
  }
  if (actor.orgRole !== 'owner') return hidden()
  if (!post && action === '/v1/sponsor/audit') {
    const cursor = url.searchParams.get('before')
    const before = cursor === null ? Number.MAX_SAFE_INTEGER : Number(cursor)
    if (cursor !== null && (!/^[1-9]\d*$/.test(cursor) || !Number.isSafeInteger(before)))
      return malformed()
    const result = await query(
      'SELECT sequence,event_type AS eventType,actor_id AS actorId,member_id AS memberId,study_id AS studyId,previous_role AS previousRole,new_role AS newRole,occurred_at AS occurredAt FROM sponsor_access_audit WHERE org_id=? AND sequence<? ORDER BY sequence DESC LIMIT 51',
      actor.orgId,
      before
    ).all<{ sequence: number }>()
    const events = result.results.slice(0, 50)
    return reply({ events, nextBefore: result.results.length > 50 ? events[49].sequence : null })
  }
  if (!post && action === '/v1/sponsor/members') {
    const rows = await query(
      "SELECT m.member_id AS memberId,g.study_id AS studyId,g.role FROM sponsor_members m LEFT JOIN sponsor_grants g ON g.member_id=m.member_id WHERE m.org_id=? AND m.org_role='member' ORDER BY m.member_id,g.study_id",
      actor.orgId
    ).all()
    return reply({ members: rows.results })
  }
  if (post && action === '/v1/sponsor/studies') {
    if (
      !exact(body, 'registryId', 'phase') ||
      typeof body.registryId !== 'string' ||
      !/^NCT\d{8}$/.test(body.registryId) ||
      typeof body.phase !== 'string' ||
      !phases.has(body.phase)
    )
      return malformed()
    const studyId = randomUUID()
    const added = await query(
      'INSERT INTO sponsor_studies(study_id,org_id,registry_id,phase,changed_by,changed_at) VALUES(?,?,?,?,?,?) ON CONFLICT(org_id,registry_id) DO NOTHING',
      studyId,
      actor.orgId,
      body.registryId,
      body.phase,
      actor.memberId,
      now
    ).run()
    return changed(added) ? reply({ studyId }, 201) : reject('STUDY_EXISTS', 409)
  }
  if (
    post &&
    action === '/v1/sponsor/invites' &&
    exact(body, 'studyId', 'role') &&
    uuid(body.studyId) &&
    (body.role === 'viewer' || body.role === 'editor')
  ) {
    const memberId = randomUUID()
    const [added] = await db.batch([
      query(
        "INSERT INTO sponsor_members(member_id,org_id,org_role) SELECT ?,org_id,'member' FROM sponsor_studies WHERE org_id=? AND study_id=?",
        memberId,
        actor.orgId,
        body.studyId
      ),
      query(
        'INSERT INTO sponsor_grants SELECT org_id,member_id,?,? FROM sponsor_members WHERE org_id=? AND member_id=?',
        body.studyId,
        body.role,
        actor.orgId,
        memberId
      ),
      inviteValue(memberId),
      audit.invitation('INVITE_ISSUED', actor.memberId, digest(code), body.studyId)
    ])
    return changed(added) ? invitation({ memberId }) : hidden()
  }
  if (
    post &&
    action === '/v1/sponsor/members/reissue' &&
    exact(body, 'memberId') &&
    uuid(body.memberId)
  ) {
    const [result] = await db.batch([
      query(
        "INSERT OR REPLACE INTO sponsor_invites SELECT ?,member_id,? FROM sponsor_members WHERE org_id=? AND member_id=? AND org_role='member'",
        digest(code),
        now + INVITE_SECONDS,
        actor.orgId,
        body.memberId
      ),
      audit.invitation('INVITE_REISSUED', actor.memberId, digest(code))
    ])
    return changed(result) ? invitation({ memberId: body.memberId }) : hidden()
  }
  if (
    post &&
    action === '/v1/sponsor/access' &&
    exact(body, 'memberId', 'studyId', 'role') &&
    uuid(body.memberId) &&
    uuid(body.studyId) &&
    typeof body.role === 'string' &&
    ['viewer', 'editor', 'none'].includes(body.role)
  ) {
    const member = body.memberId,
      study = body.studyId
    const mutation =
      body.role === 'none'
        ? query(
            'DELETE FROM sponsor_grants WHERE org_id=? AND member_id=? AND study_id=?',
            actor.orgId,
            member,
            study
          )
        : query(
            "INSERT INTO sponsor_grants(org_id,member_id,study_id,role) SELECT m.org_id,m.member_id,s.study_id,? FROM sponsor_members m JOIN sponsor_studies s ON s.org_id=m.org_id WHERE m.org_id=? AND m.org_role='member' AND m.member_id=? AND s.study_id=? ON CONFLICT(member_id,study_id) DO UPDATE SET role=excluded.role",
            body.role,
            actor.orgId,
            member,
            study
          )
    const [, result] = await db.batch([
      audit.changeGrant(
        actor.orgId,
        actor.memberId,
        member,
        study,
        body.role === 'none' ? null : body.role
      ),
      mutation
    ])
    return changed(result) ? reply({ updated: true }) : hidden()
  }
  if (
    post &&
    action === '/v1/sponsor/members/revoke' &&
    exact(body, 'memberId') &&
    uuid(body.memberId)
  ) {
    const [, , result] = await db.batch([
      audit.revokeGrants(actor.orgId, actor.memberId, body.memberId),
      audit.revokeMember(actor.orgId, actor.memberId, body.memberId),
      query(
        "DELETE FROM sponsor_members WHERE org_id=? AND member_id=? AND org_role='member'",
        actor.orgId,
        body.memberId
      )
    ])
    return changed(result) ? reply({ revoked: true }) : hidden()
  }
  return malformed()
}
