import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { executeBlindEvalBatchDirectory } from '../blind-eval-batch-runner.ts'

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

test('executeBlindEvalBatchDirectory enforces dev-vs-blindEval partition isolation against license-ledger.json', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'clinarc-w10-leak-'))
  try {
    const corpusDir = join(scratch, 'corpus')
    const outDir = join(scratch, 'out')
    const leakedCase = join(corpusDir, 'DEV-LEAK-01')
    mkdirSync(leakedCase, { recursive: true })

    writeFileSync(join(leakedCase, 'protocol.md'), 'Age >= 18 years.\n', 'utf8')
    writeFileSync(
      join(leakedCase, 'ground-truth.json'),
      JSON.stringify(
        {
          caseId: 'DEV-LEAK-01',
          // PMC-CCBY-ONC-2024-A is registered under fixturePartitions.dev in license-ledger.json!
          studyFamily: 'PMC-CCBY-ONC-2024-A',
          expectedFindingState: 'NONE'
        },
        null,
        2
      ),
      'utf8'
    )

    assert.throws(
      () =>
        executeBlindEvalBatchDirectory({
          corpusDir,
          outputDir: outDir
        }),
      /PARTITION_LEAK_DETECTED/
    )
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
