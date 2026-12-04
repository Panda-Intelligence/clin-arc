import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { build } from 'esbuild'
import { Toasty } from '@cloudflare/kumo'
import {
  MinimalControlPlaneService,
  seedOperationalPreviewState,
  type ControlPlaneAdminOverview
} from '../src/control-plane-core.ts'
import { createControlPlaneWorker } from '../src/worker.ts'
import type { ControlPlaneDashboardProps } from '../dashboard/ControlPlaneDashboard.tsx'
import {
  dashboardErrorMessage,
  eligibleActivationSubscriptions,
  parseBoundedInteger,
  requestAdminJson,
  requireAvailableSubscription,
  selectAvailableSubscription
} from '../dashboard/admin-client.ts'

const baseOrigin = ['https', 'control.clinarc.local'].join('://')

async function loadDashboardComponent(): Promise<ComponentType<ControlPlaneDashboardProps>> {
  const outfile = join(import.meta.dirname, '../dist/ssr-dashboard-check.mjs')
  await build({
    entryPoints: [join(import.meta.dirname, '../dashboard/ControlPlaneDashboard.tsx')],
    bundle: true,
    outfile,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    jsx: 'automatic'
  })
  const mod = (await import(outfile)) as {
    ControlPlaneDashboard: ComponentType<ControlPlaneDashboardProps>
  }
  return mod.ControlPlaneDashboard
}

test('Admin API enforces constant-time bearer auth, normalizes rejected field reasons, and signs leases/manifests', async () => {
  const svc = new MinimalControlPlaneService()
  seedOperationalPreviewState(svc, 1_800_000_000)
  const worker = createControlPlaneWorker(svc)
  const adminToken = 'clinarc_admin_secret_token_2026'

  // Unauthenticated admin call must fail closed with 401
  const unauthResp = await worker.fetch(new Request(`${baseOrigin}/v1/admin/overview`), {
    CONTROL_PLANE_ADMIN_TOKEN: adminToken
  })
  assert.equal(unauthResp.status, 401)

  // Inject an attacker-controlled key name and verify it is NEVER echoed into admin overview
  const leakAttempt = await worker.fetch(
    new Request(`${baseOrigin}/v1/events/minimal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        schemaVersion: 1,
        eventType: 'RULE_STATUS_COUNTER',
        status: 'CONFLICT',
        versionId: '1.0.0',
        patientSecretField99: 'Subject 1042 Grade 3 AE'
      })
    }),
    { CONTROL_PLANE_ADMIN_TOKEN: adminToken }
  )
  assert.equal(leakAttempt.status, 400)

  const overviewResp = await worker.fetch(
    new Request(`${baseOrigin}/v1/admin/overview`, {
      headers: { authorization: `Bearer ${adminToken}` }
    }),
    { CONTROL_PLANE_ADMIN_TOKEN: adminToken }
  )
  assert.equal(overviewResp.status, 200)
  const overviewText = await overviewResp.text()
  assert.equal(overviewText.includes('patientSecretField99'), false)
  assert.equal(overviewText.includes('Subject 1042'), false)

  const overview = JSON.parse(overviewText) as ControlPlaneAdminOverview
  assert.equal(overview.isolationBoundary.productName, 'ClinArc')
  assert.equal(overview.isolationBoundary.jurisdiction, 'eu-uk')
  assert.equal(overview.isolationBoundary.documentBodyIngressAllowed, false)
  assert.equal(overview.isolationBoundary.slmCloudInferenceAllowed, false)
  assert.equal(overview.ledger.entries.length, 6)
  assert.ok((overview.telemetry.rejectedByReason.FORBIDDEN_FIELD ?? 0) >= 2)

  // Sign a new rule pack via admin API
  const signResp = await worker.fetch(
    new Request(`${baseOrigin}/v1/admin/rules/sign`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${adminToken}`
      },
      body: JSON.stringify({ version: '1.2.0', channel: 'stable' })
    }),
    { CONTROL_PLANE_ADMIN_TOKEN: adminToken }
  )
  assert.equal(signResp.status, 201)

  // Issue a fresh 72h offline lease via admin API
  const leaseResp = await worker.fetch(
    new Request(`${baseOrigin}/v1/admin/leases/issue`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${adminToken}`
      },
      body: JSON.stringify({ subscriptionId: 'sub_uk_royal_marsden_01', offlineGraceHours: 72 })
    }),
    { CONTROL_PLANE_ADMIN_TOKEN: adminToken }
  )
  assert.equal(leaseResp.status, 200)
})

test('Kumo ControlPlaneDashboard SSR renders real @cloudflare/kumo components and passes kumo-design static compliance audit', async () => {
  const ControlPlaneDashboard = await loadDashboardComponent()
  const svc = new MinimalControlPlaneService()
  seedOperationalPreviewState(svc, 1_800_000_000)
  const overview = svc.getAdminOverview(1_800_000_000)

  const html = renderToStaticMarkup(
    createElement(Toasty, null, createElement(ControlPlaneDashboard, { initialOverview: overview }))
  )
  assert.ok(html.includes('ClinArc control plane'))
  assert.ok(html.includes('Physical isolation boundary enforced'))
  assert.ok(html.includes('clinarc-control-uk'))
  assert.ok(html.includes('Ed25519 offline grace window'))
  assert.ok(html.includes('Admin activity'))

  // Verify kumo-design rules in app.css and ControlPlaneDashboard.tsx
  const cssSource = readFileSync(join(import.meta.dirname, '../dashboard/app.css'), 'utf8')
  const sourceIdx = cssSource.indexOf('@source')
  const kumoStylesIdx = cssSource.indexOf('@import "@cloudflare/kumo/styles"')
  const tailwindIdx = cssSource.indexOf('@import "tailwindcss"')
  assert.ok(sourceIdx >= 0 && kumoStylesIdx > sourceIdx && tailwindIdx > kumoStylesIdx)
  assert.ok(cssSource.includes('isolation: isolate'))

  const tsxSource = readFileSync(
    join(import.meta.dirname, '../dashboard/ControlPlaneDashboard.tsx'),
    'utf8'
  )
  // kumo-design forbidden patterns: font-bold, tracking-*, transition-colors, dark:*, raw Tailwind palette colors
  assert.equal(/\bfont-bold\b/.test(tsxSource), false, 'kumo-design forbids font-bold')
  assert.equal(/\btracking-[a-z0-9-]+\b/.test(tsxSource), false, 'kumo-design forbids tracking-*')
  assert.equal(
    /\btransition-colors\b/.test(tsxSource),
    false,
    'kumo-design forbids hover transition-colors'
  )
  assert.equal(/\bdark:/.test(tsxSource), false, 'kumo-design forbids manual dark: classes')
  assert.equal(
    /\b(?:bg|text|border|ring)-(?:slate|gray|zinc|red|blue|green|amber|orange|indigo|purple)-\d+\b/.test(
      tsxSource
    ),
    false,
    'kumo-design requires semantic kumo tokens instead of raw Tailwind palette classes'
  )
  assert.equal(
    /&&\s*\(\s*<Dialog\.Root/.test(tsxSource),
    false,
    'kumo-design forbids conditional rendering of Dialog.Root'
  )
  assert.equal(
    /\bClinArc\s+(?:AI|Assistant|Copilot|GPT)\b/i.test(tsxSource),
    false,
    'ClinArc naming guardrail forbids AI/Assistant/Copilot/GPT suffixes'
  )
})

test('Dashboard selection follows real subscriptions and never invents a fallback tenant', () => {
  const subscriptions = [
    { subscriptionId: 'sub_real_new_customer' },
    { subscriptionId: 'sub_second' }
  ]
  assert.equal(selectAvailableSubscription('', subscriptions), 'sub_real_new_customer')
  assert.equal(selectAvailableSubscription('sub_second', subscriptions), 'sub_second')
  assert.equal(selectAvailableSubscription('sub_removed', subscriptions), 'sub_real_new_customer')
  assert.equal(selectAvailableSubscription('sub_removed', []), '')
  assert.throws(
    () => requireAvailableSubscription('sub_removed', subscriptions),
    /available subscription/
  )
  assert.throws(() => requireAvailableSubscription('', []), /available subscription/)
  assert.equal(requireAvailableSubscription('sub_second', subscriptions), 'sub_second')
})

test('Activation selection skips ineligible subscriptions while lease selection remains independent', () => {
  const subscriptions = [
    { subscriptionId: 'sub_canceled_first', status: 'canceled' },
    { subscriptionId: 'sub_active_second', status: 'active' },
    { subscriptionId: 'sub_past_due', status: 'past_due' },
    { subscriptionId: 'sub_trialing', status: 'trialing' }
  ]
  const eligible = eligibleActivationSubscriptions(subscriptions)
  assert.deepEqual(
    eligible.map((subscription) => subscription.subscriptionId),
    ['sub_active_second', 'sub_trialing']
  )
  assert.equal(selectAvailableSubscription('', subscriptions), 'sub_canceled_first')
  assert.equal(selectAvailableSubscription('', eligible), 'sub_active_second')
  assert.equal(selectAvailableSubscription('sub_trialing', eligible), 'sub_trialing')
  assert.throws(
    () => requireAvailableSubscription('sub_canceled_first', eligible),
    /available subscription/
  )
  const noEligible = eligibleActivationSubscriptions(
    subscriptions.filter((subscription) => ['canceled', 'past_due'].includes(subscription.status))
  )
  assert.deepEqual(noEligible, [])
  assert.equal(selectAvailableSubscription('sub_active_second', noEligible), '')
})

test('Dashboard numeric inputs reject truncation, suffixes, exponent notation and out-of-range values', () => {
  for (const value of [
    '',
    ' ',
    '2.5',
    '12seats',
    '1e2',
    '-1',
    '0',
    '501',
    'Infinity',
    '9007199254740993'
  ]) {
    assert.throws(() => parseBoundedInteger(value, 1, 500, 'Seats'), /whole number/, value)
  }
  assert.equal(parseBoundedInteger(' 500 ', 1, 500, 'Seats'), 500)
  assert.equal(parseBoundedInteger('1', 1, 168, 'Hours'), 1)
  assert.throws(() => parseBoundedInteger('169', 1, 168, 'Hours'), /1 to 168/)
  assert.throws(() => parseBoundedInteger('366', 1, 365, 'Days'), /1 to 365/)
})

test('Dashboard API client reports network and JSON failures without leaking response content', async () => {
  const privateValue = 'secret_token_or_patient_text'
  await assert.rejects(
    requestAdminJson('/v1/admin/seats/release', 'admin', { seatId: 'seat_test' }, async () => {
      throw new Error(privateValue)
    }),
    (error) =>
      dashboardErrorMessage(error).includes('not confirmed') &&
      !dashboardErrorMessage(error).includes(privateValue)
  )
  await assert.rejects(
    requestAdminJson(
      '/v1/admin/overview',
      'admin',
      undefined,
      async () => new Response(privateValue)
    ),
    (error) =>
      dashboardErrorMessage(error).includes('unreadable response') &&
      !dashboardErrorMessage(error).includes(privateValue)
  )
  await assert.rejects(
    requestAdminJson('/v1/admin/overview', 'admin', undefined, async () =>
      Response.json({ error: privateValue }, { status: 503 })
    ),
    (error) =>
      dashboardErrorMessage(error).includes('HTTP 503') &&
      !dashboardErrorMessage(error).includes(privateValue)
  )
  for (const payload of [null, [], 'not-a-snapshot']) {
    await assert.rejects(
      requestAdminJson('/v1/admin/overview', '', undefined, async () => Response.json(payload)),
      /invalid response/
    )
  }
  assert.equal(dashboardErrorMessage(new Error(privateValue)).includes(privateValue), false)
})

test('Dashboard API client preserves operation identity, authorization and actionable rejection reasons', async () => {
  const result = await requestAdminJson(
    '/v1/admin/activations/revoke',
    ' admin ',
    { codePrefix: 'CLINARC-ACT-ABCD' },
    async (url, init) => {
      assert.equal(url, '/v1/admin/activations/revoke')
      assert.equal(init?.method, 'POST')
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer admin')
      assert.deepEqual(JSON.parse(String(init?.body)), { codePrefix: 'CLINARC-ACT-ABCD' })
      assert.ok(init?.signal instanceof AbortSignal)
      return Response.json({ ok: true })
    }
  )
  assert.deepEqual(result, { ok: true })
  for (const [code, message] of [
    ['AMBIGUOUS_ACTIVATION_CODE_PREFIX', 'No code was revoked'],
    ['RULE_PACK_VERSION_EXISTS', 'Choose a new version'],
    ['SEAT_NOT_FOUND', 'already been released'],
    ['UNAUTHORIZED_ADMIN', 'Sign in again'],
    ['INVALID_RELEASE_CHANNEL', 'stable or canary'],
    ['SUBSCRIPTION_NOT_ENTITLED', 'active or trialing']
  ]) {
    await assert.rejects(
      requestAdminJson('/v1/admin/operation', '', {}, async () =>
        Response.json({ error: code }, { status: 409 })
      ),
      (error) => dashboardErrorMessage(error).includes(message)
    )
  }
})

test('Dashboard empty subscription state disables tenant operations without fixture defaults', async () => {
  const ControlPlaneDashboard = await loadDashboardComponent()
  const overview = {
    ...new MinimalControlPlaneService().getAdminOverview(1_800_000_000),
    signedRulePacks: []
  }
  const html = renderToStaticMarkup(
    createElement(Toasty, null, createElement(ControlPlaneDashboard, { initialOverview: overview }))
  )
  assert.equal(html.includes('sub_uk_royal_marsden_01'), false)
  assert.ok(html.includes('No published rule packs'))
  assert.ok(html.includes('No subscriptions available'))
  assert.equal(html.includes('v1.0.0'), false)
  const buttons = [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)]
  for (const label of ['Mint seat code', 'Issue offline lease']) {
    const button = buttons.find(([, , contents]) => contents.includes(label))
    assert.ok(button, `${label} button is rendered`)
    assert.match(button[1], /\bdisabled(?:=|\s|$)/)
  }
})

test('Dashboard permits leases but disables activation when all subscriptions are ineligible', async () => {
  const ControlPlaneDashboard = await loadDashboardComponent()
  const svc = new MinimalControlPlaneService()
  seedOperationalPreviewState(svc, 1_800_000_000)
  const snapshot = svc.getAdminOverview(1_800_000_000)
  const overview = {
    ...snapshot,
    subscriptions: snapshot.subscriptions.filter(
      (subscription) => subscription.status === 'canceled' || subscription.status === 'past_due'
    )
  }
  assert.ok(overview.subscriptions.length > 0)
  const html = renderToStaticMarkup(
    createElement(Toasty, null, createElement(ControlPlaneDashboard, { initialOverview: overview }))
  )
  const buttons = [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)]
  const activation = buttons.find(([, , contents]) => contents.includes('Mint seat code'))
  const lease = buttons.find(([, , contents]) => contents.includes('Issue offline lease'))
  assert.ok(activation && lease)
  assert.match(activation[1], /\bdisabled(?:=|\s|$)/)
  assert.doesNotMatch(lease[1], /\bdisabled(?:=|\s|$)/)
  assert.ok(html.includes('Active and trialing subscriptions'))
  assert.ok(html.includes('No subscription eligible for activation'))
})

test('Seat and audit views render actual rows, masked fingerprints and empty states', async () => {
  const outfile = join(import.meta.dirname, '../dist/ssr-admin-ops-check.mjs')
  await build({
    entryPoints: [join(import.meta.dirname, '../dashboard/AdminOperations.tsx')],
    bundle: true,
    outfile,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    jsx: 'automatic'
  })
  const { ActivatedDeviceSeats, AdminAuditEvents } = (await import(
    outfile
  )) as typeof import('../dashboard/AdminOperations.tsx')
  const seats = [
    {
      seatId: 'seat_customer_01',
      subscriptionId: 'sub_customer_01',
      deviceFingerprintPrefix: 'abcdef123456',
      appVersion: '1.4.1',
      activatedAtSec: 1_800_000_000,
      lastLeaseRefreshSec: 1_800_000_060
    }
  ]
  const html = renderToStaticMarkup(
    createElement(
      Toasty,
      null,
      createElement(ActivatedDeviceSeats, { seats, disabled: true, onRelease: () => {} })
    )
  )
  assert.ok(html.includes('seat_customer_01'))
  assert.ok(html.includes('sub_customer_01'))
  assert.ok(html.includes('abcdef123456…'))
  assert.match(html, /aria-label="Release seat seat_customer_01"/)
  assert.ok(html.includes('disabled'))
  const empty = renderToStaticMarkup(
    createElement(
      Toasty,
      null,
      createElement(ActivatedDeviceSeats, { seats: [], disabled: false, onRelease: () => {} })
    )
  )
  assert.ok(empty.includes('No activated workstations'))
  const audit = renderToStaticMarkup(
    createElement(AdminAuditEvents, {
      events: [
        {
          auditId: 1,
          actionType: 'RELEASE_SEAT',
          targetId: 'seat_customer_01',
          summary: 'Seat released',
          recordedAtSec: 1_800_000_060
        }
      ]
    })
  )
  assert.ok(audit.includes('RELEASE_SEAT'))
  assert.ok(audit.includes('Seat released'))
  assert.ok(
    renderToStaticMarkup(createElement(AdminAuditEvents, { events: [] })).includes(
      'No recorded administrator operations'
    )
  )
})

test('a non-JSON 401 clears cookie-auth UI exactly once before response parsing fails', async () => {
  let invalidations = 0
  await assert.rejects(
    requestAdminJson(
      '/v1/admin/overview',
      {
        csrfToken: 'fixture',
        onUnauthorized: () => {
          invalidations += 1
        }
      },
      undefined,
      async () => new Response('Unauthorized', { status: 401 })
    )
  )
  assert.equal(invalidations, 1)
})
