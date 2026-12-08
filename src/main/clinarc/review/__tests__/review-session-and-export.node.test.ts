import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  decryptEvidenceBundle,
  HumanReviewSessionOwner,
  verifyReviewEventChain
} from '../review-session-and-export.ts'

test('HumanReviewSessionOwner enforces mandatory rationale on dismissal/deferral, detects hash tampering, and top-surfaces parse blind spots', () => {
  const root = mkdtempSync(join(tmpdir(), 'clinarc-w3-rev-'))
  const srcDir = join(root, 'inputs')
  const outDir = join(root, 'qa-outputs')
  mkdirSync(srcDir, { recursive: true })

  // Disjoint folder check
  assert.throws(
    () =>
      new HumanReviewSessionOwner({
        sourceDir: srcDir,
        outputDir: join(srcDir, 'nested'),
        actorAlias: 'reviewer.uk',
        inputDigests: [],
        initialFindings: []
      }),
    /strictly disjoint/
  )

  const session = new HumanReviewSessionOwner({
    sourceDir: srcDir,
    outputDir: outDir,
    actorAlias: 'qa.lead',
    inputDigests: [
      {
        documentId: 'PROTO-01',
        role: 'PROTOCOL',
        sha256: '1'.repeat(64),
        parseStatus: 'PARSED_CLEAN'
      },
      { documentId: 'ICF-01', role: 'ICF', sha256: '2'.repeat(64), parseStatus: 'PARSE_DEGRADED' }
    ],
    initialFindings: [
      {
        findingId: 'F-101',
        ruleId: 'CA-VISIT-WINDOW-002',
        state: 'CONFLICT',
        parseStatus: 'PARSED_CLEAN',
        summary: 'Visit C1D14 window ±2d vs ±3d',
        verbatimQuotes: ['C1D14 ± 2 days', 'C1D14 ± 3 days']
      }
    ]
  })

  // Dismissal without rationale must throw
  assert.throws(
    () =>
      session.recordDisposition({
        findingId: 'F-101',
        action: 'DISMISS_FALSE_POSITIVE',
        rationale: '',
        actorAlias: 'qa.lead'
      }),
    /requires an explicit human reviewer rationale/
  )

  session.recordDisposition({
    findingId: 'F-101',
    action: 'DISMISS_FALSE_POSITIVE',
    reasonCode: 'NOT_APPLICABLE_TO_DOCUMENT',
    elapsedMs: 42_000,
    rationale: 'Protocol Amendment 2 clarified ±3 days applies to outpatient sites.',
    actorAlias: 'qa.lead'
  })

  const key = randomBytes(32)
  const exported = session.exportQaReviewReport('qa.lead', key)
  const md = readFileSync(exported.markdownPath, 'utf8')
  assert.ok(md.includes('QA 审阅报告'))
  assert.ok(md.includes('非 CSR 临床研究报告'))
  assert.ok(md.includes('不声明 21 CFR Part 11 认证'))
  assert.ok(md.includes('未完全覆盖警告 [PARSE_DEGRADED]'))

  // Verify intact hash chain & tamper detection
  assert.equal(verifyReviewEventChain(session.events).valid, true)
  const tampered = session.events.map((e, idx) =>
    idx === 1 ? { ...e, actorAlias: 'attacker' } : e
  )
  const tamperCheck = verifyReviewEventChain(tampered)
  assert.equal(tamperCheck.valid, false)
  assert.equal(tamperCheck.brokenAtSequence, 2)

  // Verify AES-256-GCM encrypted bundle round-trip
  assert.ok(exported.encryptedBundlePath)
  const decrypted = decryptEvidenceBundle(readFileSync(exported.encryptedBundlePath, 'utf8'), key)
  assert.ok(decrypted.includes('"findingId": "F-101"'))
})
