import type { SubscriptionStatus } from './control-plane-core.ts'

export interface NormalizedStripeSubscriptionEvent {
  readonly id: string
  readonly type: string
  readonly createdSec: number
  readonly data: {
    readonly subscriptionId: string
    readonly customerId: string
    readonly status: SubscriptionStatus
    readonly currentPeriodEndSec: number
  }
}

export type StripeEventParseResult =
  | { readonly ok: true; readonly event: NormalizedStripeSubscriptionEvent }
  | { readonly ok: true; readonly ignored: true }
  | { readonly ok: false; readonly error: 'INVALID_STRIPE_EVENT' }

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function timestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/** Only subscription lifecycle events are authoritative for license state.
 * Checkout/invoice notifications do not contain the complete subscription and
 * are acknowledged without guessing an entitlement or fetching arbitrary URLs.
 */
export function parseStripeSubscriptionEvent(rawBody: string): StripeEventParseResult {
  const invalid = { ok: false, error: 'INVALID_STRIPE_EVENT' } as const
  let candidate: unknown
  try {
    candidate = JSON.parse(rawBody)
  } catch {
    return invalid
  }
  if (
    !record(candidate) ||
    typeof candidate.id !== 'string' ||
    !/^evt_[A-Za-z0-9_]{1,128}$/.test(candidate.id) ||
    typeof candidate.type !== 'string' ||
    !timestamp(candidate.created) ||
    !record(candidate.data) ||
    !record(candidate.data.object)
  )
    return invalid
  if (
    ![
      'customer.subscription.created',
      'customer.subscription.updated',
      'customer.subscription.deleted',
      'customer.subscription.paused',
      'customer.subscription.resumed'
    ].includes(candidate.type)
  ) {
    return { ok: true, ignored: true }
  }
  const normalized = normalizeStripeSubscription(
    candidate.data.object,
    candidate.type === 'customer.subscription.deleted'
  )
  if (!normalized) return invalid
  return {
    ok: true,
    event: {
      id: candidate.id,
      type: candidate.type,
      createdSec: candidate.created,
      data: normalized
    }
  }
}

/** Seat quantity of a subscription with a single licensed item, or undefined if unclear. */
export function stripeSubscriptionQuantity(subscription: unknown): number | undefined {
  if (
    !record(subscription) ||
    !record(subscription.items) ||
    !Array.isArray(subscription.items.data)
  )
    return undefined
  const items = subscription.items.data
  if (items.length !== 1 || !record(items[0])) return undefined
  const quantity = items[0].quantity
  return typeof quantity === 'number' && Number.isSafeInteger(quantity) && quantity >= 1
    ? quantity
    : undefined
}

/**
 * Maps a Stripe subscription object to the four license states. Shared by webhook events and by
 * checkout fulfilment, which retrieves the subscription from the Stripe API.
 */
export function normalizeStripeSubscription(
  subscription: unknown,
  deleted = false
): NormalizedStripeSubscriptionEvent['data'] | null {
  if (!record(subscription)) return null
  const customer =
    typeof subscription.customer === 'string'
      ? subscription.customer
      : record(subscription.customer)
        ? subscription.customer.id
        : null
  if (
    subscription.object !== 'subscription' ||
    typeof subscription.id !== 'string' ||
    !/^sub_[A-Za-z0-9_]{1,128}$/.test(subscription.id) ||
    typeof customer !== 'string' ||
    !/^cus_[A-Za-z0-9_]{1,128}$/.test(customer) ||
    typeof subscription.status !== 'string'
  )
    return null
  const statuses: Readonly<Record<string, SubscriptionStatus>> = {
    active: 'active',
    trialing: 'trialing',
    past_due: 'past_due',
    canceled: 'canceled',
    // The existing signed-lease contract has four states. All additional Stripe
    // non-entitled states map to its revoked state, never active or grace.
    incomplete: 'canceled',
    incomplete_expired: 'canceled',
    unpaid: 'canceled',
    paused: 'canceled'
  }
  if (!Object.hasOwn(statuses, subscription.status)) return null
  let periodEnd = subscription.current_period_end
  if (
    !timestamp(periodEnd) &&
    record(subscription.items) &&
    subscription.items.has_more === false &&
    Array.isArray(subscription.items.data) &&
    subscription.items.data.length > 0
  ) {
    // Newer Stripe API versions keep periods per subscription item. The earliest
    // item expiry is the conservative license boundary; no date is fabricated.
    const ends = subscription.items.data.map((item: unknown) =>
      record(item) ? item.current_period_end : undefined
    )
    if (ends.every(timestamp)) periodEnd = Math.min(...ends)
  }
  if (!timestamp(periodEnd)) {
    if (deleted && timestamp(subscription.ended_at)) periodEnd = subscription.ended_at
    else return null
  }
  if (!timestamp(periodEnd)) return null
  return {
    subscriptionId: subscription.id,
    customerId: customer,
    status: deleted ? 'canceled' : statuses[subscription.status],
    currentPeriodEndSec: periodEnd
  }
}

export function shouldApplyStripeUpdate(
  incoming: { createdSec: number; status: SubscriptionStatus; currentPeriodEndSec: number },
  previous: { createdSec: number; status: SubscriptionStatus; currentPeriodEndSec: number }
): boolean {
  if (incoming.createdSec !== previous.createdSec) return incoming.createdSec > previous.createdSec
  // Equal-second deliveries have no reliable ordering. Choose the stricter
  // license state; past_due retains offline grace, while canceled revokes it.
  const rank = (status: SubscriptionStatus): number =>
    status === 'canceled' ? 3 : status === 'past_due' ? 2 : 1
  const incomingRank = rank(incoming.status)
  const previousRank = rank(previous.status)
  return (
    incomingRank > previousRank ||
    (incomingRank === previousRank && incoming.currentPeriodEndSec < previous.currentPeriodEndSec)
  )
}
