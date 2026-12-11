import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { summarizeReviewOutcomes } from '../review-summary.ts'
import type { ReviewableFinding } from '../review-session-and-export.ts'
import { ClinArcMainCoordinator } from '../../ipc-handlers.ts'

const finding = (
  id: string,
  ruleId: string,
  state: ReviewableFinding['state'],
  decision?: Pick<ReviewableFinding, 'disposition' | 'reviewReasonCode' | 'reviewElapsedMs'>
): ReviewableFinding => ({
  findingId: id,
  ruleId,
  state,
  parseStatus: 'PARSED_CLEAN',
  summary: 's',
  verbatimQuotes: [],
  ...decision
})

test('Outcomes are counted per decision, per dismissal reason and per rule', () => {
  const summary = summarizeReviewOutcomes([
    finding('F1', 'CA-B', 'CONFLICT', { disposition: 'ACCEPT_CONFLICT', reviewElapsedMs: 60_000 }),
    finding('F2', 'CA-B', 'CONFLICT', {
      disposition: 'DISMISS_FALSE_POSITIVE',
      reviewReasonCode: 'EXTRACTION_ERROR',
      reviewElapsedMs: 20_000
    }),
    finding('F3', 'CA-A', 'NEEDS_HUMAN_VERIFICATION', {
      disposition: 'RESOLVE_VERIFICATION',
      reviewReasonCode: 'VERIFIED_INCONSISTENT',
      reviewElapsedMs: 40_000
    }),
    finding('F4', 'CA-A', 'NEEDS_HUMAN_VERIFICATION', {
      disposition: 'RESOLVE_VERIFICATION',
      reviewReasonCode: 'VERIFIED_CONSISTENT'
    }),
    finding('F5', 'CA-A', 'INSUFFICIENT_EVIDENCE', { disposition: 'DEFER_WITH_NOTE' }),
    finding('F6', 'CA-C', 'CONFLICT', { disposition: 'DISMISS_FALSE_POSITIVE' }),
    finding('F7', 'CA-C', 'CONFLICT', { reviewElapsedMs: 5_000 })
  ])
  assert.equal(summary.findingCount, 7)
  assert.deepEqual(summary.byState, {
    CONFLICT: 4,
    NEEDS_HUMAN_VERIFICATION: 2,
    INSUFFICIENT_EVIDENCE: 1
  })
  assert.equal(summary.confirmed, 2)
  assert.equal(summary.verifiedConsistent, 1)
  assert.equal(summary.dismissed, 2)
  assert.deepEqual(summary.dismissedByReason, { EXTRACTION_ERROR: 1, UNSPECIFIED: 1 })
  assert.equal(summary.deferred, 1)
  assert.equal(summary.pending, 1)
  assert.equal(summary.confirmedShare, 0.5)
  assert.equal(summary.totalReviewMs, 125_000)
  // Decided findings with a time: 60s, 20s, 40s. The pending finding's time is left out.
  assert.equal(summary.medianReviewMsPerDecidedFinding, 40_000)
  assert.deepEqual(
    summary.byRule.map((r) => [r.ruleId, r.findings, r.confirmed, r.dismissed, r.pending]),
    [
      ['CA-A', 3, 1, 0, 0],
      ['CA-B', 2, 1, 1, 0],
      ['CA-C', 2, 0, 1, 1]
    ]
  )
})

test('An undecided session reports no share and no median instead of zeros', () => {
  const summary = summarizeReviewOutcomes([finding('F1', 'CA-A', 'CONFLICT')])
  assert.equal(summary.confirmedShare, null)
  assert.equal(summary.medianReviewMsPerDecidedFinding, null)
  assert.equal(summarizeReviewOutcomes([]).findingCount, 0)
})

/** Reads one entry of a stored-or-deflated ZIP (enough for the reports ClinArc writes). */
const zipEntry = (zip: Buffer, name: string): string => {
  let offset = 0
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    const method = zip.readUInt16LE(offset + 8)
    const size = zip.readUInt32LE(offset + 18)
    const nameLength = zip.readUInt16LE(offset + 26)
    const extraLength = zip.readUInt16LE(offset + 28)
    const entryName = zip.toString('utf8', offset + 30, offset + 30 + nameLength)
    const start = offset + 30 + nameLength + extraLength
    const data = zip.subarray(start, start + size)
    if (entryName === name) return (method === 8 ? inflateRawSync(data) : data).toString('utf8')
    offset = start + size
  }
  throw new Error(`${name} not found`)
}

test('Every QA report leads with the review summary', () => {
  const root = mkdtempSync(join(tmpdir(), 'clinarc-review-summary-'))
  try {
    const demo = (name: string): string =>
      join(import.meta.dirname, '../../../../../docs/clinarc/demo-study', name)
    const coordinator = new ClinArcMainCoordinator({ sessionIndexDir: join(root, 'index') })
    const snapshot = coordinator.runPreCheck({
      sessionId: 'SUMMARY-1',
      outputDir: join(root, 'out'),
      actorAlias: 'reviewer.1',
      sources: [
        { documentId: 'P', role: 'PROTOCOL', filePath: demo('ARC-DEMO-01_Protocol.md') },
        { documentId: 'S', role: 'SOA', filePath: demo('ARC-DEMO-01_SoA.csv') },
        { documentId: 'I', role: 'ICF', filePath: demo('ARC-DEMO-01_ICF.md') }
      ]
    })
    const [first, second] = snapshot.findings
    assert.ok(first && second)
    coordinator.recordDisposition({
      sessionId: 'SUMMARY-1',
      findingId: first.findingId,
      action: 'ACCEPT_CONFLICT',
      reasonCode: 'CORRECTION_REQUIRED',
      actorAlias: 'reviewer.1',
      elapsedMs: 30_000
    })
    coordinator.recordDisposition({
      sessionId: 'SUMMARY-1',
      findingId: second.findingId,
      action: 'DISMISS_FALSE_POSITIVE',
      reasonCode: 'EQUIVALENT_WORDING',
      rationale: 'Same meaning.',
      actorAlias: 'reviewer.1',
      elapsedMs: 10_000
    })
    const outcome = coordinator.exportQaReport({ sessionId: 'SUMMARY-1', actorAlias: 'reviewer.1' })
    const file = (suffix: string): string => outcome.exportedFiles.find((f) => f.endsWith(suffix))!

    const markdown = readFileSync(file('.md'), 'utf8')
    assert.ok(markdown.indexOf('## 审阅摘要') < markdown.indexOf('## 1. '))
    assert.match(markdown, /确认为问题 1，核实一致 0，判为误报 1（EQUIVALENT_WORDING 1）/)
    assert.match(markdown, /确认为问题的比例：50%/)
    assert.match(markdown, /不代表规则的总体准确率/)

    const json = JSON.parse(readFileSync(file('.json'), 'utf8'))
    assert.equal(json.reviewSummary.confirmed, 1)
    assert.equal(json.reviewSummary.dismissed, 1)
    assert.equal(json.reviewSummary.findingCount, snapshot.findings.length)

    const docx = zipEntry(readFileSync(file('.docx')), 'word/document.xml')
    assert.ok(docx.indexOf('审阅摘要') < docx.indexOf('1. 解析覆盖率'))
    const workbook = zipEntry(readFileSync(file('.xlsx')), 'xl/workbook.xml')
    assert.match(workbook, /Review_Summary/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
