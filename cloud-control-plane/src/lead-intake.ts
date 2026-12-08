import { createHash, createHmac, randomUUID } from 'node:crypto'
import type { D1DatabaseLike } from './d1-r2-storage.ts'

export interface LeadIntakeEnv {
  readonly CONTROL_PLANE_DB?: D1DatabaseLike
  readonly LEAD_ALLOWED_ORIGINS?: string
  readonly LEAD_TURNSTILE_SECRET_KEY?: string
}

interface LeadBody {
  email: string
  organization: string
  name: string | null
  topic: 'pilot' | 'team' | 'enterprise' | 'security'
  seats: '1-5' | '6-25' | '25+' | null
  requestId: string
  turnstileToken: string
}

type BodyReader = (
  request: Request,
  limit?: number
) => Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; response: Response }>

const RETENTION_SECONDS = 90 * 86400
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const REFERENCE = /^lead_[0-9a-f-]{36}$/
const STATUSES = ['new', 'contacted', 'closed'] as const
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function json(body: unknown, status = 200, origin?: string): Response {
  return Response.json(body, {
    status,
    headers: {
      'cache-control': 'no-store',
      vary: 'Origin',
      ...(origin ? { 'access-control-allow-origin': origin } : {})
    }
  })
}

function contactText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.trim().length <= max &&
    !/[\u0000-\u001f\u007f]/.test(value)
  )
}

function parseBody(body: Record<string, unknown>): LeadBody | null {
  const allowed = ['email', 'organization', 'name', 'topic', 'seats', 'consent', 'turnstileToken', 'website', 'requestId']
  if (
    Object.keys(body).some((key) => !allowed.includes(key)) ||
    !contactText(body.email, 254) ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email.trim()) ||
    !contactText(body.organization, 120) ||
    (body.name !== undefined && !contactText(body.name, 80)) ||
    typeof body.topic !== 'string' || !['pilot', 'team', 'enterprise', 'security'].includes(body.topic) ||
    (body.seats !== undefined && (typeof body.seats !== 'string' || !['1-5', '6-25', '25+'].includes(body.seats))) ||
    body.consent !== true ||
    (body.website !== undefined && body.website !== '') ||
    typeof body.requestId !== 'string' || !UUID.test(body.requestId) ||
    !contactText(body.turnstileToken, 2048)
  ) return null
  return {
    email: body.email.trim().toLowerCase(),
    organization: body.organization.trim(),
    name: typeof body.name === 'string' ? body.name.trim() : null,
    topic: body.topic as LeadBody['topic'],
    seats: (body.seats as LeadBody['seats'] | undefined) ?? null,
    requestId: body.requestId.toLowerCase(),
    turnstileToken: body.turnstileToken.trim()
  }
}

function allowedOrigins(value?: string): readonly string[] {
  if (!value?.trim()) return []
  const entries = value.split(',').map((entry) => entry.trim())
  if (entries.length > 10) return []
  try {
    return entries.every((entry) => {
      const url = new URL(entry)
      return url.protocol === 'https:' && url.origin === entry && !url.username && !url.password
    }) ? entries : []
  } catch {
    return []
  }
}

export async function purgeExpiredLeads(db: D1DatabaseLike, now: number): Promise<void> {
  await db.prepare('DELETE FROM inbound_leads WHERE expires_at_sec <= ?1').bind(now).run()
}

/** A response receipt is returned only after the database transaction has committed. */
export async function publicLeadIntake(
  request: Request,
  env: LeadIntakeEnv,
  now: number,
  readBody: BodyReader,
  verifyFetch: typeof fetch = fetch
): Promise<Response> {
  const origin = request.headers.get('origin') ?? ''
  if (!allowedOrigins(env.LEAD_ALLOWED_ORIGINS).includes(origin)) {
    return json({ error: 'LEAD_ORIGIN_NOT_ALLOWED' }, 403)
  }
  if (request.method === 'OPTIONS') {
    const headers = (request.headers.get('access-control-request-headers') ?? '')
      .split(',').map((entry) => entry.trim().toLowerCase()).filter(Boolean)
    if (request.headers.get('access-control-request-method') !== 'POST' ||
        headers.some((header) => header !== 'content-type')) {
      return json({ error: 'LEAD_PREFLIGHT_NOT_ALLOWED' }, 403, origin)
    }
    return new Response(null, { status: 204, headers: {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'POST',
      'access-control-allow-headers': 'content-type',
      'access-control-max-age': '600',
      vary: 'Origin'
    } })
  }
  if (request.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405, origin)
  const db = env.CONTROL_PLANE_DB
  const secret = env.LEAD_TURNSTILE_SECRET_KEY?.trim()
  if (!db || !secret) return json({ error: 'LEAD_INTAKE_UNAVAILABLE' }, 503, origin)
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return json({ error: 'JSON_REQUIRED' }, 415, origin)
  }
  try {
    const parsed = await readBody(request, 8192)
    if (!parsed.ok) {
      const response = new Response(parsed.response.body, parsed.response)
      response.headers.set('access-control-allow-origin', origin)
      response.headers.set('cache-control', 'no-store')
      response.headers.set('vary', 'Origin')
      return response
    }
    const body = parseBody(parsed.body)
    if (!body) return json({ error: 'INVALID_LEAD' }, 400, origin)
    const requestHash = digest(JSON.stringify({ email: body.email, organization: body.organization,
      name: body.name, topic: body.topic, seats: body.seats, origin, consent: 'contact-v1' }))
    await purgeExpiredLeads(db, now)
    const existing = await db.prepare('SELECT reference, request_sha256 FROM inbound_leads WHERE request_id=?1')
      .bind(body.requestId).first<{ reference: string; request_sha256: string }>()
    if (existing) return existing.request_sha256 === requestHash
      ? json({ accepted: true, reference: existing.reference }, 200, origin)
      : json({ error: 'LEAD_REQUEST_ID_REUSED' }, 409, origin)

    let verification: unknown
    try {
      const response = await verifyFetch(SITEVERIFY, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ secret, response: body.turnstileToken, idempotency_key: body.requestId }),
        signal: AbortSignal.timeout(8000)
      })
      if (!response.ok) return json({ error: 'LEAD_VERIFICATION_UNAVAILABLE' }, 503, origin)
      verification = await response.json()
    } catch {
      return json({ error: 'LEAD_VERIFICATION_UNAVAILABLE' }, 503, origin)
    }
    if (!verification || typeof verification !== 'object' ||
        !('success' in verification) || verification.success !== true ||
        !('hostname' in verification) || verification.hostname !== new URL(origin).hostname ||
        !('action' in verification) || verification.action !== 'clinarc_lead') {
      return json({ error: 'LEAD_CHALLENGE_FAILED' }, 400, origin)
    }
    const keyed = (value: string): string => createHmac('sha256', secret).update(value).digest('hex')
    // Cloudflare supplies this header. Do not trust caller-selected X-Forwarded-For.
    const ip = request.headers.get('cf-connecting-ip') ?? 'unknown'
    const hour = Math.floor(now / 3600)
    const ipKey = keyed(`ip:${hour}:${ip}`)
    const emailKey = keyed(`email:${Math.floor(now / 86400)}:${body.email}`)
    const challengeHash = keyed(`challenge:${body.turnstileToken}`)
    const reference = `lead_${randomUUID()}`
    const [inserted] = await db.batch([
      db.prepare(`INSERT OR IGNORE INTO inbound_leads
        (reference,request_id,request_sha256,challenge_sha256,email,organization,contact_name,topic,seats,
         origin,consent_version,ip_hour_key,email_day_key,created_at_sec,updated_at_sec,expires_at_sec)
        SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'contact-v1',?11,?12,?13,?13,?14
        WHERE (SELECT COUNT(*) FROM inbound_leads WHERE ip_hour_key=?11)<5
          AND (SELECT COUNT(*) FROM inbound_leads WHERE email_day_key=?12)<2
          AND (SELECT COUNT(*) FROM inbound_leads WHERE created_at_sec>=?15)<100
          AND (SELECT COUNT(*) FROM inbound_leads)<5000`)
        .bind(reference,body.requestId,requestHash,challengeHash,body.email,body.organization,body.name,
          body.topic,body.seats,origin,ipKey,emailKey,now,now+RETENTION_SECONDS,hour*3600),
      db.prepare(`INSERT INTO admin_audit_events(action_type,target_id,summary,recorded_at_sec)
        SELECT 'LEAD_RECEIVED',?1,'Business contact request received',?2 WHERE changes()>0`)
        .bind(reference,now)
    ])
    if (inserted.meta?.changes) return json({ accepted: true, reference }, 201, origin)
    // Concurrent same-request delivery is idempotent, including after a lost response.
    const winner = await db.prepare('SELECT reference,request_sha256 FROM inbound_leads WHERE request_id=?1')
      .bind(body.requestId).first<{ reference: string; request_sha256: string }>()
    if (winner) return winner.request_sha256 === requestHash
      ? json({ accepted: true, reference: winner.reference }, 200, origin)
      : json({ error: 'LEAD_REQUEST_ID_REUSED' }, 409, origin)
    const replay = await db.prepare('SELECT reference FROM inbound_leads WHERE challenge_sha256=?1')
      .bind(challengeHash).first()
    return json({ error: replay ? 'LEAD_CHALLENGE_ALREADY_USED' : 'LEAD_RATE_LIMITED' }, replay ? 400 : 429, origin)
  } catch {
    return json({ error: 'LEAD_INTAKE_UNAVAILABLE' }, 503, origin)
  }
}

/** Called only after the shared administrator identity and CSRF middleware. */
export async function adminLeadInbox(
  request: Request, db: D1DatabaseLike | undefined, now: number,
  readBody: BodyReader, actor: string
): Promise<Response> {
  if (!db) return json({ error: 'LEAD_INTAKE_UNAVAILABLE' }, 503)
  await purgeExpiredLeads(db, now)
  const url = new URL(request.url)
  if (request.method === 'GET' && url.pathname === '/v1/admin/leads') {
    const status = url.searchParams.get('status') ?? 'new'
    const cursor = url.searchParams.get('cursor') ?? ''
    const limit = Number(url.searchParams.get('limit') ?? '25')
    if (!STATUSES.includes(status as typeof STATUSES[number]) || !Number.isSafeInteger(limit) || limit < 1 || limit > 50 ||
        [...url.searchParams.keys()].some((key) => !['status','cursor','limit'].includes(key))) {
      return json({ error: 'INVALID_LEAD_QUERY' }, 400)
    }
    let before = now + 1, beforeRef = 'z'
    if (cursor) {
      const match = /^(\d{1,12}):(lead_[0-9a-f-]{36})$/.exec(cursor)
      if (!match) return json({ error: 'INVALID_LEAD_QUERY' }, 400)
      before = Number(match[1]); beforeRef = match[2]
    }
    const { results } = await db.prepare(`SELECT reference,email,organization,contact_name AS name,topic,seats,status,
        created_at_sec AS createdAtSec,updated_at_sec AS updatedAtSec,expires_at_sec AS expiresAtSec
        FROM inbound_leads WHERE status=?1 AND (created_at_sec<?2 OR (created_at_sec=?2 AND reference<?3))
        ORDER BY created_at_sec DESC,reference DESC LIMIT ?4`)
      .bind(status,before,beforeRef,limit+1).all<{ reference: string; createdAtSec: number }>()
    const leads = results.slice(0,limit)
    const last = leads.at(-1)
    return json({ leads, nextCursor: results.length>limit && last ? `${last.createdAtSec}:${last.reference}` : null })
  }
  if (request.method === 'POST' && url.pathname === '/v1/admin/leads/status') {
    const parsed = await readBody(request, 2048)
    if (!parsed.ok) return parsed.response
    const { reference, status } = parsed.body
    if (Object.keys(parsed.body).some((key) => !['reference','status'].includes(key)) ||
        typeof reference !== 'string' || !REFERENCE.test(reference) ||
        typeof status !== 'string' || !STATUSES.includes(status as typeof STATUSES[number])) {
      return json({ error: 'INVALID_LEAD_STATUS' }, 400)
    }
    const [updated] = await db.batch([
      db.prepare('UPDATE inbound_leads SET status=?1,updated_at_sec=?2 WHERE reference=?3 AND status<>?1')
        .bind(status,now,reference),
      db.prepare(`INSERT INTO admin_audit_events(action_type,target_id,summary,recorded_at_sec)
        SELECT 'LEAD_STATUS_CHANGED',?1,?2,?3 WHERE changes()>0`)
        .bind(reference,`[${actor}] Lead status: ${status}`,now)
    ])
    if (updated.meta?.changes) return json({ ok: true, reference, status })
    const existing = await db.prepare('SELECT reference FROM inbound_leads WHERE reference=?1').bind(reference).first()
    return existing ? json({ ok: true, reference, status }) : json({ error: 'LEAD_NOT_FOUND' },404)
  }
  return json({ error: 'ADMIN_ROUTE_NOT_FOUND' },404)
}
