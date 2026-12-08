import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type {
  ClinArcFindingAnchor,
  ClinArcPreCheckSnapshot,
  ClinArcWorkbenchFinding
} from '../../../shared/clinarc/ipc-contract.ts'
import { ClinArcMainCoordinator } from '../ipc-handlers.ts'
import { loadVersionedRulePack } from '../rules/tristate-engine.ts'
import {
  evaluateConditionalSlmGate,
  runBlindEvaluation,
  type BlindEvalCase,
  type BlindEvalSummary
} from './blind-eval-and-slm-gate.ts'
import {
  openCorpus,
  pipelineFingerprint,
  type FrozenCase,
  type GoldLocation,
  type GroundTruth
} from './blind-eval-corpus.ts'

interface ScoredFinding extends BlindEvalCase {
  goldId: string | null
  predictedId: string | null
  ruleId: string
}
interface StudyScore {
  rows: ScoredFinding[]
  blindSpots: { location: GoldLocation; surfaced: boolean }[]
  predictions: (Pick<ClinArcWorkbenchFinding, 'findingId' | 'ruleId' | 'state'> & {
    anchors: readonly ClinArcFindingAnchor[]
  })[]
  observedParseBlindSpots: ClinArcPreCheckSnapshot['parseBlindSpots']
}
type StudyReport = StudyScore & FrozenCase & { goldFindings: GroundTruth['findings'] }
export interface BlindEvalBatchReport {
  schemaVersion: number
  purpose: 'SYNTHETIC_DEMONSTRATION' | 'FROZEN_CORPUS_EVALUATION'
  generatedAtIso: string
  rulePackVersion: string
  rulePackSha256: string
  pipelineSha256: string
  manifestSha256: string
  ledgerSha256: string
  studyFamilies: number
  summary: BlindEvalSummary
  strata: {
    dimension: 'language' | 'therapeuticArea' | 'templateFamily'
    value: string
    studyFamilies: number
    summary: BlindEvalSummary
  }[]
  timing: { comparableCases: number; medianPairedTimeSaving: number | null }
  slmGate: ReturnType<typeof evaluateConditionalSlmGate> & {
    verdict: 'STAY_DETERMINISTIC_RULE_ONLY'
  }
  cases: StudyReport[]
  reportPaths: { jsonReportPath: string; markdownReportPath: string }
}

function normalizeQuote(text: string): string {
  return text.normalize('NFC').replace(/\s+/g, ' ').trim()
}

function matchesLocation(location: GoldLocation, anchor: ClinArcFindingAnchor): boolean {
  return (
    anchor.documentRole === location.role &&
    (location.pageNumber === undefined || anchor.pageNumber === location.pageNumber) &&
    (location.cellRef === undefined || anchor.cellRef === location.cellRef) &&
    (location.quote === undefined ||
      normalizeQuote(anchor.verbatimQuote).includes(normalizeQuote(location.quote)))
  )
}

function remainsInside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}

function canonicalOutput(path: string): string {
  return existsSync(path)
    ? realpathSync(path)
    : join(canonicalOutput(dirname(path)), basename(path))
}

export function scoreStudy(
  truth: GroundTruth,
  snapshot: ClinArcPreCheckSnapshot,
  knownRules: ReadonlySet<string>
): StudyScore {
  const alerts = snapshot.findings.filter((f) => f.state !== 'INSUFFICIENT_EVIDENCE')
  const insufficient = snapshot.findings.filter((f) => f.state === 'INSUFFICIENT_EVIDENCE')
  const matches = new Map<string, ClinArcWorkbenchFinding[]>()
  const extras: ClinArcWorkbenchFinding[] = []
  for (const alert of alerts) {
    // Identity matching must not use the model's predicted state or a convenient strongest alert.
    const candidates = truth.findings.filter(
      (gold) =>
        gold.ruleId === alert.ruleId &&
        (!gold.summaryContains ||
          normalizeQuote(alert.summary).includes(normalizeQuote(gold.summaryContains))) &&
        gold.anchors.every((loc) => alert.anchors?.some((a) => matchesLocation(loc, a)))
    )
    if (candidates.length > 1)
      throw new Error(
        'AMBIGUOUS_GOLD_MATCH: refine anchors or same-anchor qualifier for ' + alert.findingId
      )
    if (candidates.length === 0) extras.push(alert)
    else {
      const id = candidates[0].id
      const list = matches.get(id) ?? []
      list.push(alert)
      matches.set(id, list)
    }
  }

  const rows: ScoredFinding[] = []
  for (const gold of truth.findings) {
    const predictions = matches.get(gold.id) ?? []
    // The first emitted occurrence represents the finding. Duplicates are measured as extra alerts.
    const actual =
      predictions[0] ??
      insufficient.find(
        (f) =>
          f.ruleId === gold.ruleId &&
          gold.anchors.every((loc) => f.anchors?.some((a) => matchesLocation(loc, a)))
      )
    extras.push(...predictions.slice(1))
    rows.push({
      caseId: truth.caseId,
      goldId: gold.id,
      predictedId: actual?.findingId ?? null,
      ruleId: gold.ruleId,
      expectedFindingState: gold.state,
      actualFindingState: actual?.state ?? 'NONE',
      parseStatus: actual?.parseStatus ?? 'PARSED_CLEAN',
      hasRuleForCategory: knownRules.has(gold.ruleId)
    })
  }
  for (const extra of extras)
    rows.push({
      caseId: truth.caseId,
      goldId: null,
      predictedId: extra.findingId,
      ruleId: extra.ruleId,
      expectedFindingState: 'NONE',
      actualFindingState: extra.state,
      parseStatus: extra.parseStatus,
      hasRuleForCategory: knownRules.has(extra.ruleId)
    })

  const blindSpots = truth.blindSpots.map((loc) => {
    const documentOnly = !loc.pageNumber && !loc.cellRef && !loc.quote
    // The generic parse notice uses a document-level fallback anchor; it cannot locate a damaged cell or page.
    const surfaced = documentOnly
      ? snapshot.parseBlindSpots.some((spot) => spot.role === loc.role)
      : insufficient.some(
          (f) => f.ruleId !== 'CA-PARSE-GATE-001' && f.anchors?.some((a) => matchesLocation(loc, a))
        )
    return { location: loc, surfaced }
  })
  return {
    rows,
    blindSpots,
    predictions: snapshot.findings.map((f) => ({
      findingId: f.findingId,
      ruleId: f.ruleId,
      state: f.state,
      anchors: f.anchors ?? []
    })),
    observedParseBlindSpots: snapshot.parseBlindSpots
  }
}

export function executeBlindEvalBatchDirectory(options: {
  readonly corpusDir: string
  readonly outputDir: string
  readonly rulePackPath?: string
  readonly ledgerPath?: string
  readonly manifestSha256?: string
  readonly syntheticDemo?: boolean
  readonly minRequiredCases?: number
  readonly ambiguityThresholdRatio?: number
}): BlindEvalBatchReport {
  const corpusRoot = realpathSync(resolve(options.corpusDir))
  const outRoot = canonicalOutput(resolve(options.outputDir))
  if (remainsInside(corpusRoot, outRoot) || remainsInside(outRoot, corpusRoot)) {
    throw new Error('Blind-eval outputDir must be disjoint from corpusDir.')
  }
  const rulePackPath =
    options.rulePackPath ?? join(process.cwd(), 'resources/clinarc-rules/core-consistency-v1.json')
  const ledgerPath = options.ledgerPath ?? join(process.cwd(), 'docs/clinarc/license-ledger.json')
  const { pack, sha256: rulePackSha256 } = loadVersionedRulePack(rulePackPath)
  const pipelineSha256 = pipelineFingerprint()
  const corpus = openCorpus({
    root: corpusRoot,
    syntheticDemo: options.syntheticDemo,
    manifestSha256: options.manifestSha256,
    ledgerPath,
    rulePackSha256,
    pipelineSha256
  })
  const knownRules = new Set(pack.rules.map((r) => r.ruleId))
  mkdirSync(outRoot, { recursive: true })
  const run = mkdtempSync(join(outRoot, 'blind-run-'))
  const coordinator = new ClinArcMainCoordinator({
    rulePackPath,
    sessionIndexDir: join(run, '.eval-sessions'),
    licenseStorageDir: join(run, '.eval-license')
  })

  const cases = corpus.cases.map(({ frozen, truth, dir }) => {
    const sources = frozen.sources.map((source) => ({
      documentId: frozen.caseId + '-' + source.role,
      role: source.role,
      filePath: join(dir, source.filename)
    }))
    const outputDir = join(run, 'cases', frozen.caseId)
    mkdirSync(outputDir, { recursive: true })
    const snapshot = coordinator.runPreCheck({
      sessionId: 'blind-' + frozen.caseId,
      outputDir,
      actorAlias: 'blind.eval.runner',
      sources
    })
    for (const source of frozen.sources) {
      const observed = snapshot.documentPreviews?.find((p) => p.role === source.role)
      if (observed?.sha256 !== source.sha256)
        throw new Error('SOURCE_CHANGED_DURING_RUN: ' + source.filename)
    }
    if (snapshot.rulePackSha256 !== rulePackSha256) throw new Error('RULE_PACK_CHANGED_DURING_RUN')
    return { ...frozen, goldFindings: truth.findings, ...scoreStudy(truth, snapshot, knownRules) }
  })

  function summarize(group: typeof cases): BlindEvalSummary {
    const spots = group.flatMap((c) => c.blindSpots)
    return runBlindEvaluation(
      group.flatMap((c) => c.rows),
      {
        expected: spots.length,
        surfaced: spots.filter((s) => s.surfaced).length
      },
      group.map((item) => item.caseId)
    )
  }
  const summary = summarize(cases)
  const strata = (['therapeuticArea', 'language', 'templateFamily'] as const).flatMap((dimension) =>
    [...new Set(cases.map((c) => c[dimension]))].map((value) => {
      const group = cases.filter((c) => c[dimension] === value)
      return {
        dimension,
        value,
        studyFamilies: new Set(group.map((c) => c.studyFamily)).size,
        summary: summarize(group)
      }
    })
  )
  // An evaluation corpus authorizes no training inputs. Reviewed causes and separate training permissions are required.
  const gate = evaluateConditionalSlmGate({
    evalSummary: summary,
    minRequiredCases: options.minRequiredCases,
    ambiguityThresholdRatio: options.ambiguityThresholdRatio,
    trainingSources: []
  })
  const reportPaths = {
    jsonReportPath: join(run, 'BlindEval_Attribution_Report.json'),
    markdownReportPath: join(run, 'BlindEval_Attribution_Report.md')
  }
  const pairedTimeSavings = cases
    .flatMap(({ reviewTiming }) =>
      reviewTiming?.qualityAccepted
        ? [1 - reviewTiming.assistedMinutes / reviewTiming.manualMinutes]
        : []
    )
    .sort((a, b) => a - b)
  const middle = Math.floor(pairedTimeSavings.length / 2)
  const medianPairedTimeSaving =
    pairedTimeSavings.length === 0
      ? null
      : (pairedTimeSavings[middle] +
          pairedTimeSavings[Math.floor((pairedTimeSavings.length - 1) / 2)]) /
        2
  const report: BlindEvalBatchReport = {
    strata,
    timing: { comparableCases: pairedTimeSavings.length, medianPairedTimeSaving },
    schemaVersion: 2,
    purpose: options.syntheticDemo ? 'SYNTHETIC_DEMONSTRATION' : 'FROZEN_CORPUS_EVALUATION',
    generatedAtIso: new Date().toISOString(),
    rulePackVersion: pack.rulePackVersion,
    rulePackSha256,
    pipelineSha256,
    manifestSha256: corpus.manifestSha256,
    ledgerSha256: corpus.ledgerSha256,
    studyFamilies: new Set(cases.map((c) => c.studyFamily)).size,
    summary,
    slmGate: { ...gate, verdict: 'STAY_DETERMINISTIC_RULE_ONLY' },
    cases,
    reportPaths
  }
  writeFileSync(reportPaths.jsonReportPath, JSON.stringify(report, null, 2), { mode: 0o600 })
  const pct = (n: number | null): string => (n === null ? 'N/A' : (n * 100).toFixed(1) + '%')
  const lines = [
    '# ClinArc blind evaluation',
    '',
    report.purpose,
    '',
    'Cases: ' + cases.length + '. Independent study families: ' + report.studyFamilies + '.',
    'Conflict recall: ' +
      pct(summary.fatalConflictRecall) +
      '. Conflict precision: ' +
      pct(summary.precision) +
      '.',
    'Gold blind regions surfaced: ' +
      summary.blindSpots.surfaced +
      '/' +
      summary.blindSpots.expected +
      ' (' +
      pct(summary.parseDegradationCoverage) +
      ').',
    'Model decision: ' + report.slmGate.verdict + '.',
    '',
    '| Finding classification | TP | FP | FN |',
    '| --- | ---: | ---: | ---: |'
  ]
  for (const [name, counts] of Object.entries({
    Conflict: summary.conflicts,
    'Human verification': summary.humanVerification,
    'Any actionable alert': summary.actionableAlerts
  })) {
    lines.push(
      '| ' +
        [name, counts.truePositive, counts.falsePositive, counts.falseNegative].join(' | ') +
        ' |'
    )
  }
  for (const item of cases) {
    lines.push('', '## ' + item.caseId, '', 'Study family: ' + item.studyFamily)
    for (const row of item.rows)
      lines.push(
        '- ' +
          row.ruleId +
          ' (' +
          (row.goldId ?? 'extra alert') +
          '): expected ' +
          row.expectedFindingState +
          ', observed ' +
          row.actualFindingState
      )
    for (const spot of item.blindSpots)
      lines.push(
        '- ' +
          spot.location.role +
          ': ' +
          (spot.surfaced ? 'BLIND_SPOT_SURFACED' : 'BLIND_SPOT_MISSED')
      )
  }
  writeFileSync(reportPaths.markdownReportPath, lines.join('\n') + '\n', { mode: 0o600 })
  return report
}
