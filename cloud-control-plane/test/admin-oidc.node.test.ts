import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { LocalSqliteD1Adapter } from '../src/local-sqlite-d1-adapter.ts'
import { createControlPlaneWorker, type ControlPlaneEnv } from '../src/worker.ts'

const origin = 'https://admin.clinarc.test'
const tenant = '11111111-2222-3333-4444-555555555555'
const objectId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwk = {
  ...rsa.publicKey.export({ format: 'jwk' }),
  kid: 'fixture-key',
  use: 'sig',
  alg: 'RS256'
}

function fixture(
  provider: 'google' | 'microsoft',
  overrides: Record<string, unknown> = {},
  badSignature = false,
  onExchange?: () => Promise<Record<string, unknown>>
): {
  db: LocalSqliteD1Adapter
  env: ControlPlaneEnv
  worker: ReturnType<typeof createControlPlaneWorker>
  begin: () => Promise<{ state: string; cookie: string; authorization: URL }>
  callback: (state: string, cookie: string) => Promise<Response>
  requests: string[]
} {
  const db = new LocalSqliteD1Adapter(':memory:')
  db.applyMigrations()
  const env: ControlPlaneEnv = {
    CONTROL_PLANE_DB: db,
    ADMIN_PUBLIC_ORIGIN: origin,
    GOOGLE_OAUTH_CLIENT_ID: 'google-client',
    GOOGLE_OAUTH_CLIENT_SECRET: 'google-test-secret',
    MICROSOFT_OAUTH_CLIENT_ID: 'microsoft-client',
    MICROSOFT_OAUTH_CLIENT_SECRET: 'microsoft-test-secret',
    MICROSOFT_OAUTH_TENANT_ID: tenant,
    ADMIN_OIDC_ALLOWLIST: JSON.stringify([
      { provider: 'google', subject: 'google-admin-1' },
      { provider: 'microsoft', tenantId: tenant, objectId }
    ])
  }
  let authorization: URL | null = null
  const requests: string[] = []
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input)
    requests.push(url)
    if (url.endsWith('/certs') || url.endsWith('/keys')) return Response.json({ keys: [jwk] })
    const pending = authorization
    assert.ok(pending)
    assert.equal(init?.method, 'POST')
    assert.equal(init?.redirect, 'error')
    const body = new URLSearchParams(String(init?.body))
    assert.equal(body.get('code'), 'one-time-fixture-code')
    assert.equal(body.get('redirect_uri'), `${origin}/v1/auth/callback/${provider}`)
    assert.equal(
      createHash('sha256')
        .update(body.get('code_verifier') ?? '')
        .digest('base64url'),
      pending.searchParams.get('code_challenge')
    )
    assert.equal(body.get('client_secret'), `${provider}-test-secret`)
    const now = Math.floor(Date.now() / 1000)
    const claims = {
      iss:
        provider === 'google'
          ? 'https://accounts.google.com'
          : `https://login.microsoftonline.com/${tenant}/v2.0`,
      aud: `${provider}-client`,
      sub: provider === 'google' ? 'google-admin-1' : 'ms-pairwise-subject',
      oid: objectId,
      tid: tenant,
      iat: now,
      exp: now + 3600,
      nonce: pending.searchParams.get('nonce'),
      name: 'Fixture administrator',
      ...overrides,
      ...(await onExchange?.())
    }
    const parts = [
      Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'fixture-key' })).toString('base64url'),
      Buffer.from(JSON.stringify(claims)).toString('base64url')
    ]
    const signature = sign('RSA-SHA256', Buffer.from(parts.join('.')), rsa.privateKey)
    if (badSignature) signature[0] ^= 1
    return Response.json({
      id_token: `${parts.join('.')}.${signature.toString('base64url')}`,
      access_token: 'never-persist-this-provider-token'
    })
  }
  const worker = createControlPlaneWorker(undefined, { oidcFetch: fetcher })
  return {
    db,
    env,
    worker,
    requests,
    async begin(): Promise<{ state: string; cookie: string; authorization: URL }> {
      const response = await worker.fetch(new Request(`${origin}/v1/auth/login/${provider}`), env)
      assert.equal(response.status, 302)
      authorization = new URL(response.headers.get('location') ?? '')
      assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256')
      assert.equal(authorization.searchParams.get('response_type'), 'code')
      assert.equal(authorization.searchParams.get('scope'), 'openid profile')
      const value = response.headers.get('set-cookie') ?? ''
      assert.match(value, /HttpOnly; Secure; SameSite=Lax/)
      return {
        state: authorization.searchParams.get('state') ?? '',
        cookie: value.split(';')[0],
        authorization
      }
    },
    callback(state: string, cookie: string): Promise<Response> {
      return worker.fetch(
        new Request(
          `${origin}/v1/auth/callback/${provider}?state=${state}&code=one-time-fixture-code`,
          { headers: { cookie } }
        ),
        env
      )
    }
  }
}

function sessionCookie(response: Response): string {
  const value = response.headers
    .getSetCookie()
    .find((entry) => entry.startsWith('__Host-clinarc_admin='))
  assert.ok(value)
  assert.match(value, /HttpOnly; Secure; SameSite=Lax/)
  return value.split(';')[0]
}

for (const provider of ['google', 'microsoft'] as const) {
  test(`${provider}: an older tab returning first preserves the latest sign-in`, async () => {
    const f = fixture(provider)
    try {
      const older = await f.begin()
      const current = await f.begin()
      const stale = await f.callback(older.state, current.cookie)
      assert.equal(stale.status, 303)
      assert.equal(stale.headers.get('location'), `${origin}/?auth_error=invalid_state`)
      assert.deepEqual(stale.headers.getSetCookie(), [])
      assert.equal(f.requests.length, 0)

      const completed = await f.callback(current.state, current.cookie)
      assert.equal(completed.status, 303)
      assert.equal(completed.headers.get('location'), `${origin}/`)
      const session = await f.worker.fetch(
        new Request(`${origin}/v1/auth/session`, { headers: { cookie: sessionCookie(completed) } }),
        f.env
      )
      const data = (await session.json()) as { authenticated: boolean }
      assert.equal(data.authenticated, true)
    } finally {
      f.db.close()
    }
  })

  for (const olderResult of ['success', 'access_denied', 'signin_failed'] as const) {
    test(`${provider}: an in-flight ${olderResult} callback preserves a newer login`, async () => {
      let markExchanging!: () => void
      let finishExchange!: () => void
      const exchanging = new Promise<void>((resolve) => {
        markExchanging = resolve
      })
      const resumed = new Promise<void>((resolve) => {
        finishExchange = resolve
      })
      let first = true
      const f = fixture(provider, {}, false, async () => {
        if (!first) return {}
        first = false
        markExchanging()
        await resumed
        if (olderResult === 'signin_failed') throw new Error('Provider token exchange failed')
        if (olderResult === 'access_denied')
          return provider === 'google'
            ? { sub: 'unapproved-google-subject' }
            : { oid: 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff' }
        return {}
      })
      try {
        const older = await f.begin()
        const returning = f.callback(older.state, older.cookie)
        await Promise.race([
          exchanging,
          returning.then(() => {
            throw new Error('Older callback did not reach token exchange')
          })
        ])
        const newer = await f.begin()
        assert.notEqual(newer.state, older.state)
        finishExchange()
        const completed = await returning
        assert.equal(completed.status, 303)
        assert.equal(
          completed.headers.get('location'),
          olderResult === 'success' ? `${origin}/` : `${origin}/?auth_error=${olderResult}`
        )
        let browserCookies = newer.cookie
        if (olderResult === 'success') {
          assert.equal(completed.headers.getSetCookie().length, 1)
          browserCookies += '; ' + sessionCookie(completed)
        } else {
          assert.deepEqual(completed.headers.getSetCookie(), [])
        }

        const requestCount = f.requests.length
        const replay = await f.callback(older.state, older.cookie)
        assert.equal(replay.headers.get('location'), `${origin}/?auth_error=invalid_state`)
        assert.deepEqual(replay.headers.getSetCookie(), [])
        assert.equal(f.requests.length, requestCount)

        const current = await f.callback(newer.state, browserCookies)
        assert.equal(current.headers.get('location'), `${origin}/`)
        assert.equal(current.headers.getSetCookie().length, 1)
        const overview = await f.worker.fetch(
          new Request(`${origin}/v1/admin/overview`, {
            headers: { cookie: sessionCookie(current) }
          }),
          f.env
        )
        assert.equal(overview.status, 200)
      } finally {
        finishExchange()
        f.db.close()
      }
    })
  }

  test(`${provider}: authorization code, PKCE, signed identity, admin authorization, CSRF and logout`, async () => {
    const f = fixture(provider)
    try {
      const pending = await f.begin()
      const callback = await f.callback(pending.state, pending.cookie)
      assert.equal(callback.status, 303)
      assert.equal(callback.headers.get('location'), `${origin}/`)
      assert.equal(callback.headers.getSetCookie().length, 1)
      const cookie = sessionCookie(callback)
      const session = await f.worker.fetch(
        new Request(`${origin}/v1/auth/session`, { headers: { cookie } }),
        f.env
      )
      const data = (await session.json()) as {
        authenticated: boolean
        csrfToken: string
        user: { provider: string }
      }
      assert.equal(data.authenticated, true)
      assert.equal(data.user.provider, provider)
      assert.equal(session.headers.get('cache-control'), 'no-store')
      const rows = await f.db.prepare('SELECT * FROM admin_sessions').all()
      assert.equal(rows.results.length, 1)
      assert.equal(JSON.stringify(rows.results).includes(cookie.split('=')[1]), false)
      assert.equal(
        JSON.stringify(rows.results).includes('never-persist-this-provider-token'),
        false
      )
      const coldWorker = createControlPlaneWorker()
      assert.equal(
        (
          await coldWorker.fetch(
            new Request(`${origin}/v1/admin/overview`, { headers: { cookie } }),
            f.env
          )
        ).status,
        200
      )
      const mutation = (headers: Record<string, string>): Promise<Response> =>
        coldWorker.fetch(
          new Request(`${origin}/v1/admin/activations/create`, {
            method: 'POST',
            headers: { cookie, 'content-type': 'application/json', ...headers },
            body: '{}'
          }),
          f.env
        )
      assert.equal((await mutation({})).status, 403)
      assert.equal(
        (await mutation({ origin: 'https://attacker.test', 'x-clinarc-csrf': data.csrfToken }))
          .status,
        403
      )
      assert.equal((await mutation({ origin, 'x-clinarc-csrf': data.csrfToken })).status, 400)
      await f.db.prepare("INSERT INTO public_corpus_ledger VALUES ('PMC-CC0', 'PERMITTED', 'Synthetic fixture')").run()
      for (const path of ['/v1/public-trials/finetune-export', '/v1/admin/public-trials/finetune-export']) {
        const enqueue = (headers: Record<string, string>): Promise<Response> =>
          coldWorker.fetch(new Request(origin + path, {
            method: 'POST',
            headers: { cookie, 'content-type': 'application/json', ...headers },
            body: JSON.stringify({ sourceId: 'PMC-CC0', recordId: 'PMC1234' })
          }), f.env)
        const missingCsrf = await enqueue({})
        assert.equal(missingCsrf.status, 403)
        assert.deepEqual(await missingCsrf.json(), { error: 'INVALID_CSRF' })
        assert.equal((await enqueue({ origin: 'https://attacker.test', 'x-clinarc-csrf': data.csrfToken })).status, 403)
        assert.equal((await enqueue({ origin, 'x-clinarc-csrf': data.csrfToken })).status, 200)
      }
      assert.equal((await f.db.prepare('SELECT * FROM finetune_corpus_queue').all()).results.length, 1)
      const corpusAudit = await f.db.prepare("SELECT summary FROM admin_audit_events WHERE action_type = 'ENQUEUE_PUBLIC_CORPUS'").all<{ summary: string }>()
      assert.equal(corpusAudit.results.length, 1)
      assert.match(corpusAudit.results[0].summary, new RegExp(provider))
      const replay = await f.callback(pending.state, pending.cookie)
      assert.match(replay.headers.get('location') ?? '', /auth_error=invalid_state$/)
      const failedLogout = await coldWorker.fetch(
        new Request(`${origin}/v1/auth/logout`, { method: 'POST', headers: { cookie } }),
        f.env
      )
      assert.equal(failedLogout.status, 403)
      const logout = await coldWorker.fetch(
        new Request(`${origin}/v1/auth/logout`, {
          method: 'POST',
          headers: { cookie, origin, 'x-clinarc-csrf': data.csrfToken }
        }),
        f.env
      )
      assert.equal(logout.status, 204)
      assert.equal(
        (
          await coldWorker.fetch(
            new Request(`${origin}/v1/admin/overview`, { headers: { cookie } }),
            f.env
          )
        ).status,
        401
      )
    } finally {
      f.db.close()
    }
  })
}

test('OAuth fails closed without configuration and rejects widened Microsoft tenants', async () => {
  const worker = createControlPlaneWorker()
  const response = await worker.fetch(new Request(`${origin}/v1/auth/login/google`))
  assert.equal(response.status, 503)
  const f = fixture('microsoft')
  try {
    const response = await f.worker.fetch(new Request(`${origin}/v1/auth/login/microsoft`), {
      ...f.env,
      MICROSOFT_OAUTH_TENANT_ID: 'common'
    })
    assert.equal(response.status, 503)
    assert.equal(f.requests.length, 0)
  } finally {
    f.db.close()
  }
})

test('wrong browser state, wrong provider callback and expired state never exchange a code', async () => {
  const f = fixture('google')
  try {
    const pending = await f.begin()
    assert.match(
      (await f.callback('a'.repeat(43), pending.cookie)).headers.get('location') ?? '',
      /invalid_state$/
    )
    const wrongProvider = await f.worker.fetch(
      new Request(
        `${origin}/v1/auth/callback/microsoft?state=${pending.state}&code=one-time-fixture-code`,
        { headers: { cookie: pending.cookie } }
      ),
      f.env
    )
    assert.match(wrongProvider.headers.get('location') ?? '', /invalid_state$/)
    await f.db.prepare('UPDATE admin_oauth_transactions SET expires_at_sec = 1').run()
    assert.match(
      (await f.callback(pending.state, pending.cookie)).headers.get('location') ?? '',
      /invalid_state$/
    )
    assert.equal(f.requests.length, 0)
  } finally {
    f.db.close()
  }
})

for (const [label, overrides, provider] of [
  ['wrong audience', { aud: 'another-app' }, 'google'],
  ['wrong issuer', { iss: 'https://attacker.test' }, 'google'],
  ['wrong nonce', { nonce: 'another-login' }, 'google'],
  ['expired token', { exp: 1 }, 'google'],
  ['unapproved Google identity', { sub: 'not-an-admin' }, 'google'],
  ['unapproved Microsoft identity', { oid: 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff' }, 'microsoft'],
  ['wrong Microsoft tenant', { tid: '22222222-3333-4444-5555-666666666666' }, 'microsoft'],
  [
    'mutable email is not authorization',
    { oid: 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff', email: 'admin@clinarc.test' },
    'microsoft'
  ],
  ['multiple audiences without authorized party', { aud: ['google-client', 'other'] }, 'google']
] as const) {
  test(`OAuth rejects ${label}`, async () => {
    const f = fixture(provider, overrides)
    try {
      const pending = await f.begin()
      const response = await f.callback(pending.state, pending.cookie)
      assert.notEqual(response.headers.get('location'), `${origin}/`)
      assert.equal(
        response.headers.getSetCookie().some((value) => value.startsWith('__Host-clinarc_admin=')),
        false
      )
      assert.equal((await f.db.prepare('SELECT * FROM admin_sessions').all()).results.length, 0)
    } finally {
      f.db.close()
    }
  })
}

test('invalid JWT signature cannot create an admin session', async () => {
  const f = fixture('google', {}, true)
  try {
    const pending = await f.begin()
    const response = await f.callback(pending.state, pending.cookie)
    assert.match(response.headers.get('location') ?? '', /signin_failed$/)
    assert.equal((await f.db.prepare('SELECT * FROM admin_sessions').all()).results.length, 0)
  } finally {
    f.db.close()
  }
})

test('concurrent callbacks consume a state once and allowlist revocation invalidates existing sessions', async () => {
  const f = fixture('google')
  try {
    const pending = await f.begin()
    const callbacks = await Promise.all([
      f.callback(pending.state, pending.cookie),
      f.callback(pending.state, pending.cookie)
    ])
    const successes = callbacks.filter(
      (response) => response.headers.get('location') === `${origin}/`
    )
    assert.equal(successes.length, 1)
    const cookie = sessionCookie(successes[0])
    const denied = await f.worker.fetch(
      new Request(`${origin}/v1/admin/overview`, { headers: { cookie } }),
      { ...f.env, ADMIN_OIDC_ALLOWLIST: '[]' }
    )
    assert.equal(denied.status, 401)
    const removedProvider = await f.worker.fetch(
      new Request(`${origin}/v1/admin/overview`, { headers: { cookie } }),
      { ...f.env, GOOGLE_OAUTH_CLIENT_SECRET: undefined }
    )
    assert.equal(removedProvider.status, 401)
    await f.db.prepare('UPDATE admin_sessions SET expires_at_sec = 1').run()
    assert.equal(
      (
        await f.worker.fetch(
          new Request(`${origin}/v1/admin/overview`, { headers: { cookie } }),
          f.env
        )
      ).status,
      401
    )
  } finally {
    f.db.close()
  }
})

test('changing the configured Microsoft tenant invalidates a previous-tenant session', async () => {
  const f = fixture('microsoft')
  try {
    const pending = await f.begin()
    const cookie = sessionCookie(await f.callback(pending.state, pending.cookie))
    const response = await f.worker.fetch(
      new Request(`${origin}/v1/admin/overview`, { headers: { cookie } }),
      { ...f.env, MICROSOFT_OAUTH_TENANT_ID: '22222222-3333-4444-5555-666666666666' }
    )
    assert.equal(response.status, 401)
  } finally {
    f.db.close()
  }
})

for (const provider of ['google', 'microsoft'] as const) {
  test(
    provider + ': a replacement cookie revokes the prior session and requires its new CSRF token',
    async () => {
      const f = fixture(provider)
      try {
        const first = await f.begin()
        const oldCookie = sessionCookie(await f.callback(first.state, first.cookie))
        const oldSession = (await (
          await f.worker.fetch(
            new Request(origin + '/v1/auth/session', { headers: { cookie: oldCookie } }),
            f.env
          )
        ).json()) as { csrfToken: string }

        const next = await f.begin()
        const newCookie = sessionCookie(
          await f.callback(next.state, next.cookie + '; ' + oldCookie)
        )
        assert.notEqual(newCookie, oldCookie)
        assert.equal(
          (
            await f.worker.fetch(
              new Request(origin + '/v1/admin/overview', { headers: { cookie: oldCookie } }),
              f.env
            )
          ).status,
          401
        )
        const currentSession = (await (
          await f.worker.fetch(
            new Request(origin + '/v1/auth/session', { headers: { cookie: newCookie } }),
            f.env
          )
        ).json()) as { authenticated: boolean; csrfToken: string }
        assert.equal(currentSession.authenticated, true)
        assert.notEqual(currentSession.csrfToken, oldSession.csrfToken)

        for (const path of ['/v1/admin/activations/create', '/v1/auth/logout']) {
          const response = await f.worker.fetch(
            new Request(origin + path, {
              method: 'POST',
              headers: {
                cookie: newCookie,
                origin,
                'x-clinarc-csrf': oldSession.csrfToken,
                'content-type': 'application/json'
              },
              body: '{}'
            }),
            f.env
          )
          assert.equal(response.status, 403)
          assert.deepEqual(await response.json(), { error: 'INVALID_CSRF' })
        }
        assert.equal((await f.db.prepare('SELECT * FROM admin_sessions').all()).results.length, 1)
        const logout = await f.worker.fetch(
          new Request(origin + '/v1/auth/logout', {
            method: 'POST',
            headers: { cookie: newCookie, origin, 'x-clinarc-csrf': currentSession.csrfToken }
          }),
          f.env
        )
        assert.equal(logout.status, 204)
        assert.equal((await f.db.prepare('SELECT * FROM admin_sessions').all()).results.length, 0)
      } finally {
        f.db.close()
      }
    }
  )
}
