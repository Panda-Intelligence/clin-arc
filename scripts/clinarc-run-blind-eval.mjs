#!/usr/bin/env node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { deflateSync } from 'node:zlib'
import { executeBlindEvalBatchDirectory } from '../src/main/clinarc/eval/blind-eval-batch-runner.ts'

// CLI entrypoint for ClinArc Blind-Evaluation Batch Runner (mvp-11).
// Usage:
//   node scripts/clinarc-run-blind-eval.mjs --corpus-dir <dir> --out-dir <dir> [--min-cases 30]
//   node scripts/clinarc-run-blind-eval.mjs --demo [--out-dir <dir>]

function parseArgs(argv) {
  const out = {
    corpusDir: '',
    outDir: '',
    rulePackPath: undefined,
    ledgerPath: undefined,
    minCases: 30,
    demo: false
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--demo') {
      out.demo = true
    } else if (arg === '--corpus-dir' && argv[i + 1]) {
      out.corpusDir = argv[++i]
    } else if (arg === '--out-dir' && argv[i + 1]) {
      out.outDir = argv[++i]
    } else if (arg === '--rule-pack' && argv[i + 1]) {
      out.rulePackPath = argv[++i]
    } else if (arg === '--ledger' && argv[i + 1]) {
      out.ledgerPath = argv[++i]
    } else if (arg === '--min-cases' && argv[i + 1]) {
      out.minCases = Number.parseInt(argv[++i], 10) || 30
    }
  }
  return out
}

function buildFlatePdfPage(lines, scannedImageOnly = false) {
  const contentStr = scannedImageOnly
    ? 'q 500 0 0 700 50 50 cm /Im1 Do Q'
    : lines
        .map((text, idx) => `BT /F1 11 Tf 1 0 0 1 72 ${720 - idx * 24} Tm (${text}) Tj ET`)
        .join('\n')
  const compContent = deflateSync(Buffer.from(contentStr, 'latin1'))
  const chunks = [
    Buffer.from('%PDF-1.4\n', 'latin1'),
    Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n', 'latin1'),
    Buffer.from('2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n', 'latin1')
  ]
  if (scannedImageOnly) {
    const px = deflateSync(Buffer.alloc(32, 0xff))
    chunks.push(
      Buffer.from(
        '3 0 obj\n<< /Type /Page /Parent 2 0 R /Resources << /XObject << /Im1 5 0 R >> >> /Contents 4 0 R >>\nendobj\n',
        'latin1'
      ),
      Buffer.concat([
        Buffer.from(
          `4 0 obj\n<< /Length ${compContent.length} /Filter /FlateDecode >>\nstream\n`,
          'latin1'
        ),
        compContent,
        Buffer.from('\nendstream\nendobj\n', 'latin1')
      ]),
      Buffer.concat([
        Buffer.from(
          `5 0 obj\n<< /Type /XObject /Subtype /Image /Width 8 /Height 4 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${px.length} >>\nstream\n`,
          'latin1'
        ),
        px,
        Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1')
      ])
    )
  } else {
    chunks.push(
      Buffer.from(
        '3 0 obj\n<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Contents 4 0 R >>\nendobj\n',
        'latin1'
      ),
      Buffer.concat([
        Buffer.from(
          `4 0 obj\n<< /Length ${compContent.length} /Filter /FlateDecode >>\nstream\n`,
          'latin1'
        ),
        compContent,
        Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1')
      ])
    )
  }
  return Buffer.concat(chunks)
}

function populateSyntheticDemoCorpus(corpusDir) {
  // Case 1: Oncology sample size & arm ratio conflict (BLIND-ONC-101)
  const c1 = join(corpusDir, 'BLIND-ONC-101')
  mkdirSync(c1, { recursive: true })
  writeFileSync(
    join(c1, 'protocol.pdf'),
    buildFlatePdfPage([
      '1. Synopsis',
      'Total sample size N = 120 adult patients randomized 2:1 across arms.',
      '9. Statistical Design',
      'Total sample size of 180 patients allocated in a 1:1 randomization ratio.'
    ])
  )
  writeFileSync(join(c1, 'soa.csv'), 'Procedure,Screening,C1D1\nVital Signs,X,X\n', 'utf8')
  writeFileSync(
    join(c1, 'ground-truth.json'),
    JSON.stringify(
      {
        caseId: 'BLIND-ONC-101',
        studyFamily: 'PMC-CCBY-ONC-2025-X',
        expectedFindingState: 'CONFLICT',
        targetCategory: 'SAMPLE_SIZE_ARMS_CONSISTENCY'
      },
      null,
      2
    )
  )

  // Case 2: Neurology invasive lumbar puncture missing from ICF (BLIND-NEU-102)
  const c2 = join(corpusDir, 'BLIND-NEU-102')
  mkdirSync(c2, { recursive: true })
  writeFileSync(join(c2, 'soa.csv'), 'Procedure,Screening,C1D1\nCSF Collection,X,-\n', 'utf8')
  writeFileSync(
    join(c2, 'icf.pdf'),
    buildFlatePdfPage(['You will attend 2 clinic visits for vital signs checks.'])
  )
  writeFileSync(
    join(c2, 'ground-truth.json'),
    JSON.stringify(
      {
        caseId: 'BLIND-NEU-102',
        studyFamily: 'PMC-CC0-NEU-2025-Y',
        expectedFindingState: 'CONFLICT',
        targetCategory: 'ICF_INVASIVE_PROCEDURE_CONSISTENCY'
      },
      null,
      2
    )
  )

  // Case 3: Cardiology ECG frequency mismatch via synonym normalization (BLIND-MET-103)
  const c3 = join(corpusDir, 'BLIND-MET-103')
  mkdirSync(c3, { recursive: true })
  writeFileSync(
    join(c3, 'protocol.pdf'),
    buildFlatePdfPage(['An electrocardiogram will be performed at 4 study visits.'])
  )
  writeFileSync(join(c3, 'soa.csv'), 'Procedure,Screening,C1D1,EOT\n12-Lead ECG,X,X,-\n', 'utf8')
  writeFileSync(
    join(c3, 'ground-truth.json'),
    JSON.stringify(
      {
        caseId: 'BLIND-MET-103',
        studyFamily: 'PMC-CCBY-MET-2025-Z',
        expectedFindingState: 'CONFLICT',
        targetCategory: 'SOA_BODY_PROCEDURE_CONSISTENCY'
      },
      null,
      2
    )
  )

  // Case 4: Scanned image-only ICF without OCR -> must surface INSUFFICIENT_EVIDENCE (BLIND-SCAN-104)
  const c4 = join(corpusDir, 'BLIND-SCAN-104')
  mkdirSync(c4, { recursive: true })
  writeFileSync(join(c4, 'soa.csv'), 'Procedure,Screening,C1D1\nVital Signs,X,X\n', 'utf8')
  writeFileSync(join(c4, 'icf.pdf'), buildFlatePdfPage([], true))
  writeFileSync(
    join(c4, 'ground-truth.json'),
    JSON.stringify(
      {
        caseId: 'BLIND-SCAN-104',
        studyFamily: 'PMC-CC0-SCAN-2026-W',
        expectedFindingState: 'NONE'
      },
      null,
      2
    )
  )

  // Case 5: Clean aligned study bundle -> expected NONE (BLIND-CLEAN-105)
  const c5 = join(corpusDir, 'BLIND-CLEAN-105')
  mkdirSync(c5, { recursive: true })
  writeFileSync(
    join(c5, 'protocol.pdf'),
    buildFlatePdfPage([
      'Age >= 18 years. An electrocardiogram will be performed at 2 study visits.'
    ])
  )
  writeFileSync(join(c5, 'soa.csv'), 'Procedure,Screening,C1D1\n12-Lead ECG,X,X\n', 'utf8')
  writeFileSync(
    join(c5, 'icf.pdf'),
    buildFlatePdfPage(['Participants will attend 2 clinic visits during the study.'])
  )
  writeFileSync(
    join(c5, 'ground-truth.json'),
    JSON.stringify(
      {
        caseId: 'BLIND-CLEAN-105',
        studyFamily: 'PMC-CC0-CLEAN-2026-V',
        expectedFindingState: 'NONE'
      },
      null,
      2
    )
  )
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.demo && (!args.corpusDir || !args.outDir)) {
    console.error(
      'Usage: node scripts/clinarc-run-blind-eval.mjs --corpus-dir <dir> --out-dir <dir> [--min-cases 30]\n' +
        '   or: node scripts/clinarc-run-blind-eval.mjs --demo [--out-dir <dir>]'
    )
    process.exit(1)
  }

  let tempScratch = ''
  try {
    let corpusDir = args.corpusDir
    let outDir = args.outDir
    if (args.demo) {
      tempScratch = mkdtempSync(join(tmpdir(), 'clinarc-blind-demo-'))
      corpusDir = join(tempScratch, 'corpus')
      outDir = outDir ? resolve(outDir) : join(tempScratch, 'report')
      mkdirSync(corpusDir, { recursive: true })
      populateSyntheticDemoCorpus(corpusDir)
    }

    const report = executeBlindEvalBatchDirectory({
      corpusDir,
      outputDir: outDir,
      rulePackPath: args.rulePackPath,
      ledgerPath: args.ledgerPath,
      minRequiredCases: args.minCases
    })

    console.log(
      JSON.stringify(
        {
          ok: report.summary.parseDegradationCoverage === 1,
          totalCases: report.summary.totalCases,
          fatalConflictRecall: report.summary.fatalConflictRecall,
          precision: report.summary.precision,
          parseDegradationCoverage: report.summary.parseDegradationCoverage,
          errorCounts: report.summary.errorCounts,
          slmVerdict: report.slmGate.verdict,
          markdownReportPath: report.reportPaths.markdownReportPath,
          jsonReportPath: report.reportPaths.jsonReportPath
        },
        null,
        2
      )
    )

    if (report.summary.parseDegradationCoverage < 1) {
      process.exit(2)
    }
  } finally {
    if (tempScratch && !args.outDir) {
      rmSync(tempScratch, { recursive: true, force: true })
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main()
}
