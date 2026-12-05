import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ClinArcPreCheckSnapshot } from '../../../../shared/clinarc/ipc-contract.ts'
import { fileHash, pipelineFingerprint, type GroundTruth } from '../blind-eval-corpus.ts'
import { loadVersionedRulePack } from '../../rules/tristate-engine.ts'
import { executeBlindEvalBatchDirectory, scoreStudy } from '../blind-eval-batch-runner.ts'

test('Blind-eval batch CLI (--demo) scores multi-format cases, surfaces scanned blind spots, and exports Markdown + JSON attribution reports', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'clinarc-w10-cli-'))
  try {
    const outDir = join(scratch, 'eval-out')
    const run = spawnSync(
      process.execPath,
      ['scripts/clinarc-run-blind-eval.mjs', '--demo', '--out-dir', outDir],
      {
        cwd: process.cwd(),
        encoding: 'utf8'
      }
    )
    assert.equal(run.status, 0, run.stderr)

    const summary = JSON.parse(run.stdout) as {
      ok: boolean
      totalCases: number
      fatalConflictRecall: number
      precision: number
      parseDegradationCoverage: number
      slmVerdict: string
      markdownReportPath: string
      jsonReportPath: string
    }
    assert.equal(JSON.parse(run.stdout).purpose, 'SYNTHETIC_DEMONSTRATION')
    assert.equal(summary.ok, true)
    assert.equal(summary.totalCases, 5)
    assert.equal(summary.fatalConflictRecall, 1)
    assert.equal(summary.precision, 1)
    assert.equal(summary.parseDegradationCoverage, 1)
    assert.equal(summary.slmVerdict, 'STAY_DETERMINISTIC_RULE_ONLY')

    assert.equal(existsSync(summary.markdownReportPath), true)
    assert.equal(existsSync(summary.jsonReportPath), true)

    const md = readFileSync(summary.markdownReportPath, 'utf8')
    assert.match(md, /BLIND-ONC-101/)
    assert.match(md, /BLIND-SCAN-104/)
    assert.match(md, /BLIND_SPOT_SURFACED/)
    assert.match(md, /STAY_DETERMINISTIC_RULE_ONLY/)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('Frozen evaluation binds sources, permissions, families, annotations and pipeline before reporting', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'clinarc-admission-'))
  try {
    const corpusDir = join(scratch, 'corpus'),
      outputDir = join(scratch, 'out')
    const caseDir = join(corpusDir, 'CASE1')
    mkdirSync(caseDir, { recursive: true })
    const studyFamily = 'blind-family'
    const ledger = {
      entries: [{ source: 'partner', canProcess: 'PERMITTED', canTrain: 'PROHIBITED' }],
      fixturePartitions: { dev: [{ studyFamily: 'another-family' }], blindEval: [{ studyFamily }] }
    }
    const ledgerPath = join(scratch, 'ledger.json')
    const annotation = join(caseDir, 'ground-truth.json')
    const protocol = join(caseDir, 'protocol.txt')
    const manifestPath = join(corpusDir, 'corpus-manifest.json')
    writeFileSync(ledgerPath, JSON.stringify(ledger))
    writeFileSync(protocol, '1. Screening\nParticipants will attend two visits.\n')
    writeFileSync(
      annotation,
      JSON.stringify({ caseId: 'CASE1', studyFamily, findings: [], blindSpots: [] })
    )
    const source = {
      role: 'PROTOCOL',
      filename: 'protocol.txt',
      ledgerSource: 'partner',
      rightsEvidenceRef: 'rights-1',
      sha256: fileHash(protocol)
    }
    const item = {
      caseId: 'CASE1',
      studyFamily,
      therapeuticArea: 'Oncology',
      language: 'en',
      templateFamily: 'partner-1',
      annotationEvidenceRef: 'review-1',
      reviewerAliases: ['A', 'B'],
      groundTruthSha256: fileHash(annotation),
      sources: [source],
      reviewTiming: { manualMinutes: 40, assistedMinutes: 30, qualityAccepted: true }
    }
    const rules = loadVersionedRulePack(
      join(process.cwd(), 'resources/clinarc-rules/core-consistency-v1.json')
    )
    const manifest = {
      purpose: 'FROZEN_CORPUS_EVALUATION',
      schemaVersion: 1,
      ledgerSha256: fileHash(ledgerPath),
      rulePackSha256: rules.sha256,
      pipelineSha256: pipelineFingerprint(),
      cases: [item]
    }
    function execute(): ReturnType<typeof executeBlindEvalBatchDirectory> {
      writeFileSync(manifestPath, JSON.stringify(manifest))
      return executeBlindEvalBatchDirectory({
        corpusDir,
        outputDir,
        ledgerPath,
        manifestSha256: fileHash(manifestPath)
      })
    }
    const good = execute()
    assert.equal(good.purpose, 'FROZEN_CORPUS_EVALUATION')
    assert.equal(good.strata.find((stratum) => stratum.dimension === 'language')?.value, 'en')
    assert.equal(good.cases[0].sources[0].sha256, fileHash(protocol))
    assert.equal(good.summary.totalCases, 1)
    assert.equal(good.summary.fatalConflictRecall, null)
    assert.equal(good.summary.parseDegradationCoverage, null)
    assert.deepEqual(good.timing, { comparableCases: 1, medianPairedTimeSaving: 0.25 })
    assert.equal(good.slmGate.slmAllowed, false)

    assert.throws(
      () => executeBlindEvalBatchDirectory({ corpusDir, outputDir, ledgerPath }),
      /frozen manifest SHA/
    )
    item.studyFamily = 'another-family'
    assert.throws(execute, /PARTITION_LEAK_DETECTED/)
    item.studyFamily = ''
    assert.throws(execute, /study family/)
    item.studyFamily = studyFamily
    item.annotationEvidenceRef = ''
    assert.throws(execute, /annotation evidence/)
    item.annotationEvidenceRef = 'review-1'
    item.reviewerAliases = ['A', 'A']
    assert.throws(execute, /distinct reviewer/)
    item.reviewerAliases = ['A', 'B']
    source.rightsEvidenceRef = ''
    assert.throws(execute, /evaluation clearance/)
    source.rightsEvidenceRef = 'rights-1'
    ledger.entries[0].canProcess = 'PROHIBITED'
    writeFileSync(ledgerPath, JSON.stringify(ledger))
    assert.throws(execute, /ledger, rules or pipeline differ/)
    manifest.ledgerSha256 = fileHash(ledgerPath)
    assert.throws(execute, /evaluation clearance/)
    ledger.entries[0].canProcess = 'PERMITTED'
    writeFileSync(ledgerPath, JSON.stringify(ledger))
    manifest.ledgerSha256 = fileHash(ledgerPath)
    writeFileSync(protocol, 'edited')
    assert.throws(execute, /source hash mismatch/)
    source.sha256 = fileHash(protocol)
    writeFileSync(annotation, '[]')
    assert.throws(execute, /annotation hash mismatch/)
    rmSync(ledgerPath)
    assert.throws(execute, /ENOENT/)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('Matches each anchored finding once; a document-wide blind spot never masks a different conflict', () => {
  const anchor = {
    documentId: 'protocol',
    documentRole: 'PROTOCOL',
    pageNumber: 3,
    verbatimQuote: 'Total sample size 120',
    footnoteMarkers: []
  } as const
  const finding = {
    findingId: '1',
    ruleId: 'RULE-1',
    state: 'CONFLICT',
    parseStatus: 'PARSED_CLEAN',
    summary: 'sample size',
    remediationGuidance: '',
    verbatimQuotes: [],
    anchors: [anchor]
  } as const
  const snapshot: ClinArcPreCheckSnapshot = {
    sessionId: 'case',
    outputDir: 'out',
    rulePackVersion: 'v',
    rulePackSha256: 'digest',
    latestEventHash: '',
    parseBlindSpots: [
      { documentId: 'icf', role: 'ICF', sha256: 'icf', parseStatus: 'PARSE_FAILED' }
    ],
    findings: [
      finding,
      { ...finding, findingId: 'duplicate' },
      { ...finding, findingId: 'wrong-place', ruleId: 'RULE-2' },
      {
        ...finding,
        findingId: 'parse',
        ruleId: 'CA-PARSE-GATE-001',
        state: 'INSUFFICIENT_EVIDENCE',
        anchors: [{ ...anchor, documentRole: 'ICF', pageNumber: 1 }]
      }
    ]
  }
  const truth: GroundTruth = {
    caseId: 'case',
    studyFamily: 'f',
    findings: [
      {
        id: 'sample',
        ruleId: 'RULE-1',
        state: 'CONFLICT',
        anchors: [{ role: 'PROTOCOL', pageNumber: 3, quote: 'sample size' }]
      },
      {
        id: 'other',
        ruleId: 'RULE-2',
        state: 'CONFLICT',
        anchors: [{ role: 'PROTOCOL', pageNumber: 4, quote: 'sample size' }]
      }
    ],
    blindSpots: [{ role: 'ICF' }, { role: 'ICF', pageNumber: 1 }]
  }
  const result = scoreStudy(truth, snapshot, new Set(['RULE-1', 'RULE-2']))
  assert.deepEqual(
    result.rows.map(({ goldId, predictedId }) => [goldId, predictedId]),
    [
      ['sample', '1'],
      ['other', null],
      [null, 'wrong-place'],
      [null, 'duplicate']
    ]
  )
  assert.deepEqual(
    result.blindSpots.map((s) => s.surfaced),
    [true, false]
  )
  assert.equal(result.predictions.length, 4)
})
