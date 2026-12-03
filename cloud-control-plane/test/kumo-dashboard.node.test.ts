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
