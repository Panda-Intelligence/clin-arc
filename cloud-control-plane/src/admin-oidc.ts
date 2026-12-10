import {
  createHash,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify,
  type JsonWebKey
} from 'node:crypto'
import type { D1DatabaseLike } from './d1-r2-storage.ts'

export type AdminIdentityProvider = 'google' | 'microsoft'

export interface AdminOidcEnv {
  readonly CONTROL_PLANE_DB?: D1DatabaseLike
  readonly ADMIN_PUBLIC_ORIGIN?: string
  readonly ADMIN_OIDC_ALLOWLIST?: string
  readonly GOOGLE_OAUTH_CLIENT_ID?: string
  readonly GOOGLE_OAUTH_CLIENT_SECRET?: string
  readonly MICROSOFT_OAUTH_CLIENT_ID?: string
  readonly MICROSOFT_OAUTH_CLIENT_SECRET?: string
  readonly MICROSOFT_OAUTH_TENANT_ID?: string
}

export interface AdminIdentity {
  readonly provider: AdminIdentityProvider
  readonly subject: string
  readonly tenantId: string | null
  readonly displayName: string
}

export interface AdminSession {
  readonly identity: AdminIdentity
  readonly csrfToken: string
  readonly expiresAtSec: number
}

interface ProviderConfiguration {
  readonly id: AdminIdentityProvider
  readonly clientId: string
  readonly clientSecret: string
  readonly authorizeUrl: string
  readonly tokenUrl: string
  readonly jwksUrl: string
  readonly issuer: string
  readonly tenantId: string | null
}

interface LoginTransaction {
  readonly provider: AdminIdentityProvider
  readonly nonce: string
  readonly pkce_verifier: string
}

const SESSION_COOKIE = '__Host-clinarc_admin'
const TRANSACTION_COOKIE = '__Host-clinarc_oauth'
const CONSUMER_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad'
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const TOKEN = /^[A-Za-z0-9_-]{43}$/
const LOGIN_TTL_SEC = 600
const SESSION_TTL_SEC = 3600

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function randomToken(): string {
  return randomBytes(32).toString('base64url')
}

function constantTimeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8')
  const right = Buffer.from(b, 'utf8')
  return left.length === right.length && timingSafeEqual(left, right)
}

function cookie(request: Request, name: string): string | null {
  const values = (request.headers.get('cookie') ?? '')
    .split(';')
    .map((entry) => entry.trim())
    .filter((entry) => entry.startsWith(`${name}=`))
  if (values.length !== 1) return null
  const value = values[0].slice(name.length + 1)
  return TOKEN.test(value) ? value : null
}

function cookieHeader(name: string, value: string, maxAge: number): string {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
  })
}

function publicOrigin(env: AdminOidcEnv): string | null {
  try {
    const url = new URL(env.ADMIN_PUBLIC_ORIGIN ?? '')
    return url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash
      ? url.origin
      : null
  } catch {
    return null
  }
}

function providerConfiguration(
  provider: AdminIdentityProvider,
  env: AdminOidcEnv
): ProviderConfiguration | null {
  if (provider === 'google') {
    const clientId = env.GOOGLE_OAUTH_CLIENT_ID?.trim()
    const clientSecret = env.GOOGLE_OAUTH_CLIENT_SECRET?.trim()
    return clientId && clientSecret
      ? {
          id: provider,
          clientId,
          clientSecret,
          authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
          tokenUrl: 'https://oauth2.googleapis.com/token',
          jwksUrl: 'https://www.googleapis.com/oauth2/v3/certs',
          issuer: 'https://accounts.google.com',
          tenantId: null
        }
      : null
  }
  const clientId = env.MICROSOFT_OAUTH_CLIENT_ID?.trim()
  const clientSecret = env.MICROSOFT_OAUTH_CLIENT_SECRET?.trim()
  const configuredTenant = env.MICROSOFT_OAUTH_TENANT_ID?.trim().toLowerCase()
  // Pin one Entra tenant, or explicitly opt in to personal Microsoft accounts.
  // Neither common nor organizations can silently widen the trusted issuer set.
  const tenantId = configuredTenant === 'consumers' ? CONSUMER_TENANT : configuredTenant
  if (!clientId || !clientSecret || !tenantId || !UUID.test(tenantId)) return null
  const authorityTenant = configuredTenant === 'consumers' ? 'consumers' : tenantId
  return {
    id: provider,
    clientId,
    clientSecret,
    tenantId,
    authorizeUrl: `https://login.microsoftonline.com/${authorityTenant}/oauth2/v2.0/authorize`,
    tokenUrl: `https://login.microsoftonline.com/${authorityTenant}/oauth2/v2.0/token`,
    jwksUrl: `https://login.microsoftonline.com/${authorityTenant}/discovery/v2.0/keys`,
    issuer: `https://login.microsoftonline.com/${tenantId}/v2.0`
  }
}

function identityAllowed(identity: AdminIdentity, env: AdminOidcEnv): boolean {
  let entries: unknown
  try {
    entries = JSON.parse(env.ADMIN_OIDC_ALLOWLIST ?? '[]')
  } catch {
    return false
  }
  if (!Array.isArray(entries) || entries.length > 100) return false
  return entries.some(
    (entry: unknown) =>
      record(entry) &&
      entry.provider === identity.provider &&
      (identity.provider === 'google'
        ? typeof entry.subject === 'string' && entry.subject === identity.subject
        : typeof entry.objectId === 'string' &&
          entry.objectId.toLowerCase() === identity.subject &&
          typeof entry.tenantId === 'string' &&
          entry.tenantId.toLowerCase() === identity.tenantId)
  )
}

export function adminIdentityAuditLabel(identity: AdminIdentity): string {
  return `${identity.provider}:${sha256(`${identity.tenantId ?? ''}:${identity.subject}`).slice(0, 16)}`
}

function configuredProviders(
  env: AdminOidcEnv
): Array<{ id: AdminIdentityProvider; label: string; loginPath: string; enabled: boolean }> {
  return (['google', 'microsoft'] as const).map((id) => ({
    id,
    label: id === 'google' ? 'Google' : 'Microsoft',
    loginPath: `/v1/auth/login/${id}`,
    enabled: Boolean(env.CONTROL_PLANE_DB && publicOrigin(env) && providerConfiguration(id, env))
  }))
}

async function fetchBoundedJson(
  fetcher: typeof fetch,
  url: string,
  init?: RequestInit
): Promise<Record<string, unknown>> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10000)
  try {
    const response = await fetcher(url, { ...init, redirect: 'error', signal: controller.signal })
    if (!response.ok || !response.body) throw new Error(`OIDC_PROVIDER_UNAVAILABLE:${response.status}`)
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let length = 0
    try {
      while (true) {
        const part = await reader.read()
        if (part.done) break
        length += part.value.byteLength
        if (length > 65536) {
          await reader.cancel()
          throw new Error('OIDC_RESPONSE_TOO_LARGE')
        }
        chunks.push(part.value)
      }
    } finally {
      reader.releaseLock()
    }
    const bytes = new Uint8Array(length)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    if (!record(parsed)) throw new Error('OIDC_INVALID_RESPONSE')
    return parsed
  } finally {
    clearTimeout(timer)
  }
}

async function verifyIdToken(
  idToken: unknown,
  config: ProviderConfiguration,
  nonce: string,
  nowSec: number,
  fetcher: typeof fetch
): Promise<{ identity: AdminIdentity; expiresAtSec: number }> {
  if (typeof idToken !== 'string' || idToken.length > 16384) throw new Error('OIDC_INVALID_TOKEN')
  const parts = idToken.split('.')
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part)))
    throw new Error('OIDC_INVALID_TOKEN')
  const header: unknown = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'))
  const claims: unknown = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
  if (
    !record(header) ||
    header.alg !== 'RS256' ||
    typeof header.kid !== 'string' ||
    header.kid.length > 256 ||
    header.crit !== undefined ||
    !record(claims)
  )
    throw new Error('OIDC_INVALID_TOKEN')
  const jwks = await fetchBoundedJson(fetcher, config.jwksUrl)
  if (!Array.isArray(jwks.keys) || jwks.keys.length > 100) throw new Error('OIDC_INVALID_KEYS')
  const keys = jwks.keys.filter(
    (key: unknown) =>
      record(key) &&
      key.kid === header.kid &&
      key.kty === 'RSA' &&
      (key.use === undefined || key.use === 'sig') &&
      (key.alg === undefined || key.alg === 'RS256')
  )
  if (
    keys.length !== 1 ||
    !verify(
      'RSA-SHA256',
      Buffer.from(`${parts[0]}.${parts[1]}`),
      createPublicKey({ key: keys[0] as JsonWebKey, format: 'jwk' }),
      Buffer.from(parts[2], 'base64url')
    )
  ) {
    throw new Error('OIDC_INVALID_SIGNATURE')
  }
  const issuerOk =
    claims.iss === config.issuer || (config.id === 'google' && claims.iss === 'accounts.google.com')
  const audienceOk =
    claims.aud === config.clientId ||
    (Array.isArray(claims.aud) &&
      claims.aud.includes(config.clientId) &&
      claims.azp === config.clientId)
  if (
    !issuerOk ||
    !audienceOk ||
    (claims.azp !== undefined && claims.azp !== config.clientId) ||
    typeof claims.sub !== 'string' ||
    !claims.sub ||
    claims.sub.length > 255 ||
    typeof claims.exp !== 'number' ||
    !Number.isSafeInteger(claims.exp) ||
    claims.exp <= nowSec ||
    typeof claims.iat !== 'number' ||
    !Number.isSafeInteger(claims.iat) ||
    claims.iat > nowSec + 60 ||
    (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || claims.nbf > nowSec + 60)) ||
    typeof claims.nonce !== 'string' ||
    !constantTimeEqual(claims.nonce, nonce)
  )
    throw new Error('OIDC_INVALID_CLAIMS')
  let subject = claims.sub
  if (config.id === 'microsoft') {
    if (
      typeof claims.tid !== 'string' ||
      claims.tid.toLowerCase() !== config.tenantId ||
      typeof claims.oid !== 'string' ||
      !UUID.test(claims.oid)
    )
      throw new Error('OIDC_INVALID_TENANT')
    subject = claims.oid.toLowerCase()
  }
  return {
    identity: {
      provider: config.id,
      subject,
      tenantId: config.tenantId,
      displayName:
        typeof claims.name === 'string'
          ? claims.name.slice(0, 120)
          : `${config.id === 'google' ? 'Google' : 'Microsoft'} administrator`
    },
    expiresAtSec: Math.min(claims.exp, nowSec + SESSION_TTL_SEC)
  }
}

export class AdminOidcService {
  readonly #fetcher: typeof fetch
  constructor(fetcher: typeof fetch = fetch) {
    this.#fetcher = fetcher
  }

  async readSession(
    request: Request,
    env: AdminOidcEnv,
    nowSec: number
  ): Promise<AdminSession | null> {
    const token = cookie(request, SESSION_COOKIE)
    if (!token || !env.CONTROL_PLANE_DB || new URL(request.url).origin !== publicOrigin(env))
      return null
    const row = await env.CONTROL_PLANE_DB.prepare(
      'SELECT identity_json, csrf_token, expires_at_sec FROM admin_sessions WHERE session_hash = ?1 AND expires_at_sec > ?2'
    )
      .bind(sha256(token), nowSec)
      .first<{ identity_json: string; csrf_token: string; expires_at_sec: number }>()
    if (!row) return null
    const identity = JSON.parse(row.identity_json) as AdminIdentity
    const configuration = providerConfiguration(identity.provider, env)
    if (
      !identityAllowed(identity, env) ||
      !configuration ||
      identity.tenantId !== configuration.tenantId
    )
      return null
    return { identity, csrfToken: row.csrf_token, expiresAtSec: row.expires_at_sec }
  }

  validCsrf(request: Request, env: AdminOidcEnv, session: AdminSession): boolean {
    const origin = publicOrigin(env)
    const token = request.headers.get('x-clinarc-csrf') ?? ''
    return Boolean(
      origin &&
      request.headers.get('origin') === origin &&
      TOKEN.test(token) &&
      constantTimeEqual(token, session.csrfToken)
    )
  }

  async handle(
    request: Request,
    env: AdminOidcEnv,
    nowSec: number,
    localPreview = false
  ): Promise<Response | null> {
    const url = new URL(request.url)
    if (!url.pathname.startsWith('/v1/auth/')) return null
    if (request.method === 'GET' && url.pathname === '/v1/auth/session') {
      const session = await this.readSession(request, env, nowSec)
      return json({
        authenticated: Boolean(session) || localPreview,
        localPreview,
        user: session?.identity ?? null,
        csrfToken: session?.csrfToken ?? null,
        expiresAtSec: session?.expiresAtSec ?? null,
        providers: configuredProviders(env)
      })
    }
    if (request.method === 'POST' && url.pathname === '/v1/auth/logout') {
      const session = await this.readSession(request, env, nowSec)
      if (session && !this.validCsrf(request, env, session))
        return json({ error: 'INVALID_CSRF' }, 403)
      const token = cookie(request, SESSION_COOKIE)
      if (token && env.CONTROL_PLANE_DB)
        await env.CONTROL_PLANE_DB.prepare('DELETE FROM admin_sessions WHERE session_hash = ?1')
          .bind(sha256(token))
          .run()
      return new Response(null, {
        status: 204,
        headers: { 'cache-control': 'no-store', 'set-cookie': cookieHeader(SESSION_COOKIE, '', 0) }
      })
    }
    const match = /^\/v1\/auth\/(login|callback)\/(google|microsoft)$/.exec(url.pathname)
    if (!match || request.method !== 'GET') return json({ error: 'AUTH_ROUTE_NOT_FOUND' }, 404)
    const provider = match[2] as AdminIdentityProvider
    const config = providerConfiguration(provider, env)
    const origin = publicOrigin(env)
    const db = env.CONTROL_PLANE_DB
    if (!config || !origin || !db || url.origin !== origin)
      return json({ error: 'OAUTH_NOT_CONFIGURED' }, 503)
    const redirectUri = `${origin}/v1/auth/callback/${provider}`
    if (match[1] === 'login') {
      const state = randomToken()
      const nonce = randomToken()
      const verifier = randomToken()
      await db.batch([
        db.prepare('DELETE FROM admin_oauth_transactions WHERE expires_at_sec <= ?1').bind(nowSec),
        db.prepare('DELETE FROM admin_sessions WHERE expires_at_sec <= ?1').bind(nowSec),
        db
          .prepare(
            'INSERT INTO admin_oauth_transactions (state_hash, provider, nonce, pkce_verifier, expires_at_sec) VALUES (?1, ?2, ?3, ?4, ?5)'
          )
          .bind(sha256(state), provider, nonce, verifier, nowSec + LOGIN_TTL_SEC)
      ])
      const authorization = new URL(config.authorizeUrl)
      authorization.search = new URLSearchParams({
        client_id: config.clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        response_mode: 'query',
        scope: 'openid profile',
        state,
        nonce,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
        prompt: 'select_account'
      }).toString()
      return new Response(null, {
        status: 302,
        headers: {
          location: authorization.toString(),
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'set-cookie': cookieHeader(TRANSACTION_COOKIE, state, LOGIN_TTL_SEC)
        }
      })
    }
    // Only login writes the shared state cookie. A callback may finish after another tab starts.
    const fail = (error: 'invalid_state' | 'signin_failed' | 'access_denied'): Response =>
      new Response(null, {
        status: 303,
        headers: {
          location: `${origin}/?auth_error=${error}`,
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer'
        }
      })
    const state = url.searchParams.get('state') ?? ''
    const browserState = cookie(request, TRANSACTION_COOKIE)
    if (!TOKEN.test(state) || !browserState || !constantTimeEqual(state, browserState))
      return fail('invalid_state')
    // One SQL statement consumes the transaction even across concurrent Worker instances.
    const transaction = await db
      .prepare(
        'DELETE FROM admin_oauth_transactions WHERE state_hash = ?1 AND provider = ?2 AND expires_at_sec > ?3 RETURNING provider, nonce, pkce_verifier'
      )
      .bind(sha256(state), provider, nowSec)
      .first<LoginTransaction>()
    if (!transaction) return fail('invalid_state')
    const code = url.searchParams.get('code')
    if (url.searchParams.has('error') || !code || code.length > 4096) return fail('signin_failed')
    try {
      const tokens = await fetchBoundedJson(this.#fetcher, config.tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: config.clientId,
          client_secret: config.clientSecret,
          code,
          redirect_uri: redirectUri,
          code_verifier: transaction.pkce_verifier
        }).toString()
      })
      const verified = await verifyIdToken(
        tokens.id_token,
        config,
        transaction.nonce,
        nowSec,
        this.#fetcher
      )
      if (!identityAllowed(verified.identity, env)) return fail('access_denied')
      const sessionToken = randomToken()
      const csrfToken = randomToken()
      const previousToken = cookie(request, SESSION_COOKIE)
      const writes = [
        db
          .prepare(
            'INSERT INTO admin_sessions (session_hash, identity_json, csrf_token, expires_at_sec, created_at_sec) VALUES (?1, ?2, ?3, ?4, ?5)'
          )
          .bind(
            sha256(sessionToken),
            JSON.stringify(verified.identity),
            csrfToken,
            verified.expiresAtSec,
            nowSec
          )
      ]
      if (previousToken)
        writes.push(
          db
            .prepare('DELETE FROM admin_sessions WHERE session_hash = ?1')
            .bind(sha256(previousToken))
        )
      await db.batch(writes)
      return new Response(null, {
        status: 303,
        headers: {
          location: `${origin}/`,
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'set-cookie': cookieHeader(SESSION_COOKIE, sessionToken, verified.expiresAtSec - nowSec)
        }
      })
    } catch (err) {
      console.error('[admin-oidc] signin_failed:', err instanceof Error ? err.message : 'UNKNOWN_ERROR')
      return fail('signin_failed')
    }
  }
}
