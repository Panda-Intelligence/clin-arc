#!/usr/bin/env node
import assert from 'node:assert/strict'
import dns from 'node:dns'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import tls from 'node:tls'
import { deflateSync } from 'node:zlib'
import { ClinArcMainCoordinator } from '../src/main/clinarc/ipc-handlers.ts'
import { ALL_RULE_CATEGORIES } from '../src/shared/clinarc/rule-dsl.ts'

// ClinArc Packaging Hygiene & Runtime Offline Zero-Egress Verification Harness (mvp-10 & mvp-12).
// Hooks Node socket/HTTP/DNS/fetch primitives and runs a complete Protocol + SoA + ICF pre-check,
// human disposition, encrypted scrypt QA report export, and EDC CSV draft export,
// asserting strictly ZERO outbound network or DNS calls occur.

const FORBIDDEN_AGPL_PACKAGES = [
  'pymupdf',
  'fitz',
  'mupdf',
  'ghostscript',
  'itext',
  'itext7',
  'pdftron'
]

const FORBIDDEN_BRAND_TOKENS_RE =
  /\b(?:Open-Science|open-science|aipoch|Copilot|GPT)\b|\bClinArc\s+(?:AI|Assistant)\b/i
const PROHIBITED_REGULATORY_CLAIMS_RE =
  /\b(?:21\s*CFR\s*Part\s*11\s*(?:certified|compliant)|WORM\s*(?:storage|compliant)|FDA-cleared\s*SaMD|automated\s*CSR\s*writer)\b/i

function buildSampleFlatePdf(textLine) {
  const compressed = deflateSync(
    Buffer.from(`BT /F1 11 Tf 1 0 0 1 72 710 Tm (${textLine}) Tj ET`, 'latin1')
  )
  const parts = [
    Buffer.from('%PDF-1.4\n', 'latin1'),
    Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n', 'latin1'),
    Buffer.from('2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n', 'latin1'),
    Buffer.from(
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Contents 4 0 R >>\nendobj\n',
      'latin1'
    ),
    Buffer.concat([
      Buffer.from(`4 0 obj\n<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'),
      compressed,
      Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1')
    ])
  ]
  return Buffer.concat(parts)
}

export async function runClinArcOfflineAndPackageAudit(
  repoRoot = resolve(import.meta.dirname, '..')
) {
  // 1. Audit electron-builder.clinarc.yml manifest hygiene
  const builderManifestPath = join(repoRoot, 'electron-builder.clinarc.yml')
  assert.ok(existsSync(builderManifestPath), 'Missing electron-builder.clinarc.yml')
  const builderYaml = readFileSync(builderManifestPath, 'utf8')
  assert.match(builderYaml, /^appId:\s*com\.clinarc\.desktop$/m)
  assert.match(builderYaml, /^productName:\s*ClinArc$/m)
  assert.match(builderYaml, /^publish:\s*null$/m)
  assert.doesNotMatch(builderYaml, FORBIDDEN_BRAND_TOKENS_RE)
  assert.doesNotMatch(builderYaml, /NSCameraUsageDescription|NSMicrophoneUsageDescription/)

  // 2. Audit zero AGPL dependencies across root & cloud-control-plane package.json
  for (const relPkg of ['package.json', 'cloud-control-plane/package.json']) {
    const pkgPath = join(repoRoot, relPkg)
    if (!existsSync(pkgPath)) continue
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
    const allDeps = Object.keys({
      ...(pkg.dependencies ?? {}),
      ...(pkg.devDependencies ?? {}),
      ...(pkg.optionalDependencies ?? {})
    }).map((d) => d.toLowerCase())
    for (const forbidden of FORBIDDEN_AGPL_PACKAGES) {
      assert.ok(
        !allDeps.some((dep) => dep.includes(forbidden)),
        `Forbidden AGPL/restricted dependency "${forbidden}" detected in ${relPkg}`
      )
    }
  }

  // 3. Audit bundled core-consistency-v1.json covers all 8 RuleCategory types
  const rulePackPath = join(repoRoot, 'resources/clinarc-rules/core-consistency-v1.json')
  const rulePack = JSON.parse(readFileSync(rulePackPath, 'utf8'))
  const categories = new Set(rulePack.rules.map((r) => r.category))
  assert.deepEqual(categories, new Set(ALL_RULE_CATEGORIES))

  // 4. Audit UK legal & compliance docs for prohibited SaMD / Part 11 certification / WORM claims
  const legalDocs = [
    'docs/clinarc/compliance-readiness-board.md',
    'docs/clinarc/legal/uk-terms-of-service-draft.md',
    'docs/clinarc/legal/uk-privacy-and-data-minimization-notice-draft.md',
    'docs/clinarc/legal/uk-dpa-and-security-annex-draft.md'
  ]
  for (const relDoc of legalDocs) {
    const full = join(repoRoot, relDoc)
    if (!existsSync(full)) continue
    const text = readFileSync(full, 'utf8')
    assert.doesNotMatch(text, /\bis\s+21\s*CFR\s*Part\s*11\s*certified\b/i)
    assert.doesNotMatch(text, PROHIBITED_REGULATORY_CLAIMS_RE)
  }

  // 5. Runtime Socket / HTTP / HTTPS / TLS / DNS / Fetch Zero-Egress Audit
  const intercepted = []
  const origFetch = globalThis.fetch
  const origHttpReq = http.request
  const origHttpsReq = https.request
  const origSocketConnect = net.Socket.prototype.connect
  const origTlsConnect = tls.connect
  const origDnsLookup = dns.lookup

  globalThis.fetch = async (input) => {
    intercepted.push(`fetch:${String(input)}`)
    throw new Error('OFFLINE_AUDIT_BLOCKED_FETCH')
  }
  http.request = (...args) => {
    intercepted.push(`http.request:${String(args[0])}`)
    throw new Error('OFFLINE_AUDIT_BLOCKED_HTTP')
  }
  https.request = (...args) => {
    intercepted.push(`https.request:${String(args[0])}`)
    throw new Error('OFFLINE_AUDIT_BLOCKED_HTTPS')
  }
  net.Socket.prototype.connect = function (...args) {
    intercepted.push(`net.Socket.connect:${JSON.stringify(args[0])}`)
    throw new Error('OFFLINE_AUDIT_BLOCKED_SOCKET')
  }
  tls.connect = (...args) => {
    intercepted.push(`tls.connect:${JSON.stringify(args[0])}`)
    throw new Error('OFFLINE_AUDIT_BLOCKED_TLS')
  }
  dns.lookup = (hostname) => {
    intercepted.push(`dns.lookup:${hostname}`)
    throw new Error('OFFLINE_AUDIT_BLOCKED_DNS')
  }

  const scratch = mkdtempSync(join(tmpdir(), 'clinarc-offline-audit-'))
  try {
    const srcDir = join(scratch, 'sources')
    const outDir = join(scratch, 'output')
    const regDir = join(scratch, 'registry')
    mkdirSync(srcDir, { recursive: true })
    mkdirSync(outDir, { recursive: true })

    const protoPath = join(srcDir, 'protocol.pdf')
    const soaPath = join(srcDir, 'soa.csv')
    const icfPath = join(srcDir, 'icf.pdf')

    writeFileSync(
      protoPath,
      buildSampleFlatePdf('An electrocardiogram will be performed at 4 study visits. N = 120.')
    )
    writeFileSync(
      soaPath,
      'Procedure,Screening,C1D1,EOT\n12-Lead ECG,X,X,X\nCore Needle Biopsy,X,-,X\n',
      'utf8'
    )
    writeFileSync(
      icfPath,
      buildSampleFlatePdf('You will attend 2 clinic visits during the study.')
    )

    const coordinator = new ClinArcMainCoordinator({
      rulePackPath,
      sessionIndexDir: regDir,
      licenseStorageDir: join(regDir, 'license')
    })

    const snap = coordinator.runPreCheck({
      sessionId: 'offline-audit-01',
      outputDir: outDir,
      actorAlias: 'offline.auditor',
      sources: [
        { documentId: 'AUDIT-PROTO', role: 'PROTOCOL', filePath: protoPath },
        { documentId: 'AUDIT-SOA', role: 'SOA', filePath: soaPath },
        { documentId: 'AUDIT-ICF', role: 'ICF', filePath: icfPath }
      ]
    })
    assert.ok(snap.findings.length >= 2)

    coordinator.recordDisposition({
      sessionId: 'offline-audit-01',
      findingId: snap.findings[0].findingId,
      action: 'ACCEPT_CONFLICT',
      rationale: 'Verified offline during packaging audit.',
      actorAlias: 'offline.auditor'
    })

    const qaOut = coordinator.exportQaReport({
      sessionId: 'offline-audit-01',
      actorAlias: 'offline.auditor',
      passphrase: 'OfflineAuditPassphrase!2026'
    })
    const verifyRes = coordinator.verifyEvidenceBundle({
      bundlePath: qaOut.encryptedBundlePath,
      passphrase: 'OfflineAuditPassphrase!2026'
    })
    assert.equal(verifyRes.valid, true)

    const edcOut = coordinator.exportEdcDraft({
      sessionId: 'offline-audit-01',
      studyOid: 'CLINARC-OFFLINE-01'
    })

    assert.equal(
      intercepted.length,
      0,
      `Expected zero network/DNS/socket calls during offline pre-review, but caught: ${intercepted.join(', ')}`
    )

    return {
      interceptedNetworkAttempts: intercepted,
      exportedArtifactCount: qaOut.exportedFiles.length + edcOut.exportedFiles.length,
      verifiedRuleCount: rulePack.rules.length
    }
  } finally {
    globalThis.fetch = origFetch
    http.request = origHttpReq
    https.request = origHttpsReq
    net.Socket.prototype.connect = origSocketConnect
    tls.connect = origTlsConnect
    dns.lookup = origDnsLookup
    rmSync(scratch, { recursive: true, force: true })
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const res = await runClinArcOfflineAndPackageAudit()
  console.log(
    JSON.stringify(
      {
        ok: true,
        zeroNetworkEgressVerified: res.interceptedNetworkAttempts.length === 0,
        exportedArtifactCount: res.exportedArtifactCount,
        verifiedRuleCount: res.verifiedRuleCount
      },
      null,
      2
    )
  )
}
