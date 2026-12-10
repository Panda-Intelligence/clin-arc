#!/usr/bin/env node
/**
 * ClinArc Biomedical Invariants Compiler (Offline)
 *
 * Compiles structured biomedical commonsense invariants into
 * `resources/clinarc-rules/biomedical-invariants-v1.json` from:
 *   1. Built-in authoritative baseline derived from OBO Foundry (UBERON/MONDO, CC BY 4.0),
 *      NCI CTCAE v6.0 (2025, U.S. Federal Public Domain), and US standard lay-volume conversions.
 *   2. Optional local OBO Foundry `.obo` files placed under
 *      `data/clinarc-corpus/track-m1-ontologies/` (uberon-basic.obo, mondo.obo, hp.obo).
 *
 * Usage:
 *   node scripts/build-biomedical-invariants.mjs
 *   node scripts/build-biomedical-invariants.mjs --ontology-dir ./data/clinarc-corpus/track-m1-ontologies --out ./resources/clinarc-rules/biomedical-invariants-v1.json
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export function parseOboTermNames(oboText, maxTerms = 5000) {
  const terms = []
  const stanzas = String(oboText || '').split(/\n\[Term\]\n/)
  for (let i = 1; i < stanzas.length && terms.length < maxTerms; i += 1) {
    const block = stanzas[i]
    if (/^is_obsolete:\s*true/m.test(block)) continue
    const idMatch = block.match(/^id:\s*(\S+)/m)
    const nameMatch = block.match(/^name:\s*(.+)$/m)
    if (!idMatch || !nameMatch) continue
    terms.push({ id: idMatch[1].trim(), name: nameMatch[1].trim() })
  }
  return terms
}

export function compileBiomedicalInvariants({ ontologyDir } = {}) {
  const loadedSources = [
    {
      source: 'OBO Foundry UBERON / MONDO Baseline',
      license: 'CC BY 4.0',
      mode: 'curated-baseline'
    },
    {
      source: 'NCI CTCAE v6.0 (2025) Lab Grading Baseline',
      license: 'U.S. Federal Public Domain',
      mode: 'curated-baseline'
    },
    {
      source: 'OpenFDA SPL Section 8.1-8.3 Reproductive Risk Schema',
      license: 'CC0 1.0 / Public Domain',
      mode: 'curated-baseline'
    }
  ]

  const extraMaleAnatomyTerms = []
  const extraFemaleAnatomyTerms = []

  if (ontologyDir && existsSync(join(ontologyDir, 'uberon-basic.obo'))) {
    const oboText = readFileSync(join(ontologyDir, 'uberon-basic.obo'), 'utf8')
    const terms = parseOboTermNames(oboText, 20000)
    for (const t of terms) {
      if (/\b(?:prostate|testis|testicular|scrotum|epididymis|seminal vesicle|vas deferens|penis)\b/i.test(t.name)) {
        extraMaleAnatomyTerms.push({ id: t.id, name: t.name })
      } else if (/\b(?:uterus|uterine|ovary|ovarian|fallopian tube|cervix|placenta|vagina|endometrium)\b/i.test(t.name)) {
        extraFemaleAnatomyTerms.push({ id: t.id, name: t.name })
      }
    }
    loadedSources.push({
      source: 'Local UBERON OBO Extract',
      license: 'CC BY 4.0',
      mode: 'local-obo',
      extractedTerms: extraMaleAnatomyTerms.length + extraFemaleAnatomyTerms.length
    })
  }

  const payload = {
    schemaVersion: '1.0.0',
    invariantsVersion: '1.0.0',
    generatedAtIso: new Date().toISOString().slice(0, 10),
    sources: loadedSources,
    reproductiveInvariants: {
      biologicalMalesCannotBePregnant: true,
      biologicalMalesCannotLactate: true,
      maleContraceptionSemanticDomain: 'PATERNAL_PARTNER_EXPOSURE',
      nonWocbpSurgicalExemptions: [
        'bilateral_oophorectomy',
        'bilateral_salpingo_oophorectomy',
        'hysterectomy',
        'bilateral_tubal_ligation'
      ],
      maleExclusiveAnatomy: Array.from(
        new Set([
          'prostate',
          'testis',
          'epididymis',
          'seminal vesicle',
          'scrotum',
          'vas deferens',
          ...extraMaleAnatomyTerms.map((t) => t.name.toLowerCase())
        ])
      ).sort(),
      femaleExclusiveAnatomy: Array.from(
        new Set([
          'uterus',
          'ovary',
          'fallopian tube',
          'cervix',
          'placenta',
          'endometrium',
          ...extraFemaleAnatomyTerms.map((t) => t.name.toLowerCase())
        ])
      ).sort()
    },
    ctcaeLabGradingThresholds: {
      platelets_per_uL: {
        canonicalUnit: '/uL',
        grade1: { lt: 150000, gte: 75000 },
        grade2: { lt: 75000, gte: 50000 },
        grade3: { lt: 50000, gte: 25000 },
        grade4: { lt: 25000 }
      },
      anc_per_uL: {
        canonicalUnit: '/uL',
        grade1: { lt: 1500, gte: 1000 },
        grade2: { lt: 1000, gte: 500 },
        grade3: { lt: 500, gte: 100 },
        grade4: { lt: 100 }
      },
      hemoglobin_g_per_dL: {
        canonicalUnit: 'g/dL',
        grade1: { lt: 12.0, gte: 10.0 },
        grade2: { lt: 10.0, gte: 8.0 },
        grade3: { lt: 8.0 }
      }
    },
    unitEquivalences: {
      cellularCountToPerUl: {
        '/ul': 1,
        '/µl': 1,
        '/mm3': 1,
        '/mm³': 1,
        'k/ul': 1000,
        'k/µl': 1000,
        '10^9/l': 1000,
        'x10^9/l': 1000,
        '×10^9/l': 1000
      },
      massConcToGPerDl: {
        'g/dl': 1,
        'g/l': 0.1
      },
      usLayVolumeToMl: {
        teaspoon: 5,
        tablespoon: 15,
        fluid_ounce: 30
      }
    },
    nonEligibilityContextMarkers: {
      prognosticScores: ['IPI', 'FLIPI', 'CHA2DS2-VASc', 'Child-Pugh', 'MELD'],
      doseModification: ['CTCAE', 'Grade 3', 'Grade 4', 'Hold treatment', 'reduce dose'],
      priorStudyBackground: ['has also been conducted', 'previously conducted', 'prior Phase']
    }
  }

  const canonicalJson = JSON.stringify(payload, null, 2) + '\n'
  const sha256 = createHash('sha256').update(canonicalJson, 'utf8').digest('hex')
  return { payload, canonicalJson, sha256 }
}

function main() {
  const argv = process.argv.slice(2)
  let ontologyDir = resolve(process.cwd(), 'data/clinarc-corpus/track-m1-ontologies')
  let outPath = resolve(process.cwd(), 'resources/clinarc-rules/biomedical-invariants-v1.json')

  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--ontology-dir' && argv[i + 1]) {
      ontologyDir = resolve(argv[i + 1])
      i += 1
    } else if (argv[i] === '--out' && argv[i + 1]) {
      outPath = resolve(argv[i + 1])
      i += 1
    }
  }

  const { canonicalJson, sha256 } = compileBiomedicalInvariants({ ontologyDir })
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, canonicalJson, 'utf8')
  console.log(`[Biomedical Invariants] Wrote ${outPath} (sha256=${sha256.slice(0, 16)}...)`)
}

const isDirectRun =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isDirectRun) {
  main()
}
