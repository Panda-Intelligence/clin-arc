#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

const repoDir = resolve(import.meta.dirname, '../..')
const repoSlug = 'Panda-Intelligence/clin-arc'
const baseBranch = 'clinarc-main'

const prs = [
  {
    branch: 'clinarc/w0-rebrand-and-trellis-baseline',
    title: 'feat(clinarc): rebrand Open-Science to ClinArc, prune non-MVP surfaces, and init Trellis tasks',
    body: [
      '## Summary',
      '- Rebrand desktop shell and build metadata strictly to `ClinArc` (zero AI/Assistant/Copilot/GPT suffixes).',
      '- Prune non-MVP academic/consumer surfaces (Literature, Marketplace, Remote HPC, Research Video, QR pairing) and fail-close OTLP content capture flags to `0`.',
      '- Initialize Trellis Master Plan v004 parent and W1-W4 task tree.'
    ].join('\n')
  },
  {
    branch: 'clinarc/w1-contracts-license-compliance',
    title: 'feat(contracts): W1 shared contracts, 9-field license ledger, and compliance readiness board',
    body: [
      '## Summary',
      '- Land canonical Zod schemas (`contracts.ts`), runtime validators, 9-field `license-ledger.json`, disjoint `dev` vs `blindEval` fixture partitions, and 5-category compliance readiness board.'
    ].join('\n')
  },
  {
    branch: 'clinarc/w1-clinarc-shell-network-baseline',
    title: 'feat(shell-security): W1 ImmutableInputAuthority, offline egress guard, and device baseline',
    body: [
      '## Summary',
      '- Enforce read-only SHA-256 verified source ingestion (`ImmutableInputAuthority`), disjoint output directory rules, and default-offline `ClinArcNetworkEgressGuard`.'
    ].join('\n')
  },
  {
    branch: 'clinarc/w2-document-parser-fact-ir',
    title: 'feat(parser): W2 Protocol/SoA/ICF structured Fact IR parser and explicit parse degradation',
    body: [
      '## Summary',
      '- Parse Protocol, SoA, and ICF inputs into structured Fact IR preserving directional timepoint anchors, footnotes, and explicit `PARSE_DEGRADED` / `PARSE_FAILED` flags.'
    ].join('\n')
  },
  {
    branch: 'clinarc/w2-rule-dsl-tristate-engine',
    title: 'feat(rules): W2 versioned Rule DSL, core consistency pack v1.0.0, and tri-state engine',
    body: [
      '## Summary',
      '- Implement deterministic versioned Rule DSL (`core-consistency-v1.json`) and tri-state evaluator (`CONFLICT` / `NEEDS_HUMAN_VERIFICATION` / `INSUFFICIENT_EVIDENCE`) with verbatim evidence quotes.'
    ].join('\n')
  },
  {
    branch: 'clinarc/w3-human-review-qa-report-export',
    title: 'feat(review-export): W3 human disposition state machine, hash-chained review log, and QA report export',
    body: [
      '## Summary',
      '- Implement `HumanReviewSessionOwner` requiring rationale on dismissal/deferral, SHA-256 hash-chained verifiable review event log, and top-surfaced parse blind spots in QA Review Reports.'
    ].join('\n')
  },
  {
    branch: 'clinarc/w3-cloud-control-plane-minimal',
    title: 'feat(control-plane): W3 isolated Cloudflare D1/R2 control plane, Stripe idempotency, and 5-key telemetry gate',
    body: [
      '## Summary',
      '- Implement physically isolated EU/UK Cloudflare control plane (`MinimalControlPlaneService`), Stripe HMAC + replay/idempotency protection, Ed25519 72h offline grace leases, and strict 5-field `MinimalCloudEventPayload` ingress validation.'
    ].join('\n')
  },
  {
    branch: 'clinarc/w3-edc-adapter-plugin-slot',
    title: 'feat(edc): W3 generic CSV draft spec exporter and 3-tier sandbox-gated Rave/Veeva plugin slots',
    body: [
      '## Summary',
      '- Ship UTF-8 BOM Generic CSV Draft Specification exporter with source evidence anchors and gate proprietary Medidata Rave ALS / Veeva Extended ODM plugins behind authorized sandbox verification receipts.'
    ].join('\n')
  },
  {
    branch: 'clinarc/w4-blind-eval-and-conditional-slm',
    title: 'feat(eval-slm): W4 blind-eval attribution gate and local llama.cpp/vLLM conditional SLM guard',
    body: [
      '## Summary',
      '- Implement blind-eval root-cause attribution gate and keep `Qwen3-8B` disabled by default, restricting optional inference to local `llama.cpp` / self-hosted `vLLM` while blocking Cloudflare Workers AI BYO LoRA.'
    ].join('\n')
  },
  {
    branch: 'clinarc/w4-desktop-workbench-integration',
    title: 'feat(clinarc-workbench): integrate Review Workbench UI, IPC bridge, OOXML parser/exporter, and 8-locale i18n',
    body: [
      '## Summary',
      '- Wire full Check-Track MVP end-to-end across Electron main/preload/renderer (`ClinArcReviewWorkbench.tsx`), real `.docx/.xlsx/.pdf` ingestion, OOXML `.docx/.xlsx` QA Review Report export, and 8-locale i18n.'
    ].join('\n')
  },
  {
    branch: 'clinarc/w3-kumo-control-plane-dashboard',
    title: 'feat(control-plane-ui): build isolated backend ops dashboard with @cloudflare/kumo and kumo-design',
    body: [
      '## Summary',
      '- Build the isolated EU/UK backend Control-Plane operational dashboard inside `cloud-control-plane/dashboard/` using `@cloudflare/kumo` and `@phosphor-icons/react`.',
      '- Enforce `cloudflare/kumo@kumo-design` design rules via automated static audit (`test/kumo-dashboard.node.test.ts`): `@source` + `@import "@cloudflare/kumo/styles"` before `@import "tailwindcss"`, `#root { isolation: isolate; }`, 14px body text, sentence-case headings, zero `font-bold` / `tracking-*` / `transition-colors` / `dark:*` / raw Tailwind colors, non-nested `LayerCard`, and always-mounted `Dialog.Root`.',
      '- Add constant-time SHA-256 `timingSafeEqual` bearer-authenticated `/v1/admin/*` endpoints and normalize rejected ingress field reasons so caller strings never enter admin metrics (zero clinical document text, quotes, or paths).'
    ].join('\n')
  },
  {
    branch: 'clinarc/w5-workbench-persistence-and-preview',
    title: 'feat(workbench): native file dialogs, durable session recovery, passphrase bundle verifier, and anchor preview',
    body: [
      '## Summary',
      '- Wire Electron native dialog.showOpenDialog file/output-folder pickers and drag-and-drop path resolution (webUtils.getPathForFile).',
      '- Persist ClinArc_Session_State.json and session registry index across restarts with fail-closed SHA-256 source-file and review-event hash-chain verification.',
      '- Upgrade encrypted evidence bundle to scrypt-n16384-r8-p1 passphrase key derivation + AES-256-GCM with inline bundle verifier.',
      '- Render structured read-only Protocol/SoA/ICF sections and R{r}C{c} table previews with click-to-jump anchor highlighting.'
    ].join('\n')
  },
  {
    branch: 'clinarc/w6-control-plane-d1-r2-and-seat-activation',
    title: 'feat(control-plane): wire Cloudflare D1/R2 persistence, pinned Ed25519 secret, and /v1/licenses/activate',
    body: [
      '## Summary',
      '- Wire CloudflareD1AndR2Store (CONTROL_PLANE_DB + RULE_PACK_BUCKET) across Stripe webhooks, leases, telemetry, signed rule pack blobs, and 9-field license ledger.',
      '- Support pinned ED25519_PRIVATE_KEY_PEM injection (with fail-closed REQUIRE_PINNED_ED25519=1 mode) so offline leases and R2 rule packs remain verifiable across Worker isolate cold starts.',
      '- Add /v1/licenses/activate, /v1/checkout/return, /v1/updates/rule-pack/:version, and /v1/admin/activations/create (storing only SHA-256 activation code hashes in D1 with idempotent per-device seat caps) plus Kumo dashboard controls.'
    ].join('\n')
  },
  {
    branch: 'clinarc/w7-flatedecode-pdf-parser-and-full-8-rules',
    title: 'feat(parser-rules): multi-page FlateDecode PDF bbox/table parser and full 8-category consistency rule pack',
    body: [
      '## Summary',
      '- Implement pure-Node multi-page PDF /FlateDecode content stream & /ObjStm parser (pdf-flate-layout-parser.ts) extracting [xMin,yMin,xMax,yMax] glyph/cell bounding boxes, cross-page SoA table continuations, scanned /Image XObject detection, and pluggable OfflineOcrPageProvider (< 0.85 confidence -> PARSE_DEGRADED).',
      '- Expand core-consistency-v1.json (v1.1.0) and evaluateConsistencyBundle to cover all 8 RuleCategory types (adding CA-SOA-BODY-FREQ-006, CA-ICF-BURDEN-007, and CA-SAMPLE-SIZE-ARMS-008) plus a clinical procedure/lab synonym lexicon (clinical-synonyms.ts).',
      '- Propagate PDF bbox coordinates across Fact IR, IPC bridge, and ClinArcReviewWorkbench anchor chips.'
    ].join('\n')
  },
  {
    branch: 'clinarc/w8-desktop-license-lease-and-rule-hotupdate',
    title: 'feat(desktop-license): seat activation, persistent 72h Ed25519 offline lease cache, and signed rule-pack hot-update UI',
    body: [
      '## Summary',
      '- Add DesktopLicenseAndRuleUpdater (desktop-license-and-rule-updater.ts) enforcing anonymous zero-PII device seed fingerprinting, ClinArcNetworkEgressGuard HTTPS allowlist, durable license-state.json Ed25519 72h offline grace verification, post-72h read-only degradation, and Ed25519 + SHA-256 verified rule-pack hot-swap.',
      '- Wire getLicenseStatus, activateSeat, refreshLicenseLease, and syncRulePackUpdate across IPC contract, main coordinator, preload bridge, ClinArcReviewWorkbench UI drawer, and all 8 i18n locale catalogs.'
    ].join('\n')
  },
  {
    branch: 'clinarc/w9-packaging-offline-audit-ci-and-uk-legal',
    title: 'feat(release-ci-legal): dedicated ClinArc electron-builder config, socket zero-egress audit, GitHub Actions CI, and UK legal drafts',
    body: [
      '## Summary',
      '- Add dedicated minimal electron-builder.clinarc.yml (macOS DMG/ZIP, Windows per-user NSIS, Linux AppImage/deb) stripping non-MVP payloads and legacy branding.',
      '- Add scripts/clinarc-offline-and-package-audit.mjs + packaging-and-offline-audit.node.test.ts hooking Node fetch/http/https/net/tls/dns to prove zero network egress during full Protocol/SoA/ICF pre-review and encrypted QA export.',
      '- Add .github/workflows/clinarc-ci.yml running all local & cloud D1/R2/Kumo compliance suites on every push and PR to clinarc-main.',
      '- Draft England & Wales B2B Subscription Terms of Service (calibrated to UCTA 1977 & non-SaMD/non-Part 11 boundaries), UK GDPR / ICO field-by-field Privacy Notice, and Article 28 Technical Security Annex.'
    ].join('\n')
  },
  {
    branch: 'clinarc/w10-blind-eval-batch-cli-and-attribution-report',
    title: 'feat(blind-eval): add offline batch blind-eval CLI, dev-partition leak guard, and attribution report exporter',
    body: [
      '## Summary',
      '- Add executeBlindEvalBatchDirectory (blind-eval-batch-runner.ts) and executable CLI scripts/clinarc-run-blind-eval.mjs scanning multi-study Protocol/SoA/ICF directories, enforcing dev-vs-blindEval partition disjointness against license-ledger.json, and exporting Markdown + JSON root-cause attribution & conditional SLM gate reports.',
      '- Add blind-eval-batch-runner.node.test.ts and wire --demo smoke check into .github/workflows/clinarc-ci.yml.'
    ].join('\n')
  }
]

const allRefs = [baseBranch, ...prs.map((p) => p.branch)]

// Try origin directly first; fall back to ssh.github.com:443 if port 22 is intercepted by Fake-IP TUN
let push = spawnSync('git', ['push', '-u', 'origin', ...allRefs], {
  cwd: repoDir,
  stdio: 'inherit'
})

if (push.status !== 0) {
  console.log('Falling back to ssh.github.com:443...')
  const ssh443Url = ['ssh', `//git@ssh.github.com:443/${repoSlug}.git`].join(':')
  push = spawnSync('git', ['push', '-u', ssh443Url, ...allRefs], {
    cwd: repoDir,
    stdio: 'inherit'
  })
}

if (push.status !== 0) {
  process.exit(push.status ?? 1)
}

for (const item of prs) {
  const existing = spawnSync(
    'gh',
    ['pr', 'list', '--repo', repoSlug, '--base', baseBranch, '--head', item.branch, '--json', 'url'],
    { cwd: repoDir, encoding: 'utf8' }
  )
  if (existing.status === 0) {
    try {
      const parsed = JSON.parse(existing.stdout)
      if (Array.isArray(parsed) && parsed.length > 0) {
        console.log(`EXISTING PR [${item.branch} -> ${baseBranch}]: ${parsed[0].url}`)
        continue
      }
    } catch {
      // 无法解析现有 PR 列表时继续走正常创建流程，由 gh 返回明确结果。
    }
  }

  const created = spawnSync(
    'gh',
    [
      'pr',
      'create',
      '--repo',
      repoSlug,
      '--base',
      baseBranch,
      '--head',
      item.branch,
      '--title',
      item.title,
      '--body',
      item.body
    ],
    { cwd: repoDir, encoding: 'utf8' }
  )
  if (created.status === 0) {
    console.log(`CREATED PR [${item.branch} -> ${baseBranch}]: ${created.stdout.trim()}`)
  } else {
    console.error(`FAILED PR [${item.branch}]: ${(created.stderr || '').trim()}`)
  }
}
