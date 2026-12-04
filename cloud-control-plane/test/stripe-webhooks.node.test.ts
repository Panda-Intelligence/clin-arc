import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { LocalSqliteD1Adapter } from '../src/local-sqlite-d1-adapter.ts'
import { createControlPlaneWorker, type ControlPlaneEnv } from '../src/worker.ts'
import { verifyStripeWebhookSignature } from '../src/control-plane-core.ts'

const origin = 'https://control.clinarc.test'
const secret = 'whsec_signed_fixture_only'
const now = Math.floor(Date.now() / 1000)

function event(id: string, created: number, status = 'active'): Record<string, unknown> {
  return {
    id,
    object: 'event',
    type: 'customer.subscription.updated',
    created,
    data: {
      object: {
        id: 'sub_test',
        object: 'subscription',
        customer: 'cus_test',
        status,
        current_period_end: now + 86400
      }
    }
  }
}

async function deliver(
  worker: ReturnType<typeof createControlPlaneWorker>,
  env: ControlPlaneEnv,
  payload: unknown,
  signingSecret = secret
): Promise<Response> {
  const raw = typeof payload === 'string' ? payload : JSON.stringify(payload)
  const signature = createHmac('sha256', signingSecret).update(`${now}.${raw}`).digest('hex')
  return worker.fetch(
    new Request(`${origin}/v1/webhooks/stripe`, {
      method: 'POST',
      headers: { 'stripe-signature': `t=${now},v1=${signature}` },
      body: raw
    }),
    env
  )
}

test('missing Stripe secret rejects the request before any entitlement is created', async () => {
  const worker = createControlPlaneWorker()
  assert.equal((await deliver(worker, {}, event('evt_missing', now), '')).status, 503)
  assert.equal(
    (await deliver(worker, { STRIPE_WEBHOOK_SECRET: '   ' }, event('evt_spaces', now), '   '))
      .status,
    503
  )
  assert.equal(worker.service.getSubscription('sub_test'), null)
  assert.equal(verifyStripeWebhookSignature('{}', `t=${now},v1=${'0'.repeat(64)}`, '', now), false)
})

test('signature rotation accepts a valid v1 among signatures and rejects malformed timestamps', () => {
  const signature = createHmac('sha256', secret).update(`${now}.{}`).digest('hex')
  assert.equal(
    verifyStripeWebhookSignature(
      '{}',
      `t=${now},v1=${'0'.repeat(64)},v1=${signature}`,
      secret,
      now
    ),
    true
  )
  assert.equal(
    verifyStripeWebhookSignature('{}', `t=${now}suffix,v1=${signature}`, secret, now),
    false
  )
  assert.equal(
    verifyStripeWebhookSignature('{}', `t=${now},t=${now},v1=${signature}`, secret, now),
    false
  )
})

for (const persistent of [false, true]) {
  test(`standard Stripe subscription events, duplicates and order (${persistent ? 'D1' : 'memory'})`, async () => {
    const db = persistent ? new LocalSqliteD1Adapter(':memory:') : undefined
    db?.applyMigrations()
    const env = { STRIPE_WEBHOOK_SECRET: secret, CONTROL_PLANE_DB: db }
    const worker = createControlPlaneWorker()
    const status = async (): Promise<string | undefined> =>
      db
        ? (
            await db
              .prepare('SELECT status FROM subscriptions WHERE subscription_id = ?1')
              .bind('sub_test')
              .first<{ status: string }>()
          )?.status
        : worker.service.getSubscription('sub_test')?.status
    try {
      assert.deepEqual(await (await deliver(worker, env, event('evt_active', now))).json(), {
        statusHttp: 200,
        duplicate: false
      })
      assert.equal(await status(), 'active')
      assert.deepEqual(await (await deliver(worker, env, event('evt_active', now))).json(), {
        statusHttp: 200,
        duplicate: true
      })
      await deliver(worker, env, event('evt_cancel', now + 1, 'canceled'))
      await deliver(worker, env, event('evt_old_active', now, 'active'))
      assert.equal(await status(), 'canceled')
      await deliver(worker, env, event('evt_equal_active', now + 1, 'active'))
      assert.equal(await status(), 'canceled')
      await deliver(worker, env, event('evt_new_active', now + 2, 'active'))
      assert.equal(await status(), 'active')
      await deliver(worker, env, event('evt_equal_cancel', now + 2, 'canceled'))
      assert.equal(await status(), 'canceled')
    } finally {
      db?.close()
    }
  })
}

test('D1 rolls back event deduplication when a subscription write fails, then retry succeeds', async () => {
  const db = new LocalSqliteD1Adapter(':memory:')
  db.applyMigrations()
  const env = { STRIPE_WEBHOOK_SECRET: secret, CONTROL_PLANE_DB: db }
  const worker = createControlPlaneWorker()
  try {
    await db
      .prepare(
        "CREATE TRIGGER fail_subscription BEFORE INSERT ON subscriptions BEGIN SELECT RAISE(ABORT, 'injected subscription failure'); END"
      )
      .run()
    assert.equal((await deliver(worker, env, event('evt_retry', now))).status, 503)
    assert.equal((await db.prepare('SELECT * FROM billing_events').all()).results.length, 0)
    await db.prepare('DROP TRIGGER fail_subscription').run()
    const outcomes = await Promise.all([
      deliver(worker, env, event('evt_retry', now)),
      deliver(worker, env, event('evt_retry', now))
    ])
    const bodies = (await Promise.all(outcomes.map((response) => response.json()))) as Array<{
      duplicate: boolean
    }>
    assert.equal(bodies.filter((body) => !body.duplicate).length, 1)
    assert.equal((await db.prepare('SELECT * FROM subscriptions').all()).results.length, 1)
    assert.equal((await db.prepare('SELECT * FROM billing_events').all()).results.length, 1)
  } finally {
    db.close()
  }
})

test('malformed or flat legacy events cannot grant access; checkout/invoice are explicitly ignored', async () => {
  const worker = createControlPlaneWorker()
  const env = { STRIPE_WEBHOOK_SECRET: secret }
  assert.equal((await deliver(worker, env, '{')).status, 400)
  assert.equal(
    (
      await deliver(worker, env, {
        id: 'evt_flat',
        created: now,
        type: 'customer.subscription.updated',
        data: {
          subscriptionId: 'sub_test',
          customerId: 'cus_test',
          status: 'active',
          currentPeriodEndSec: now + 86400
        }
      })
    ).status,
    400
  )
  for (const type of ['checkout.session.completed', 'invoice.paid']) {
    assert.deepEqual(
      await (
        await deliver(worker, env, {
          id: 'evt_ignored',
          type,
          created: now,
          data: { object: { subscription: 'sub_test', customer: 'cus_test' } }
        })
      ).json(),
      { statusHttp: 200, ignored: true }
    )
  }
  assert.equal(worker.service.getSubscription('sub_test'), null)
  assert.equal((await deliver(worker, env, 'x'.repeat(262145))).status, 413)
})

test('new Stripe item periods use earliest verified boundary and all non-entitled states revoke access', async () => {
  const worker = createControlPlaneWorker()
  const env = { STRIPE_WEBHOOK_SECRET: secret }
  const payload = {
    id: 'evt_items',
    type: 'customer.subscription.created',
    created: now,
    data: {
      object: {
        id: 'sub_test',
        object: 'subscription',
        customer: { id: 'cus_test' },
        status: 'active',
        items: {
          has_more: false,
          data: [{ current_period_end: now + 86400 }, { current_period_end: now + 172800 }]
        }
      }
    }
  }
  assert.equal((await deliver(worker, env, payload)).status, 200)
  assert.equal(worker.service.getSubscription('sub_test')?.currentPeriodEndSec, now + 86400)
  for (const [i, status] of ['incomplete', 'incomplete_expired', 'unpaid', 'paused'].entries()) {
    await deliver(worker, env, event(`evt_inactive_${i}`, now + i + 1, status))
    assert.equal(worker.service.getSubscription('sub_test')?.status, 'canceled')
  }
})

for (const persistent of [false, true]) {
  for (const order of [
    ['past_due', 'canceled'],
    ['canceled', 'past_due']
  ]) {
    test(`equal-second ${order.join(' then ')} cannot retain grace (${persistent ? 'D1' : 'memory'})`, async () => {
      const db = persistent ? new LocalSqliteD1Adapter(':memory:') : undefined
      db?.applyMigrations()
      const env = { STRIPE_WEBHOOK_SECRET: secret, CONTROL_PLANE_DB: db }
      const worker = createControlPlaneWorker()
      try {
        for (const [i, status] of order.entries())
          await deliver(worker, env, event(`evt_rank_${i}`, now, status))
        const status = db
          ? (
              await db
                .prepare('SELECT status FROM subscriptions WHERE subscription_id = ?1')
                .bind('sub_test')
                .first<{ status: string }>()
            )?.status
          : worker.service.getSubscription('sub_test')?.status
        assert.equal(status, 'canceled')
      } finally {
        db?.close()
      }
    })
  }
  test(`equal-second same-state periods select the shorter horizon in both arrival orders (${persistent ? 'D1' : 'memory'})`, async () => {
    for (const ends of [
      [now + 3600, now + 7200],
      [now + 7200, now + 3600]
    ]) {
      const db = persistent ? new LocalSqliteD1Adapter(':memory:') : undefined
      db?.applyMigrations()
      const env = { STRIPE_WEBHOOK_SECRET: secret, CONTROL_PLANE_DB: db }
      const worker = createControlPlaneWorker()
      try {
        for (const [i, end] of ends.entries()) {
          const payload = event(`evt_period_${i}`, now)
          ;(payload.data as { object: Record<string, unknown> }).object.current_period_end = end
          await deliver(worker, env, payload)
        }
        const end = db
          ? (
              await db
                .prepare(
                  'SELECT current_period_end_sec FROM subscriptions WHERE subscription_id = ?1'
                )
                .bind('sub_test')
                .first<{ current_period_end_sec: number }>()
            )?.current_period_end_sec
          : worker.service.getSubscription('sub_test')?.currentPeriodEndSec
        assert.equal(end, now + 3600)
      } finally {
        db?.close()
      }
    }
  })
}

for (const persistent of [false, true]) {
  test(`paused/resumed lifecycle events revoke and restore license state (${persistent ? 'D1' : 'memory'})`, async () => {
    const db = persistent ? new LocalSqliteD1Adapter(':memory:') : undefined
    db?.applyMigrations()
    const env = { STRIPE_WEBHOOK_SECRET: secret, CONTROL_PLANE_DB: db }
    const worker = createControlPlaneWorker()
    const status = async (): Promise<string | undefined> =>
      db
        ? (
            await db
              .prepare('SELECT status FROM subscriptions WHERE subscription_id = ?1')
              .bind('sub_test')
              .first<{ status: string }>()
          )?.status
        : worker.service.getSubscription('sub_test')?.status
    try {
      await deliver(worker, env, event('evt_initial', now))
      const paused = {
        ...event('evt_paused', now + 1, 'paused'),
        type: 'customer.subscription.paused'
      }
      assert.equal((await deliver(worker, env, paused)).status, 200)
      assert.equal(await status(), 'canceled')
      const resumed = {
        ...event('evt_resumed', now + 2, 'active'),
        type: 'customer.subscription.resumed'
      }
      assert.equal((await deliver(worker, env, resumed)).status, 200)
      assert.equal(await status(), 'active')
    } finally {
      db?.close()
    }
  })
}

test('item-level period calculation refuses a truncated or unproven complete list', async () => {
  for (const hasMore of [true, undefined]) {
    const worker = createControlPlaneWorker()
    const payload = {
      id: 'evt_truncated',
      type: 'customer.subscription.created',
      created: now,
      data: {
        object: {
          id: 'sub_test',
          object: 'subscription',
          customer: 'cus_test',
          status: 'active',
          items: { has_more: hasMore, data: [{ current_period_end: now + 172800 }] }
        }
      }
    }
    assert.equal((await deliver(worker, { STRIPE_WEBHOOK_SECRET: secret }, payload)).status, 400)
    assert.equal(worker.service.getSubscription('sub_test'), null)
  }
})
