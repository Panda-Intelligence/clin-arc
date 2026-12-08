import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ClinArcMainCoordinator } from '../ipc-handlers.ts'
import { buildXlsxBuffer } from '../export/ooxml-qa-report-exporter.ts'
import { DesktopLicenseAndRuleUpdater } from '../license/desktop-license-and-rule-updater.ts'

const RULE_PACK = join(process.cwd(), 'resources/clinarc-rules/core-consistency-v1.json')

function fixture(): {
  root: string
  outDir: string
  indexDir: string
  protoPath: string
  soaPath: string
  icfPath: string
} {
  const root = mkdtempSync(join(tmpdir(), 'clinarc-mvp-'))
  const srcDir = join(root, 'src')
  mkdirSync(srcDir, { recursive: true })
  const protoPath = join(srcDir, 'Protocol.txt')
  const soaPath = join(srcDir, 'SoA.xlsx')
  const icfPath = join(srcDir, 'ICF.txt')
  writeFileSync(protoPath, 'Age >= 18 years\n\nAge > 18 years')
  writeFileSync(
    soaPath,
    buildXlsxBuffer({
      sheetName: 'SoA',
      rows: [
        ['Procedure', 'C1D1 (±1 day)'],
        ['Tumor Biopsy', 'X']
      ]
    })
  )
  writeFileSync(icfPath, 'Standard blood collection.')
  return {
    root,
    outDir: join(root, 'out'),
    indexDir: join(root, 'index'),
    protoPath,
    soaPath,
    icfPath
  }
}

test('rule coverage marks rules whose documents are missing as NOT_EVALUATED', () => {
  const fx = fixture()
  const coordinator = new ClinArcMainCoordinator({
    sessionIndexDir: fx.indexDir,
    rulePackPath: RULE_PACK
  })
  const snap = coordinator.runPreCheck({
    sessionId: 'cov-1',
    outputDir: fx.outDir,
    actorAlias: 'reviewer.a',
    sources: [{ documentId: 'P1', role: 'PROTOCOL', filePath: fx.protoPath }]
  })
  const coverage = new Map(snap.ruleCoverage?.map((c) => [c.ruleId, c]))
  assert.equal(coverage.size, 8)
  assert.equal(coverage.get('CA-ELIGIBILITY-005')?.status, 'EVALUATED')
  assert.equal(coverage.get('CA-ICF-INVASIVE-004')?.status, 'NOT_EVALUATED')
  assert.deepEqual(coverage.get('CA-ICF-INVASIVE-004')?.missingRoles, ['SOA', 'ICF'])
  assert.equal(coverage.get('CA-SAMPLE-SIZE-ARMS-008')?.status, 'PARTIAL')
})

test('a corrupt document becomes PARSE_FAILED without aborting the pre-check', () => {
  const fx = fixture()
  const corrupt = join(fx.root, 'src', 'Broken_SoA.xlsx')
  writeFileSync(corrupt, Buffer.from('this is not a zip archive'))
  const coordinator = new ClinArcMainCoordinator({
    sessionIndexDir: fx.indexDir,
    rulePackPath: RULE_PACK
  })
  const snap = coordinator.runPreCheck({
    sessionId: 'corrupt-1',
    outputDir: fx.outDir,
    actorAlias: 'reviewer.a',
    sources: [
      { documentId: 'P1', role: 'PROTOCOL', filePath: fx.protoPath },
      { documentId: 'S1', role: 'SOA', filePath: corrupt }
    ]
  })
  const soa = snap.parseBlindSpots.find((b) => b.role === 'SOA')
  assert.equal(soa?.parseStatus, 'PARSE_FAILED')
  assert.match(soa?.sha256 ?? '', /^[0-9a-f]{64}$/)
  assert.notEqual(soa?.sha256, '0'.repeat(64))
  assert.ok(snap.parseDiagnostics?.some((d) => d.role === 'SOA' && d.status === 'PARSE_FAILED'))
  const gate = snap.findings.find((f) => f.ruleId === 'CA-PARSE-GATE-001')
  assert.equal(gate?.state, 'INSUFFICIENT_EVIDENCE')
  assert.equal(gate?.sourceEvidence?.[0]?.sha256, soa?.sha256)
})

test('unsupported file types, missing output folder and missing reviewer are rejected up front', () => {
  const fx = fixture()
  const doc = join(fx.root, 'src', 'Protocol.doc')
  writeFileSync(doc, 'legacy word')
  const coordinator = new ClinArcMainCoordinator({
    sessionIndexDir: fx.indexDir,
    rulePackPath: RULE_PACK
  })
  const base = { sessionId: 's', outputDir: fx.outDir, actorAlias: 'reviewer.a' }
  assert.throws(
    () =>
      coordinator.runPreCheck({
        ...base,
        sources: [{ documentId: 'P', role: 'PROTOCOL', filePath: doc }]
      }),
    /UNSUPPORTED_FILE_TYPE/
  )
  assert.throws(
    () =>
      coordinator.runPreCheck({
        ...base,
        outputDir: ' ',
        sources: [{ documentId: 'P', role: 'PROTOCOL', filePath: fx.protoPath }]
      }),
    /OUTPUT_DIR_REQUIRED/
  )
  assert.throws(
    () =>
      coordinator.runPreCheck({
        ...base,
        actorAlias: '',
        sources: [{ documentId: 'P', role: 'PROTOCOL', filePath: fx.protoPath }]
      }),
    /REVIEWER_REQUIRED/
  )
})

test('decisions carry reason codes and review time into reports, and tampering is detected', () => {
  const fx = fixture()
  const key = randomBytes(32)
  const coordinator = new ClinArcMainCoordinator({
    sessionIndexDir: fx.indexDir,
    rulePackPath: RULE_PACK,
    stateEncryptionKey: key,
    appVersion: '9.9.9'
  })
  const snap = coordinator.runPreCheck({
    sessionId: 'decide-1',
    outputDir: fx.outDir,
    actorAlias: 'reviewer.a',
    sources: [
      { documentId: 'P1', role: 'PROTOCOL', filePath: fx.protoPath },
      { documentId: 'S1', role: 'SOA', filePath: fx.soaPath },
      { documentId: 'I1', role: 'ICF', filePath: fx.icfPath }
    ]
  })
  const target = snap.findings[0]
  assert.throws(
    () =>
      coordinator.recordDisposition({
        sessionId: 'decide-1',
        findingId: target.findingId,
        action: 'DISMISS_FALSE_POSITIVE',
        reasonCode: 'NEEDS_SPONSOR_INPUT',
        rationale: 'Reason belongs to a different action',
        actorAlias: 'reviewer.a'
      }),
    /REASON_CODE_INVALID/
  )
  coordinator.recordDisposition({
    sessionId: 'decide-1',
    findingId: target.findingId,
    action: 'DEFER_WITH_NOTE',
    reasonCode: 'NEEDS_MEDICAL_REVIEW',
    rationale: 'Medical monitor to confirm.',
    actorAlias: 'reviewer.a',
    elapsedMs: 30_000
  })
  const after = coordinator.recordDisposition({
    sessionId: 'decide-1',
    findingId: target.findingId,
    action: 'ACCEPT_CONFLICT',
    reasonCode: 'CORRECTION_REQUIRED',
    actorAlias: 'reviewer.a',
    elapsedMs: 12_500
  })
  const decided = after.findings.find((f) => f.findingId === target.findingId)
  assert.equal(decided?.reviewElapsedMs, 42_500)
  assert.equal(decided?.reviewDecisionCount, 2)
  assert.equal(decided?.reviewReasonCode, 'CORRECTION_REQUIRED')

  // No passphrase: reports are written but no unopenable bundle.
  const out = coordinator.exportQaReport({ sessionId: 'decide-1', actorAlias: 'reviewer.a' })
  assert.equal(out.encryptedBundlePath, undefined)
  assert.ok(!out.exportedFiles.some((f) => f.endsWith('.enc.json')))
  const report = JSON.parse(readFileSync(join(fx.outDir, 'ClinArc_QA_Review_Report.json'), 'utf8'))
  assert.equal(report.manifest.appVersion, '9.9.9')
  assert.equal(report.reviewEffort.totalElapsedMs, 42_500)
  assert.equal(report.ruleCoverage.length, 8)
  const csv = readFileSync(join(fx.outDir, 'ClinArc_QA_Review_Report.csv'), 'utf8')
  assert.match(csv, /CORRECTION_REQUIRED/)
  assert.match(csv, /"43"/)

  // State on disk is encrypted: no extracted document text in plaintext.
  const [saved] = coordinator.listSessions()
  assert.ok(saved.stateFilePath.endsWith('.enc.json'))
  const rawState = readFileSync(saved.stateFilePath, 'utf8')
  assert.doesNotMatch(rawState, /Tumor Biopsy|Standard blood collection/)
  assert.ok(!existsSync(join(fx.outDir, 'ClinArc_Session_State.json')))

  // Resume on the same device works; a different key cannot open it.
  const resumed = new ClinArcMainCoordinator({
    sessionIndexDir: fx.indexDir,
    rulePackPath: RULE_PACK,
    stateEncryptionKey: key
  }).loadSession({ stateFilePath: saved.stateFilePath })
  assert.equal(
    resumed.findings.find((f) => f.findingId === target.findingId)?.reviewElapsedMs,
    42_500
  )
  assert.throws(
    () =>
      new ClinArcMainCoordinator({
        sessionIndexDir: fx.indexDir,
        rulePackPath: RULE_PACK,
        stateEncryptionKey: randomBytes(32)
      }).loadSession({ stateFilePath: saved.stateFilePath }),
    /SESSION_DECRYPT_FAILED/
  )
})

test('editing a recorded rationale in plaintext state is detected on resume', () => {
  const fx = fixture()
  const coordinator = new ClinArcMainCoordinator({
    sessionIndexDir: fx.indexDir,
    rulePackPath: RULE_PACK
  })
  const snap = coordinator.runPreCheck({
    sessionId: 'tamper-1',
    outputDir: fx.outDir,
    actorAlias: 'reviewer.a',
    sources: [
      { documentId: 'P1', role: 'PROTOCOL', filePath: fx.protoPath },
      { documentId: 'S1', role: 'SOA', filePath: fx.soaPath },
      { documentId: 'I1', role: 'ICF', filePath: fx.icfPath }
    ]
  })
  coordinator.recordDisposition({
    sessionId: 'tamper-1',
    findingId: snap.findings[0].findingId,
    action: 'DISMISS_FALSE_POSITIVE',
    reasonCode: 'EQUIVALENT_WORDING',
    rationale: 'Wording is equivalent per SME.',
    actorAlias: 'reviewer.a'
  })
  const [saved] = coordinator.listSessions()
  const state = readFileSync(saved.stateFilePath, 'utf8')
  writeFileSync(
    saved.stateFilePath,
    state.replaceAll('Wording is equivalent per SME.', 'Approved by sponsor, no action.')
  )
  assert.throws(
    () =>
      new ClinArcMainCoordinator({
        sessionIndexDir: fx.indexDir,
        rulePackPath: RULE_PACK
      }).loadSession({
        stateFilePath: saved.stateFilePath
      }),
    /does not match the recorded event chain/
  )
})

test('deleting a saved session removes it from the list and deletes its state file', () => {
  const fx = fixture()
  const coordinator = new ClinArcMainCoordinator({
    sessionIndexDir: fx.indexDir,
    rulePackPath: RULE_PACK
  })
  coordinator.runPreCheck({
    sessionId: 'del-1',
    outputDir: fx.outDir,
    actorAlias: 'reviewer.a',
    sources: [{ documentId: 'P1', role: 'PROTOCOL', filePath: fx.protoPath }]
  })
  const [saved] = coordinator.listSessions()
  assert.ok(existsSync(saved.stateFilePath))
  assert.deepEqual(coordinator.deleteSession({ stateFilePath: saved.stateFilePath }), [])
  assert.ok(!existsSync(saved.stateFilePath))
  assert.throws(
    () => coordinator.loadSession({ stateFilePath: saved.stateFilePath }),
    /SESSION_NOT_REGISTERED/
  )
})

test('license read-only mode blocks new decisions', () => {
  const fx = fixture()
  const coordinator = new ClinArcMainCoordinator({
    sessionIndexDir: fx.indexDir,
    rulePackPath: RULE_PACK
  })
  const snap = coordinator.runPreCheck({
    sessionId: 'ro-1',
    outputDir: fx.outDir,
    actorAlias: 'reviewer.a',
    sources: [{ documentId: 'P1', role: 'PROTOCOL', filePath: fx.protoPath }]
  })
  const gated = new ClinArcMainCoordinator({
    sessionIndexDir: fx.indexDir,
    rulePackPath: RULE_PACK,
    enforceActivationGate: true,
    allowTrustOnFirstUse: false
  })
  const [saved] = gated.listSessions()
  gated.loadSession({ stateFilePath: saved.stateFilePath })
  assert.throws(
    () =>
      gated.recordDisposition({
        sessionId: 'ro-1',
        findingId: snap.findings[0]?.findingId ?? 'none',
        action: 'ACCEPT_CONFLICT',
        actorAlias: 'reviewer.a'
      }),
    /LICENSE_READ_ONLY/
  )
})

test('evaluation builds refuse licensing calls; release builds never trust a server-sent key', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clinarc-lic-'))
  const evaluation = new DesktopLicenseAndRuleUpdater({
    storageDir: join(dir, 'eval'),
    bundledRulePackPath: RULE_PACK,
    licensingMode: 'EVALUATION'
  })
  assert.equal(evaluation.getStatus().licensingMode, 'EVALUATION')
  assert.equal(evaluation.getStatus().entitledForPreCheck, true)
  await assert.rejects(
    evaluation.activateSeat({ activationCode: 'CLINARC-ACT-ABCD-EFGH-JKLM' }),
    /LICENSING_NOT_CONFIGURED/
  )
  await assert.rejects(evaluation.syncSignedRulePack(), /LICENSING_NOT_CONFIGURED/)

  // A server that supplies its own key must not be trusted when TOFU is off.
  const fakeFetch = (async () =>
    new Response(
      JSON.stringify({
        seatId: 'seat',
        subscriptionId: 'sub',
        publicKeyPem: '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA\n-----END PUBLIC KEY-----',
        lease: {
          subscriptionId: 'sub',
          status: 'active',
          validUntilSec: 9_999_999_999,
          offlineGraceUntilSec: 9_999_999_999,
          signatureBase64: 'AAAA'
        }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )) as typeof fetch
  const release = new DesktopLicenseAndRuleUpdater({
    storageDir: join(dir, 'release'),
    bundledRulePackPath: RULE_PACK,
    fetchFn: fakeFetch,
    licensingMode: 'LICENSED',
    allowTrustOnFirstUse: false,
    defaultControlPlaneOrigin: 'https://licensing.example.com',
    lockControlPlaneOrigin: true
  })
  await assert.rejects(
    release.activateSeat({
      activationCode: 'CLINARC-ACT-ABCD-EFGH-JKLM',
      controlPlaneOrigin: 'https://attacker.example.net'
    }),
    /No trusted Ed25519 public key/
  )
  assert.equal(release.getStatus().controlPlaneOrigin, 'https://licensing.example.com')
})
