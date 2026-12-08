import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { generateSeatActivationCodeToken } from './control-plane-core.ts'
import { sponsorAccessAudit } from './sponsor-access-audit.ts'
import type { D1DatabaseLike, D1PreparedStatementLike } from './d1-r2-storage.ts'

export interface PilotReleaseManifest {
  version: string
  artifacts: {
    platform: 'macos-arm64' | 'macos-x64' | 'windows-x64'
    url: string
    sha256: string
    signing: 'developer-id-notarized' | 'authenticode' | 'internal-unsigned'
  }[]
}
export interface PilotRelease {
  state: 'unconfigured' | 'invalid' | 'configured'
  manifest: PilotReleaseManifest | null
}
interface PilotContext {
  db: D1DatabaseLike
  now: number
  origin: string
  auditActor: string
  release: PilotRelease
}
interface PilotRow {
  orgId: string
  subscriptionId: string
  organizationLabel: string
  contactEmail: string
  billingSource: 'manual_pilot'
  maxSeats: number
  startsAt: number
  endsAt: number
  status: string
  seatsUsed: number
}
const exact = (value: Record<string, unknown>, ...keys: string[]): boolean =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
const record = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
const uuid = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v)
const reply = (data: unknown, status = 200): Response =>
  Response.json(data, { status, headers: { 'cache-control': 'no-store' } })
const invalid = (): Response => reply({ error: 'INVALID_PILOT_INPUT' }, 400)
const accountQuery = `SELECT p.org_id AS orgId,p.subscription_id AS subscriptionId,
  p.organization_label AS organizationLabel,p.contact_email AS contactEmail,
  p.billing_source AS billingSource,p.max_seats AS maxSeats,p.starts_at AS startsAt,p.ends_at AS endsAt,
  s.status,(SELECT COUNT(*) FROM activated_device_seats d WHERE d.subscription_id=p.subscription_id) AS seatsUsed
  FROM pilot_accounts p JOIN subscriptions s ON s.subscription_id=p.subscription_id`

/** Manifest declarations come from the operator's reviewed release receipt, not from browser input. */
export function pilotReleaseManifest(raw?: string): PilotRelease {
  if (!raw?.trim()) return { state: 'unconfigured', manifest: null }
  const bad: PilotRelease = { state: 'invalid', manifest: null }
  if (raw.length > 16384) return bad
  try {
    const value: unknown = JSON.parse(raw)
    if (
      !record(value) ||
      !exact(value, 'version', 'artifacts') ||
      typeof value.version !== 'string' ||
      !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(value.version) ||
      !Array.isArray(value.artifacts) ||
      value.artifacts.length < 1 ||
      value.artifacts.length > 3
    )
      return bad
    const platforms = new Set<string>()
    for (const artifact of value.artifacts) {
      if (
        !record(artifact) ||
        !exact(artifact, 'platform', 'url', 'sha256', 'signing') ||
        typeof artifact.platform !== 'string' ||
        !['macos-arm64', 'macos-x64', 'windows-x64'].includes(artifact.platform) ||
        platforms.has(artifact.platform) ||
        typeof artifact.url !== 'string' ||
        artifact.url.length > 2048 ||
        /[\u0000-\u0020\u007f\\]/.test(artifact.url) ||
        typeof artifact.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(artifact.sha256) ||
        typeof artifact.signing !== 'string' ||
        !['developer-id-notarized', 'authenticode', 'internal-unsigned'].includes(artifact.signing)
      )
        return bad
      if (
        (artifact.platform.startsWith('macos') && artifact.signing === 'authenticode') ||
        (artifact.platform === 'windows-x64' && artifact.signing === 'developer-id-notarized')
      )
        return bad
      const url = new URL(artifact.url)
      if (
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.port ||
        url.search ||
        url.hash
      )
        return bad
      if (!(
        ['clinarc.io', 'app.clinarc.io'].includes(url.hostname) ||
        (url.hostname === 'github.com' &&
          url.pathname.startsWith('/Panda-Intelligence/clin-arc/releases/download/'))
      ))
        return bad
      platforms.add(artifact.platform)
    }
    return { state: 'configured', manifest: value as unknown as PilotReleaseManifest }
  } catch {
    return bad
  }
}

export async function isPilotSubscription(
  db: D1DatabaseLike | undefined,
  subscriptionId: string
): Promise<boolean> {
  if (!db || !subscriptionId.startsWith('pilot_')) return false
  return Boolean(
    await db
      .prepare('SELECT org_id FROM pilot_accounts WHERE subscription_id=?')
      .bind(subscriptionId)
      .first()
  )
}

/** Called only after the normal administrator authentication and CSRF checks. */
export async function adminPilotAccounts(
  request: Request,
  body: Record<string, unknown>,
  ctx: PilotContext
): Promise<Response | null> {
  const path = new URL(request.url).pathname
  if (path !== '/v1/admin/sponsor/pilots') return null
  const { db, now, origin, release } = ctx
  const q = (sql: string, ...v: unknown[]): D1PreparedStatementLike => db.prepare(sql).bind(...v)
  if (request.method === 'GET') {
    const pilots = (await q(accountQuery + ' ORDER BY p.ends_at,p.org_id').all<PilotRow>()).results
    return reply({ pilots, release, now })
  }
  if (request.method !== 'POST') return reply({ error: 'METHOD_NOT_ALLOWED' }, 405)
  if (
    !exact(body, 'requestId', 'organizationLabel', 'contactEmail', 'maxSeats') ||
    !uuid(body.requestId) ||
    typeof body.organizationLabel !== 'string' ||
    body.organizationLabel.length < 1 ||
    body.organizationLabel.length > 160 ||
    body.organizationLabel !== body.organizationLabel.trim() ||
    /[\u0000-\u001f\u007f]/.test(body.organizationLabel) ||
    typeof body.contactEmail !== 'string' ||
    body.contactEmail.length > 254 ||
    !/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?\.[a-zA-Z]{2,63}$/.test(
      body.contactEmail
    ) ||
    typeof body.maxSeats !== 'number' ||
    !Number.isSafeInteger(body.maxSeats) ||
    body.maxSeats < 1 ||
    body.maxSeats > 25
  )
    return invalid()
  const existing = async (): Promise<string | null> =>
    q('SELECT org_id FROM pilot_accounts WHERE request_id=?', body.requestId).first<string>(
      'org_id'
    )
  const duplicate = (orgId: string): Response =>
    reply({ error: 'PILOT_ALREADY_CREATED', orgId }, 409)
  const previous = await existing()
  if (previous) return duplicate(previous)
  const orgId = randomUUID(),
    memberId = randomUUID(),
    subscriptionId = 'pilot_' + randomUUID()
  const expiresAt = now + 30 * 86400
  const invite = randomBytes(32).toString('base64url')
  const inviteHash = createHash('sha256').update(invite).digest('hex')
  const code = generateSeatActivationCodeToken()
  try {
    await db.batch([
      q('INSERT INTO sponsor_organizations(org_id,created_at) VALUES(?,?)', orgId, now),
      q(
        "INSERT INTO sponsor_members(member_id,org_id,org_role) VALUES(?,?,'owner')",
        memberId,
        orgId
      ),
      q(
        'INSERT INTO sponsor_invites(token_hash,member_id,expires_at) VALUES(?,?,?)',
        inviteHash,
        memberId,
        now + 1800
      ),
      q(
        "INSERT INTO subscriptions(subscription_id,customer_id,status,current_period_end_sec,updated_at_iso) VALUES(?,?,'trialing',?,?)",
        subscriptionId,
        'pilot_customer_' + orgId,
        expiresAt,
        new Date(now * 1000).toISOString()
      ),
      q(
        "INSERT INTO pilot_accounts VALUES(?,?,?,?,?,'manual_pilot',?,?,?)",
        orgId,
        body.requestId,
        subscriptionId,
        body.organizationLabel,
        body.contactEmail.toLowerCase(),
        body.maxSeats,
        now,
        expiresAt
      ),
      q(
        'INSERT INTO seat_activation_codes(code_hash_sha256,code_prefix,subscription_id,max_seats,redeemed_seats,expires_at_sec,revoked,created_at_sec) VALUES(?,?,?,?,0,?,0,?)',
        code.codeHashSha256,
        code.codePrefix,
        subscriptionId,
        body.maxSeats,
        expiresAt,
        now
      ),
      sponsorAccessAudit(db, now).invitation('INVITE_ISSUED', ctx.auditActor, inviteHash),
      q(
        'INSERT INTO admin_audit_events(action_type,target_id,summary,recorded_at_sec) VALUES(?,?,?,?)',
        'PILOT_CREATED',
        orgId,
        ctx.auditActor + '; 30-day manual evaluation; ' + body.maxSeats + ' seats',
        now
      )
    ])
  } catch (error) {
    const concurrent = await existing()
    if (concurrent) return duplicate(concurrent)
    throw error
  }
  return reply(
    {
      orgId,
      memberId,
      subscriptionId,
      organizationLabel: body.organizationLabel,
      activationCode: code.activationCode,
      codePrefix: code.codePrefix,
      maxSeats: body.maxSeats,
      startsAt: now,
      endsAt: expiresAt,
      offlineGraceUntil: expiresAt,
      inviteUrl: origin + '/sponsor/#invite=' + invite,
      inviteExpiresAt: now + 1800,
      release,
      deliveryStatus: 'PREPARED_NOT_SENT'
    },
    201
  )
}

/** Called only after sponsor cookie, current membership, Origin and CSRF validation. */
export async function sponsorPilotAccount(
  request: Request,
  body: Record<string, unknown>,
  ctx: PilotContext,
  actor: { orgId: string; memberId: string; orgRole: string },
  sessionHash: string
): Promise<Response | null> {
  const path = new URL(request.url).pathname
  if (!['/v1/sponsor/account', '/v1/sponsor/seats/release'].includes(path)) return null
  const hidden = (): Response => reply({ error: 'ACCOUNT_OR_SEAT_NOT_FOUND' }, 404)
  if (actor.orgRole !== 'owner') return hidden()
  const { db, now, release } = ctx
  const q = (sql: string, ...v: unknown[]): D1PreparedStatementLike => db.prepare(sql).bind(...v)
  if (request.method === 'GET' && path === '/v1/sponsor/account') {
    const account = await q(accountQuery + ' WHERE p.org_id=?', actor.orgId).first<PilotRow>()
    const seats = (
      await q(
        `SELECT d.seat_id AS seatId,substr(d.device_fingerprint_sha256,1,8) AS devicePrefix,
      d.app_version AS appVersion,d.activated_at_sec AS activatedAt,d.last_lease_refresh_sec AS lastRefreshAt
      FROM activated_device_seats d JOIN pilot_accounts p ON p.subscription_id=d.subscription_id
      WHERE p.org_id=? ORDER BY d.activated_at_sec,d.seat_id`,
        actor.orgId
      ).all()
    ).results
    return reply({ account, seats, release, now })
  }
  if (request.method !== 'POST' || path !== '/v1/sponsor/seats/release')
    return reply({ error: 'METHOD_NOT_ALLOWED' }, 405)
  if (
    !exact(body, 'seatId') ||
    typeof body.seatId !== 'string' ||
    !/^seat_[a-zA-Z0-9_-]{1,96}$/.test(body.seatId)
  )
    return invalid()
  const [deleted] = await db.batch([
    q(
      `DELETE FROM activated_device_seats WHERE seat_id=? AND subscription_id IN (
      SELECT p.subscription_id FROM pilot_accounts p JOIN sponsor_members m ON m.org_id=p.org_id
      JOIN sponsor_sessions s ON s.member_id=m.member_id
      WHERE p.org_id=? AND m.member_id=? AND m.org_role='owner' AND s.token_hash=? AND s.expires_at>?
    ) RETURNING subscription_id,code_hash_sha256`,
      body.seatId,
      actor.orgId,
      actor.memberId,
      sessionHash,
      now
    ),
    q(
      `INSERT INTO admin_audit_events(action_type,target_id,summary,recorded_at_sec)
       SELECT 'SPONSOR_SEAT_RELEASED',?,?,? WHERE changes()>0`,
      body.seatId,
      actor.memberId + '; org ' + actor.orgId,
      now
    )
  ])
  const row = deleted.results[0]
  if (!row) return hidden()
  return reply({
    released: true,
    capacityRestored: row.code_hash_sha256 !== null,
    offlineLeaseNotice: 'Previously signed leases retain their existing expiry.'
  })
}
