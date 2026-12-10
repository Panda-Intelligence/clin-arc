// Deterministic clinical procedure & laboratory synonym lexicon for ClinArc (MVP-3).
// Normalizes cross-document phrasing (e.g., "Electrocardiogram" vs "12-Lead ECG",
// "Core Needle Biopsy" vs "Tumor Biopsy", "Complete Blood Count" vs "CBC",
// "Echocardiogram / MUGA" vs "LVEF Assessment") to canonical keys,
// and extracts structured procedure frequency (including enumerated visit lists),
// participant visit burden, and sample size/arm facts.

export interface CanonicalClinicalConcept {
  readonly canonicalKey: string
  readonly displayLabel: string
  readonly isInvasive: boolean
  readonly aliases: readonly string[]
}

export const BUILTIN_CLINICAL_CONCEPTS: readonly CanonicalClinicalConcept[] = [
  {
    canonicalKey: 'ecg_12_lead',
    displayLabel: '12-Lead ECG',
    isInvasive: false,
    aliases: [
      '12-lead electrocardiogram',
      '12 lead electrocardiogram',
      '12-lead ecg',
      '12 lead ecg',
      'triplicate ecg',
      'single 12-lead ecg',
      'electrocardiogram',
      'ecg',
      'ekg'
    ]
  },
  {
    canonicalKey: 'echocardiogram_muga',
    displayLabel: 'ECHO / MUGA (LVEF)',
    isInvasive: false,
    aliases: [
      'left ventricular ejection fraction assessment',
      'echocardiogram or muga scan',
      'echo / muga',
      'echo/muga',
      'echocardiogram',
      'muga scan',
      'lvef assessment',
      'lvef'
    ]
  },
  {
    canonicalKey: 'tumor_biopsy',
    displayLabel: 'Tumor Biopsy',
    isInvasive: true,
    aliases: [
      'fresh tumor biopsy',
      'archival or fresh tumor biopsy',
      'core needle biopsy',
      'core-needle biopsy',
      'incisional or excisional biopsy',
      'tumor tissue biopsy',
      'tumour biopsy',
      'tumor biopsy',
      'tissue biopsy'
    ]
  },
  {
    canonicalKey: 'bone_marrow_biopsy',
    displayLabel: 'Bone Marrow Biopsy / Aspirate',
    isInvasive: true,
    aliases: [
      'bone marrow biopsy and aspirate',
      'bone marrow aspiration and biopsy',
      'bone marrow biopsy',
      'bone marrow aspirate',
      'bone marrow aspiration',
      'bmb'
    ]
  },
  {
    canonicalKey: 'lumbar_puncture',
    displayLabel: 'Lumbar Puncture',
    isInvasive: true,
    aliases: [
      'cerebrospinal fluid collection',
      'csf lumbar puncture',
      'lumbar puncture',
      'spinal tap',
      'csf collection'
    ]
  },
  {
    canonicalKey: 'pk_blood_sample',
    displayLabel: 'PK Blood Sample',
    isInvasive: true,
    aliases: [
      'pharmacokinetic blood sample',
      'pharmacokinetic blood draw',
      'pharmacokinetic blood collection',
      'serial pk blood sampling',
      'pharmacokinetic sampling',
      'pharmacokinetic sample',
      'pk blood sample',
      'pk blood draw',
      'pk blood collection',
      'pk sampling',
      'pk sample',
      'pharmacokinetics',
      'drug levels',
      'serum for pk',
      'plasma for pk',
      'blood for pk'
    ]
  },
  {
    canonicalKey: 'ctdna_biomarker',
    displayLabel: 'ctDNA / Biomarker Blood Sample',
    isInvasive: true,
    aliases: [
      'circulating tumor dna blood sample',
      'circulating tumor dna',
      'pharmacodynamic blood sample',
      'ctdna blood draw',
      'ctdna sample',
      'ctdna'
    ]
  },
  {
    canonicalKey: 'hematology_cbc',
    displayLabel: 'Hematology (CBC)',
    isInvasive: false,
    aliases: [
      'complete blood count with differential',
      'complete blood count',
      'full blood count',
      'hematology panel',
      'haematology',
      'hematology',
      'cbc',
      'fbc'
    ]
  },
  {
    canonicalKey: 'serum_chemistry',
    displayLabel: 'Serum Chemistry',
    isInvasive: false,
    aliases: [
      'chemistry',
      'comprehensive metabolic panel',
      'clinical chemistry panel',
      'blood chemistry',
      'serum chemistry',
      'clinical chemistry',
      'cmp'
    ]
  },
  {
    canonicalKey: 'coagulation_panel',
    displayLabel: 'Coagulation (PT/INR, aPTT)',
    isInvasive: false,
    aliases: [
      'coagulation panel',
      'pt/inr and aptt',
      'inr and aptt',
      'prothrombin time',
      'coagulation',
      'pt/inr'
    ]
  },
  {
    canonicalKey: 'thyroid_panel',
    displayLabel: 'Thyroid Function Panel (TSH / Free T4)',
    isInvasive: false,
    aliases: [
      'thyroid function tests',
      'thyroid function panel',
      'tsh and free t4',
      'tsh, free t3, free t4',
      'thyroid panel'
    ]
  },
  {
    canonicalKey: 'pregnancy_test',
    displayLabel: 'Pregnancy Test (β-hCG)',
    isInvasive: false,
    aliases: [
      'serum or urine pregnancy test',
      'serum/urine pregnancy test',
      'serum/urine beta-hcg',
      'serum/urine β-hcg',
      'serum pregnancy test',
      'urine pregnancy test',
      'pregnancy test',
      'beta-hcg',
      'β-hcg'
    ]
  },
  {
    canonicalKey: 'ecog_performance',
    displayLabel: 'ECOG Performance Status',
    isInvasive: false,
    aliases: [
      'eastern cooperative oncology group performance status',
      'ecog performance status',
      'ecog ps'
    ]
  },
  {
    canonicalKey: 'ophthalmologic_exam',
    displayLabel: 'Ophthalmologic Examination',
    isInvasive: false,
    aliases: [
      'ophthalmologic examination',
      'ophthalmic examination',
      'slit-lamp examination',
      'eye examination'
    ]
  },
  {
    canonicalKey: 'vital_signs',
    displayLabel: 'Vital Signs',
    isInvasive: false,
    aliases: [
      'vital signs assessment',
      'blood pressure and pulse',
      'vital signs',
      'vitals',
      'blood pressure',
      'heart rate',
      'pulse rate',
      'respiratory rate',
      'body temperature'
    ]
  },
  {
    canonicalKey: 'physical_examination',
    displayLabel: 'Physical Examination',
    isInvasive: false,
    aliases: [
      'complete physical examination',
      'symptom-directed physical exam',
      'physical examination',
      'physical exam'
    ]
  },
  {
    canonicalKey: 'ct_mri_imaging',
    displayLabel: 'CT/MRI Tumor Imaging',
    isInvasive: false,
    aliases: [
      'ct/mri',
      'mri/ct',
      'ct/mri tumor assessment',
      'ct or mri scan',
      'radiographic tumor assessment',
      'recist tumor imaging',
      'tumor imaging',
      'ct/mri scan'
    ]
  },
  {
    canonicalKey: 'urinalysis',
    displayLabel: 'Urinalysis',
    isInvasive: false,
    aliases: ['routine urinalysis', 'urine dipstick', 'urinalysis']
  },
  {
    canonicalKey: 'informed_consent',
    displayLabel: 'Informed Consent',
    isInvasive: false,
    aliases: ['written informed consent', 'informed consent signature', 'informed consent']
  },
  {
    canonicalKey: 'adverse_events',
    displayLabel: 'Adverse Events',
    isInvasive: false,
    aliases: ['adverse event monitoring', 'adverse events', 'ae assessment']
  }
]

function escapeRegex(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function fallbackNormalizeKey(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

function buildMergedConcepts(
  extraSynonyms?: Readonly<Record<string, readonly string[]>>
): CanonicalClinicalConcept[] {
  if (!extraSynonyms) return [...BUILTIN_CLINICAL_CONCEPTS]
  const map = new Map<string, CanonicalClinicalConcept>()
  for (const c of BUILTIN_CLINICAL_CONCEPTS) {
    map.set(c.canonicalKey, c)
  }
  for (const [key, aliases] of Object.entries(extraSynonyms)) {
    const existing = map.get(key)
    if (existing) {
      map.set(key, {
        ...existing,
        aliases: Array.from(new Set([...existing.aliases, ...aliases.map((a) => a.toLowerCase())]))
      })
    } else {
      map.set(key, {
        canonicalKey: key,
        displayLabel: aliases[0] ?? key,
        isInvasive: /biopsy|puncture|marrow|aspirate|pk_|ctdna|venipuncture/i.test(key),
        aliases: aliases.map((a) => a.toLowerCase())
      })
    }
  }
  return Array.from(map.values())
}

export function canonicalizeClinicalKey(
  rawLabel: string,
  extraSynonyms?: Readonly<Record<string, readonly string[]>>
): string {
  const cleaned = rawLabel
    .replace(/(\[\w+\]|\*+|†|‡)+$/g, '')
    .replace(/_/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
  if (!cleaned) return ''

  const concepts = buildMergedConcepts(extraSynonyms)
  // Table labels are often plural ("Chemistries", "Vital Signs"); try the singular too.
  const singular = cleaned.replace(/ies\b/g, 'y')
  if (singular !== cleaned) {
    const fromSingular = canonicalizeClinicalKey(singular, extraSynonyms)
    if (concepts.some((c) => c.canonicalKey === fromSingular)) return fromSingular
  }
  for (const concept of concepts) {
    if (concept.canonicalKey === cleaned || concept.canonicalKey.replace(/_/g, ' ') === cleaned) {
      return concept.canonicalKey
    }
    const sortedAliases = [...concept.aliases].sort((a, b) => b.length - a.length)
    for (const alias of sortedAliases) {
      if (cleaned === alias) return concept.canonicalKey
      const pattern = new RegExp(`(?:^|[^a-z0-9])${escapeRegex(alias)}(?:s)?(?:$|[^a-z0-9])`, 'i')
      if (pattern.test(cleaned)) return concept.canonicalKey
    }
  }
  return fallbackNormalizeKey(cleaned)
}

export function isInvasiveClinicalProcedure(
  canonicalKeyOrLabel: string,
  extraSynonyms?: Readonly<Record<string, readonly string[]>>
): boolean {
  const canonical = canonicalizeClinicalKey(canonicalKeyOrLabel, extraSynonyms)
  const concepts = buildMergedConcepts(extraSynonyms)
  const hit = concepts.find((c) => c.canonicalKey === canonical)
  if (hit) return hit.isInvasive
  return /biopsy|puncture|marrow|aspirate|venipuncture|catheter|bronchoscopy|endoscopy/i.test(
    canonicalKeyOrLabel
  )
}

export interface DetectedProcedureMention {
  readonly canonicalKey: string
  readonly displayLabel: string
  readonly matchedPhrase: string
  readonly isInvasive: boolean
  readonly expectedCount?: number
}

const WORD_NUMBERS: Readonly<Record<string, number>> = {
  one: 1,
  once: 1,
  single: 1,
  two: 2,
  twice: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  twelve: 12
}

function countEnumeratedVisitsInSentence(sentence: string): number | undefined {
  // Ignore open-ended recurring schedules ("every cycle", "through EOT", "each visit")
  if (/\b(?:every|each|through|until|thereafter|q\d+w)\b/i.test(sentence)) {
    return undefined
  }
  const clauseMatch = sentence.match(
    /\b(?:performed|collected|conducted|obtained|scheduled)\s+(?:only\s+)?at\s+([^.;]+?)(?:[.;]|$)/i
  )
  if (!clauseMatch?.[1]) return undefined

  const visitTokenRe =
    /\b(?:Screening|Baseline|Cycle\s+\d+\s+Day\s+\d+|C\d+D\d+|Visit\s+\d+|Week\s+\d+|Day\s+-?\d+|End\s+of\s+Treatment|EOT|Safety\s+Follow[- ]?Up|Follow[- ]?Up)\b/gi
  const matches = Array.from(clauseMatch[1].matchAll(visitTokenRe)).map((m) =>
    m[0].toLowerCase().replace(/\s+/g, ' ')
  )
  const unique = new Set(matches)
  return unique.size >= 2 ? unique.size : undefined
}

/**
 * Recurring or open-ended schedules ("at least once per cycle", "every 12 weeks", "as clinically
 * indicated") have no fixed count, and statements about other studies are not this schedule.
 */
const OPEN_ENDED_SCHEDULE =
  /\b(?:every|each|per\s+(?:cycle|visit|week|month|day)|weekly|monthly|daily|at\s+least|or\s+more\s+frequently|as\s+(?:clinically\s+)?(?:indicated|needed|required)|thereafter|until|through)\b|\bq\d+\s*(?:w|wk|weeks?|d|days?|h)\b/i

function parseFrequencyCountInSentence(sentence: string): number | undefined {
  if (OPEN_ENDED_SCHEDULE.test(sentence) || NON_ENROLLMENT_CONTEXT.test(sentence)) return undefined
  const explicitPatterns = [
    /\btotal(?:\s+of)?\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|twelve)\s*(?:assessments?|visits?|timepoints?|samples?|draws?|collections?|scans?|times?|ecgs?|biopsies)\b/i,
    /\b(?:performed|collected|conducted|obtained|scheduled|repeated)\s+(?:at\s+)?(\d+|once|twice|two|three|four|five|six|seven|eight|nine|ten)\s+(?:study\s+|clinic\s+|scheduled\s+)?(?:visits?|timepoints?|assessments?|times?|occasions?)\b/i,
    /\((\d+)\s+(?:visits?|timepoints?|assessments?|samples?|draws?)\)/i,
    /\b(\d+)\s+(?:scheduled\s+)?(?:timepoints?|assessments?)\s+(?:in\s+total|overall|across\s+the\s+study)\b/i
  ]

  for (const re of explicitPatterns) {
    const m = sentence.match(re)
    if (m?.[1]) {
      const token = m[1].toLowerCase()
      const numeric = WORD_NUMBERS[token] ?? Number.parseInt(token, 10)
      if (Number.isFinite(numeric) && numeric >= 1 && numeric <= 50) {
        return numeric
      }
    }
  }

  return countEnumeratedVisitsInSentence(sentence)
}

export function detectMentionedProceduresInProse(
  paragraph: string,
  extraSynonyms?: Readonly<Record<string, readonly string[]>>
): DetectedProcedureMention[] {
  const concepts = buildMergedConcepts(extraSynonyms)
  const results: DetectedProcedureMention[] = []
  const seenKeys = new Set<string>()

  for (const concept of concepts) {
    const sortedAliases = [...concept.aliases].sort((a, b) => b.length - a.length)
    for (const alias of sortedAliases) {
      const re = new RegExp(`(?:^|[^a-z0-9])(${escapeRegex(alias)}s?)(?:$|[^a-z0-9])`, 'i')
      const m = paragraph.match(re)
      if (m?.[1] && !seenKeys.has(concept.canonicalKey)) {
        seenKeys.add(concept.canonicalKey)
        results.push({
          canonicalKey: concept.canonicalKey,
          displayLabel: concept.displayLabel,
          matchedPhrase: m[1],
          isInvasive: concept.isInvasive,
          expectedCount: parseFrequencyCountInSentence(
            sentencesOf(paragraph).find((sentence) => re.test(sentence)) ?? paragraph
          )
        })
        break
      }
    }
  }
  return results
}

/**
 * Sentences that report numbers for some other population or study: prior or published trials,
 * interim looks, evaluable/per-protocol subsets, single cohorts. Their N, ratio or arm count is not
 * the planned enrollment of this study, so comparing them across documents gives false conflicts.
 */
const NON_ENROLLMENT_CONTEXT = new RegExp(
  [
    String.raw`\b(?:previous|prior|earlier|published|another|other|completed|parent|pivotal|ongoing)\s+(?:[\w,-]+\s+){0,6}(?:stud(?:y|ies)|trials?)\b`,
    String.raw`\bet\s+al\b|\(Study\s+[A-Z0-9]|\bsub-?stud(?:y|ies)\b`,
    String.raw`\bin\s+an?\s+(?:[\w,-]+\s+){0,5}(?:trial|study)\b`,
    String.raw`\b(?:was|were|has\s+been|have\s+been)\s+(?:also\s+)?(?:conducted|performed|completed|compared|enrolled|randomi[sz]ed|designed|treated|excluded)\b`,
    String.raw`\b(?:is|was)\s+(?:an?\s+)?(?:ongoing|completed)\b|\b(?:participated|received|composed)\b|\bof\s+the\s+\d+\s+(?:randomi[sz]ed|enrolled|treated)\b`,
    String.raw`\binterim\b|\bevaluable\b|\bconfidence\s+(?:interval|bound)|\bout\s+of\s+\d+|\bexpected\s+number\b|\bdropout\b`,
    String.raw`\b(?:safety|analysis|efficacy|full\s+analysis|intent(?:ion)?[- ]to[- ]treat|m?itt|pk|per[- ]protocol)\s+(?:analysis\s+)?(?:population|set)\b|\bsafety\s+(?:run-?in|lead-?in)\b`,
    String.raw`\bcohorts?\s*(?:\d+|[A-H]\b|[IVX]+\b)|\bgroups?\s+[A-H](?=\s|and\b|,)|\bstrat(?:a|um)\b`,
    String.raw`\b(?:each|either|per)\s+(?:group|arm|cohort|stratum)\b|\bthe\s+first\s+(?:approximately\s+)?\d+`,
    String.raw`\bpart\s+(?:\d+[A-Z]?(?:-\d+)?|[A-D]|[IVX]+)\b|\bstage\s+(?:\d|I{1,3})\b|\bphase\s*(?:\d|I{1,3})\s*[ab]?\s+portion\b|\bportions?\s+of\s+the\s+study\b|\bphase\s*\d\s*[ab]\b|\badditional\s+enrol`,
    String.raw`\btable\s+\d+\s*:`
  ].join('|'),
  'i'
)

/** A participant count is compared only when the sentence states enrollment or the sample size. */
const ENROLLMENT_CUE = /\b(?:enrol|randomi[sz]|planned\s+number|sample\s+size|total\s+of|N\s*=)/i

/** Blood volumes given per draw, tube or visit; they are not the cumulative study total. */
const PER_SAMPLE_VOLUME =
  /\b(?:each|per\s+(?:sample|draw|tube|visit|time\s*point|collection|occasion)|at\s+every|at\s+each)\b/i

function sentencesOf(paragraph: string): string[] {
  // PDF text often drops the space after a full stop ("conducted.Population"), so none is required.
  return paragraph.split(/(?<=[a-z0-9)\]][.;!?])\s*(?=[A-Z(])/).filter((s) => s.trim().length > 0)
}

export interface ExtractedStudyBurdenMetrics {
  readonly totalVisits?: number
  readonly totalBloodVolumeMl?: number
}

export function extractParticipantBurdenFromProse(paragraph: string): ExtractedStudyBurdenMetrics {
  let totalVisits: number | undefined
  let totalBloodVolumeMl: number | undefined

  const visitPatterns = [
    /\b(?:total\s+of|attend|complete|approximately|about|up\s+to|consists?\s+of|includes?)\s+(\d+|two|three|four|five|six|seven|eight|nine|ten|twelve)\s+(?:scheduled\s+|in-person\s+|on-site\s+)?(?:clinic|study|hospital|outpatient)\s+visits?\b/i,
    /\b(\d+)\s+(?:scheduled\s+)?(?:clinic|study)\s+visits?\s+(?:in\s+total|overall|over\s+the\s+course|during\s+the\s+study)\b/i
  ]
  // "4 visits during the first 3 weeks" or "per cycle" counts part of the study, not the total.
  const partialScope =
    /\b(?:during|in|within|over)\s+(?:the\s+)?(?:first|initial|next|last)\b|\b(?:per|each|every)\s+(?:cycle|week|month)|\bcycle\s+\d+\b|\bscreening\s+period\b/i
  visitSearch: for (const sentence of sentencesOf(paragraph)) {
    if (partialScope.test(sentence)) continue
    for (const re of visitPatterns) {
      const m = sentence.match(re)
      if (m?.[1]) {
        const tok = m[1].toLowerCase()
        const n = WORD_NUMBERS[tok] ?? Number.parseInt(tok, 10)
        if (Number.isFinite(n) && n >= 1 && n <= 200) {
          totalVisits = n
          break visitSearch
        }
      }
    }
  }

  const bloodPatterns = [
    /\b(?:total(?:\s+blood(?:\s+draw|\s+volume)?)?(?:\s+of)?|approximately|about|up\s+to|collect(?:ing)?(?:\s+about)?)\s*(\d+(?:\.\d+)?)\s*mL\b[^.]{0,50}\bblood\b/i,
    /\bblood\b[^.]{0,60}\b(?:total(?:\s+of)?|approximately|about|volume\s+of)\s*(\d+(?:\.\d+)?)\s*mL\b/i,
    /\bcumulative\s+blood\s+volume[^.]{0,40}?(\d+(?:\.\d+)?)\s*mL\b/i
  ]
  bloodSearch: for (const sentence of sentencesOf(paragraph)) {
    if (PER_SAMPLE_VOLUME.test(sentence) && !/\b(?:total|cumulative|overall)\b/i.test(sentence)) {
      continue
    }
    for (const re of bloodPatterns) {
      const m = sentence.match(re)
      if (m?.[1]) {
        const ml = Number.parseFloat(m[1])
        if (Number.isFinite(ml) && ml > 0 && ml <= 5000) {
          totalBloodVolumeMl = ml
          break bloodSearch
        }
      }
    }
  }

  return { totalVisits, totalBloodVolumeMl }
}

export interface ExtractedSampleSizeAndArms {
  readonly sampleSizeN?: number
  readonly armRatio?: string
  readonly armCount?: number
}

export function extractSampleSizeAndArmsFromProse(paragraph: string): ExtractedSampleSizeAndArms {
  let sampleSizeN: number | undefined
  let armRatio: string | undefined
  let armCount: number | undefined
  for (const sentence of sentencesOf(paragraph)) {
    if (NON_ENROLLMENT_CONTEXT.test(sentence)) continue
    const found = extractSampleSizeAndArmsFromSentence(sentence)
    if (ENROLLMENT_CUE.test(sentence)) sampleSizeN ??= found.sampleSizeN
    if (armRatio === undefined && found.armRatio !== undefined) {
      armRatio = found.armRatio
      armCount = found.armCount
    }
    armCount ??= found.armCount
  }
  return { sampleSizeN, armRatio, armCount }
}

function extractSampleSizeAndArmsFromSentence(paragraph: string): ExtractedSampleSizeAndArms {
  let sampleSizeN: number | undefined
  let armRatio: string | undefined
  let armCount: number | undefined

  const samplePatterns = [
    /\bN\s*=\s*(\d{2,5})\b/,
    /\b(?:enroll(?:ing|ment\s+of)?|randomize|randomise|total\s+sample\s+size\s+of|approximately|total\s+of)\s+(\d{2,5})\s+(?:eligible\s+|adult\s+)?(?:participants?|patients?|subjects?)\b/i,
    /\bsample\s+size(?:\s+is|\s+of)?\s+(\d{2,5})\b/i
  ]
  for (const re of samplePatterns) {
    const m = paragraph.match(re)
    if (m?.[1]) {
      const n = Number.parseInt(m[1], 10)
      if (Number.isFinite(n) && n >= 10 && n <= 100000) {
        sampleSizeN = n
        break
      }
    }
  }

  const ratioMatch = paragraph.match(
    /\b(?:randomi[sz](?:ed|ation)|allocated|assigned|allocation(?:\s+ratio)?|ratio(?:\s+of)?)\b[^.]{0,45}?\b(\d+(?::\d+){1,3})\b|\b(\d+(?::\d+){1,3})\s+(?:randomi[sz]ation|allocation|ratio)\b/i
  )
  const rawRatio = ratioMatch?.[1] ?? ratioMatch?.[2]
  if (rawRatio) {
    armRatio = rawRatio
    armCount = rawRatio.split(':').length
  }

  if (armCount === undefined) {
    const armMatch = paragraph.match(/\b(\d+|two|three|four)[- ](?:treatment\s+|study\s+)?arms?\b/i)
    if (armMatch?.[1]) {
      const tok = armMatch[1].toLowerCase()
      const c = WORD_NUMBERS[tok] ?? Number.parseInt(tok, 10)
      if (Number.isFinite(c) && c >= 1 && c <= 10) {
        armCount = c
      }
    }
  }

  return { sampleSizeN, armRatio, armCount }
}
