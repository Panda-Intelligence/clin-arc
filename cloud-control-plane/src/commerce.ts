// Self-serve purchase loop: plan catalog → Stripe Checkout → automatic seat activation code →
// email from support@clinarc.io → desktop activation; plus the Stripe customer portal.
//
// Data minimisation: the control plane stores no customer email, name or address. Stripe holds
// billing identity; we keep the subscription/customer IDs the license contract already uses, and
// the activation code only AES-GCM-sealed for the one post-payment page (24 h).

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { generateSeatActivationCodeToken } from './control-plane-core.ts'
import type { D1DatabaseLike } from './d1-r2-storage.ts'
import { normalizeStripeSubscription, stripeSubscriptionQuantity } from './stripe-events.ts'

export type PlanId = 'individual' | 'team' | 'study'
export type BillingInterval = 'month' | 'year'

export interface CommerceEnv {
  /** Stripe secret key (sk_live_… / sk_test_…). Checkout is disabled without it. */
  readonly STRIPE_SECRET_KEY?: string
  readonly STRIPE_PRICE_INDIVIDUAL_MONTH?: string
  readonly STRIPE_PRICE_INDIVIDUAL_YEAR?: string
  readonly STRIPE_PRICE_TEAM_MONTH?: string
  readonly STRIPE_PRICE_TEAM_YEAR?: string
  /** One-time price for a 12-month per-study pass. */
  readonly STRIPE_PRICE_STUDY?: string
  /** '1' when Stripe Tax is set up on the account. */
  readonly STRIPE_AUTOMATIC_TAX?: '0' | '1'
  /** 32 random bytes, base64. Seals activation codes for the post-payment page. */
  readonly CHECKOUT_CODE_SEAL_KEY?: string
  /**
   * Cloudflare Email Service `send_email` binding. Without it codes are shown on the
   * post-payment page only.
   */
  readonly EMAIL?: EmailSendBinding
  /** Sender, default "ClinArc <support@clinarc.io>". */
  readonly EMAIL_FROM?: string
  /** Where customers download the desktop app, included in the activation email. */
  readonly DOWNLOAD_URL?: string
}

/** The part of Cloudflare's `send_email` binding this Worker uses. */
export interface EmailSendBinding {
  send(message: {
    from: string | { email: string; name: string }
    to: string | string[]
    subject: string
    text?: string
    html?: string
    replyTo?: string
  }): Promise<{ messageId: string }>
}

const DEFAULT_SENDER = { email: 'support@clinarc.io', name: 'ClinArc' }

/** Accepts "ClinArc <support@clinarc.io>" or a bare address. */
function parseSender(value: string | undefined): { email: string; name: string } | string {
  const v = value?.trim()
  if (!v) return DEFAULT_SENDER
  const named = /^(.+?)\s*<([^<>\s]+@[^<>\s]+)>$/.exec(v)
  return named ? { name: named[1].replace(/^"|"$/g, ''), email: named[2] } : v
}

export interface PlanDefinition {
  readonly id: PlanId
  readonly name: string
  readonly summary: string
  readonly mode: 'subscription' | 'payment'
  readonly minSeats: number
  readonly maxSeats: number
  readonly trialDays?: number
  /** Display prices in GBP; the Stripe price is authoritative at checkout. */
  readonly displayGbp: Partial<Record<BillingInterval | 'once', number>>
}

// Mirrors docs/clinarc/pricing-research.md. Founding-customer discounts are Stripe promotion codes.
export const PLANS: Readonly<Record<PlanId, PlanDefinition>> = {
  individual: {
    id: 'individual',
    name: 'Individual',
    summary: 'One reviewer. Unlimited documents and QA report exports. 14-day free trial.',
    mode: 'subscription',
    minSeats: 1,
    maxSeats: 1,
    trialDays: 14,
    displayGbp: { month: 69, year: 690 }
  },
  team: {
    id: 'team',
    name: 'Team',
    summary: '3–15 reviewers. Shared review practice, study design workspace, comparator search.',
    mode: 'subscription',
    minSeats: 3,
    maxSeats: 15,
    displayGbp: { month: 149, year: 1490 }
  },
  study: {
    id: 'study',
    name: 'Per-study pass',
    summary: 'One study for 12 months, up to 5 reviewers, all amendments included.',
    mode: 'payment',
    minSeats: 5,
    maxSeats: 5,
    displayGbp: { once: 1950 }
  }
}

export const STUDY_PASS_DAYS = 365
export const ACTIVATION_CODE_TTL_DAYS = 90
const REVEAL_SECONDS = 24 * 3600
const STRIPE_API = 'https://api.stripe.com/v1'
const SESSION_RE = /^cs_(?:test_|live_)?[A-Za-z0-9_]{4,200}$/
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/

export function priceIdFor(
  env: CommerceEnv,
  plan: PlanId,
  interval: BillingInterval
): string | undefined {
  const key = (
    plan === 'study'
      ? 'STRIPE_PRICE_STUDY'
      : `STRIPE_PRICE_${plan.toUpperCase()}_${interval.toUpperCase()}`
  ) as `STRIPE_PRICE_${string}` & keyof CommerceEnv
  const raw = env[key]
  const value = typeof raw === 'string' ? raw.trim() : undefined
  return value && /^price_[A-Za-z0-9]{4,100}$/.test(value) ? value : undefined
}

export function checkoutConfigured(env: CommerceEnv): boolean {
  return Boolean(env.STRIPE_SECRET_KEY?.trim() && sealKey(env))
}

function sealKey(env: CommerceEnv): Buffer | undefined {
  const raw = env.CHECKOUT_CODE_SEAL_KEY?.trim()
  if (!raw) return undefined
  const key = Buffer.from(raw, 'base64')
  return key.length === 32 ? key : undefined
}

export function sealCode(code: string, key: Buffer, aad: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(aad))
  const body = Buffer.concat([cipher.update(code, 'utf8'), cipher.final()])
  return [iv, cipher.getAuthTag(), body].map((b) => b.toString('base64')).join('.')
}

export function unsealCode(sealed: string, key: Buffer, aad: string): string {
  const [iv, tag, body] = sealed.split('.').map((part) => Buffer.from(part, 'base64'))
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAAD(Buffer.from(aad))
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8')
}

async function stripe(
  env: CommerceEnv,
  fetchFn: typeof fetch,
  method: 'GET' | 'POST',
  path: string,
  form?: Record<string, string>
): Promise<Record<string, unknown>> {
  const response = await fetchFn(`${STRIPE_API}${path}`, {
    method,
    redirect: 'error',
    headers: {
      authorization: `Bearer ${env.STRIPE_SECRET_KEY?.trim()}`,
      ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {})
    },
    ...(form ? { body: new URLSearchParams(form).toString() } : {})
  })
  const json = (await response.json().catch(() => ({}))) as Record<string, unknown>
  if (!response.ok) {
    const message =
      typeof json.error === 'object' && json.error && 'message' in json.error
        ? String((json.error as { message: unknown }).message)
        : `HTTP_${response.status}`
    throw new Error(`STRIPE_ERROR: ${message}`)
  }
  return json
}

export interface CheckoutRequest {
  readonly plan: PlanId
  readonly interval: BillingInterval
  readonly seats: number
  readonly email?: string
}

export function parseCheckoutRequest(input: Record<string, unknown>): CheckoutRequest | string {
  const plan = input.plan
  if (plan !== 'individual' && plan !== 'team' && plan !== 'study') return 'INVALID_PLAN'
  const definition = PLANS[plan]
  const interval = plan === 'study' ? 'year' : input.interval
  if (interval !== 'month' && interval !== 'year') return 'INVALID_INTERVAL'
  const seats = Number(input.seats ?? definition.minSeats)
  if (!Number.isSafeInteger(seats) || seats < definition.minSeats || seats > definition.maxSeats)
    return 'INVALID_SEATS'
  const email = typeof input.email === 'string' ? input.email.trim() : ''
  if (email && !EMAIL_RE.test(email)) return 'INVALID_EMAIL'
  return { plan, interval, seats, ...(email ? { email } : {}) }
}

/** Creates a Stripe Checkout Session and returns its hosted URL. */
export async function createCheckoutSession(
  env: CommerceEnv,
  origin: string,
  request: CheckoutRequest,
  fetchFn: typeof fetch = fetch
): Promise<string> {
  if (!checkoutConfigured(env)) throw new Error('CHECKOUT_NOT_CONFIGURED')
  const plan = PLANS[request.plan]
  const price = priceIdFor(env, request.plan, request.interval)
  if (!price) throw new Error('PLAN_NOT_AVAILABLE')
  const form: Record<string, string> = {
    mode: plan.mode,
    'line_items[0][price]': price,
    'line_items[0][quantity]': String(request.seats),
    success_url: `${origin}/v1/checkout/return?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/pricing?checkout=cancelled`,
    allow_promotion_codes: 'true',
    billing_address_collection: 'required',
    'tax_id_collection[enabled]': 'true',
    'metadata[clinarc_plan]': plan.id,
    'metadata[clinarc_seats]': String(request.seats)
  }
  if (env.STRIPE_AUTOMATIC_TAX === '1') form['automatic_tax[enabled]'] = 'true'
  if (request.email) form.customer_email = request.email
  if (plan.mode === 'subscription') {
    form['subscription_data[metadata][clinarc_plan]'] = plan.id
    if (plan.trialDays) form['subscription_data[trial_period_days]'] = String(plan.trialDays)
  } else {
    form.customer_creation = 'always'
  }
  const session = await stripe(env, fetchFn, 'POST', '/checkout/sessions', form)
  if (typeof session.url !== 'string' || !session.url.startsWith('https://checkout.stripe.com/'))
    throw new Error('STRIPE_ERROR: unexpected checkout URL')
  return session.url
}

export interface Fulfilment {
  readonly status: 'fulfilled' | 'pending' | 'not_paid'
  readonly planId?: PlanId
  readonly seats?: number
  /** Present only within the reveal window. */
  readonly activationCode?: string
  readonly emailStatus?: 'sent' | 'not_configured' | 'failed' | 'no_address'
}

interface FulfilmentRow {
  subscription_id: string
  plan_id: PlanId
  seats: number
  code_ciphertext: string
  reveal_until_sec: number
  email_status: Fulfilment['emailStatus']
}

async function readFulfilment(
  db: D1DatabaseLike,
  key: Buffer,
  sessionId: string,
  nowSec: number
): Promise<Fulfilment | undefined> {
  const row = await db
    .prepare(
      'SELECT subscription_id, plan_id, seats, code_ciphertext, reveal_until_sec, email_status FROM checkout_fulfilments WHERE checkout_session_id = ?1'
    )
    .bind(sessionId)
    .first<FulfilmentRow>()
  if (!row) return undefined
  return {
    status: 'fulfilled',
    planId: row.plan_id,
    seats: row.seats,
    emailStatus: row.email_status,
    ...(nowSec < row.reveal_until_sec
      ? { activationCode: unsealCode(row.code_ciphertext, key, sessionId) }
      : {})
  }
}

/**
 * Idempotently turns a completed Checkout Session into an entitled subscription and a seat
 * activation code. Called by both the Stripe webhook and the post-payment page, so a delayed
 * webhook never leaves a customer without a code.
 */
export async function fulfilCheckoutSession(
  env: CommerceEnv,
  db: D1DatabaseLike,
  sessionId: string,
  nowSec: number,
  fetchFn: typeof fetch = fetch
): Promise<Fulfilment> {
  if (!SESSION_RE.test(sessionId)) throw new Error('INVALID_CHECKOUT_SESSION_ID')
  const key = sealKey(env)
  if (!env.STRIPE_SECRET_KEY?.trim() || !key) throw new Error('CHECKOUT_NOT_CONFIGURED')
  const existing = await readFulfilment(db, key, sessionId, nowSec)
  if (existing) return existing

  const session = await stripe(
    env,
    fetchFn,
    'GET',
    `/checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=subscription`
  )
  if (session.status !== 'complete') return { status: 'pending' }
  if (session.payment_status !== 'paid' && session.payment_status !== 'no_payment_required')
    return { status: 'not_paid' }
  const metadata = (session.metadata ?? {}) as Record<string, unknown>
  const planId = metadata.clinarc_plan
  if (planId !== 'individual' && planId !== 'team' && planId !== 'study')
    throw new Error('CHECKOUT_NOT_CLINARC')
  const plan = PLANS[planId]
  const customerId = typeof session.customer === 'string' ? session.customer : undefined
  if (!customerId || !/^cus_[A-Za-z0-9_]{1,128}$/.test(customerId))
    throw new Error('CHECKOUT_CUSTOMER_MISSING')

  let subscriptionId: string
  let status: 'trialing' | 'active' | 'past_due' | 'canceled'
  let periodEnd: number
  let seats = Number(metadata.clinarc_seats)
  if (plan.mode === 'subscription') {
    const normalized = normalizeStripeSubscription(session.subscription)
    if (!normalized || normalized.customerId !== customerId)
      throw new Error('CHECKOUT_SUBSCRIPTION_INVALID')
    subscriptionId = normalized.subscriptionId
    status = normalized.status
    periodEnd = normalized.currentPeriodEndSec
    seats = stripeSubscriptionQuantity(session.subscription) ?? seats
  } else {
    // A one-time pass is a fixed-term entitlement under a synthetic subscription ID.
    subscriptionId = `pass_${createHash('sha256').update(sessionId).digest('hex').slice(0, 24)}`
    status = 'active'
    periodEnd = nowSec + STUDY_PASS_DAYS * 86400
  }
  if (!Number.isSafeInteger(seats) || seats < 1 || seats > 500) throw new Error('INVALID_SEATS')

  const token = generateSeatActivationCodeToken()
  const nowIso = new Date(nowSec * 1000).toISOString()
  const sealed = sealCode(token.activationCode, key, sessionId)
  const results = await db.batch([
    db
      .prepare(
        `INSERT INTO subscriptions (subscription_id, customer_id, status, current_period_end_sec, updated_at_iso)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(subscription_id) DO NOTHING`
      )
      .bind(subscriptionId, customerId, status, periodEnd, nowIso),
    db
      .prepare(
        `INSERT INTO checkout_fulfilments
           (checkout_session_id, subscription_id, plan_id, seats, code_hash_sha256, code_ciphertext,
            reveal_until_sec, email_status, created_at_sec)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'not_configured', ?8)
         ON CONFLICT(checkout_session_id) DO NOTHING`
      )
      .bind(
        sessionId,
        subscriptionId,
        plan.id,
        seats,
        token.codeHashSha256,
        sealed,
        nowSec + REVEAL_SECONDS,
        nowSec
      ),
    db
      .prepare(
        `INSERT INTO seat_activation_codes
           (code_hash_sha256, code_prefix, subscription_id, max_seats, redeemed_seats, expires_at_sec, revoked, created_at_sec)
         SELECT ?1, ?2, ?3, ?4, 0, ?5, 0, ?6
         WHERE (SELECT code_hash_sha256 FROM checkout_fulfilments WHERE checkout_session_id = ?7) = ?1`
      )
      .bind(
        token.codeHashSha256,
        token.codePrefix,
        subscriptionId,
        seats,
        nowSec + ACTIVATION_CODE_TTL_DAYS * 86400,
        nowSec,
        sessionId
      )
  ])
  const inserted = (results[1]?.meta?.changes ?? 0) > 0
  if (!inserted) {
    // A concurrent fulfilment (webhook vs return page) won the race; show its result.
    const winner = await readFulfilment(db, key, sessionId, nowSec)
    if (!winner) throw new Error('CHECKOUT_FULFILMENT_FAILED')
    return winner
  }

  const details = (session.customer_details ?? {}) as Record<string, unknown>
  const email =
    typeof details.email === 'string' && EMAIL_RE.test(details.email) ? details.email : undefined
  const emailStatus = !email
    ? 'no_address'
    : await sendActivationEmail(env, email, {
        activationCode: token.activationCode,
        plan,
        seats,
        sessionId
      })
  await db
    .prepare('UPDATE checkout_fulfilments SET email_status = ?1 WHERE checkout_session_id = ?2')
    .bind(emailStatus, sessionId)
    .run()
  return {
    status: 'fulfilled',
    planId: plan.id,
    seats,
    activationCode: token.activationCode,
    emailStatus
  }
}

export function activationDeepLink(code: string): string {
  return `clinarc://activate?code=${encodeURIComponent(code)}`
}

async function sendActivationEmail(
  env: CommerceEnv,
  to: string,
  input: { activationCode: string; plan: PlanDefinition; seats: number; sessionId: string }
): Promise<'sent' | 'not_configured' | 'failed'> {
  if (!env.EMAIL) return 'not_configured'
  const download = env.DOWNLOAD_URL?.trim()
  const lines = [
    `Thank you for choosing ClinArc (${input.plan.name}${input.seats > 1 ? `, ${input.seats} seats` : ''}).`,
    '',
    `Your activation code: ${input.activationCode}`,
    '',
    ...(download
      ? [`1. Download ClinArc: ${download}`]
      : ["1. Install ClinArc on each reviewer's computer."]),
    '2. Open ClinArc, choose the license button in the top bar, and enter the code.',
    `   Or open this link on a computer with ClinArc installed: ${activationDeepLink(input.activationCode)}`,
    `3. The same code activates up to ${input.seats} computer${input.seats > 1 ? 's' : ''}. It expires in ${ACTIVATION_CODE_TTL_DAYS} days if unused.`,
    '',
    'Your documents never leave your computer. ClinArc is QA review support; it does not replace clinical review.',
    '',
    'Questions: reply to this email or write to support@clinarc.io.',
    '— ClinArc'
  ]
  // Sent once per Checkout Session: only the request that inserted the fulfilment row (webhook
  // or return page, whichever wins) reaches this point.
  try {
    await env.EMAIL.send({
      from: parseSender(env.EMAIL_FROM),
      to,
      replyTo: 'support@clinarc.io',
      subject: 'Your ClinArc activation code',
      text: lines.join('\n')
    })
    return 'sent'
  } catch {
    return 'failed'
  }
}

/** Keeps the activation code's seat limit in line with the subscription quantity. */
export async function syncSeatQuantity(
  db: D1DatabaseLike,
  subscriptionId: string,
  quantity: number | undefined
): Promise<void> {
  if (quantity === undefined || quantity < 1 || quantity > 500) return
  await db.batch([
    db
      .prepare(
        `UPDATE seat_activation_codes SET max_seats = ?1
         WHERE code_hash_sha256 IN (SELECT code_hash_sha256 FROM checkout_fulfilments WHERE subscription_id = ?2)`
      )
      .bind(quantity, subscriptionId),
    db
      .prepare('UPDATE checkout_fulfilments SET seats = ?1 WHERE subscription_id = ?2')
      .bind(quantity, subscriptionId)
  ])
}

/**
 * Creates a Stripe customer-portal session for a desktop that proves it holds an activated seat
 * of the subscription (same proof as lease refresh).
 */
export async function createBillingPortalSession(
  env: CommerceEnv,
  db: D1DatabaseLike,
  origin: string,
  proof: { subscriptionId: string; seatId: string; deviceFingerprintSha256: string },
  fetchFn: typeof fetch = fetch
): Promise<string> {
  if (!env.STRIPE_SECRET_KEY?.trim()) throw new Error('CHECKOUT_NOT_CONFIGURED')
  const row = await db
    .prepare(
      `SELECT s.customer_id AS customer_id FROM activated_device_seats d
       JOIN subscriptions s ON s.subscription_id = d.subscription_id
       WHERE d.seat_id = ?1 AND d.subscription_id = ?2 AND d.device_fingerprint_sha256 = ?3`
    )
    .bind(proof.seatId, proof.subscriptionId, proof.deviceFingerprintSha256)
    .first<{ customer_id: string }>()
  if (!row) throw new Error('SEAT_NOT_FOUND')
  if (!/^cus_[A-Za-z0-9_]{1,128}$/.test(row.customer_id)) throw new Error('BILLING_NOT_SELF_SERVE')
  const portal = await stripe(env, fetchFn, 'POST', '/billing_portal/sessions', {
    customer: row.customer_id,
    return_url: `${origin}/pricing?portal=returned`
  })
  if (typeof portal.url !== 'string' || !portal.url.startsWith('https://billing.stripe.com/'))
    throw new Error('STRIPE_ERROR: unexpected portal URL')
  return portal.url
}
