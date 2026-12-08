// Deterministic biomedical commonsense & clinical-trial scope invariants for ClinArc.
// Encodes foundational physiological, anatomical, laboratory-unit, directional, and
// trial-design role invariants so rules neither emit biologically impossible findings
// (e.g., treating male subjects as pregnancy-capable) nor confuse distinct clinical
// contexts (e.g., baseline eligibility vs CTCAE toxicity dose-hold vs prior studies).

export type ClinicalThresholdContext =
  | 'ELIGIBILITY'
  | 'RETREATMENT'
  | 'DOSE_MODIFICATION'
  | 'PROGNOSTIC_SCORE'
  | 'UNKNOWN'

export type SampleSizeContext =
  | 'TOTAL_ENROLLMENT'
  | 'PER_ARM_OR_COHORT'
  | 'INTERIM_ANALYSIS'
  | 'BACKGROUND_PRIOR_STUDY'
  | 'EXTENSION_SUBSET'

export type ReproductiveDomain =
  | 'MATERNAL_PREGNANCY'
  | 'PATERNAL_PARTNER_EXPOSURE'
  | 'NON_WOCBP_EXEMPT'
  | 'GENERAL'

export interface NormalizedLabQuantity {
  readonly value: number
  readonly canonicalUnit: string
}

export interface DirectionalDurationBound {
  readonly direction: 'MIN' | 'MAX'
  readonly value: number
  readonly unit: 'days' | 'weeks' | 'months'
  readonly rawText: string
}

export interface BiomedicalInvariantIssue {
  readonly code:
    | 'MALE_PREGNANCY_IMPOSSIBLE'
    | 'STERILIZATION_EXEMPTION_ASYMMETRY'
    | 'DIRECTIONAL_DURATION_INVERSION'
    | 'LAY_BLOOD_VOLUME_DISCREPANCY'
  readonly severity: 'CRITICAL' | 'MAJOR' | 'MINOR'
  readonly summary: string
  readonly rationale: string
}

/**
 * Classifies the clinical context of a numeric threshold statement so baseline
 * inclusion/exclusion checks do not compare eligibility cutoffs against CTCAE
 * toxicity dose-modification tables, cycle retreatment criteria, or prognostic scores.
 */
export function classifyClinicalThresholdContext(
  verbatimQuote: string,
  sectionHeading?: string
): ClinicalThresholdContext {
  const heading = (sectionHeading ?? '').toLowerCase()
  const quote = verbatimQuote.toLowerCase()
  const combined = `${heading} ${quote}`

  // Prognostic indices / disease risk stratification (e.g., IPI age > 60, CHA2DS2-VASc)
  if (
    /\b(?:scientific\s+rationale|background|introduction|prognos(?:is|tic)|international\s+prognostic\s+index|\bipi\b|fl?ipi|cha2ds2|child[- ]pugh|meld\s+score|risk\s+categor(?:y|ies))\b/i.test(
      combined
    )
  ) {
    return 'PROGNOSTIC_SCORE'
  }

  // CTCAE toxicity grading / dose hold / dose reduction criteria
  if (
    /\b(?:grade\s+[1-5]\b|ctcae|hold\s+treatment|dose\s+modif|dose\s+reduc|next\s+lower\s+dose|until\s+(?:platelets|anc|hemoglobin|neutrophil)|toxicity\s+management|adverse\s+event\s+management)\b/i.test(
      combined
    )
  ) {
    return 'DOSE_MODIFICATION'
  }

  // Cycle retreatment / redosing criteria (distinct from initial screening eligibility)
  if (
    /\b(?:retreatment|re-?treatment|prior\s+to\s+(?:each|subsequent)\s+cycle|day\s+1\s+of\s+(?:each|subsequent)\s+cycle|criteria\s+for\s+(?:dosing|retreatment|continuing))\b/i.test(
      combined
    )
  ) {
    return 'RETREATMENT'
  }

  if (
    /\b(?:inclusion|exclusion|eligib(?:le|ility)|screening\s+criteria|study\s+population)\b/i.test(
      combined
    )
  ) {
    return 'ELIGIBILITY'
  }

  return 'UNKNOWN'
}

/**
 * Classifies whether a sample-size or arm-count statement describes the current
 * study's total planned enrollment or a non-comparable scope (prior Phase I/II study
 * cited in background, per-arm/per-group N, interim analysis N, or extension subset).
 */
export function classifySampleSizeContext(
  verbatimQuote: string,
  sectionHeading?: string
): SampleSizeContext {
  const heading = (sectionHeading ?? '').toLowerCase()
  const quote = verbatimQuote.toLowerCase()
  const combined = `${heading} ${quote}`

  // Background citation of a prior completed study (tolerant of PDF kerning merges like "studyhasalso")
  if (
    /(?:has\s*(?:also\s*)?been\s*conducted|previously\s*conducted|prior\s+(?:phase|study|trial)|previous\s+(?:phase|study|trial)|completed\s+(?:phase|study|trial)|historical\s+(?:study|trial))/i.test(
      quote
    ) ||
    /\b(?:background|introduction|scientific\s+rationale|nonclinical|previous\s+clinical\s+experience)\b/i.test(
      heading
    )
  ) {
    return 'BACKGROUND_PRIOR_STUDY'
  }

  // Interim futility / efficacy analysis subset
  if (
    /\b(?:interim\s+analys(?:is|es)|futility\s+analys|evaluable\s+subjects?\s+for\s+both|after\s+orr\s+has\s+been\s+determined\s+in|re-?estimate\s+the\s+sample\s+size)\b/i.test(
      combined
    )
  ) {
    return 'INTERIM_ANALYSIS'
  }

  // Per-arm / per-group / per-cohort / amendment subset
  if (
    /\b(?:per\s+(?:arm|group|cohort)|in\s+(?:each|groups?)\s+[a-z0-9]|for\s+the\s+first\s+\d+\s+(?:subjects|patients)|with\s+a\s+sample\s+size\s+of\s+\d+\s+(?:subjects|patients)\s+in\s+groups?|using\s+a\s+sample\s+size\s+of\s+\d+\s+(?:subjects|patients)\s+and\s+employing)\b/i.test(
      quote
    )
  ) {
    return 'PER_ARM_OR_COHORT'
  }

  // Open-label extension / de novo subset
  if (/\b(?:de\s+novo\s+(?:patients|subjects)|extension\s+segment\s+of\s+the\s+study)\b/i.test(quote)) {
    return 'EXTENSION_SUBSET'
  }

  return 'TOTAL_ENROLLMENT'
}

/**
 * Classifies reproductive/contraception clauses using basic biological sex invariants:
 * biological males cannot become pregnant or lactate; male contraception clauses
 * strictly govern paternal/partner exposure protection.
 */
export function classifyReproductiveDomain(text: string): ReproductiveDomain {
  const lower = text.toLowerCase()
  const mentionsMale = /\b(?:male\s+(?:subjects?|patients?|participants?)|men\s+(?:able\s+to\s+father|who\s+have|with\s+an\s+exclusive))\b/i.test(
    lower
  )
  const mentionsFemale = /\b(?:female\s+(?:subjects?|patients?|participants?)|women\s+of\s+childbearing\s+potential|wocbp)\b/i.test(
    lower
  )

  if (
    /\b(?:bilateral\s+oophorectomy|hysterectomy|post-?menopausal|surgically\s+sterile|non-?childbearing\s+potential)\b/i.test(
      lower
    ) &&
    !mentionsMale
  ) {
    return 'NON_WOCBP_EXEMPT'
  }

  if (mentionsMale && !mentionsFemale) {
    return 'PATERNAL_PARTNER_EXPOSURE'
  }

  if (
    mentionsFemale ||
    /\b(?:pregnancy\s+test|β-?hcg|beta-?hcg|pregnant|lactat(?:ing|ion)|breastfeed(?:ing)?)\b/i.test(
      lower
    )
  ) {
    return 'MATERNAL_PREGNANCY'
  }

  return 'GENERAL'
}

/**
 * Checks whether a male-only study population erroneously schedules pregnancy testing
 * or maternal pregnancy/lactation requirements (biologically impossible).
 */
export function detectBiologicalSexPregnancyViolation(
  populationText: string,
  procedureOrRequirementText: string
): BiomedicalInvariantIssue | undefined {
  const isMaleOnlyStudy =
    /\b(?:male\s+(?:patients?|subjects?|participants?)\s+only|only\s+male\s+(?:patients?|subjects?)|prostate\s+cancer|testicular\s+cancer|castration[- ]resistant\s+prostate)\b/i.test(
      populationText
    )
  if (!isMaleOnlyStudy) return undefined

  const requiresMaternalPregnancyTest =
    /\b(?:serum\s+or\s+urine\s+pregnancy\s+test|urine\s+pregnancy\s+test|serum\s+pregnancy\s+test|pregnancy\s+test\s*\(β-?hcg\)|must\s+not\s+be\s+pregnant|breastfeeding\s+exclusion)\b/i.test(
      procedureOrRequirementText
    )
  if (!requiresMaternalPregnancyTest) return undefined

  return {
    code: 'MALE_PREGNANCY_IMPOSSIBLE',
    severity: 'CRITICAL',
    summary:
      'Biomedical invariant violation: pregnancy testing or maternal pregnancy criteria applied to a male-only study population.',
    rationale:
      'Biological males cannot become pregnant or lactate; pregnancy tests (β-hCG) apply only to women of childbearing potential (WOCBP).'
  }
}

/**
 * Detects asymmetrical surgical-sterilization pregnancy-test exemptions between two
 * clauses (e.g., Synopsis exempts bilateral oophorectomy AND/OR hysterectomy, while
 * Body omits hysterectomy).
 */
export function detectSterilizationExemptionAsymmetry(
  leftText: string,
  rightText: string
): BiomedicalInvariantIssue | undefined {
  const isPregClause = (t: string): boolean =>
    /\b(?:pregnancy\s+test|childbearing\s+potential|wocbp)\b/i.test(t)
  if (!isPregClause(leftText) || !isPregClause(rightText)) return undefined

  const extractExemptions = (t: string): Set<string> => {
    const out = new Set<string>()
    if (/\bbilateral\s+(?:salpingo-?)?oophorectomy\b/i.test(t)) out.add('bilateral_oophorectomy')
    if (/\bhysterectomy\b/i.test(t)) out.add('hysterectomy')
    if (/\bbilateral\s+tubal\s+ligation\b/i.test(t)) out.add('bilateral_tubal_ligation')
    return out
  }

  const leftSet = extractExemptions(leftText)
  const rightSet = extractExemptions(rightText)
  if (leftSet.size === 0 || rightSet.size === 0) return undefined

  const missingInRight = [...leftSet].filter((x) => !rightSet.has(x))
  const missingInLeft = [...rightSet].filter((x) => !leftSet.has(x))
  if (missingInRight.length === 0 && missingInLeft.length === 0) return undefined

  const missingLabels = [...missingInRight, ...missingInLeft]
    .map((k) => k.replace(/_/g, ' '))
    .join(', ')
  return {
    code: 'STERILIZATION_EXEMPTION_ASYMMETRY',
    severity: 'MAJOR',
    summary: `Pregnancy-test exemption mismatch: surgical sterilization criterion (${missingLabels}) appears in only one clause.`,
    rationale:
      'Bilateral oophorectomy and hysterectomy both eliminate pregnancy capability; omitting an exemption in one section causes screening deviations.'
  }
}

/**
 * Normalizes equivalent clinical laboratory count units into canonical /uL
 * (e.g., 75,000/µL === 75 x10^9/L === 75 K/µL; ANC 1,000/µL === 1.0 x10^9/L).
 */
export function normalizeLabThresholdUnit(
  value: number,
  rawUnit?: string,
  metricKey?: string
): NormalizedLabQuantity | undefined {
  if (!Number.isFinite(value) || !rawUnit) return undefined
  const unit = rawUnit
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/μ/g, 'µ')

  const key = (metricKey ?? '').toLowerCase()
  if (key === 'age') {
    if (/^(?:years?|yrs?)$/.test(unit)) return { value, canonicalUnit: 'years' }
    if (/^(?:months?|mos?)$/.test(unit)) return { value: value / 12, canonicalUnit: 'years' }
  }

  // Cellular count units: /µL, /uL, /mm3, /mm³ vs ×10^9/L, x10^9/L, 10^9/L, K/µL
  if (/^(?:\/?µl|\/?ul|\/?mm3|\/?mm³|cells\/µl|cells\/ul)$/.test(unit)) {
    return { value, canonicalUnit: '/uL' }
  }
  if (/^(?:[×x]?10\^?9\/l|10⁹\/l|[×x]10⁹\/l|k\/µl|k\/ul|10\^3\/µl|10\^3\/ul)$/.test(unit)) {
    return { value: value * 1000, canonicalUnit: '/uL' }
  }

  // Mass concentration: g/dL vs g/L (e.g., Hemoglobin 9.0 g/dL === 90 g/L)
  if (/^g\/dl$/.test(unit)) return { value, canonicalUnit: 'g/dL' }
  if (/^g\/l$/.test(unit)) return { value: value / 10, canonicalUnit: 'g/dL' }

  // Renal clearance: mL/min vs mL/minute
  if (/^ml\/min(?:ute)?(?:\/1\.73m2)?$/.test(unit)) return { value, canonicalUnit: 'mL/min' }

  // ULN multiples
  if (/^(?:×|x)?uln$/.test(unit)) return { value, canonicalUnit: 'xULN' }

  return { value, canonicalUnit: unit }
}

/**
 * Converts common ICF lay-language blood volume units into mL
 * (US standard: 1 teaspoon = 5 mL, 1 tablespoon = 15 mL, 1 fl oz = 30 mL).
 */
export function convertLayVolumeToMl(text: string): number | undefined {
  const normalized = text.replace(/(\d),(\d)/g, '$1.$2')
  const mlMatch = normalized.match(/\b(\d+(?:\.\d+)?)\s*m[lL]\b/)
  if (mlMatch?.[1]) return Number.parseFloat(mlMatch[1])

  const tbspMatch = normalized.match(/\b(\d+(?:\.\d+)?)\s*(?:tablespoons?|tbsp\.?)\b/i)
  if (tbspMatch?.[1]) return Number.parseFloat(tbspMatch[1]) * 15

  const tspMatch = normalized.match(/\b(\d+(?:\.\d+)?|\d+\/\d+)\s*(?:tea\s*spoons?|tsp\.?)\b/i)
  if (tspMatch?.[1]) {
    const raw = tspMatch[1]
    const n = raw.includes('/')
      ? Number(raw.split('/')[0]) / Number(raw.split('/')[1])
      : Number.parseFloat(raw)
    if (Number.isFinite(n)) return n * 5
  }

  const ozMatch = normalized.match(/\b(\d+(?:\.\d+)?)\s*(?:fluid\s+)?ounces?\b/i)
  if (ozMatch?.[1]) return Number.parseFloat(ozMatch[1]) * 30

  return undefined
}

/**
 * Extracts directional duration bounds ("at least N days" vs "up to N days") and
 * flags directional inversions on the same numeric horizon.
 */
export function extractDirectionalDurationBound(text: string): DirectionalDurationBound | undefined {
  const minMatch = text.match(
    /\b(at\s+least|minimum\s+of|no\s+less\s+than|≥|>=)\s*(\d+(?:\.\d+)?)\s*(days?|weeks?|months?)\b/i
  )
  if (minMatch?.[2] && minMatch?.[3]) {
    return {
      direction: 'MIN',
      value: Number.parseFloat(minMatch[2]),
      unit: normalizeDurationUnit(minMatch[3]),
      rawText: minMatch[0]
    }
  }
  const maxMatch = text.match(
    /\b(up\s+to|at\s+most|maximum\s+of|no\s+more\s+than|≤|<=)\s*(\d+(?:\.\d+)?)\s*(days?|weeks?|months?)\b/i
  )
  if (maxMatch?.[2] && maxMatch?.[3]) {
    return {
      direction: 'MAX',
      value: Number.parseFloat(maxMatch[2]),
      unit: normalizeDurationUnit(maxMatch[3]),
      rawText: maxMatch[0]
    }
  }
  return undefined
}

function normalizeDurationUnit(raw: string): 'days' | 'weeks' | 'months' {
  const lower = raw.toLowerCase()
  if (lower.startsWith('week')) return 'weeks'
  if (lower.startsWith('month')) return 'months'
  return 'days'
}

export type BloodDrawPurpose = 'PK' | 'BIOMARKER' | 'ROUTINE_LAB' | 'CUMULATIVE_TOTAL'

/**
 * Classifies the clinical purpose of a blood-draw volume statement so CA-ICF-BURDEN-007
 * pairs like-with-like (e.g., PK draw 4 mL vs PK draw 5 mL) rather than comparing a
 * single PK draw against a routine clinical laboratory draw or cumulative study total.
 */
export function classifyBloodDrawPurpose(
  verbatimQuote: string,
  sectionHeading?: string
): BloodDrawPurpose {
  const combined = `${sectionHeading ?? ''} ${verbatimQuote}`.toLowerCase()
  if (
    /\b(?:total\s+blood|cumulative\s+blood|across\s+the\s+(?:entire\s+)?study|over\s+the\s+course\s+of\s+the\s+study)\b/i.test(
      combined
    )
  ) {
    return 'CUMULATIVE_TOTAL'
  }
  if (
    /\b(?:pharmacokinetic|\bpk\b|plasma\s+concentration|concentration\s+in\s+plasma)\b/i.test(
      combined
    )
  ) {
    return 'PK'
  }
  if (/\b(?:biomarker|cfdna|ctdna|pharmacodynamic|genotyp|pharmacogenomic)\b/i.test(combined)) {
    return 'BIOMARKER'
  }
  if (
    /\b(?:routine\s+test|laboratory\s+test|hematology|chemistry|cbc|liver|kidney|vital\s+organs)\b/i.test(
      combined
    )
  ) {
    return 'ROUTINE_LAB'
  }
  return 'CUMULATIVE_TOTAL'
}

export function detectDirectionalDurationInversion(
  leftText: string,
  rightText: string
): BiomedicalInvariantIssue | undefined {
  const left = extractDirectionalDurationBound(leftText)
  const right = extractDirectionalDurationBound(rightText)
  if (!left || !right) return undefined
  if (left.unit !== right.unit) return undefined
  if (left.direction === right.direction) return undefined
  if (left.value !== right.value) return undefined

  return {
    code: 'DIRECTIONAL_DURATION_INVERSION',
    severity: 'MAJOR',
    summary: `Directional duration inversion: "${left.rawText}" vs "${right.rawText}".`,
    rationale:
      'A minimum floor ("at least") and a maximum ceiling ("up to") on the same duration convey opposite operational expectations.'
  }
}
