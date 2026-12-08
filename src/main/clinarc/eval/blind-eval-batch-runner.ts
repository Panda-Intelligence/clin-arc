import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import type { ClinArcSourceInputItem } from '../../../shared/clinarc/ipc-contract.ts'
import type { ParseStatus, RuleCategory } from '../../../shared/clinarc/rule-dsl.ts'
import { ClinArcMainCoordinator } from '../ipc-handlers.ts'
import { loadVersionedRulePack } from '../rules/tristate-engine.ts'
import {
  evaluateConditionalSlmGate,
  runBlindEvaluation,
  type BlindEvalCase,
  type BlindEvalSummary,
  type ErrorAttributionClass
} from './blind-eval-and-slm-gate.ts'

// Batch Blind-Evaluation Runner & Root-Cause Attribution Report Exporter (mvp-11).
// Scans multi-study de-identified Protocol / SoA / ICF folders, enforces dev-vs-blindEval partition
// disjointness against docs/clinarc/license-ledger.json, runs the full ClinArc pre-check pipeline,
// and exports Markdown + JSON attribution & SLM gate reports.

export interface BlindEvalCaseGroundTruth {
  readonly caseId: string
  readonly studyFamily?: string
  readonly therapeuticArea?: string
  readonly expectedFindingState: 'CONFLICT' | 'NEEDS_HUMAN_VERIFICATION' | 'NONE'
  readonly targetCategory?: RuleCategory
  readonly targetRuleId?: string
  readonly smeNotes?: string
}

export interface BlindEvalEvaluatedCaseDetail {
  readonly caseId: string
  readonly studyFamily: string
  readonly expectedFindingState: 'CONFLICT' | 'NEEDS_HUMAN_VERIFICATION' | 'NONE'
  readonly actualFindingState:
    'CONFLICT' | 'NEEDS_HUMAN_VERIFICATION' | 'INSUFFICIENT_EVIDENCE' | 'NONE'
  readonly worstParseStatus: ParseStatus
  readonly matchedRuleIds: readonly string[]
  readonly attribution: 'MATCH' | 'BLIND_SPOT_SURFACED' | ErrorAttributionClass
  readonly sourceSha256Prefixes: readonly string[]
  readonly smeNotes?: string
}

export interface BlindEvalBatchReport {
  readonly generatedAtIso: string
  readonly rulePackVersion: string
  readonly rulePackSha256: string
  readonly summary: BlindEvalSummary
  readonly slmGate: {
    readonly slmAllowed: boolean
    readonly verdict: 'STAY_DETERMINISTIC_RULE_ONLY' | 'SLM_ELIGIBLE_LOCAL_LLAMACPP_OR_VLLM_ONLY'
    readonly blockedReasons: readonly string[]
    readonly permittedTrainingSources: readonly string[]
  }
  readonly cases: readonly BlindEvalEvaluatedCaseDetail[]
  readonly reportPaths: {
    readonly jsonReportPath: string
    readonly markdownReportPath: string
  }
}

const SUPPORTED_DOC_EXTS = new Set(['.pdf', '.docx', '.xlsx', '.csv', '.tsv', '.md', '.txt'])

function inferRoleFromFilename(filename: string): 'PROTOCOL' | 'SOA' | 'ICF' | null {
  const lower = filename.toLowerCase()
  if (lower.startsWith('protocol') || lower.includes('_protocol') || lower.includes('-protocol')) {
    return 'PROTOCOL'
  }
  if (lower.startsWith('soa') || lower.includes('_soa') || lower.includes('-soa')) {
    return 'SOA'
  }
  if (
    lower.startsWith('icf') ||
    lower.includes('_icf') ||
    lower.includes('-icf') ||
    lower.includes('consent')
  ) {
    return 'ICF'
  }
  return null
}

function worstOfStatuses(statuses: readonly ParseStatus[]): ParseStatus {
  if (statuses.includes('PARSE_FAILED')) return 'PARSE_FAILED'
  if (statuses.includes('PARSE_DEGRADED')) return 'PARSE_DEGRADED'
  return 'PARSED_CLEAN'
}

export function executeBlindEvalBatchDirectory(options: {
  readonly corpusDir: string
  readonly outputDir: string
  readonly rulePackPath?: string
  readonly ledgerPath?: string
  readonly minRequiredCases?: number
  readonly ambiguityThresholdRatio?: number
}): BlindEvalBatchReport {
  const corpusRoot = resolve(options.corpusDir)
  const outRoot = resolve(options.outputDir)
  if (!existsSync(corpusRoot)) {
    throw new Error(`Blind-eval corpus directory does not exist: ${corpusRoot}`)
  }
  if (outRoot === corpusRoot || outRoot.startsWith(`${corpusRoot}/`)) {
    throw new Error('Blind-eval outputDir must be disjoint from corpusDir.')
  }
  mkdirSync(outRoot, { recursive: true })

  const rulePackPath =
    options.rulePackPath ?? join(process.cwd(), 'resources/clinarc-rules/core-consistency-v1.json')
  const ledgerPath = options.ledgerPath ?? join(process.cwd(), 'docs/clinarc/license-ledger.json')

  const { pack, sha256: rulePackSha256 } = loadVersionedRulePack(rulePackPath)
  const ruleById = new Map(pack.rules.map((r) => [r.ruleId, r]))
  const coveredCategories = new Set(pack.rules.map((r) => r.category))

  // Load License Ledger dev partition & permitted training sources
  const devStudyFamilies = new Set<string>()
  const permittedTrainingSources: Array<{ source: string; canTrain: string }> = []
  if (existsSync(ledgerPath)) {
    const ledgerRaw = JSON.parse(readFileSync(ledgerPath, 'utf8')) as {
      entries?: ReadonlyArray<{ source: string; canTrain: string }>
      fixturePartitions?: {
        dev?: ReadonlyArray<{ studyFamily: string }>
      }
    }
    for (const d of ledgerRaw.fixturePartitions?.dev ?? []) {
      devStudyFamilies.add(d.studyFamily)
    }
    for (const e of ledgerRaw.entries ?? []) {
      if (e.canTrain === 'PERMITTED') {
        permittedTrainingSources.push({ source: e.source, canTrain: e.canTrain })
      }
    }
  }

  const caseDirs = readdirSync(corpusRoot)
    .map((entry) => join(corpusRoot, entry))
    .filter((full) => statSync(full).isDirectory() && existsSync(join(full, 'ground-truth.json')))
    .sort((a, b) => a.localeCompare(b))

  if (caseDirs.length === 0) {
    throw new Error(
      `No blind-eval case subdirectories containing ground-truth.json found under ${corpusRoot}`
    )
  }

  const coordinator = new ClinArcMainCoordinator({
    rulePackPath,
    sessionIndexDir: join(outRoot, '.eval-sessions'),
    licenseStorageDir: join(outRoot, '.eval-license')
  })

  const evalCases: BlindEvalCase[] = []
  const detailedCases: BlindEvalEvaluatedCaseDetail[] = []

  for (const dirPath of caseDirs) {
    const gt = JSON.parse(
      readFileSync(join(dirPath, 'ground-truth.json'), 'utf8')
    ) as BlindEvalCaseGroundTruth
    const caseId = gt.caseId || basename(dirPath)
    const studyFamily = gt.studyFamily ?? 'UNSPECIFIED-BLIND-FAMILY'

    if (devStudyFamilies.has(studyFamily)) {
      throw new Error(
        `PARTITION_LEAK_DETECTED: Case "${caseId}" belongs to dev studyFamily "${studyFamily}", which is prohibited in blindEval.`
      )
    }

    const files = readdirSync(dirPath).filter((f) =>
      SUPPORTED_DOC_EXTS.has(extname(f).toLowerCase())
    )
    const sources: ClinArcSourceInputItem[] = []
    for (const f of files) {
      const role = inferRoleFromFilename(f)
      if (role && !sources.some((s) => s.role === role)) {
        sources.push({
          documentId: `${caseId}-${role}`,
          role,
          filePath: join(dirPath, f)
        })
      }
    }
    if (sources.length === 0) {
      throw new Error(`Blind-eval case "${caseId}" contains no protocol/soa/icf document files.`)
    }

    const caseOutDir = join(outRoot, 'cases', caseId)
    mkdirSync(caseOutDir, { recursive: true })
    const snap = coordinator.runPreCheck({
      sessionId: `blind-${caseId}`,
      outputDir: caseOutDir,
      actorAlias: 'blind.eval.runner',
      sources
    })

    const parseStatuses = (snap.documentPreviews ?? []).map((p) => p.parseStatus)
    const worstParseStatus = worstOfStatuses(parseStatuses)

    // Filter findings to targetRuleId or targetCategory if annotated, excluding CA-PARSE-GATE-001 unless targeted
    const relevantFindings = snap.findings.filter((f) => {
      if (gt.targetRuleId) return f.ruleId === gt.targetRuleId
      if (gt.targetCategory) {
        return ruleById.get(f.ruleId)?.category === gt.targetCategory
      }
      return f.ruleId !== 'CA-PARSE-GATE-001'
    })

    let actualState: BlindEvalCase['actualFindingState'] = 'NONE'
    if (
      worstParseStatus !== 'PARSED_CLEAN' &&
      snap.findings.some((f) => f.state === 'INSUFFICIENT_EVIDENCE')
    ) {
      actualState = 'INSUFFICIENT_EVIDENCE'
    } else if (relevantFindings.some((f) => f.state === 'CONFLICT')) {
      actualState = 'CONFLICT'
    } else if (relevantFindings.some((f) => f.state === 'NEEDS_HUMAN_VERIFICATION')) {
      actualState = 'NEEDS_HUMAN_VERIFICATION'
    } else if (relevantFindings.some((f) => f.state === 'INSUFFICIENT_EVIDENCE')) {
      actualState = 'INSUFFICIENT_EVIDENCE'
    }

    const hasRuleForCategory = gt.targetCategory ? coveredCategories.has(gt.targetCategory) : true

    evalCases.push({
      caseId,
      expectedFindingState: gt.expectedFindingState,
      actualFindingState: actualState,
      parseStatus: worstParseStatus,
      hasRuleForCategory
    })

    const expectedPositive = gt.expectedFindingState !== 'NONE'
    const actualPositive = actualState === 'CONFLICT' || actualState === 'NEEDS_HUMAN_VERIFICATION'

    let attribution: BlindEvalEvaluatedCaseDetail['attribution'] = 'MATCH'
    if (
      worstParseStatus !== 'PARSED_CLEAN' &&
      actualState === 'INSUFFICIENT_EVIDENCE' &&
      !expectedPositive
    ) {
      attribution = 'BLIND_SPOT_SURFACED'
    } else if (!expectedPositive && actualPositive) {
      attribution = 'GENUINE_SEMANTIC_AMBIGUITY'
    } else if (expectedPositive && !actualPositive) {
      if (worstParseStatus !== 'PARSED_CLEAN') attribution = 'PARSER_LAYOUT_ERROR'
      else if (!hasRuleForCategory) attribution = 'RULE_COVERAGE_GAP'
      else attribution = 'GENUINE_SEMANTIC_AMBIGUITY'
    }

    detailedCases.push({
      caseId,
      studyFamily,
      expectedFindingState: gt.expectedFindingState,
      actualFindingState: actualState,
      worstParseStatus,
      matchedRuleIds: snap.findings.map((f) => f.ruleId),
      attribution,
      sourceSha256Prefixes: (snap.documentPreviews ?? []).map(
        (d) => `${d.role}:${d.sha256.slice(0, 12)}`
      ),
      smeNotes: gt.smeNotes
    })
  }

  const summary = runBlindEvaluation(evalCases)
  const gateRes = evaluateConditionalSlmGate({
    evalSummary: summary,
    minRequiredCases: options.minRequiredCases ?? 30,
    ambiguityThresholdRatio: options.ambiguityThresholdRatio ?? 0.4,
    trainingSources: permittedTrainingSources
  })

  const generatedAtIso = new Date().toISOString()
  const jsonReportPath = join(outRoot, 'BlindEval_Attribution_Report.json')
  const markdownReportPath = join(outRoot, 'BlindEval_Attribution_Report.md')

  const report: BlindEvalBatchReport = {
    generatedAtIso,
    rulePackVersion: pack.rulePackVersion,
    rulePackSha256,
    summary,
    slmGate: {
      slmAllowed: gateRes.slmAllowed,
      verdict: gateRes.slmAllowed
        ? 'SLM_ELIGIBLE_LOCAL_LLAMACPP_OR_VLLM_ONLY'
        : 'STAY_DETERMINISTIC_RULE_ONLY',
      blockedReasons: gateRes.blockedReasons,
      permittedTrainingSources: permittedTrainingSources.map((s) => s.source)
    },
    cases: detailedCases,
    reportPaths: {
      jsonReportPath,
      markdownReportPath
    }
  }

  writeFileSync(jsonReportPath, JSON.stringify(report, null, 2), 'utf8')
  writeFileSync(markdownReportPath, renderMarkdownReport(report), 'utf8')
  return report
}

function renderMarkdownReport(report: BlindEvalBatchReport): string {
  const pct = (n: number): string => `${(n * 100).toFixed(1)}%`
  const lines: string[] = [
    '# ClinArc Blind-Evaluation & Root-Cause Attribution Report',
    '',
    `- **Generated At**: \`${report.generatedAtIso}\``,
    `- **Rule Pack**: \`v${report.rulePackVersion}\` (\`SHA-256 ${report.rulePackSha256.slice(0, 16)}...\`)`,
    `- **Total Blind Cases**: **${report.summary.totalCases}**`,
    `- **Fatal/Actionable Conflict Recall**: **${pct(report.summary.fatalConflictRecall)}**`,
    `- **Precision**: **${pct(report.summary.precision)}**`,
    `- **Parse Blind-Spot Surfacing Coverage**: **${pct(report.summary.parseDegradationCoverage)}**`,
    `- **Conditional SLM Gate Verdict**: **\`${report.slmGate.verdict}\`**`,
    '',
    '## 1. Error Root-Cause Attribution Breakdown',
    '',
    '| Attribution Bucket | Count |',
    '| :--- | ---: |',
    `| \`PARSER_LAYOUT_ERROR\` | ${report.summary.errorCounts.PARSER_LAYOUT_ERROR} |`,
    `| \`RULE_COVERAGE_GAP\` | ${report.summary.errorCounts.RULE_COVERAGE_GAP} |`,
    `| \`GENUINE_SEMANTIC_AMBIGUITY\` | ${report.summary.errorCounts.GENUINE_SEMANTIC_AMBIGUITY} |`,
    `| **Genuine Semantic Ambiguity Share** | **${pct(report.summary.genuineSemanticAmbiguityRatio)}** |`,
    ''
  ]

  if (report.slmGate.blockedReasons.length > 0) {
    lines.push('### SLM Gate Hold Reasons (`slmEnabled = false`)', '')
    for (const r of report.slmGate.blockedReasons) {
      lines.push(`- ${r}`)
    }
    lines.push('')
  }

  lines.push(
    '## 2. Per-Case Blind Evaluation Audit Table',
    '',
    '| Case ID | Study Family | Parse Status | Expected | Actual | Attribution | Rules Triggered |',
    '| :--- | :--- | :--- | :--- | :--- | :--- | :--- |'
  )
  for (const c of report.cases) {
    lines.push(
      `| \`${c.caseId}\` | \`${c.studyFamily}\` | \`${c.worstParseStatus}\` | \`${c.expectedFindingState}\` | \`${c.actualFindingState}\` | \`${c.attribution}\` | ${c.matchedRuleIds.join(', ') || '—'} |`
    )
  }
  lines.push('')
  return lines.join('\n')
}
