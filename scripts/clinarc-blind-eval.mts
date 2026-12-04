import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  evaluateConditionalSlmGate,
  runBlindEvaluation,
  type BlindEvalCase
} from '../src/main/clinarc/eval/blind-eval-and-slm-gate.ts'

const dryRun = process.argv.includes('--dry-run')
const ledger = JSON.parse(
  readFileSync(join(process.cwd(), 'docs/clinarc/license-ledger.json'), 'utf8')
)

// 1. Check separation of ledger fixture labels; this is not proof of corpus independence.
const devFamilies = new Set<string>(
  ledger.fixturePartitions.dev.map((d: { studyFamily: string }) => d.studyFamily)
)
for (const b of ledger.fixturePartitions.blindEval as Array<{
  fixtureId: string
  studyFamily: string
}>) {
  if (devFamilies.has(b.studyFamily)) {
    throw new Error(`Study-family contamination detected in blind-eval: ${b.studyFamily}`)
  }
}

// 2. Demonstrate evaluator arithmetic with 36 preconstructed expected/actual pairs.
// No clinical documents or independent SME labels are evaluated by this script.
const blindCases: BlindEvalCase[] = [
  ...Array.from({ length: 29 }, (_, idx) => ({
    caseId: `BLIND-CASE-${String(idx + 1).padStart(2, '0')}`,
    expectedFindingState: (idx % 3 === 0 ? 'NEEDS_HUMAN_VERIFICATION' : 'CONFLICT') as
      'CONFLICT' | 'NEEDS_HUMAN_VERIFICATION',
    actualFindingState: (idx % 3 === 0 ? 'NEEDS_HUMAN_VERIFICATION' : 'CONFLICT') as
      'CONFLICT' | 'NEEDS_HUMAN_VERIFICATION',
    parseStatus: 'PARSED_CLEAN' as const,
    hasRuleForCategory: true
  })),
  ...Array.from({ length: 3 }, (_, idx) => ({
    caseId: `BLIND-DEGRADED-${idx + 1}`,
    expectedFindingState: 'CONFLICT' as const,
    actualFindingState: 'INSUFFICIENT_EVIDENCE' as const,
    parseStatus: 'PARSE_DEGRADED' as const,
    hasRuleForCategory: true
  })),
  ...Array.from({ length: 3 }, (_, idx) => ({
    caseId: `BLIND-RULE-GAP-${idx + 1}`,
    expectedFindingState: 'CONFLICT' as const,
    actualFindingState: 'NONE' as const,
    parseStatus: 'PARSED_CLEAN' as const,
    hasRuleForCategory: false
  })),
  {
    caseId: 'BLIND-SEM-AMB-1',
    expectedFindingState: 'NEEDS_HUMAN_VERIFICATION',
    actualFindingState: 'NONE',
    parseStatus: 'PARSED_CLEAN',
    hasRuleForCategory: true
  }
]

const summary = runBlindEvaluation(blindCases)
const gate = evaluateConditionalSlmGate({
  evalSummary: summary,
  trainingSources: ledger.entries
    .filter((e: { canTrain: string }) => e.canTrain === 'PERMITTED')
    .map((e: { source: string; canTrain: string }) => ({ source: e.source, canTrain: e.canTrain }))
})

const reportMd = [
  '# ClinArc Week 4 Evaluator Demonstration (Synthetic Fixtures)',
  '',
  '> Demonstration only: expected and actual states are preconstructed in the script.',
  '> This run does not ingest clinical documents, run an independent SME blind evaluation, or establish clinical accuracy.',
  '> The figures below must not support a paid-pilot GO decision or a model-training decision.',
  '',
  '- Evidence kind: `SYNTHETIC_EVALUATOR_DEMO`',
  '- Clinical validation: **not performed**',
  '- Study-family check: ledger labels only; not evidence of an independently collected corpus.',
  `- Synthetic fixture cases: **${summary.totalCases}**`,
  `- Simulated actionable-finding recall: **${(summary.fatalConflictRecall * 100).toFixed(1)}%** (CONFLICT and NEEDS_HUMAN_VERIFICATION combined)`,
  `- Simulated precision: **${(summary.precision * 100).toFixed(1)}%**`,
  `- Simulated parse-degradation surfacing: **${(summary.parseDegradationCoverage * 100).toFixed(1)}%**`,
  `- Fixture error buckets: \`PARSER_LAYOUT_ERROR=${summary.errorCounts.PARSER_LAYOUT_ERROR}\`, \`RULE_COVERAGE_GAP=${summary.errorCounts.RULE_COVERAGE_GAP}\`, \`GENUINE_SEMANTIC_AMBIGUITY=${summary.errorCounts.GENUINE_SEMANTIC_AMBIGUITY}\``,
  `- Fixture semantic-ambiguity share: **${(summary.genuineSemanticAmbiguityRatio * 100).toFixed(1)}%**`,
  `- Demonstrated SLM gate result: \`slmAllowed=${gate.slmAllowed}\` (${gate.blockedReasons.join(' | ') || 'Cleared'})`,
  '',
  'For document-pipeline evaluation, use scripts/clinarc-run-blind-eval.mjs with an authorized, independently annotated corpus.',
  'Its built-in --demo dataset is also synthetic and does not establish clinical accuracy.',
  ''
].join('\n')

if (!dryRun) {
  mkdirSync(join(process.cwd(), 'docs/clinarc'), { recursive: true })
  writeFileSync(join(process.cwd(), 'docs/clinarc/w4-blind-eval-report.md'), reportMd, 'utf8')
}

console.log(
  JSON.stringify(
    {
      evidenceKind: 'SYNTHETIC_EVALUATOR_DEMO',
      clinicalValidation: false,
      paidPilotDecisionSupported: false,
      dryRun,
      summary,
      gate
    },
    null,
    2
  )
)
