import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { generatePinnedEd25519KeyPairPem, hashActivationCode } from '../src/control-plane-core.ts'
import {
  createCheckoutSession,
  fulfilCheckoutSession,
  parseCheckoutRequest,
  sealCode,
  unsealCode,
  type CommerceEnv,
  type EmailSendBinding
} from '../src/commerce.ts'
import { LocalSqliteD1Adapter } from '../src/local-sqlite-d1-adapter.ts'
import { createControlPlaneWorker, type ControlPlaneEnv } from '../src/worker.ts'

const origin = 'https://app.clinarc.test'
const now = Math.floor(Date.now() / 1000)
const webhookSecret = 'whsec_commerce_fixture'

const commerceEnv: CommerceEnv = {
  STRIPE_SECRET_KEY: 'sk_test_fixture',
  STRIPE_PRICE_INDIVIDUAL_MONTH: 'price_indmonth01',
  STRIPE_PRICE_INDIVIDUAL_YEAR: 'price_indyear01',
  STRIPE_PRICE_TEAM_YEAR: 'price_teamyear01',
  STRIPE_PRICE_STUDY: 'price_study0001',
  CHECKOUT_CODE_SEAL_KEY: randomBytes(32).toString('base64')
}

type SentEmail = Parameters<EmailSendBinding['send']>[0]

/** Fake Cloudflare `send_email` binding that records what it was asked to send. */
function fakeEmail(fail = false): EmailSendBinding & { sent: SentEmail[] } {
  const sent: SentEmail[] = []
  return {
    sent,
    async send(message) {
      if (fail)
        throw Object.assign(new Error('domain not onboarded'), {
          code: 'E_SENDER_DOMAIN_NOT_AVAILABLE'
        })
      sent.push(message)
      return { messageId: `msg_${sent.length}` }
    }
  }
}

function database(): LocalSqliteD1Adapter {
  const db = new LocalSqliteD1Adapter(':memory:')
  db.applyMigrations(join(import.meta.dirname, '../migrations'))
  return db
}

interface Call {
  url: string
  init: RequestInit
}

/** Fake Stripe. Sessions are keyed by ID; created sessions are recorded. */
function fakeServices(sessions: Record<string, Record<string, unknown>>): {
  fetchFn: typeof fetch
  calls: Call[]
} {
  const calls: Call[] = []
  const fetchFn = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input)
    calls.push({ url, init })
    if (url === 'https://api.stripe.com/v1/checkout/sessions') {
      return Response.json({
        id: 'cs_test_created01',
        url: 'https://checkout.stripe.com/c/pay/cs_test_created01'
      })
    }
    const match = /\/v1\/checkout\/sessions\/([^?]+)/.exec(url)
    if (match) {
      const session = sessions[decodeURIComponent(match[1])]
      return session
        ? Response.json(session)
        : Response.json({ error: { message: 'No such session' } }, { status: 404 })
    }
    if (url === 'https://api.stripe.com/v1/billing_portal/sessions') {
      return Response.json({ url: 'https://billing.stripe.com/p/session/test_portal' })
    }
    return new Response('unexpected', { status: 500 })
  }) as typeof fetch
  return { fetchFn, calls }
}

function subscriptionSession(
  id: string,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    id,
    object: 'checkout.session',
    status: 'complete',
    payment_status: 'paid',
    mode: 'subscription',
    customer: 'cus_team01',
    customer_details: { email: 'qa.lead@biotech.example' },
    metadata: { clinarc_plan: 'team', clinarc_seats: '4' },
    subscription: {
      id: 'sub_team01',
      object: 'subscription',
      customer: 'cus_team01',
      status: 'active',
      current_period_end: now + 365 * 86400,
      items: { has_more: false, data: [{ quantity: 4, current_period_end: now + 365 * 86400 }] }
    },
    ...overrides
  }
}

test('checkout requests are validated against the plan catalog', () => {
  assert.deepEqual(parseCheckoutRequest({ plan: 'team', interval: 'year', seats: '5' }), {
    plan: 'team',
    interval: 'year',
    seats: 5
  })
  assert.equal(
    parseCheckoutRequest({ plan: 'team', interval: 'year', seats: '2' }),
    'INVALID_SEATS'
  )
  assert.equal(
    parseCheckoutRequest({ plan: 'individual', interval: 'year', seats: '2' }),
    'INVALID_SEATS'
  )
  assert.equal(parseCheckoutRequest({ plan: 'gold', interval: 'year' }), 'INVALID_PLAN')
  assert.equal(parseCheckoutRequest({ plan: 'team', interval: 'week' }), 'INVALID_INTERVAL')
  assert.equal(
    parseCheckoutRequest({ plan: 'individual', interval: 'month', email: 'no' }),
    'INVALID_EMAIL'
  )
  assert.deepEqual(parseCheckoutRequest({ plan: 'study' }), {
    plan: 'study',
    interval: 'year',
    seats: 5
  })
})

test('checkout session carries plan, seats, trial and promotion codes', async () => {
  const { fetchFn, calls } = fakeServices({})
  const url = await createCheckoutSession(
    commerceEnv,
    origin,
    { plan: 'individual', interval: 'month', seats: 1, email: 'writer@example.org' },
    fetchFn
  )
  assert.equal(url, 'https://checkout.stripe.com/c/pay/cs_test_created01')
  const form = new URLSearchParams(String(calls[0].init.body))
  assert.equal(form.get('mode'), 'subscription')
  assert.equal(form.get('line_items[0][price]'), 'price_indmonth01')
  assert.equal(form.get('subscription_data[trial_period_days]'), '14')
  assert.equal(form.get('allow_promotion_codes'), 'true')
  assert.equal(form.get('customer_email'), 'writer@example.org')
  assert.equal(
    form.get('success_url'),
    `${origin}/v1/checkout/return?session_id={CHECKOUT_SESSION_ID}`
  )
  assert.equal(
    (calls[0].init.headers as Record<string, string>).authorization,
    'Bearer sk_test_fixture'
  )

  await assert.rejects(
    createCheckoutSession(
      commerceEnv,
      origin,
      { plan: 'team', interval: 'month', seats: 3 },
      fetchFn
    ),
    /PLAN_NOT_AVAILABLE/
  )
  await assert.rejects(
    createCheckoutSession({}, origin, { plan: 'team', interval: 'year', seats: 3 }, fetchFn),
    /CHECKOUT_NOT_CONFIGURED/
  )
})

test('fulfilment creates the subscription and a redeemable code once, and emails it from support@clinarc.io', async () => {
  const db = database()
  const { fetchFn } = fakeServices({ cs_test_team01: subscriptionSession('cs_test_team01') })
  const EMAIL = fakeEmail()
  const env = { ...commerceEnv, EMAIL }
  const first = await fulfilCheckoutSession(env, db, 'cs_test_team01', now, fetchFn)
  assert.equal(first.status, 'fulfilled')
  assert.equal(first.seats, 4)
  assert.equal(first.emailStatus, 'sent')
  assert.match(first.activationCode ?? '', /^CLINARC-ACT-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/)

  const code = await db
    .prepare(
      'SELECT subscription_id, max_seats FROM seat_activation_codes WHERE code_hash_sha256 = ?1'
    )
    .bind(hashActivationCode(first.activationCode!))
    .first<{ subscription_id: string; max_seats: number }>()
  assert.deepEqual({ ...code }, { subscription_id: 'sub_team01', max_seats: 4 })
  const sub = await db
    .prepare('SELECT status, customer_id FROM subscriptions WHERE subscription_id = ?1')
    .bind('sub_team01')
    .first()
  assert.deepEqual({ ...sub }, { status: 'active', customer_id: 'cus_team01' })

  assert.equal(EMAIL.sent.length, 1)
  const [payload] = EMAIL.sent
  assert.deepEqual(payload.from, { email: 'support@clinarc.io', name: 'ClinArc' })
  assert.equal(payload.to, 'qa.lead@biotech.example')
  assert.equal(payload.replyTo, 'support@clinarc.io')
  assert.ok(payload.text?.includes(first.activationCode!))

  // Webhook retries and the return page reuse the same fulfilment and code.
  const again = await fulfilCheckoutSession(env, db, 'cs_test_team01', now + 60, fetchFn)
  assert.equal(again.activationCode, first.activationCode)
  assert.equal(EMAIL.sent.length, 1)
  const codes = await db
    .prepare('SELECT COUNT(*) AS n FROM seat_activation_codes')
    .first<{ n: number }>()
  assert.equal(codes?.n, 1)

  // The code is no longer revealed after 24 hours, and no customer email is stored.
  const later = await fulfilCheckoutSession(env, db, 'cs_test_team01', now + 25 * 3600, fetchFn)
  assert.equal(later.activationCode, undefined)
  const row = JSON.stringify(await db.prepare('SELECT * FROM checkout_fulfilments').first())
  assert.equal(row.includes('qa.lead@biotech.example'), false)
  assert.equal(row.includes(first.activationCode!), false)
})

test('the code is still issued when email is not configured or the send fails', async () => {
  const sessions = {
    cs_test_noemail: subscriptionSession('cs_test_noemail', {
      subscription: { ...(subscriptionSession('x').subscription as object), id: 'sub_noemail' }
    }),
    cs_test_failed: subscriptionSession('cs_test_failed', {
      subscription: { ...(subscriptionSession('x').subscription as object), id: 'sub_failed' }
    })
  }
  const { fetchFn } = fakeServices(sessions)
  const db = database()
  const off = await fulfilCheckoutSession(commerceEnv, db, 'cs_test_noemail', now, fetchFn)
  assert.equal(off.emailStatus, 'not_configured')
  assert.ok(off.activationCode)
  const failed = await fulfilCheckoutSession(
    { ...commerceEnv, EMAIL: fakeEmail(true), EMAIL_FROM: 'Support <help@clinarc.io>' },
    db,
    'cs_test_failed',
    now,
    fetchFn
  )
  assert.equal(failed.emailStatus, 'failed')
  assert.ok(failed.activationCode)
})

test('unfinished or unpaid sessions do not issue codes; a study pass is a fixed-term entitlement', async () => {
  const db = database()
  const { fetchFn } = fakeServices({
    cs_test_open01: subscriptionSession('cs_test_open01', { status: 'open' }),
    cs_test_unpaid1: subscriptionSession('cs_test_unpaid1', { payment_status: 'unpaid' }),
    cs_test_study01: {
      id: 'cs_test_study01',
      status: 'complete',
      payment_status: 'paid',
      mode: 'payment',
      customer: 'cus_study01',
      customer_details: {},
      metadata: { clinarc_plan: 'study', clinarc_seats: '5' },
      subscription: null
    }
  })
  assert.equal(
    (await fulfilCheckoutSession(commerceEnv, db, 'cs_test_open01', now, fetchFn)).status,
    'pending'
  )
  assert.equal(
    (await fulfilCheckoutSession(commerceEnv, db, 'cs_test_unpaid1', now, fetchFn)).status,
    'not_paid'
  )
  const pass = await fulfilCheckoutSession(commerceEnv, db, 'cs_test_study01', now, fetchFn)
  assert.equal(pass.status, 'fulfilled')
  assert.equal(pass.seats, 5)
  assert.equal(pass.emailStatus, 'no_address')
  const sub = await db
    .prepare(
      "SELECT status, current_period_end_sec FROM subscriptions WHERE subscription_id LIKE 'pass_%'"
    )
    .first<{ status: string; current_period_end_sec: number }>()
  assert.equal(sub?.status, 'active')
  assert.equal(sub?.current_period_end_sec, now + 365 * 86400)
})

test('sealed codes are bound to their checkout session', () => {
  const key = randomBytes(32)
  const sealed = sealCode('CLINARC-ACT-AAAA-BBBB-CCCC', key, 'cs_test_a')
  assert.equal(unsealCode(sealed, key, 'cs_test_a'), 'CLINARC-ACT-AAAA-BBBB-CCCC')
  assert.throws(() => unsealCode(sealed, key, 'cs_test_b'))
})

test('worker: pricing page, checkout redirect, webhook fulfilment, code page, activation, seat sync and portal', async (t) => {
  const db = database()
  const keys = generatePinnedEd25519KeyPairPem()
  const env: ControlPlaneEnv = {
    ...commerceEnv,
    CONTROL_PLANE_DB: db,
    ED25519_PRIVATE_KEY_PEM: keys.privateKeyPem,
    REQUIRE_PINNED_ED25519: '1',
    STRIPE_WEBHOOK_SECRET: webhookSecret
  }
  const services = fakeServices({ cs_test_team01: subscriptionSession('cs_test_team01') })
  const realFetch = globalThis.fetch
  globalThis.fetch = services.fetchFn
  t.after(() => {
    globalThis.fetch = realFetch
  })
  const worker = createControlPlaneWorker()
  const call = (path: string, init?: RequestInit): Promise<Response> =>
    worker.fetch(new Request(`${origin}${path}`, init), env)

  // Pricing page lists purchasable plans with a strict CSP.
  const pricing = await call('/pricing')
  assert.equal(pricing.status, 200)
  assert.match(pricing.headers.get('content-security-policy') ?? '', /default-src 'none'/)
  const html = await pricing.text()
  assert.match(html, /Start 14-day free trial/)
  assert.match(html, /£1,490/)
  const unconfigured = await worker.fetch(new Request(`${origin}/pricing`), {})
  assert.match(await unconfigured.text(), /Online purchase is not available yet/)

  // Form posts redirect to Stripe Checkout.
  const redirect = await call('/v1/checkout/session', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'plan=team&interval=year&seats=4'
  })
  assert.equal(redirect.status, 303)
  assert.equal(
    redirect.headers.get('location'),
    'https://checkout.stripe.com/c/pay/cs_test_created01'
  )

  // Signed checkout.session.completed fulfils the purchase.
  const raw = JSON.stringify({
    id: 'evt_checkout01',
    type: 'checkout.session.completed',
    created: now,
    data: { object: { id: 'cs_test_team01', object: 'checkout.session' } }
  })
  const sign = (body: string): string =>
    `t=${now},v1=${createHmac('sha256', webhookSecret).update(`${now}.${body}`).digest('hex')}`
  const hook = await call('/v1/webhooks/stripe', {
    method: 'POST',
    headers: { 'stripe-signature': sign(raw) },
    body: raw
  })
  assert.equal(hook.status, 200)
  assert.equal((await hook.json()).fulfilment, 'fulfilled')

  // The return page shows the same code and a desktop deep link.
  const ret = await call('/v1/checkout/return?session_id=cs_test_team01')
  const page = await ret.text()
  const code = /CLINARC-ACT-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}/.exec(page)?.[0]
  assert.ok(code)
  assert.match(page, new RegExp(`clinarc://activate\\?code=${code}`))

  // The code activates a desktop seat.
  const fingerprint = 'a'.repeat(64)
  const activate = await call('/v1/licenses/activate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      activationCode: code,
      deviceFingerprintSha256: fingerprint,
      appVersion: '0.1.0'
    })
  })
  assert.equal(activate.status, 200, await activate.clone().text())
  const activated = await activate.json()
  assert.equal(activated.subscriptionId, 'sub_team01')

  // Adding seats in the customer portal raises the code's seat limit.
  const updated = JSON.stringify({
    id: 'evt_seats01',
    type: 'customer.subscription.updated',
    created: now + 10,
    data: {
      object: {
        id: 'sub_team01',
        object: 'subscription',
        customer: 'cus_team01',
        status: 'active',
        current_period_end: now + 365 * 86400,
        items: { has_more: false, data: [{ quantity: 7, current_period_end: now + 365 * 86400 }] }
      }
    }
  })
  assert.equal(
    (
      await call('/v1/webhooks/stripe', {
        method: 'POST',
        headers: { 'stripe-signature': sign(updated) },
        body: updated
      })
    ).status,
    200
  )
  const seats = await db
    .prepare('SELECT max_seats FROM seat_activation_codes WHERE code_hash_sha256 = ?1')
    .bind(hashActivationCode(code!))
    .first<{ max_seats: number }>()
  assert.equal(seats?.max_seats, 7)

  // Only the activated seat can open the customer portal.
  const portal = (fp: string): Promise<Response> =>
    call('/v1/billing/portal', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        subscriptionId: 'sub_team01',
        seatId: activated.seatId,
        deviceFingerprintSha256: fp
      })
    })
  const ok = await portal(fingerprint)
  assert.equal(ok.status, 200)
  assert.equal((await ok.json()).url, 'https://billing.stripe.com/p/session/test_portal')
  assert.equal((await portal('b'.repeat(64))).status, 403)
})
