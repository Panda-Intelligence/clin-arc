import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type {
  FindingState,
  ParseStatus,
  RuleAstDefinition,
  RuleCategory,
  SemanticDisambiguatorPort,
  VersionedRulePack
} from '../../../shared/clinarc/rule-dsl.ts'
import { NoopDisambiguator } from '../../../shared/clinarc/rule-dsl.ts'
import { canonicalizeClinicalKey } from '../parser/clinical-synonyms.ts'
import {
  classifyBloodDrawPurpose,
  classifyClinicalThresholdContext,
  classifySampleSizeContext,
  normalizeLabThresholdUnit
} from './biomedical-invariants.ts'

export interface RuleFactAnchor {
  readonly documentId: string
  readonly documentRole: 'PROTOCOL' | 'SOA' | 'ICF'
  readonly versionId: string
  readonly sha256: string
  readonly pageNumber: number
  readonly sectionHeading?: string
  readonly tableId?: string
  readonly cellRef?: string
  readonly verbatimQuote: string
  readonly bbox?: readonly [number, number, number, number]
  readonly footnoteMarkers: readonly string[]
}

export interface RuleFactItem {
  readonly key: string
  readonly visitLabel?: string
  readonly anchorEvent?: string
  readonly nominalOffset?: number
  readonly windowLower?: number
  readonly windowUpper?: number
  readonly unit?: string
  readonly operator?: '>=' | '<=' | '>' | '<' | '='
  readonly threshold?: number
  readonly thresholdUnit?: string
  readonly expectedCount?: number
  readonly isProcedureMention?: boolean
  readonly totalVisits?: number
  readonly bloodVolumeMl?: number
  readonly sampleSizeN?: number
  readonly armRatio?: string
  readonly armCount?: number
  readonly isConditional?: boolean
  readonly isInvasive?: boolean
  readonly parseStatus: ParseStatus
  readonly evidence: RuleFactAnchor
}

export interface RuleEvaluationDocument {
  readonly documentId: string
  readonly role: 'PROTOCOL' | 'SOA' | 'ICF'
  readonly parseStatus: ParseStatus
  readonly facts: readonly RuleFactItem[]
  /** True for a schedule recovered from tables inside the protocol rather than a dedicated SoA. */
  readonly derivedFromProtocol?: boolean
  /** Source file digest and version, used to anchor document-level findings. */
  readonly sha256?: string
  readonly versionId?: string
}

export interface EvaluatedTriStateFinding {
  readonly findingId: string
  readonly ruleId: string
  readonly rulePackVersion: string
  readonly rulePackSha256: string
  readonly category: RuleCategory
  readonly severity: 'CRITICAL' | 'MAJOR' | 'MINOR'
  readonly state: FindingState
  readonly parseStatus: ParseStatus
  readonly summary: string
  readonly rationale: string
  readonly remediationGuidance: string
  readonly evidence: readonly RuleFactAnchor[]
}

export function loadVersionedRulePack(jsonPath: string): {
  readonly pack: VersionedRulePack
  readonly sha256: string
} {
  const raw = readFileSync(jsonPath, 'utf8')
  const sha256 = createHash('sha256').update(raw, 'utf8').digest('hex')
  const pack = JSON.parse(raw) as VersionedRulePack
  if (
    !pack.packId ||
    !pack.rulePackVersion ||
    !Array.isArray(pack.rules) ||
    pack.rules.length === 0
  ) {
    throw new Error(`Invalid rule pack structure in ${jsonPath}`)
  }
  return { pack, sha256 }
}

function worstStatus(a: ParseStatus, b: ParseStatus): ParseStatus {
  if (a === 'PARSE_FAILED' || b === 'PARSE_FAILED') return 'PARSE_FAILED'
  if (a === 'PARSE_DEGRADED' || b === 'PARSE_DEGRADED') return 'PARSE_DEGRADED'
  return 'PARSED_CLEAN'
}

interface EligibilityInterval {
  readonly lower: number
  readonly upper: number
  readonly lowerInclusive: boolean
  readonly upperInclusive: boolean
  readonly unit: string
}

function eligibilityInterval(fact: RuleFactItem, key: string): EligibilityInterval | undefined {
  if (!Number.isFinite(fact.threshold)) return undefined
  const normalized = normalizeLabThresholdUnit(fact.threshold!, fact.thresholdUnit, key)
  const value = normalized?.value ?? fact.threshold!
  const unit = normalized?.canonicalUnit ?? (key === 'ecog' ? 'score' : undefined)
  if (!unit) return undefined
  return {
    lower: fact.operator === '<' || fact.operator === '<=' ? -Infinity : value,
    upper: fact.operator === '>' || fact.operator === '>=' ? Infinity : value,
    lowerInclusive: fact.operator === '>=' || fact.operator === '=',
    upperInclusive: fact.operator === '<=' || fact.operator === '=',
    unit
  }
}

function hasSameEligibilityScope(left: RuleFactItem, right: RuleFactItem): boolean {
  const scopeOf = (fact: RuleFactItem): string | undefined => {
    const heading = fact.evidence.sectionHeading?.trim().toLowerCase()
    const text = `${heading ?? ''} ${fact.evidence.verbatimQuote}`
    // Only unqualified, standalone threshold clauses establish a conjunctive range.
    // Population/condition prose needs structured scope evidence before a definite conflict.
    const clause = fact.evidence.verbatimQuote.trim().replace(/^(?:[-*•]|\d+[.)])\s+/, '')
    const isStandaloneThreshold =
      /^(?:Age|ANC|Platelets|Hemoglobin|eGFR|ECOG|ALT|AST|Bilirubin)\s*(?:>=|<=|>|<|≥|≤|=)\s*\d+(?:\.\d+)?(?:\s*[^\s.;]+)?[.;]?$/i.test(
        clause
      )
    if (
      !isStandaloneThreshold ||
      !heading ||
      !/\b(?:eligibility|inclusion|criteria|cohort|arm|population)\b/.test(heading) ||
      fact.isConditional ||
      /\b(?:exclusion|exclude[ds]?|ineligible|unless|except|if|either|or)\b/i.test(text)
    )
      return undefined
    const populations = Array.from(
      text.matchAll(/\b(?:cohort|arm|group|part)\s+[a-z0-9]+\b/gi)
    ).map((match) => match[0].toLowerCase())
    return JSON.stringify([
      fact.evidence.documentId,
      fact.evidence.versionId,
      fact.evidence.sha256,
      heading,
      [...new Set(populations)].sort()
    ])
  }
  const leftScope = scopeOf(left)
  return leftScope !== undefined && leftScope === scopeOf(right)
}

function intervalsOverlap(left: EligibilityInterval, right: EligibilityInterval): boolean {
  if (left.upper < right.lower || right.upper < left.lower) return false
  if (left.upper === right.lower && !(left.upperInclusive && right.lowerInclusive)) return false
  if (right.upper === left.lower && !(right.upperInclusive && left.lowerInclusive)) return false
  return true
}

export function evaluateConsistencyBundle(
  packInfo: { readonly pack: VersionedRulePack; readonly sha256: string },
  docs: readonly RuleEvaluationDocument[],
  disambiguator: SemanticDisambiguatorPort = new NoopDisambiguator()
): EvaluatedTriStateFinding[] {
  const findings: EvaluatedTriStateFinding[] = []
  let seq = 0
  const nextId = (): string => {
    seq += 1
    return `FIND-${String(seq).padStart(4, '0')}`
  }

  const normKey = (rawKey: string): string =>
    canonicalizeClinicalKey(rawKey, packInfo.pack.synonyms)

  const resolveEffectiveSoa = (): RuleEvaluationDocument | undefined => {
    const explicit = docs.find((d) => d.role === 'SOA')
    if (explicit) return explicit
    const proto = docs.find((d) => d.role === 'PROTOCOL')
    if (!proto) return undefined
    const embeddedFacts = proto.facts.filter((f) => Boolean(f.evidence.tableId && f.visitLabel))
    if (embeddedFacts.length === 0) return undefined
    return {
      documentId: `${proto.documentId}#embedded-soa`,
      role: 'SOA',
      parseStatus: embeddedFacts.some((f) => f.parseStatus === 'PARSE_FAILED')
        ? 'PARSE_FAILED'
        : embeddedFacts.some((f) => f.parseStatus === 'PARSE_DEGRADED')
          ? 'PARSE_DEGRADED'
          : 'PARSED_CLEAN',
      facts: embeddedFacts,
      sha256: proto.sha256,
      versionId: proto.versionId
    }
  }

  for (const rule of packInfo.pack.rules) {
    if (rule.comparator === 'PARSE_INTEGRITY_CHECK') {
      for (const doc of docs) {
        if (doc.parseStatus !== 'PARSED_CLEAN') {
          findings.push(
            buildFinding(
              nextId(),
              rule,
              packInfo.sha256,
              'INSUFFICIENT_EVIDENCE',
              doc.parseStatus,
              `${doc.role} (${doc.documentId}) has parse status ${doc.parseStatus}; automated checks cannot claim a clean pass.`,
              'Parse degradation or failure detected; affected sections require manual verification.',
              doc.facts[0]?.evidence
                ? [doc.facts[0].evidence]
                : [
                    {
                      documentId: doc.documentId,
                      documentRole: doc.role,
                      versionId: doc.versionId ?? (doc.sha256 ? `sha256:${doc.sha256}` : 'unknown'),
                      sha256: doc.sha256 ?? '0'.repeat(64),
                      pageNumber: 1,
                      verbatimQuote: `[${doc.parseStatus}] No readable text could be anchored in ${doc.documentId}`,
                      footnoteMarkers: []
                    }
                  ]
            )
          )
        }
      }
      continue
    }

    if (rule.comparator === 'VISIT_WINDOW_MATCH') {
      const proto = docs.find((d) => d.role === 'PROTOCOL')
      const soa = docs.find((d) => d.role === 'SOA')
      if (!proto || !soa) continue
      // Only visits whose window is stated on both sides are compared; a visit named without a
      // window ("Visit 1: Screening") says nothing about its timing.
      for (const pf of proto.facts.filter((f) => f.visitLabel && f.windowLower !== undefined)) {
        const sf = soa.facts.find(
          (f) =>
            f.windowLower !== undefined &&
            visitIdentity(f.visitLabel) === visitIdentity(pf.visitLabel) &&
            (normKey(f.key) === normKey(pf.key) ||
              pf.key.startsWith('visit_') ||
              Boolean(f.anchorEvent))
        )
        if (!sf) continue
        if (pf.parseStatus !== 'PARSED_CLEAN' || sf.parseStatus !== 'PARSED_CLEAN') {
          findings.push(
            buildFinding(
              nextId(),
              rule,
              packInfo.sha256,
              'INSUFFICIENT_EVIDENCE',
              worstStatus(pf.parseStatus, sf.parseStatus),
              `Insufficient parse quality to verify visit window for ${pf.visitLabel}.`,
              'One or both visit anchors originate from a degraded parse slice.',
              [pf.evidence, sf.evidence]
            )
          )
          continue
        }
        if (pf.anchorEvent && sf.anchorEvent && pf.anchorEvent !== sf.anchorEvent) {
          const dis = disambiguator.disambiguate({
            leftText: pf.evidence.verbatimQuote,
            rightText: sf.evidence.verbatimQuote,
            contextCategory: rule.category
          })
          findings.push(
            buildFinding(
              nextId(),
              rule,
              packInfo.sha256,
              dis.state,
              'PARSED_CLEAN',
              `Visit ${pf.visitLabel} uses different anchor events (${pf.anchorEvent} vs ${sf.anchorEvent}).`,
              dis.note,
              [pf.evidence, sf.evidence]
            )
          )
        } else if (
          pf.nominalOffset !== sf.nominalOffset ||
          pf.windowLower !== sf.windowLower ||
          pf.windowUpper !== sf.windowUpper ||
          pf.unit !== sf.unit
        ) {
          findings.push(
            buildFinding(
              nextId(),
              rule,
              packInfo.sha256,
              'CONFLICT',
              'PARSED_CLEAN',
              `Visit window mismatch at ${pf.visitLabel}: Protocol (${pf.nominalOffset} [${pf.windowLower},${pf.windowUpper}] ${pf.unit}) vs SoA (${sf.nominalOffset} [${sf.windowLower},${sf.windowUpper}] ${sf.unit}).`,
              'Deterministic numeric/unit mismatch under identical anchor event.',
              [pf.evidence, sf.evidence]
            )
          )
        }
      }
      continue
    }

    if (rule.comparator === 'PROCEDURE_PRESENCE_AND_FOOTNOTE') {
      const proto = docs.find((d) => d.role === 'PROTOCOL')
      const soa = docs.find((d) => d.role === 'SOA')
      if (!proto || !soa) continue
      const checkedKeys = new Set<string>()
      for (const pf of proto.facts) {
        const pKey = normKey(pf.key)
        if (checkedKeys.has(pKey)) continue
        const sf = soa.facts.find((f) => normKey(f.key) === pKey)
        if (!sf) continue
        if (Boolean(pf.isConditional) !== Boolean(sf.isConditional)) {
          checkedKeys.add(pKey)
          findings.push(
            buildFinding(
              nextId(),
              rule,
              packInfo.sha256,
              'NEEDS_HUMAN_VERIFICATION',
              'PARSED_CLEAN',
              `Conditionality asymmetry for "${pf.key}": conditional footnote present on only one side.`,
              'Conditional footnotes (e.g., PK subset / clinically indicated) require SME confirmation.',
              [pf.evidence, sf.evidence]
            )
          )
        }
      }
      continue
    }

    if (rule.comparator === 'ICF_INVASIVE_DISCLOSURE') {
      const soa = resolveEffectiveSoa()
      const icf = docs.find((d) => d.role === 'ICF')
      if (!soa || !icf) continue
      if (icf.parseStatus !== 'PARSED_CLEAN') {
        findings.push(
          buildFinding(
            nextId(),
            rule,
            packInfo.sha256,
            'INSUFFICIENT_EVIDENCE',
            icf.parseStatus,
            `ICF parse status is ${icf.parseStatus}; invasive procedure disclosure cannot be verified.`,
            'Cannot confirm absence of disclosure when ICF text extraction is incomplete.',
            soa.facts.slice(0, 1).map((f) => f.evidence)
          )
        )
        continue
      }
      const checkedInvasive = new Set<string>()
      for (const sf of soa.facts.filter((f) => f.isInvasive)) {
        const sKey = normKey(sf.key)
        if (checkedInvasive.has(sKey)) continue
        checkedInvasive.add(sKey)
        const disclosed = icf.facts.some((f) => normKey(f.key) === sKey)
        if (disclosed) continue
        // For blood-based procedures the invasive step is the draw itself. ICFs describe its
        // purpose in lay terms ("how much study drug is in your blood"), so a named purpose is
        // not reliably matchable; only an ICF that never mentions blood sampling is a conflict.
        const bloodBased = BLOOD_BASED_PROCEDURE_KEYS.has(sKey)
        // ICFs explain pharmacokinetics in lay terms ("how much study drug is in your blood").
        if (
          sKey === 'pk_blood_sample' &&
          icf.facts.some((f) => LAY_PK_DISCLOSURE.test(f.evidence.verbatimQuote))
        ) {
          continue
        }
        const bloodDisclosed =
          bloodBased && icf.facts.some((f) => BLOOD_DRAW_DISCLOSURE.test(f.evidence.verbatimQuote))
        // A SoA label that is not a known concept ("PBMC / Skin biopsy (optional)") cannot be
        // matched by key; if the ICF names the same invasive procedure, a reader decides.
        const term = invasiveTermOf(`${sf.key} ${sf.evidence.verbatimQuote.split('@')[0]}`)
        const termDisclosed =
          term !== undefined && icf.facts.some((f) => term.test(f.evidence.verbatimQuote))
        if (termDisclosed && !bloodBased) {
          findings.push(
            buildFinding(
              nextId(),
              rule,
              packInfo.sha256,
              'NEEDS_HUMAN_VERIFICATION',
              'PARSED_CLEAN',
              `Check that the ICF explains "${sf.key}": the ICF mentions this kind of procedure, but not under a recognised name.`,
              'The ICF names the procedure type; whether it covers this scheduled procedure needs a reader.',
              [sf.evidence]
            )
          )
          continue
        }
        findings.push(
          buildFinding(
            nextId(),
            rule,
            packInfo.sha256,
            bloodDisclosed ? 'NEEDS_HUMAN_VERIFICATION' : 'CONFLICT',
            'PARSED_CLEAN',
            bloodDisclosed
              ? `Check that the ICF explains "${sf.key}": the ICF describes blood draws, but this purpose was not recognised.`
              : `Invasive procedure "${sf.key}" scheduled in SoA is missing from ICF disclosures.`,
            bloodDisclosed
              ? 'The ICF discloses blood sampling in general; whether it covers this purpose needs a reader.'
              : 'Participant-facing ICF omits a scheduled invasive procedure.',
            [sf.evidence]
          )
        )
      }
      continue
    }

    if (rule.comparator === 'THRESHOLD_OPERATOR_MATCH') {
      const proto = docs.find((d) => d.role === 'PROTOCOL')
      if (!proto) continue
      const byKey = new Map<string, RuleFactItem[]>()
      for (const f of proto.facts.filter((x) => {
        if (x.threshold === undefined || x.operator === undefined) return false
        const ctx = classifyClinicalThresholdContext(
          x.evidence.verbatimQuote,
          x.evidence.sectionHeading
        )
        return ctx !== 'PROGNOSTIC_SCORE' && ctx !== 'DOSE_MODIFICATION' && ctx !== 'RETREATMENT'
      })) {
        const k = normKey(f.key)
        const list = byKey.get(k) ?? []
        list.push(f)
        byKey.set(k, list)
      }
      for (const [key, items] of byKey.entries()) {
        // The same criterion is often repeated (synopsis, body, amendment summaries). Identical
        // statements agree; each distinct disagreement is reported once.
        const signature = (f: RuleFactItem): string =>
          `${f.operator}|${f.threshold}|${(f.thresholdUnit ?? '').toLowerCase().replace(/\s+/g, '')}`
        const reportedPairs = new Set<string>()
        for (let i = 0; i < items.length; i += 1) {
          const first = items[i]
          for (const other of items.slice(i + 1)) {
            const pair = [signature(first), signature(other)].sort().join('↔')
            if (signature(first) === signature(other) || reportedPairs.has(pair)) continue
            reportedPairs.add(pair)
            const parseStatus = worstStatus(
              proto.parseStatus,
              worstStatus(first.parseStatus, other.parseStatus)
            )
            const left = eligibilityInterval(first, key)
            const right = eligibilityInterval(other, key)
            if (parseStatus !== 'PARSED_CLEAN') {
              findings.push(
                buildFinding(
                  nextId(),
                  rule,
                  packInfo.sha256,
                  'INSUFFICIENT_EVIDENCE',
                  parseStatus,
                  `Eligibility thresholds for "${key}" cannot be compared reliably.`,
                  'One or both threshold sources have incomplete parse quality.',
                  [first.evidence, other.evidence]
                )
              )
              continue
            }
            if (
              !left ||
              !right ||
              left.unit !== right.unit ||
              !hasSameEligibilityScope(first, other)
            ) {
              findings.push(
                buildFinding(
                  nextId(),
                  rule,
                  packInfo.sha256,
                  'NEEDS_HUMAN_VERIFICATION',
                  'PARSED_CLEAN',
                  `Verify the units and applicable population for "${key}" thresholds.`,
                  'The available evidence does not establish comparable units and the same inclusion scope; different cutoffs alone do not prove a conflict.',
                  [first.evidence, other.evidence]
                )
              )
              continue
            }
            if (intervalsOverlap(left, right)) continue
            findings.push(
              buildFinding(
                nextId(),
                rule,
                packInfo.sha256,
                'CONFLICT',
                'PARSED_CLEAN',
                `Eligibility threshold conflict for "${key}": ${first.operator} ${first.threshold} vs ${other.operator} ${other.threshold}.`,
                'The eligibility intervals have an empty intersection under the same inclusion scope and comparable units.',
                [first.evidence, other.evidence]
              )
            )
          }
        }
      }
      continue
    }

    // Rule 6: SOA_BODY_PROCEDURE_CONSISTENCY (CA-SOA-BODY-FREQ-006)
    if (rule.comparator === 'SOA_BODY_FREQUENCY_MATCH') {
      const proto = docs.find((d) => d.role === 'PROTOCOL')
      const soa = docs.find((d) => d.role === 'SOA')
      if (!proto || !soa) continue

      const seenProcKeys = new Set<string>()
      for (const pf of proto.facts) {
        if (pf.expectedCount === undefined && !pf.isProcedureMention) continue
        const pKey = normKey(pf.key)
        if (!pKey || seenProcKeys.has(`${pKey}:${pf.expectedCount ?? 'presence'}`)) continue
        seenProcKeys.add(`${pKey}:${pf.expectedCount ?? 'presence'}`)

        if (pf.parseStatus !== 'PARSED_CLEAN' || soa.parseStatus === 'PARSE_FAILED') {
          findings.push(
            buildFinding(
              nextId(),
              rule,
              packInfo.sha256,
              'INSUFFICIENT_EVIDENCE',
              worstStatus(pf.parseStatus, soa.parseStatus),
              `Cannot verify SoA schedule frequency for "${pf.key}" due to degraded/failed parse.`,
              'Protocol prose or SoA table slice has incomplete parse quality.',
              [pf.evidence, ...soa.facts.slice(0, 1).map((f) => f.evidence)]
            )
          )
          continue
        }

        const soaMatches = soa.facts.filter((sf) => normKey(sf.key) === pKey)
        if (pf.expectedCount !== undefined && soaMatches.length !== pf.expectedCount) {
          // A column such as "Cycle 2-6 Day 1" or "q12 weeks" is one cell but several visits, so a
          // cell count only proves a mismatch when no matched column repeats.
          // Counts from a schedule recovered out of protocol tables, or with no matching row at
          // all, are leads for a reader rather than proof.
          const countable =
            soaMatches.length > 0 &&
            !soa.derivedFromProtocol &&
            !soaMatches.some((m) => isRecurringVisitLabel(m.visitLabel))
          findings.push(
            buildFinding(
              nextId(),
              rule,
              packInfo.sha256,
              countable ? 'CONFLICT' : 'NEEDS_HUMAN_VERIFICATION',
              'PARSED_CLEAN',
              countable
                ? `Procedure frequency mismatch for "${pf.key}": Protocol states ${pf.expectedCount} scheduled assessment(s), whereas SoA schedules ${soaMatches.length}.`
                : `Check the frequency of "${pf.key}": Protocol states ${pf.expectedCount} assessment(s); the SoA marks ${soaMatches.length} column(s), some of which repeat.`,
              countable
                ? 'Deterministic count mismatch between Protocol prose and canonicalized SoA rows.'
                : 'Repeating SoA columns stand for several visits, so the counts cannot be compared directly.',
              [pf.evidence, ...soaMatches.map((m) => m.evidence)]
            )
          )
        } else if (
          pf.expectedCount === undefined &&
          pf.isProcedureMention &&
          soa.facts.length > 0 &&
          soaMatches.length === 0 &&
          // Background, safety and rationale sections mention procedures without scheduling
          // them; only a statement that schedules the procedure at a time point is a lead.
          SCHEDULING_STATEMENT.test(pf.evidence.verbatimQuote) &&
          SCHEDULE_TIME_POINT.test(pf.evidence.verbatimQuote)
        ) {
          // Absence is only provable against a complete, dedicated SoA. A schedule recovered from
          // protocol tables, or a partly parsed SoA, may simply have missed the row.
          const absenceProvable = !soa.derivedFromProtocol && soa.parseStatus === 'PARSED_CLEAN'
          findings.push(
            buildFinding(
              nextId(),
              rule,
              packInfo.sha256,
              absenceProvable ? 'CONFLICT' : 'NEEDS_HUMAN_VERIFICATION',
              'PARSED_CLEAN',
              absenceProvable
                ? `Procedure "${pf.key}" described in Protocol body is absent from the SoA table.`
                : `Procedure "${pf.key}" described in Protocol body was not found in the recognized schedule; check the SoA.`,
              'Protocol body schedules a clinical assessment with zero corresponding SoA cells.',
              [pf.evidence]
            )
          )
        }
      }
      continue
    }

    // Rule 7: ICF_VISIT_BURDEN_CONSISTENCY (CA-ICF-BURDEN-007)
    if (rule.comparator === 'ICF_VISIT_BURDEN_MATCH') {
      const proto = docs.find((d) => d.role === 'PROTOCOL')
      const soa = resolveEffectiveSoa()
      const icf = docs.find((d) => d.role === 'ICF')
      if (!icf || (!soa && !proto)) continue

      const distinctSoaVisits = new Set(
        (soa?.facts ?? [])
          .map((f) => f.visitLabel?.trim().toLowerCase())
          .filter((v): v is string => Boolean(v))
      )
      const explicitRefVisitFact =
        soa?.facts.find((f) => f.totalVisits !== undefined) ??
        proto?.facts.find((f) => f.totalVisits !== undefined)
      const refVisitCount =
        explicitRefVisitFact?.totalVisits ??
        (distinctSoaVisits.size >= 2 ? distinctSoaVisits.size : undefined)

      const refBloodFacts = [
        ...(soa?.facts.filter((f) => f.bloodVolumeMl !== undefined) ?? []),
        ...(proto?.facts.filter((f) => f.bloodVolumeMl !== undefined) ?? [])
      ]
      const icfBloodFacts = icf.facts.filter((f) => f.bloodVolumeMl !== undefined)
      const icfVisitFact = icf.facts.find((f) => f.totalVisits !== undefined)

      if (
        icf.parseStatus !== 'PARSED_CLEAN' &&
        (refVisitCount !== undefined || refBloodFacts.length > 0)
      ) {
        const refEv =
          explicitRefVisitFact?.evidence ?? refBloodFacts[0]?.evidence ?? soa?.facts[0]?.evidence
        if (refEv) {
          findings.push(
            buildFinding(
              nextId(),
              rule,
              packInfo.sha256,
              'INSUFFICIENT_EVIDENCE',
              icf.parseStatus,
              `ICF parse status is ${icf.parseStatus}; participant visit/blood burden cannot be verified.`,
              'ICF burden text cannot be reliably inspected under degraded/failed parse.',
              [refEv]
            )
          )
        }
        continue
      }

      if (
        icfVisitFact?.totalVisits !== undefined &&
        refVisitCount !== undefined &&
        icfVisitFact.totalVisits !== refVisitCount
      ) {
        const refEvidence =
          explicitRefVisitFact?.evidence ?? soa?.facts.find((f) => Boolean(f.visitLabel))?.evidence
        // Counting SoA columns gives the visit total only when no column stands for repeated visits.
        const countable =
          explicitRefVisitFact !== undefined ||
          ![...distinctSoaVisits].some((label) => isRecurringVisitLabel(label))
        findings.push(
          buildFinding(
            nextId(),
            rule,
            packInfo.sha256,
            countable ? 'CONFLICT' : 'NEEDS_HUMAN_VERIFICATION',
            'PARSED_CLEAN',
            countable
              ? `Participant visit burden mismatch: SoA/Protocol schedules ${refVisitCount} clinic visits, whereas ICF states ${icfVisitFact.totalVisits} visits.`
              : `Check the visit count in the ICF (${icfVisitFact.totalVisits}) against the SoA, whose ${refVisitCount} columns include repeating visits.`,
            countable
              ? 'Disclosed clinic visit count in ICF diverges from scheduled study visits.'
              : 'Repeating SoA columns stand for several visits, so the column count is not the visit total.',
            refEvidence ? [refEvidence, icfVisitFact.evidence] : [icfVisitFact.evidence]
          )
        )
      }

      // Pair blood-draw volumes strictly by clinical purpose (PK vs PK, Routine Lab vs Routine Lab, etc.)
      const comparedPurposes = new Set<string>()
      for (const refBloodFact of refBloodFacts) {
        const purpose = classifyBloodDrawPurpose(
          refBloodFact.evidence.verbatimQuote,
          refBloodFact.evidence.sectionHeading
        )
        if (comparedPurposes.has(purpose)) continue
        const matchingIcfBlood = icfBloodFacts.find(
          (f) =>
            classifyBloodDrawPurpose(f.evidence.verbatimQuote, f.evidence.sectionHeading) ===
            purpose
        )
        if (!matchingIcfBlood) continue
        comparedPurposes.add(purpose)
        if (Math.abs(matchingIcfBlood.bloodVolumeMl! - refBloodFact.bloodVolumeMl!) > 0.01) {
          const label =
            purpose === 'PK'
              ? 'PK blood sample volume'
              : purpose === 'BIOMARKER'
                ? 'Biomarker blood sample volume'
                : purpose === 'ROUTINE_LAB'
                  ? 'Routine laboratory blood volume'
                  : 'Cumulative blood volume'
          // For cumulative totals, volumes per visit, per population (paediatric, PK subset) or
          // per part are not the study total; only two stated totals are compared as a conflict.
          const isDefiniteConflict =
            purpose !== 'CUMULATIVE_TOTAL' ||
            [matchingIcfBlood, refBloodFact].every(
              (f) =>
                STATED_TOTAL.test(f.evidence.verbatimQuote) &&
                !SUBSET_SCOPE.test(f.evidence.verbatimQuote)
            )
          findings.push(
            buildFinding(
              nextId(),
              rule,
              packInfo.sha256,
              isDefiniteConflict ? 'CONFLICT' : 'NEEDS_HUMAN_VERIFICATION',
              'PARSED_CLEAN',
              `${label} mismatch: Protocol/SoA specifies ${refBloodFact.bloodVolumeMl} mL, whereas ICF states ${matchingIcfBlood.bloodVolumeMl} mL.`,
              `Participant-facing ${label.toLowerCase()} in ICF differs from Protocol/SoA.`,
              [refBloodFact.evidence, matchingIcfBlood.evidence]
            )
          )
        }
      }

      if (
        !icfVisitFact &&
        icfBloodFacts.length === 0 &&
        icf.facts.length > 0 &&
        distinctSoaVisits.size >= 4
      ) {
        const firstSoaEv = soa?.facts[0]?.evidence
        const firstIcfEv = icf.facts[0]?.evidence
        if (firstSoaEv && firstIcfEv) {
          findings.push(
            buildFinding(
              nextId(),
              rule,
              packInfo.sha256,
              'NEEDS_HUMAN_VERIFICATION',
              'PARSED_CLEAN',
              [...distinctSoaVisits].some((label) => isRecurringVisitLabel(label))
                ? 'The ICF gives no total number of visits or total blood volume; check that it describes the participant burden of the SoA, which includes repeating visits.'
                : `SoA schedules ${distinctSoaVisits.size} study visits, but no explicit total visit count or cumulative blood volume figure was detected in ICF.`,
              'Reviewer should confirm whether ICF expresses visit/blood burden in qualitative prose.',
              [firstSoaEv, firstIcfEv]
            )
          )
        }
      }
      continue
    }

    // Rule 8: SAMPLE_SIZE_ARMS_CONSISTENCY (CA-SAMPLE-SIZE-ARMS-008)
    if (rule.comparator === 'SAMPLE_SIZE_ARMS_MATCH') {
      const candidateFacts = docs
        .filter((d) => d.role === 'PROTOCOL' || d.role === 'ICF')
        .flatMap((d) =>
          d.facts.filter((f) => {
            if (
              f.sampleSizeN === undefined &&
              f.armRatio === undefined &&
              f.armCount === undefined
            ) {
              return false
            }
            const ctx = classifySampleSizeContext(
              f.evidence.verbatimQuote,
              f.evidence.sectionHeading
            )
            return ctx === 'TOTAL_ENROLLMENT'
          })
        )

      // Real protocols state many participant numbers (parts, cohorts, power calculations,
      // results of earlier studies). Only firm planned-enrollment statements are compared, and in
      // a protocol with several parts or cohorts a difference needs a reader, not a verdict.
      const withN = candidateFacts.filter(
        (f) => f.sampleSizeN !== undefined && PLANNED_ENROLLMENT.test(f.evidence.verbatimQuote)
      )
      const multiPart = docs.some((d) => isMultiPartDesign(d.facts))
      // Numbers that some paragraph states together (e.g. "740 subjects, including 480 with
      // DLL3-high") describe a total and a subgroup, not a contradiction.
      const statedTogether = (left: number, right: number): boolean =>
        docs.some((d) =>
          d.facts.some(
            (f) =>
              mentionsNumber(f.evidence.verbatimQuote, left) &&
              mentionsNumber(f.evidence.verbatimQuote, right)
          )
        )
      const reportedPairs = new Set<string>()
      if (withN.length >= 2) {
        const base = withN[0]
        for (const other of withN.slice(1)) {
          const pair = [base.sampleSizeN, other.sampleSizeN].sort().join('|')
          if (
            other.sampleSizeN !== base.sampleSizeN &&
            !reportedPairs.has(pair) &&
            !statedTogether(base.sampleSizeN!, other.sampleSizeN!)
          ) {
            reportedPairs.add(pair)
            const where = (f: RuleFactItem): string =>
              `${f.evidence.documentRole}${f.evidence.sectionHeading ? ` · ${f.evidence.sectionHeading}` : ''}`
            findings.push(
              buildFinding(
                nextId(),
                rule,
                packInfo.sha256,
                multiPart ? 'NEEDS_HUMAN_VERIFICATION' : 'CONFLICT',
                worstStatus(base.parseStatus, other.parseStatus),
                multiPart
                  ? `Check the planned sample sizes: N = ${base.sampleSizeN} (${where(base)}) and N = ${other.sampleSizeN} (${where(other)}); the study has several parts or cohorts.`
                  : `Sample size conflict: N = ${base.sampleSizeN} (${where(base)}) vs N = ${other.sampleSizeN} (${where(other)}).`,
                multiPart
                  ? 'Planned sizes may refer to different parts or cohorts of the study.'
                  : 'Conflicting total enrollment target across study sections or documents.',
                [base.evidence, other.evidence]
              )
            )
          }
        }
      }

      const withRatio = candidateFacts.filter((f) => Boolean(f.armRatio))
      const reportedRatios = new Set<string>()
      if (withRatio.length >= 2) {
        const base = withRatio[0]
        for (const other of withRatio.slice(1)) {
          const pair = [base.armRatio, other.armRatio].sort().join('|')
          if (other.armRatio !== base.armRatio && !reportedRatios.has(pair)) {
            reportedRatios.add(pair)
            findings.push(
              buildFinding(
                nextId(),
                rule,
                packInfo.sha256,
                multiPart ? 'NEEDS_HUMAN_VERIFICATION' : 'CONFLICT',
                worstStatus(base.parseStatus, other.parseStatus),
                `Randomization ratio conflict: ${base.armRatio} (${base.evidence.documentRole}${base.evidence.sectionHeading ? ` · ${base.evidence.sectionHeading}` : ''}) vs ${other.armRatio} (${other.evidence.documentRole}${other.evidence.sectionHeading ? ` · ${other.evidence.sectionHeading}` : ''}).`,
                'Conflicting treatment allocation ratio across study sections or documents.',
                [base.evidence, other.evidence]
              )
            )
          }
        }
      }

      const withArmCount = candidateFacts.filter((f) => f.armCount !== undefined)
      if (withArmCount.length >= 2) {
        const base = withArmCount[0]
        for (const other of withArmCount.slice(1)) {
          if (
            other.armCount !== base.armCount &&
            (!base.armRatio || !other.armRatio || base.armRatio === other.armRatio)
          ) {
            findings.push(
              buildFinding(
                nextId(),
                rule,
                packInfo.sha256,
                multiPart ? 'NEEDS_HUMAN_VERIFICATION' : 'CONFLICT',
                worstStatus(base.parseStatus, other.parseStatus),
                `Treatment arm count conflict: ${base.armCount} arms vs ${other.armCount} arms.`,
                'Conflicting number of treatment arms across study sections.',
                [base.evidence, other.evidence]
              )
            )
          }
        }
      }
      continue
    }
  }

  return findings
}

function buildFinding(
  findingId: string,
  rule: RuleAstDefinition,
  rulePackSha256: string,
  state: FindingState,
  parseStatus: ParseStatus,
  summary: string,
  rationale: string,
  evidence: readonly RuleFactAnchor[]
): EvaluatedTriStateFinding {
  return {
    findingId,
    ruleId: rule.ruleId,
    rulePackVersion: rule.rulePackVersion,
    rulePackSha256,
    category: rule.category,
    severity: rule.severity,
    state,
    parseStatus,
    summary,
    rationale,
    remediationGuidance: rule.remediationGuidance,
    evidence
  }
}

/** True when the text states the number as a standalone value (not as part of a longer number). */
const SCHEDULING_STATEMENT =
  /\b(?:will|shall|must|should|are\s+to|is\s+to)\s+be\s+(?:performed|collected|obtained|drawn|taken|assessed|measured|recorded|conducted|done|completed|administered)\b/i
const SCHEDULE_TIME_POINT =
  /\b(?:screening|baseline|day\s*-?\d+|visit\s*\d+|week\s*\d+|cycle\s*\d+|end\s+of\s+(?:treatment|study)|follow[- ]?up\s+visit|pre-?dose|post-?dose)\b/i
const PLANNED_ENROLLMENT =
  /\b(?:planned\s+(?:number|sample\s+size|enrol?ment|total)|(?:total\s+)?sample\s+size\s+(?:is|of|will\s+be)|will\s+be\s+(?:enrolled|randomi[sz]ed|allocated|assigned)|plan(?:s|ned)?\s+to\s+(?:enrol|randomi[sz]e)|N\s*=\s*\d+\s+(?:\w+\s+)?(?:participants|subjects|patients))/i
const STATED_TOTAL =
  /\b(?:total|overall|cumulative|in\s+total|throughout\s+the\s+study|(?:during|in)\s+(?:the|this)\s+study|over\s+the\s+(?:course\s+of\s+the\s+)?study|whole\s+study|entire\s+study)\b/i
const SUBSET_SCOPE =
  /\b(?:subset|sub-?study|paediatric|pediatric|cohort|part\s+(?:\d|[A-D]\b|[IVX]+\b)|per\s+visit|each\s+visit|at\s+each)\b/i

/** A protocol with several parts, cohorts or stages states several legitimate sample sizes. */
function isMultiPartDesign(facts: readonly RuleFactItem[]): boolean {
  const labels = new Set<string>()
  for (const f of facts) {
    for (const m of f.evidence.verbatimQuote.matchAll(
      /\b(part|cohort|stage)\s+(\d+[A-Z]?|[A-D]|[IVX]+)\b/gi
    )) {
      labels.add(`${m[1].toLowerCase()} ${m[2].toUpperCase()}`)
    }
  }
  return labels.size >= 2
}

const LAY_PK_DISCLOSURE =
  /\b(?:how\s+much|levels?\s+of|amount\s+of|concentrations?\s+of)\b[^.]{0,80}\b(?:in|present\s+in)\s+your\s+(?:blood|body)\b|\bdrug\s+(?:levels?|concentrations?)\b/i

/** "Visit 3 (Day 15 ± 3 days)" and "Visit 3" name the same visit; the window is compared separately. */
function visitIdentity(label: string | undefined): string {
  return (label ?? '').toLowerCase().split(/[(:±]/)[0].replace(/\s+/g, ' ').trim()
}

const INVASIVE_TERMS: ReadonlyArray<[RegExp, RegExp]> = [
  [/bone[\s_]*marrow/i, /\bbone\s+marrow\b/i],
  [
    /lumbar[\s_]*puncture|spinal[\s_]*tap|\bcsf\b/i,
    /\blumbar\s+puncture|spinal\s+tap|cerebrospinal\s+fluid/i
  ],
  [/biops/i, /\bbiops(?:y|ies)\b/i],
  [/bronchoscop/i, /\bbronchoscop/i],
  [/endoscop|colonoscop|gastroscop/i, /\b(?:endoscop|colonoscop|gastroscop)/i],
  [/aspirat/i, /\baspirat/i],
  [/catheter/i, /\bcatheter/i]
]

/** The ICF wording to look for when a scheduled invasive procedure is not a known concept. */
function invasiveTermOf(label: string): RegExp | undefined {
  return INVASIVE_TERMS.find(([inLabel]) => inLabel.test(label))?.[1]
}

const BLOOD_BASED_PROCEDURE_KEYS = new Set([
  'pk_blood_sample',
  'ctdna_biomarker',
  'hematology_cbc',
  'serum_chemistry',
  'coagulation_panel',
  'thyroid_panel'
])
const BLOOD_DRAW_DISCLOSURE =
  /\bblood\s+(?:samples?|draws?|tests?|collections?|will\s+be\s+(?:taken|drawn|collected))\b|\b(?:draw|take|collect)(?:n|s|ing)?\s+(?:\w+\s+){0,3}blood\b|\bvenipuncture\b/i

/** SoA column labels that stand for more than one visit: ranges, "7+", "q12 weeks", "every". */
export function isRecurringVisitLabel(label: string | undefined): boolean {
  if (!label) return false
  return /\b(?:cycles?|weeks?|months?|days?|visits?)\s*\d+\s*(?:[-–]|to|and|through)\s*\d+\b|\b\d+\s*\+|\bq\s?\d+\s*(?:w|wk|weeks?|d|days?|m|months?|h)?\b|\bevery\b|\beach\b|\b(?:weekly|monthly|daily)\b|\bsubsequent\b|\bongoing\b|\bcontinuous\b/i.test(
    label
  )
}

function mentionsNumber(text: string, value: number): boolean {
  const digits = String(value)
  const grouped = value >= 1000 ? value.toLocaleString('en-US') : digits
  return [digits, grouped].some((form) =>
    new RegExp(`(?<![\\d.,])${form.replace(/[.,]/g, '\\$&')}(?![\\d]|[.,]\\d)`).test(text)
  )
}
