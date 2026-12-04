import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const controlPlaneRoot = fileURLToPath(new URL('../', import.meta.url))
const previewScript = join(controlPlaneRoot, 'scripts/dev-preview.mjs')
const canonicalOrigin = 'https://admin.preview.test'
const tenantId = '11111111-2222-3333-4444-555555555555'
const objectId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'

// The production preview entrypoint still performs the code exchange and signature
// verification. Only provider network responses are replaced in its child process.
// Every other fetch is refused, so this suite never contacts a real identity provider.
const oidcFixture = [
  "import assert from 'node:assert/strict'",
  "import { generateKeyPairSync, sign } from 'node:crypto'",
  "const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })",
  "const jwk = { ...rsa.publicKey.export({ format: 'jwk' }), kid: 'preview-fixture', use: 'sig', alg: 'RS256' }",
  "const tenant = '11111111-2222-3333-4444-555555555555'",
  "const objectId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'",
  'globalThis.fetch = async (input, init) => {',
  '  const url = String(input)',
  "  if (url === 'https://www.googleapis.com/oauth2/v3/certs' || url === 'https://login.microsoftonline.com/' + tenant + '/discovery/v2.0/keys') return Response.json({ keys: [jwk] })",
  "  const provider = url === 'https://oauth2.googleapis.com/token' ? 'google' : url === 'https://login.microsoftonline.com/' + tenant + '/oauth2/v2.0/token' ? 'microsoft' : null",
  "  if (!provider) throw new Error('Unexpected external request in preview fixture')",
  "  assert.equal(init.method, 'POST')",
  "  assert.equal(init.redirect, 'error')",
  '  const body = new URLSearchParams(String(init.body))',
  "  const code = JSON.parse(Buffer.from(body.get('code'), 'base64url').toString('utf8'))",
  '  assert.equal(code.provider, provider)',
  "  assert.equal(body.get('client_id'), provider + '-preview-client')",
  "  assert.equal(body.get('client_secret'), provider + '-preview-secret')",
  "  assert.equal(body.get('redirect_uri'), 'https://admin.preview.test/v1/auth/callback/' + provider)",
  "  assert.match(body.get('code_verifier') ?? '', /^[A-Za-z0-9_-]{43}$/)",
  '  const now = Math.floor(Date.now() / 1000)',
  '  const claims = {',
  "    iss: provider === 'google' ? 'https://accounts.google.com' : 'https://login.microsoftonline.com/' + tenant + '/v2.0',",
  "    aud: provider + '-preview-client',",
  "    sub: provider === 'google' ? 'google-preview-admin' : 'pairwise-preview-subject',",
  "    tid: tenant, oid: objectId, iat: now, exp: now + 3600, nonce: code.nonce, name: 'Preview fixture administrator'",
  '  }',
  "  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'preview-fixture' })).toString('base64url')",
  "  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')",
  "  const signed = header + '.' + payload",
  "  const signature = sign('RSA-SHA256', Buffer.from(signed), rsa.privateKey).toString('base64url')",
  "  return Response.json({ id_token: signed + '.' + signature })",
  '}'
].join('\n')

async function startPreview(t: TestContext, configuredOrigin?: string): Promise<string> {
  const directory = mkdtempSync(join(tmpdir(), 'clinarc-admin-preview-'))
  cpSync(join(controlPlaneRoot, 'migrations'), join(directory, 'migrations'), { recursive: true })
  mkdirSync(join(directory, 'dist/client'), { recursive: true })
  writeFileSync(
    join(directory, 'dist/client/index.html'),
    '<!doctype html><title>ClinArc preview fixture</title>'
  )
  const fixturePath = join(directory, 'oidc-fixture.mjs')
  writeFileSync(fixturePath, oidcFixture)
  const child = spawn(process.execPath, ['--import', fixturePath, previewScript], {
    cwd: directory,
    env: {
      PATH: dirname(process.execPath),
      HOST: '127.0.0.1',
      PORT: '0',
      ALLOW_LOCAL_PREVIEW_NO_AUTH: '0',
      ...(configuredOrigin === undefined ? {} : { ADMIN_PUBLIC_ORIGIN: configuredOrigin }),
      GOOGLE_OAUTH_CLIENT_ID: 'google-preview-client',
      GOOGLE_OAUTH_CLIENT_SECRET: 'google-preview-secret',
      MICROSOFT_OAUTH_CLIENT_ID: 'microsoft-preview-client',
      MICROSOFT_OAUTH_CLIENT_SECRET: 'microsoft-preview-secret',
      MICROSOFT_OAUTH_TENANT_ID: tenantId,
      ADMIN_OIDC_ALLOWLIST: JSON.stringify([
        { provider: 'google', subject: 'google-preview-admin' },
        { provider: 'microsoft', tenantId, objectId }
      ])
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const closed = new Promise<void>((resolve) => {
    child.once('close', () => resolve())
  })
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    const forceKill = setTimeout(() => child.kill('SIGKILL'), 2000)
    try {
      await closed
    } finally {
      clearTimeout(forceKill)
      rmSync(directory, { recursive: true, force: true })
    }
  })
  let stdout = ''
  let stderr = ''
  child.stderr.on('data', (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-4000)
  })
  return new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error('Preview did not start: ' + stderr))
    }, 10_000)
    const fail = (error: Error): void => {
      clearTimeout(timeout)
      reject(error)
    }
    child.once('error', fail)
    child.once('exit', (code) => fail(new Error('Preview exited with ' + code + ': ' + stderr)))
    child.stdout.on('data', (chunk: Buffer) => {
      stdout = (stdout + chunk.toString()).slice(-4000)
      const address = /listening on (http:\/\/127\.0\.0\.1:(\d+))/.exec(stdout)
      if (address && Number(address[2]) > 0) {
        clearTimeout(timeout)
        resolve(address[1])
      }
    })
  })
}

async function request(origin: string, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(origin + path, {
    ...init,
    redirect: 'manual',
    signal: AbortSignal.timeout(5000)
  })
}

for (const suffix of ['', '/']) {
  test(
    'preview routes OAuth with ' + (suffix ? 'a trailing slash' : 'a bare origin'),
    async (t) => {
      const origin = await startPreview(t, canonicalOrigin + suffix)
      const status = await request(origin, '/v1/auth/session')
      assert.equal(status.status, 200)
      assert.match(status.headers.get('content-type') ?? '', /application\/json/)
      const initial = await status.json()
      assert.equal(initial.authenticated, false)
      assert.equal(initial.localPreview, false)
      assert.deepEqual(
        initial.providers.map((provider: { id: string; enabled: boolean }) => ({
          id: provider.id,
          enabled: provider.enabled
        })),
        [
          { id: 'google', enabled: true },
          { id: 'microsoft', enabled: true }
        ]
      )
      for (const provider of ['google', 'microsoft']) {
        const login = await request(origin, '/v1/auth/login/' + provider, {
          headers: { 'x-forwarded-host': 'untrusted.test', 'x-forwarded-proto': 'http' }
        })
        assert.equal(login.status, 302)
        const authorization = new URL(login.headers.get('location') ?? '')
        assert.equal(
          authorization.searchParams.get('redirect_uri'),
          canonicalOrigin + '/v1/auth/callback/' + provider
        )
        assert.equal(authorization.searchParams.get('response_mode'), 'query')
        assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256')
        const transactionCookies = login.headers.getSetCookie()
        assert.equal(transactionCookies.length, 1)
        const state = authorization.searchParams.get('state')
        assert.ok(state)
        assert.equal(
          transactionCookies[0],
          `__Host-clinarc_oauth=${state}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`
        )
        const code = Buffer.from(
          JSON.stringify({ provider, nonce: authorization.searchParams.get('nonce') })
        ).toString('base64url')
        const callbackPath =
          '/v1/auth/callback/' + provider + '?' + new URLSearchParams({ state, code })
        const transactionCookie = transactionCookies[0].split(';')[0]
        const callback = await request(origin, callbackPath, {
          headers: { cookie: transactionCookie }
        })
        assert.equal(callback.status, 303)
        assert.equal(callback.headers.get('location'), canonicalOrigin + '/')
        const cookies = callback.headers.getSetCookie()
        assert.equal(cookies.length, 1)
        assert.match(
          cookies[0],
          /^__Host-clinarc_admin=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=[1-9]\d*$/
        )
        const cookie = transactionCookie + '; ' + cookies[0].split(';')[0]
        const replay = await request(origin, callbackPath, { headers: { cookie } })
        assert.equal(replay.status, 303)
        assert.equal(replay.headers.get('location'), canonicalOrigin + '/?auth_error=invalid_state')
        assert.deepEqual(replay.headers.getSetCookie(), [])
        const session = await request(origin, '/v1/auth/session', { headers: { cookie } })
        const authenticated = await session.json()
        assert.equal(authenticated.authenticated, true)
        assert.equal(authenticated.user.provider, provider)
        const overview = await request(origin, '/v1/admin/overview', { headers: { cookie } })
        assert.equal(overview.status, 200)
        assert.ok(Array.isArray((await overview.json()).subscriptions))
        const logout = await request(origin, '/v1/auth/logout', {
          method: 'POST',
          headers: { cookie, origin: canonicalOrigin, 'x-clinarc-csrf': authenticated.csrfToken }
        })
        assert.equal(logout.status, 204)
        const expired = await request(origin, '/v1/auth/session', { headers: { cookie } })
        assert.equal((await expired.json()).authenticated, false)
      }
    }
  )
}

for (const [label, configuredOrigin] of [
  ['path', canonicalOrigin + '/admin'],
  ['query', canonicalOrigin + '?mode=preview'],
  ['fragment', canonicalOrigin + '#admin'],
  ['credentials', 'https://fixture-user:fixture-password@admin.preview.test'],
  ['HTTP', 'http://admin.preview.test']
]) {
  test('preview keeps invalid origin configuration unauthorized: ' + label, async (t) => {
    const origin = await startPreview(t, configuredOrigin)
    const response = await request(origin, '/v1/auth/session')
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') ?? '', /application\/json/)
    const session = await response.json()
    assert.equal(session.authenticated, false)
    assert.equal(session.localPreview, false)
    assert.equal(
      session.providers.some((provider: { enabled: boolean }) => provider.enabled),
      false
    )
    for (const provider of ['google', 'microsoft']) {
      const login = await request(origin, '/v1/auth/login/' + provider)
      assert.equal(login.status, 503)
      assert.equal((await login.json()).error, 'OAUTH_NOT_CONFIGURED')
      assert.equal(login.headers.get('location'), null)
      assert.deepEqual(login.headers.getSetCookie(), [])
    }
    const overview = await request(origin, '/v1/admin/overview')
    assert.equal(overview.status, 401)
  })
}

test('preview without a public origin keeps explicit no-auth opt-out', async (t) => {
  const origin = await startPreview(t)
  const response = await request(origin, '/v1/auth/session')
  const session = await response.json()
  assert.equal(session.authenticated, false)
  assert.equal(session.localPreview, false)
  assert.equal(
    session.providers.some((provider: { enabled: boolean }) => provider.enabled),
    false
  )
  assert.equal((await request(origin, '/v1/admin/overview')).status, 401)
})
