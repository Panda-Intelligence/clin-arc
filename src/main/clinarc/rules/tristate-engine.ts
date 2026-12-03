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
  if (!pack.packId || !pack.rulePackVersion || !Array.isArray(pack.rules) || pack.rules.length === 0) {
    throw new Error(`Invalid rule pack structure in ${jsonPath}`)
  }
  return { pack, sha256 }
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
                      versionId: 'v1',
                      sha256: '0'.repeat(64),
                      pageNumber: 1,
                      verbatimQuote: `[${doc.parseStatus}] Unreadable slice in ${doc.documentId}`,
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
      for (const pf of proto.facts.filter((f) => f.visitLabel)) {
        const sf = soa.facts.find((f) => f.key === pf.key && f.visitLabel === pf.visitLabel)
        if (!sf) continue
        if (pf.parseStatus !== 'PARSED_CLEAN' || sf.parseStatus !== 'PARSED_CLEAN') {
          findings.push(
            buildFinding(
              nextId(),
              rule,
              packInfo.sha256,
              'INSUFFICIENT_EVIDENCE',
              pf.parseStatus === 'PARSE_FAILED' || sf.parseStatus === 'PARSE_FAILED'
                ? 'PARSE_FAILED'
                : 'PARSE_DEGRADED',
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
    }

    if (rule.comparator === 'PROCEDURE_PRESENCE_AND_FOOTNOTE') {
      const proto = docs.find((d) => d.role === 'PROTOCOL')
      const soa = docs.find((d) => d.role === 'SOA')
      if (!proto || !soa) continue
      for (const pf of proto.facts) {
        const sf = soa.facts.find((f) => f.key === pf.key)
        if (!sf) continue
        if (Boolean(pf.isConditional) !== Boolean(sf.isConditional)) {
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
    }

    if (rule.comparator === 'ICF_INVASIVE_DISCLOSURE') {
      const soa = docs.find((d) => d.role === 'SOA')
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
      for (const sf of soa.facts.filter((f) => f.isInvasive)) {
        const disclosed = icf.facts.some((f) => f.key === sf.key)
        if (!disclosed) {
          findings.push(
            buildFinding(
              nextId(),
              rule,
              packInfo.sha256,
              'CONFLICT',
              'PARSED_CLEAN',
              `Invasive procedure "${sf.key}" scheduled in SoA is missing from ICF disclosures.`,
              'Participant-facing ICF omits a scheduled invasive procedure.',
              [sf.evidence]
            )
          )
        }
      }
    }

    if (rule.comparator === 'THRESHOLD_OPERATOR_MATCH') {
      const proto = docs.find((d) => d.role === 'PROTOCOL')
      if (!proto) continue
      const byKey = new Map<string, RuleFactItem[]>()
      for (const f of proto.facts.filter((x) => x.threshold !== undefined && x.operator !== undefined)) {
        const list = byKey.get(f.key) ?? []
        list.push(f)
        byKey.set(f.key, list)
      }
      for (const [key, items] of byKey.entries()) {
        if (items.length < 2) continue
        const first = items[0]
        for (const other of items.slice(1)) {
          if (first.operator !== other.operator || first.threshold !== other.threshold) {
            findings.push(
              buildFinding(
                nextId(),
                rule,
                packInfo.sha256,
                'CONFLICT',
                'PARSED_CLEAN',
                `Eligibility threshold conflict for "${key}": ${first.operator} ${first.threshold} vs ${other.operator} ${other.threshold}.`,
                'Conflicting numeric cutoff or inequality operator within Protocol.',
                [first.evidence, other.evidence]
              )
            )
          }
        }
      }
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
