#!/usr/bin/env node
/**
 * ClinArc × Pegasus — Public Clinical Trial Prior Extractor & Empirical Bayes Table Builder
 *
 * Extracts structural enrollment, screening, site-density, dropout, and AE-titration observations
 * from cleared public clinical trial registries and fits a 4-level Hierarchical Empirical Bayes
 * (Poisson-Gamma & Beta-Binomial) prior table for cold-start clinical trial forecasting.
 *
 * Supported Inputs:
 *   1. TrialPanorama (Apache-2.0, commercial-cleared):
 *      - Local JSONL (`--trialpanorama-jsonl`, e.g. `data/clinarc-corpus/track-m2-trialpanorama/train.jsonl`)
 *      - Optional Hugging Face rows API pull (`--fetch-hf-trialpanorama --max-hf-rows 500`)
 *   2. UK ISRCTN Registry (CC0 / CC BY 4.0, commercial-cleared):
 *      - Local JSONL (`--isrctn-jsonl`, defaults to `data/clinarc-corpus/track-d-isrctn-cleared/train.jsonl` if present)
 *   3. AACT (Aggregate Analysis of ClinicalTrials.gov) Pipe-Delimited Snapshot or SQL CSV Export:
 *      - `--aact-dir <dir>` containing CTTI pipe-delimited `studies.txt`, `facilities.txt`,
 *        `browse_conditions.txt` / `conditions.txt`, `interventions.txt`, `milestones.txt`, `drop_withdrawals.txt`
 *      - `--aact-csv <file>` produced by `scripts/aact-forecast-priors-query.sql`
 *   4. ClinicalTrials.gov API v2 Sanitized JSONL (`--ctgov-jsonl`, e.g. `data/clinarc-corpus/track-a-ctgov-json/train.jsonl`):
 *      - Strips `documentSection` / sponsor PDF pointers and extracts numeric metadata only.
 *
 * Governance & Anti-Leakage Rules:
 *   - Enforces `docs/clinarc/license-ledger.json` fail-closed:
 *     * `--mode commercial-cleared` (default): requires `canTrain === 'PERMITTED'` for every active source.
 *     * `--mode research-eval`: requires `canProcess === 'PERMITTED'` and `canTrain !== 'PROHIBITED'`,
 *       stamping the output artifact `commercialDistributionCleared: false`.
 *   - Blocks `eval-cache` benchmark files and drops any `test` / `val` / `blind-test` split rows or
 *     trials starting after `--cutoff-year` (default `2024`) to preserve `2025+` rolling backtest integrity.
 *
 * Usage:
 *   node scripts/build-clinical-forecast-priors.mjs
 *   node scripts/build-clinical-forecast-priors.mjs --mode research-eval --ctgov-jsonl ./data/clinarc-corpus/track-a-ctgov-json/train.jsonl --out ./data/clinarc-priors/clinical-forecast-priors-eval.json
 *   node scripts/build-clinical-forecast-priors.mjs --mode research-eval --aact-dir /path/to/aact_pipe_files --out ./data/clinarc-priors/aact-eb-priors.json
 */

import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const HF_ROWS_API = 'https://datasets-server.huggingface.co/rows'
const MS_PER_WEEK = 7 * 24 * 3600 * 1000

export const SOURCE_LEDGER_MATCHERS = {
  trialpanorama: 'TrialPanorama Clinical Trial Dataset',
  isrctn: 'UK ISRCTN Registry',
  aact: 'ClinicalTrials.gov API v2 Study Metadata',
  ctgov: 'ClinicalTrials.gov API v2 Study Metadata'
}

/**
 * Literature-anchored public baseline hyperpriors used purely as weak top-level stabilization
 * anchors (pseudo-count weight = 3 studies) when a fine-grained stratum has sparse observations.
 */
export const LITERATURE_BASELINE_ANCHORS = {
  ONCOLOGY_SOLID: {
    siteWeeklyRandMean: 0.19,
    sfrMean: 0.38,
    totalDropMean: 0.24,
    aeShareOfDrop: 0.36,
    medianTreatWeeks: 24
  },
  ONCOLOGY_HEME: {
    siteWeeklyRandMean: 0.16,
    sfrMean: 0.35,
    totalDropMean: 0.22,
    aeShareOfDrop: 0.38,
    medianTreatWeeks: 28
  },
  IMMUNOLOGY_AUTOIMMUNE: {
    siteWeeklyRandMean: 0.34,
    sfrMean: 0.27,
    totalDropMean: 0.14,
    aeShareOfDrop: 0.28,
    medianTreatWeeks: 24
  },
  CARDIOMETABOLIC: {
    siteWeeklyRandMean: 0.58,
    sfrMean: 0.24,
    totalDropMean: 0.12,
    aeShareOfDrop: 0.22,
    medianTreatWeeks: 26
  },
  CNS_NEUROLOGY: {
    siteWeeklyRandMean: 0.28,
    sfrMean: 0.31,
    totalDropMean: 0.19,
    aeShareOfDrop: 0.3,
    medianTreatWeeks: 20
  },
  INFECTIOUS_VACCINE: {
    siteWeeklyRandMean: 0.85,
    sfrMean: 0.18,
    totalDropMean: 0.09,
    aeShareOfDrop: 0.18,
    medianTreatWeeks: 12
  },
  RESPIRATORY: {
    siteWeeklyRandMean: 0.42,
    sfrMean: 0.26,
    totalDropMean: 0.15,
    aeShareOfDrop: 0.25,
    medianTreatWeeks: 20
  },
  OTHER: {
    siteWeeklyRandMean: 0.36,
    sfrMean: 0.25,
    totalDropMean: 0.15,
    aeShareOfDrop: 0.24,
    medianTreatWeeks: 16
  }
}

export function loadLicenseLedger(
  ledgerPath = resolve(process.cwd(), 'docs/clinarc/license-ledger.json')
) {
  const raw = readFileSync(ledgerPath, 'utf8')
  const parsed = JSON.parse(raw)
  if (!Array.isArray(parsed.entries)) {
    throw new Error(`Invalid license ledger at ${ledgerPath}`)
  }
  return parsed
}

/**
 * Enforces `docs/clinarc/license-ledger.json` fail-closed for each active input source,
 * and blocks reading from `eval-cache` or benchmark holdout filenames.
 */
export function assertSourceClearedForMode({ sourceKey, filePath, mode, ledger }) {
  if (filePath) {
    const normalizedPath = String(filePath).replace(/\\/g, '/')
    if (/(?:^|\/)eval-cache(?:\/|$)/i.test(normalizedPath)) {
      throw new Error(
        `ERR_EVAL_CACHE_CONTAMINATION: Refusing to extract training priors from eval-cache file "${filePath}"`
      )
    }
    if (
      /(?:^|\/)(?:blind-test|eval-holdout-test|val|test)\.(?:jsonl|csv|txt)$/i.test(normalizedPath)
    ) {
      throw new Error(
        `ERR_HOLDOUT_SPLIT_CONTAMINATION: Refusing to ingest holdout split file "${filePath}"`
      )
    }
  }

  // Prefer a dedicated AACT ledger entry if counsel has registered one; fall back to CT.gov metadata entry
  let entry = null
  if (sourceKey === 'aact') {
    entry =
      ledger.entries.find((e) => /\baact\b/i.test(String(e.source || ''))) ||
      ledger.entries.find((e) =>
        String(e.source || '')
          .toLowerCase()
          .includes(SOURCE_LEDGER_MATCHERS.aact.toLowerCase())
      )
  } else {
    const matcher = SOURCE_LEDGER_MATCHERS[sourceKey]
    if (!matcher) {
      throw new Error(`Unknown prior data source key: ${sourceKey}`)
    }
    entry = ledger.entries.find((e) =>
      String(e.source || '')
        .toLowerCase()
        .includes(matcher.toLowerCase())
    )
  }

  if (!entry) {
    throw new Error(`LICENSE_GATE_MISSING: No license-ledger.json entry found for "${sourceKey}"`)
  }

  if (mode === 'commercial-cleared') {
    if (entry.canTrain !== 'PERMITTED') {
      throw new Error(
        `LICENSE_GATE_BLOCKED: Source "${entry.source}" has canTrain=${entry.canTrain}. ` +
          `Use --mode research-eval for internal non-commercial calibration or clear in license-ledger.json.`
      )
    }
  } else if (mode === 'research-eval') {
    if (entry.canProcess !== 'PERMITTED' || entry.canTrain === 'PROHIBITED') {
      throw new Error(
        `LICENSE_GATE_BLOCKED: Source "${entry.source}" is prohibited even in research-eval mode ` +
          `(canProcess=${entry.canProcess}, canTrain=${entry.canTrain}).`
      )
    }
  } else {
    throw new Error(
      `Invalid governance mode "${mode}". Expected commercial-cleared or research-eval.`
    )
  }

  return entry
}

export function classifyTherapeuticArea(text) {
  const s = String(text || '').toLowerCase()
  if (
    /\b(?:leukemia|lymphoma|myeloma|myelodysplastic|dlbcl|b-cell|t-cell|hematologic malignan)/i.test(
      s
    )
  ) {
    return 'ONCOLOGY_HEME'
  }
  if (
    /\b(?:cancer|carcinoma|neoplasm|tumor|tumour|melanoma|sarcoma|glioblastoma|nsclc|adenocarcinoma|oncology|metastatic)/i.test(
      s
    )
  ) {
    return 'ONCOLOGY_SOLID'
  }
  if (
    /\b(?:psoriasis|rheumatoid|lupus|crohn|colitis|ulcerative|autoimmune|atopic dermatitis|arthritis|multiple sclerosis|uveitis|alopecia)/i.test(
      s
    )
  ) {
    return 'IMMUNOLOGY_AUTOIMMUNE'
  }
  if (
    /\b(?:diabetes|obesity|heart failure|cardiovascular|hypertension|atherosclerosis|hyperlipidemia|lipoprotein|metabolic|nash|mash|ckd|renal)/i.test(
      s
    )
  ) {
    return 'CARDIOMETABOLIC'
  }
  if (
    /\b(?:alzheimer|parkinson|epilepsy|stroke|depression|schizophrenia|anxiety|autism|dementia|traumatic brain|migraine|psychiatric|neurolog)/i.test(
      s
    )
  ) {
    return 'CNS_NEUROLOGY'
  }
  if (
    /\b(?:hiv|tuberculosis|covid|sars-cov|influenza|hepatitis|vaccine|vaccination|bacterial|viral|malaria|infection|infectious)/i.test(
      s
    )
  ) {
    return 'INFECTIOUS_VACCINE'
  }
  if (/\b(?:asthma|copd|pulmonary|cystic fibrosis|bronchitis|respiratory)/i.test(s)) {
    return 'RESPIRATORY'
  }
  return 'OTHER'
}

export function classifyInterventionModality(text) {
  const s = String(text || '').toLowerCase()
  if (
    /\b(?:deruxtecan|vedotin|govitecan|tirumotecan|emtansine|ozogamicin|mafodotin|adc\b|antibody-drug conjugate|bispecific|bi-specific)/i.test(
      s
    )
  ) {
    return 'ADC_BISPECIFIC'
  }
  if (/\b(?:car-t|car t|chimeric antigen|gene therapy|cell therapy|autologous|aav\d*)/i.test(s)) {
    return 'CELL_GENE'
  }
  if (
    /\b(?:biological:|monoclonal|antibody|mab\b|[a-z]{4,}umab\b|[a-z]{4,}zumab\b|[a-z]{4,}ximab\b|immunoglobulin|vaccine|pegylated|interleukin)/i.test(
      s
    )
  ) {
    return 'MAB_BIOLOGIC'
  }
  if (/\b(?:drug:|tablet|capsule|oral|mg\/day|inhibitor|small molecule)/i.test(s)) {
    return 'SMALL_MOLECULE'
  }
  return 'OTHER_INTERVENTION'
}

export function classifyPhaseBucket(rawPhase) {
  const s = String(Array.isArray(rawPhase) ? rawPhase.join('/') : rawPhase || '').toUpperCase()
  if (/PHASE\s*2\s*\/\s*PHASE\s*3|PHASE\s*2\/3|II\/III/.test(s)) return 'PHASE2_3'
  if (/PHASE\s*3|PHASE3|\bIII\b/.test(s)) return 'PHASE3'
  if (/PHASE\s*1\s*\/\s*PHASE\s*2|PHASE\s*1\/2|I\/II/.test(s)) return 'PHASE2'
  if (/PHASE\s*2|PHASE2|\bII\b/.test(s)) return 'PHASE2'
  if (/PHASE\s*1|PHASE1|\bI\b|EARLY_PHASE1/.test(s)) return 'PHASE1'
  if (/PHASE\s*4|PHASE4|\bIV\b/.test(s)) return 'PHASE4'
  return 'PHASE_NA'
}

export function classifyRegionBucket({
  cnSites = 0,
  usSites = 0,
  euSites = 0,
  totalSites = 1
} = {}) {
  const activeRegions = [cnSites > 0, usSites > 0, euSites > 0].filter(Boolean).length
  if (activeRegions >= 2 || totalSites >= 25) return 'GLOBAL_MULTI'
  if (cnSites > 0 && cnSites >= usSites && cnSites >= euSites) return 'CN'
  if (usSites > 0 && usSites >= euSites) return 'US'
  if (euSites > 0) return 'EU'
  return 'OTHER_REGION'
}

export function parseFlexibleDateMs(raw) {
  if (!raw || typeof raw !== 'string') return null
  const clean = raw.trim()
  if (!clean) return null
  // YYYY-MM-DD or YYYY-MM
  const isoMatch = clean.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?/)
  if (isoMatch) {
    const yr = Number.parseInt(isoMatch[1], 10)
    const mo = Number.parseInt(isoMatch[2], 10)
    const dy = isoMatch[3] ? Number.parseInt(isoMatch[3], 10) : 15
    return Date.UTC(yr, Math.max(0, mo - 1), dy)
  }
  const parsed = Date.parse(clean)
  return Number.isFinite(parsed) ? parsed : null
}

export function extractStartYear(rawDate) {
  const ms = parseFlexibleDateMs(rawDate)
  if (ms === null) return null
  return new Date(ms).getUTCFullYear()
}

/**
 * Parses a single delimited line (pipe `|` for AACT `.txt` snapshots or `,` for SQL CSV exports),
 * handling RFC-4180 double-quoted fields and escaped `""`.
 */
export function parseDelimitedLine(line, delimiter = '|') {
  const out = []
  let cur = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          cur += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        cur += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === delimiter) {
      out.push(cur)
      cur = ''
    } else {
      cur += ch
    }
  }
  out.push(cur)
  return out
}

async function streamDelimitedTable(filePath, delimiter, onRow) {
  if (!existsSync(filePath)) return 0
  const rl = createInterface({
    input: createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity
  })
  let headers = null
  let rowCount = 0
  for await (const rawLine of rl) {
    const line = rawLine.replace(/\r$/, '')
    if (!line.trim()) continue
    const cols = parseDelimitedLine(line, delimiter)
    if (!headers) {
      headers = cols.map((h) => h.trim().toLowerCase())
      continue
    }
    const rec = {}
    for (let i = 0; i < headers.length; i += 1) {
      rec[headers[i]] = cols[i] !== undefined ? cols[i].trim() : ''
    }
    onRow(rec)
    rowCount += 1
  }
  return rowCount
}

function classifyCountryCode(countryName) {
  const c = String(countryName || '')
    .trim()
    .toLowerCase()
  if (!c) return 'other'
  if (c === 'china' || c === 'taiwan' || c === 'hong kong') return 'cn'
  if (c === 'united states' || c === 'canada') return 'us'
  if (
    [
      'united kingdom',
      'germany',
      'france',
      'spain',
      'italy',
      'poland',
      'belgium',
      'netherlands',
      'sweden',
      'denmark',
      'switzerland',
      'austria',
      'norway',
      'greece',
      'czechia',
      'czech republic'
    ].includes(c)
  ) {
    return 'eu'
  }
  return 'other'
}

/**
 * Validates anti-leakage eligibility for a normalized trial observation.
 */
export function evaluateObservationEligibility(obs, { cutoffYear = 2024 } = {}) {
  const sp = String(obs.split || '')
    .trim()
    .toLowerCase()
  if (['test', 'val', 'validation', 'blind-test', 'eval-holdout-test'].includes(sp)) {
    return { eligible: false, reason: 'heldout_split' }
  }
  if (obs.studyType && String(obs.studyType).toUpperCase() !== 'INTERVENTIONAL') {
    return { eligible: false, reason: 'non_interventional' }
  }
  if (obs.startYear !== null && obs.startYear > cutoffYear) {
    return { eligible: false, reason: 'temporal_cutoff_future' }
  }
  if (!Number.isFinite(obs.enrollment) || obs.enrollment < 6 || obs.enrollment > 50000) {
    return { eligible: false, reason: 'invalid_enrollment' }
  }
  if (!Number.isFinite(obs.durationWeeks) || obs.durationWeeks < 3 || obs.durationWeeks > 520) {
    return { eligible: false, reason: 'invalid_duration' }
  }
  return { eligible: true, reason: 'ok' }
}

/**
 * 1. Ingests official CTTI AACT pipe-delimited flat-file tables (`studies.txt`, `facilities.txt`,
 *    `browse_conditions.txt` / `conditions.txt`, `interventions.txt`, `milestones.txt`, `drop_withdrawals.txt`).
 */
export async function ingestAactFlatFiles(aactDir, opts = {}) {
  const studiesPath = join(aactDir, 'studies.txt')
  if (!existsSync(studiesPath)) {
    throw new Error(`AACT studies.txt not found in ${aactDir}`)
  }

  const facByNct = new Map()
  await streamDelimitedTable(join(aactDir, 'facilities.txt'), '|', (r) => {
    const id = r.nct_id
    if (!id) return
    const cur = facByNct.get(id) || { total: 0, cn: 0, us: 0, eu: 0 }
    cur.total += 1
    const bucket = classifyCountryCode(r.country)
    if (bucket === 'cn') cur.cn += 1
    else if (bucket === 'us') cur.us += 1
    else if (bucket === 'eu') cur.eu += 1
    facByNct.set(id, cur)
  })

  const condByNct = new Map()
  const condFile = existsSync(join(aactDir, 'browse_conditions.txt'))
    ? join(aactDir, 'browse_conditions.txt')
    : join(aactDir, 'conditions.txt')
  await streamDelimitedTable(condFile, '|', (r) => {
    const id = r.nct_id
    const term = r.downcase_mesh_term || r.mesh_term || r.downcase_name || r.name
    if (!id || !term) return
    const prev = condByNct.get(id)
    condByNct.set(id, prev ? `${prev}; ${term}` : term)
  })

  const intvByNct = new Map()
  await streamDelimitedTable(join(aactDir, 'interventions.txt'), '|', (r) => {
    const id = r.nct_id
    if (!id) return
    const piece = `${r.intervention_type || 'OTHER'}:${r.name || ''}`
    const prev = intvByNct.get(id)
    intvByNct.set(id, prev ? `${prev}; ${piece}` : piece)
  })

  const flowByNct = new Map()
  await streamDelimitedTable(join(aactDir, 'milestones.txt'), '|', (r) => {
    const id = r.nct_id
    if (!id) return
    const period = String(r.period || 'overall').toLowerCase()
    if (!period.includes('overall') && !period.includes('total') && period !== '') return
    const cnt = Number.parseInt(r.count || '0', 10)
    if (!Number.isFinite(cnt) || cnt <= 0) return
    const cur = flowByNct.get(id) || {
      screened: 0,
      started: 0,
      completed: 0,
      dropped: 0,
      aeDropped: 0
    }
    const title = String(r.title || '').toUpperCase()
    if (title === 'SCREENED') cur.screened += cnt
    else if (title === 'STARTED') cur.started += cnt
    else if (title === 'COMPLETED') cur.completed += cnt
    flowByNct.set(id, cur)
  })

  await streamDelimitedTable(join(aactDir, 'drop_withdrawals.txt'), '|', (r) => {
    const id = r.nct_id
    if (!id) return
    const cnt = Number.parseInt(r.count || '0', 10)
    if (!Number.isFinite(cnt) || cnt <= 0) return
    const cur = flowByNct.get(id) || {
      screened: 0,
      started: 0,
      completed: 0,
      dropped: 0,
      aeDropped: 0
    }
    cur.dropped += cnt
    if (/(?:adverse event|toxicity|side effect|intolerance)/i.test(r.reason || '')) {
      cur.aeDropped += cnt
    }
    flowByNct.set(id, cur)
  })

  const accepted = []
  const skippedStats = {}
  await streamDelimitedTable(studiesPath, '|', (r) => {
    const id = r.nct_id
    const startMs = parseFlexibleDateMs(r.start_date)
    const endMs = parseFlexibleDateMs(r.primary_completion_date || r.completion_date)
    const durationWeeks =
      startMs !== null && endMs !== null && endMs > startMs ? (endMs - startMs) / MS_PER_WEEK : NaN
    const fac = facByNct.get(id) || { total: 1, cn: 0, us: 0, eu: 0 }
    const siteCount = Math.max(1, fac.total)
    const flow = flowByNct.get(id)
    const enrollment = Number.parseInt(r.enrollment || '0', 10)
    const isActual = String(r.enrollment_type || '').toUpperCase() === 'ACTUAL'

    const obs = {
      trialId: id,
      source: 'AACT_FLAT_FILES',
      split: 'train',
      studyType: (r.study_type || 'INTERVENTIONAL').toUpperCase(),
      startYear: extractStartYear(r.start_date),
      therapeuticArea: classifyTherapeuticArea(
        `${condByNct.get(id) || ''} ${r.brief_title || ''} ${r.official_title || ''}`
      ),
      phase: classifyPhaseBucket(r.phase),
      modality: classifyInterventionModality(intvByNct.get(id) || ''),
      region: classifyRegionBucket({
        cnSites: fac.cn,
        usSites: fac.us,
        euSites: fac.eu,
        totalSites: siteCount
      }),
      enrollment,
      isActualEnrollment: isActual,
      siteCount,
      durationWeeks,
      screenedCount: flow?.screened || 0,
      startedCount: flow?.started || 0,
      droppedCount: flow?.dropped || 0,
      aeDroppedCount: flow?.aeDropped || 0
    }

    const check = evaluateObservationEligibility(obs, opts)
    if (!check.eligible) {
      skippedStats[check.reason] = (skippedStats[check.reason] || 0) + 1
      return
    }
    accepted.push(obs)
  })

  return { observations: accepted, skippedStats }
}

/**
 * 2. Ingests CSV output produced by `scripts/aact-forecast-priors-query.sql`.
 */
export async function ingestAactSqlCsv(csvPath, opts = {}) {
  const accepted = []
  const skippedStats = {}
  await streamDelimitedTable(csvPath, ',', (r) => {
    const startMs = parseFlexibleDateMs(r.start_date)
    const endMs = parseFlexibleDateMs(r.end_date)
    const durationWeeks =
      startMs !== null && endMs !== null && endMs > startMs ? (endMs - startMs) / MS_PER_WEEK : NaN
    const siteCount = Math.max(1, Number.parseInt(r.site_count || '1', 10) || 1)
    const cnSites = Number.parseInt(r.cn_sites || '0', 10) || 0
    const usSites = Number.parseInt(r.us_sites || '0', 10) || 0
    const euSites = Number.parseInt(r.eu_sites || '0', 10) || 0

    const obs = {
      trialId: r.nct_id,
      source: 'AACT_SQL_CSV',
      split: 'train',
      studyType: (r.study_type || 'INTERVENTIONAL').toUpperCase(),
      startYear: extractStartYear(r.start_date),
      therapeuticArea: classifyTherapeuticArea(r.conditions_text),
      phase: classifyPhaseBucket(r.phase),
      modality: classifyInterventionModality(r.interventions_text),
      region: classifyRegionBucket({ cnSites, usSites, euSites, totalSites: siteCount }),
      enrollment: Number.parseInt(r.enrollment || '0', 10),
      isActualEnrollment: String(r.enrollment_type || '').toUpperCase() === 'ACTUAL',
      siteCount,
      durationWeeks,
      screenedCount: Number.parseInt(r.screened_count || '0', 10) || 0,
      startedCount: Number.parseInt(r.started_count || '0', 10) || 0,
      droppedCount: Number.parseInt(r.total_drop_count || '0', 10) || 0,
      aeDroppedCount: Number.parseInt(r.ae_drop_count || '0', 10) || 0
    }

    const check = evaluateObservationEligibility(obs, opts)
    if (!check.eligible) {
      skippedStats[check.reason] = (skippedStats[check.reason] || 0) + 1
      return
    }
    accepted.push(obs)
  })
  return { observations: accepted, skippedStats }
}

/**
 * 3. Ingests ClinicalTrials.gov API v2 sanitized JSONL (`track-a-ctgov-json/train.jsonl`),
 *    stripping all `documentSection` fields and extracting numeric aggregate counts only.
 */
export async function ingestCtgovV2Jsonl(jsonlPath, opts = {}) {
  const accepted = []
  const skippedStats = {}
  const rl = createInterface({
    input: createReadStream(jsonlPath, { encoding: 'utf8' }),
    crlfDelay: Infinity
  })

  for await (const line of rl) {
    if (!line.trim()) continue
    const wrapper = JSON.parse(line)
    const study = wrapper.study || wrapper
    const proto = study?.protocolSection
    if (!proto) continue

    const nctId = wrapper.nctId || proto.identificationModule?.nctId || 'UNKNOWN'
    const startDate = proto.statusModule?.startDateStruct?.date
    const endDate =
      proto.statusModule?.primaryCompletionDateStruct?.date ||
      proto.statusModule?.completionDateStruct?.date
    const startMs = parseFlexibleDateMs(startDate)
    const endMs = parseFlexibleDateMs(endDate)
    const durationWeeks =
      startMs !== null && endMs !== null && endMs > startMs ? (endMs - startMs) / MS_PER_WEEK : NaN

    const locations = proto.contactsLocationsModule?.locations || []
    let cnSites = 0
    let usSites = 0
    let euSites = 0
    for (const loc of locations) {
      const b = classifyCountryCode(loc?.country)
      if (b === 'cn') cnSites += 1
      else if (b === 'us') usSites += 1
      else if (b === 'eu') euSites += 1
    }
    const siteCount = Math.max(1, locations.length || 1)

    const meshes =
      study?.derivedSection?.conditionBrowseModule?.meshes?.map((m) => m.term).join('; ') || ''
    const conds = (proto.conditionsModule?.conditions || []).join('; ')
    const intvs = (proto.armsInterventionsModule?.interventions || [])
      .map((iv) => `${iv.type || 'OTHER'}:${iv.name || ''}`)
      .join('; ')

    let screenedCount = 0
    let startedCount = 0
    let droppedCount = 0
    let aeDroppedCount = 0
    const periods = study?.resultsSection?.participantFlowModule?.periods || []
    for (const per of periods) {
      if (!/overall|treatment|period 1/i.test(per?.title || 'overall')) continue
      for (const ms of per.milestones || []) {
        const sum = (ms.achievements || []).reduce(
          (acc, a) => acc + (Number.parseInt(a.numSubjects || '0', 10) || 0),
          0
        )
        if (ms.type === 'SCREENED') screenedCount += sum
        else if (ms.type === 'STARTED' && startedCount === 0) startedCount = sum
        else if (ms.type === 'NOT COMPLETED' && droppedCount === 0) droppedCount = sum
      }
      let dwTotal = 0
      let dwAe = 0
      for (const dw of per.dropWithdraws || []) {
        const sum = (dw.reasons || []).reduce(
          (acc, a) => acc + (Number.parseInt(a.numSubjects || '0', 10) || 0),
          0
        )
        dwTotal += sum
        if (/(?:adverse event|toxicity|intolerance)/i.test(dw.type || '')) dwAe += sum
      }
      if (dwTotal > 0) {
        droppedCount = dwTotal
        aeDroppedCount = dwAe
      }
    }

    const obs = {
      trialId: nctId,
      source: 'CTGOV_V2_METADATA',
      split: wrapper.split || 'train',
      studyType: (proto.designModule?.studyType || '').toUpperCase(),
      startYear: extractStartYear(startDate),
      therapeuticArea: classifyTherapeuticArea(
        `${meshes} ${conds} ${proto.identificationModule?.briefTitle || ''}`
      ),
      phase: classifyPhaseBucket(proto.designModule?.phases),
      modality: classifyInterventionModality(intvs),
      region: classifyRegionBucket({ cnSites, usSites, euSites, totalSites: siteCount }),
      enrollment: Number(proto.designModule?.enrollmentInfo?.count || 0),
      isActualEnrollment:
        String(proto.designModule?.enrollmentInfo?.type || '').toUpperCase() === 'ACTUAL',
      siteCount,
      durationWeeks,
      screenedCount,
      startedCount,
      droppedCount,
      aeDroppedCount
    }

    const check = evaluateObservationEligibility(obs, opts)
    if (!check.eligible) {
      skippedStats[check.reason] = (skippedStats[check.reason] || 0) + 1
      continue
    }
    accepted.push(obs)
  }

  return { observations: accepted, skippedStats }
}

function parseIsrctnSampleSize(rec) {
  const direct = Number.parseInt(String(rec.targetNumberOfParticipants || ''), 10)
  if (Number.isFinite(direct) && direct >= 6) return direct
  const text = `${rec.intervention || ''} ${rec.plainEnglishSummary || ''}`
  const m =
    text.match(
      /\b(?:recruit|enrol|enroll|total of|involving approximately)\s+(\d{2,5})\s+(?:participants|patients|people|adults|children|women|men|subjects)\b/i
    ) || text.match(/\(n\s*=\s*(\d{2,5})\)/i)
  if (!m) return NaN
  const val = Number.parseInt(m[1], 10)
  return Number.isFinite(val) ? val : NaN
}

function parseIsrctnDatesAndSites(rec) {
  const summary = String(rec.plainEnglishSummary || '')
  let startMs = parseFlexibleDateMs(rec.dateAssigned)
  let endMs = null

  const runMatch = summary.match(
    /When is the study starting and how long is it expected to run for\?\s*([A-Za-z]+\s+\d{4}|\d{4}-\d{2}-\d{2})\s+(?:to|until|–|-)\s+([A-Za-z]+\s+\d{4}|\d{4}-\d{2}-\d{2})/i
  )
  if (runMatch) {
    const sParsed = parseFlexibleDateMs(runMatch[1])
    const eParsed = parseFlexibleDateMs(runMatch[2])
    if (sParsed !== null) startMs = sParsed
    if (eParsed !== null) endMs = eParsed
  }

  const isMultiCenter = /\b(?:multicentre|multicenter|multi-centre|multi-center)\b/i.test(
    `${rec.scientificTitle || ''} ${rec.intervention || ''} ${summary}`
  )
  const explicitSites = summary.match(
    /\bacross\s+(\d{1,3})\s+(?:hospitals|sites|centres|centers|clinics)\b/i
  )
  const siteCount = explicitSites
    ? Math.max(1, Number.parseInt(explicitSites[1], 10))
    : isMultiCenter
      ? 6
      : 1

  const whereText = `${rec.title || ''} ${summary}`
  const cnSites = /\b(?:China|Beijing|Shanghai|Taiwan)\b/i.test(whereText) ? siteCount : 0
  const usSites = /\b(?:USA|United States|Canada)\b/i.test(whereText) ? siteCount : 0
  const euSites =
    cnSites === 0 &&
    usSites === 0 &&
    /\b(?:UK|United Kingdom|England|Italy|Germany|France|Spain|Greece|Netherlands)\b/i.test(
      whereText
    )
      ? siteCount
      : 0

  return { startMs, endMs, siteCount, cnSites, usSites, euSites }
}

/**
 * 4. Ingests UK ISRCTN cleared JSONL (`track-d-isrctn-cleared/train.jsonl`, CC0 / CC BY 4.0).
 */
export async function ingestIsrctnJsonl(jsonlPath, opts = {}) {
  const accepted = []
  const skippedStats = {}
  const rl = createInterface({
    input: createReadStream(jsonlPath, { encoding: 'utf8' }),
    crlfDelay: Infinity
  })

  for await (const line of rl) {
    if (!line.trim()) continue
    const rec = JSON.parse(line)
    const enrollment = parseIsrctnSampleSize(rec)
    const { startMs, endMs, siteCount, cnSites, usSites, euSites } = parseIsrctnDatesAndSites(rec)
    const durationWeeks =
      startMs !== null && endMs !== null && endMs > startMs ? (endMs - startMs) / MS_PER_WEEK : NaN
    const startYear = startMs !== null ? new Date(startMs).getUTCFullYear() : null

    const obs = {
      trialId: rec.isrctnId || 'ISRCTN_UNKNOWN',
      source: 'ISRCTN_CLEARED',
      split: rec.split || 'train',
      studyType: String(rec.primaryStudyDesign || '').toUpperCase(),
      startYear,
      therapeuticArea: classifyTherapeuticArea(
        `${rec.condition || ''} ${rec.scientificTitle || ''}`
      ),
      phase: classifyPhaseBucket(`${rec.scientificTitle || ''} ${rec.intervention || ''}`),
      modality: classifyInterventionModality(rec.intervention || ''),
      region: classifyRegionBucket({ cnSites, usSites, euSites, totalSites: siteCount }),
      enrollment,
      isActualEnrollment: false,
      siteCount,
      durationWeeks,
      screenedCount: 0,
      startedCount: 0,
      droppedCount: 0,
      aeDroppedCount: 0
    }

    const check = evaluateObservationEligibility(obs, opts)
    if (!check.eligible) {
      skippedStats[check.reason] = (skippedStats[check.reason] || 0) + 1
      continue
    }
    accepted.push(obs)
  }

  return { observations: accepted, skippedStats }
}

/**
 * 5. Ingests TrialPanorama JSONL records (Apache-2.0, `track-m2-trialpanorama/train.jsonl`
 *    or structured `TrialPanorama-database` study objects). Strictly rejects `test` / `val` rows.
 */
export async function ingestTrialPanoramaJsonl(jsonlPath, opts = {}) {
  const accepted = []
  const skippedStats = {}
  const seenTrialIds = new Set()
  const rl = createInterface({
    input: createReadStream(jsonlPath, { encoding: 'utf8' }),
    crlfDelay: Infinity
  })

  for await (const line of rl) {
    if (!line.trim()) continue
    const raw = JSON.parse(line)
    const row = raw.row ?? raw
    const split = raw.targetSplit || raw.officialSplit || row.split || 'train'

    if (
      ['test', 'val', 'validation', 'blind-test', 'eval-holdout-test'].includes(
        String(split).toLowerCase()
      )
    ) {
      skippedStats.heldout_split = (skippedStats.heldout_split || 0) + 1
      continue
    }

    const trialId = row.trial_id || row.nct_id || row.nctId
    if (trialId && seenTrialIds.has(trialId)) continue

    // Case A: Structured TrialPanorama-database record with explicit enrollment & dates
    if (row.enrollment !== undefined || row.sample_size !== undefined) {
      const enrollment = Number(row.enrollment ?? row.sample_size ?? 0)
      const startMs = parseFlexibleDateMs(row.start_date || row.startDate)
      const endMs = parseFlexibleDateMs(
        row.primary_completion_date || row.completion_date || row.endDate
      )
      const durationWeeks =
        Number(row.duration_weeks) ||
        (startMs !== null && endMs !== null && endMs > startMs
          ? (endMs - startMs) / MS_PER_WEEK
          : NaN)
      const siteCount = Math.max(1, Number(row.site_count ?? row.number_of_facilities ?? 1) || 1)
      const obs = {
        trialId: trialId || `TP_${accepted.length + 1}`,
        source: 'TRIAL_PANORAMA',
        split: String(split),
        studyType: String(row.study_type || 'INTERVENTIONAL').toUpperCase(),
        startYear: Number(row.year) || extractStartYear(row.start_date) || null,
        therapeuticArea: classifyTherapeuticArea(
          `${row.conditions || row.condition || ''} ${row.title || row.brief_title || ''}`
        ),
        phase: classifyPhaseBucket(row.phase),
        modality: classifyInterventionModality(row.interventions || row.intervention || ''),
        region: row.region || (siteCount >= 20 ? 'GLOBAL_MULTI' : 'US'),
        enrollment,
        isActualEnrollment: String(row.enrollment_type || 'ACTUAL').toUpperCase() === 'ACTUAL',
        siteCount,
        durationWeeks,
        screenedCount: Number(row.screened_count || 0),
        startedCount: Number(row.started_count || 0),
        droppedCount: Number(row.dropped_count || 0),
        aeDroppedCount: Number(row.ae_dropped_count || 0)
      }
      const check = evaluateObservationEligibility(obs, opts)
      if (!check.eligible) {
        skippedStats[check.reason] = (skippedStats[check.reason] || 0) + 1
        continue
      }
      if (trialId) seenTrialIds.add(trialId)
      accepted.push(obs)
      continue
    }

    // Case B: Instruction/QA TrialPanorama row (`question` + `options` + `answer`)
    const text = `${row.question || ''} ${row.options?.[row.answer] || ''}`
    const nMatch = text.match(
      /\b(?:enroll|recruit|total of|include|sample size of)\s+(\d{2,5})\s+(?:participants|patients|subjects|women|men|adults|children)\b/i
    )
    const durMatch = text.match(/\bover\s+(\d{1,3})\s+(months|weeks)\b/i)
    if (!nMatch || !durMatch) {
      skippedStats.unstructured_no_duration = (skippedStats.unstructured_no_duration || 0) + 1
      continue
    }
    const enrollment = Number.parseInt(nMatch[1], 10)
    const rawDur = Number.parseInt(durMatch[1], 10)
    const durationWeeks = /month/i.test(durMatch[2]) ? rawDur * 4.345 : rawDur
    const siteMatch = text.match(
      /\b(?:across|in)\s+(\d{1,3})\s+(?:hospitals|centers|centres|sites|clinics)\b/i
    )
    const isMulti = /\b(?:multicenter|multicentre|multi-site|multi-center)\b/i.test(text)
    const siteCount = siteMatch ? Math.max(1, Number.parseInt(siteMatch[1], 10)) : isMulti ? 8 : 1

    const obs = {
      trialId: trialId || `TP_QA_${accepted.length + 1}`,
      source: 'TRIAL_PANORAMA',
      split: String(split),
      studyType: /\bobservational\b/i.test(text) ? 'OBSERVATIONAL' : 'INTERVENTIONAL',
      startYear: null,
      therapeuticArea: classifyTherapeuticArea(text),
      phase: classifyPhaseBucket(text),
      modality: classifyInterventionModality(text),
      region: siteCount >= 15 ? 'GLOBAL_MULTI' : 'US',
      enrollment,
      isActualEnrollment: false,
      siteCount,
      durationWeeks,
      screenedCount: 0,
      startedCount: 0,
      droppedCount: 0,
      aeDroppedCount: 0
    }
    const check = evaluateObservationEligibility(obs, opts)
    if (!check.eligible) {
      skippedStats[check.reason] = (skippedStats[check.reason] || 0) + 1
      continue
    }
    if (trialId) seenTrialIds.add(trialId)
    accepted.push(obs)
  }

  return { observations: accepted, skippedStats }
}

/**
 * Optional network pull from Hugging Face Datasets Server (`TrialPanorama/Dataset`, `train` split).
 */
export async function fetchTrialPanoramaTrainToTempJsonl(targetJsonlPath, maxRows = 300) {
  mkdirSync(dirname(targetJsonlPath), { recursive: true })
  let offset = 0
  let written = 0
  const lines = []
  while (written < maxRows) {
    const length = Math.min(100, maxRows - written)
    const url = `${HF_ROWS_API}?dataset=${encodeURIComponent('TrialPanorama/Dataset')}&config=default&split=train&offset=${offset}&length=${length}`
    const resp = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'ClinArc-Prior-Builder/1.0' }
    })
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} fetching TrialPanorama train rows`)
    }
    const data = await resp.json()
    const rows = Array.isArray(data.rows) ? data.rows : []
    if (rows.length === 0) break
    for (const item of rows) {
      lines.push(JSON.stringify({ officialSplit: 'train', row: item.row ?? item }))
      written += 1
    }
    offset += rows.length
    if (rows.length < length) break
  }
  writeFileSync(targetJsonlPath, lines.join('\n') + (lines.length ? '\n' : ''), 'utf8')
  return written
}

/* ============================================================================
 * Empirical Bayes Moment-Matching & Conjugate Shrinkage Mathematics
 * ============================================================================ */

function quantileSorted(sortedArr, q) {
  if (sortedArr.length === 0) return 0
  const pos = (sortedArr.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  if (lo === hi) return sortedArr[lo]
  return sortedArr[lo] * (hi - pos) + sortedArr[hi] * (pos - lo)
}

/**
 * Wilson-Hilferty approximation for Gamma(alpha, beta) quantiles (rate parameterization: mean = alpha / beta).
 */
export function gammaQuantile(alpha, beta, p) {
  if (alpha <= 0 || beta <= 0) return 0
  // Standard normal z for common percentiles
  const zMap = {
    0.1: -1.2815515655446004,
    0.25: -0.6744897501960817,
    0.5: 0,
    0.75: 0.6744897501960817,
    0.9: 1.2815515655446004,
    0.95: 1.6448536269514722
  }
  const z = zMap[p] ?? 0
  const k = Math.max(0.15, alpha)
  const term = 1 - 1 / (9 * k) + z / (3 * Math.sqrt(k))
  const scaledChi = k * Math.pow(Math.max(0.05, term), 3)
  return Number((scaledChi / beta).toFixed(4))
}

/**
 * Fits a site-level Empirical Bayes Gamma(alpha0, beta0) prior from study-level per-site weekly
 * enrollment observations r_i = N_i / (S_i * T_i) with exposure e_i = S_i * T_i (site-weeks).
 *
 * Statistical decomposition:
 *   1. Subtracts within-trial Poisson sampling noise from study-level variance to isolate
 *      between-study structural variance.
 *   2. Reconstructs single-site dispersion by adding within-study multi-center heterogeneity
 *      (CV = siteHeterogeneityCv, averaged out by 1/S_i in registry study totals) and bounds
 *      effective prior pseudo-exposure beta0 within [minPseudoSiteWeeks, maxPseudoSiteWeeks].
 */
export function fitGammaPriorMethodOfMoments(
  rateSamples,
  {
    parentMean = 0.28,
    parentVar = 0.025,
    pseudoParentCount = 6,
    siteHeterogeneityCv = 0.72,
    minPseudoSiteWeeks = 3.0,
    maxPseudoSiteWeeks = 14.0
  } = {}
) {
  const n = rateSamples.length
  if (n === 0) {
    const betweenStudyVar = Math.max(1e-5, parentVar)
    const singleSiteVar = betweenStudyVar + Math.pow(siteHeterogeneityCv * parentMean, 2)
    const beta0 = Math.min(
      maxPseudoSiteWeeks,
      Math.max(minPseudoSiteWeeks, parentMean / Math.max(1e-6, singleSiteVar))
    )
    const alpha0 = parentMean * beta0
    const effectiveSiteStd = parentMean / Math.sqrt(Math.max(1e-6, alpha0))
    return {
      studyCount: 0,
      shrinkageToParentWeight: 1,
      meanRate: Number(parentMean.toFixed(4)),
      betweenStudyStd: Number(Math.sqrt(betweenStudyVar).toFixed(4)),
      structuralStd: Number(effectiveSiteStd.toFixed(4)),
      alpha0: Number(alpha0.toFixed(4)),
      beta0PseudoSiteWeeks: Number(beta0.toFixed(4)),
      p10: gammaQuantile(alpha0, beta0, 0.1),
      p50: gammaQuantile(alpha0, beta0, 0.5),
      p90: gammaQuantile(alpha0, beta0, 0.9)
    }
  }

  const rawRates = rateSamples.map((x) => x.rate).sort((a, b) => a - b)
  const loClip = n >= 12 ? quantileSorted(rawRates, 0.025) : rawRates[0]
  const hiClip = n >= 12 ? quantileSorted(rawRates, 0.975) : rawRates[rawRates.length - 1]

  let sumW = 0
  let sumWR = 0
  let sumInvExposure = 0
  const clipped = rateSamples.map((s) => {
    const r = Math.min(hiClip, Math.max(loClip, s.rate))
    const w = Math.max(0.2, s.qualityWeight * Math.sqrt(Math.max(1, s.siteWeeks)))
    sumW += w
    sumWR += w * r
    sumInvExposure += w / Math.max(1, s.siteWeeks)
    return { r, w }
  })

  const empMean = sumWR / Math.max(1e-9, sumW)
  let sumWVar = 0
  for (const c of clipped) {
    sumWVar += c.w * (c.r - empMean) * (c.r - empMean)
  }
  const totalVar = n > 1 ? sumWVar / Math.max(1e-9, sumW) : Math.pow(0.45 * empMean, 2)
  const poissonNoiseVar = empMean * (sumInvExposure / Math.max(1e-9, sumW))
  const minFloorVar = Math.pow(0.25 * empMean, 2)
  const empBetweenStudyVar = Math.max(minFloorVar, totalVar - poissonNoiseVar)

  // Hierarchical shrinkage toward parent stratum when n is small
  const parentWeight = pseudoParentCount / (n + pseudoParentCount)
  const shrunkMean = (1 - parentWeight) * empMean + parentWeight * parentMean
  const shrunkBetweenStudyVar = Math.max(
    Math.pow(0.22 * shrunkMean, 2),
    (1 - parentWeight) * empBetweenStudyVar + parentWeight * parentVar
  )

  // Inflate study-average variance to single-site variance and bound prior pseudo-exposure
  const singleSiteVar = shrunkBetweenStudyVar + Math.pow(siteHeterogeneityCv * shrunkMean, 2)
  const beta0 = Math.min(
    maxPseudoSiteWeeks,
    Math.max(minPseudoSiteWeeks, shrunkMean / Math.max(1e-6, singleSiteVar))
  )
  const alpha0 = shrunkMean * beta0
  const effectiveSiteStd = shrunkMean / Math.sqrt(Math.max(1e-6, alpha0))

  return {
    studyCount: n,
    shrinkageToParentWeight: Number(parentWeight.toFixed(4)),
    meanRate: Number(shrunkMean.toFixed(4)),
    betweenStudyStd: Number(Math.sqrt(shrunkBetweenStudyVar).toFixed(4)),
    structuralStd: Number(effectiveSiteStd.toFixed(4)),
    alpha0: Number(alpha0.toFixed(4)),
    beta0PseudoSiteWeeks: Number(beta0.toFixed(4)),
    p10: gammaQuantile(alpha0, beta0, 0.1),
    p50: gammaQuantile(alpha0, beta0, 0.5),
    p90: gammaQuantile(alpha0, beta0, 0.9)
  }
}

/**
 * Fits an Empirical Bayes Beta(a0, b0) prior from binomial count pairs (k_i, n_i),
 * shrinking toward `(parentMean, parentConcentration)` when observations are sparse.
 */
export function fitBetaPriorMethodOfMoments(
  binomialSamples,
  { parentMean = 0.2, parentConcentration = 14, pseudoParentStudies = 5 } = {}
) {
  const valid = binomialSamples.filter((s) => s.n >= 5 && s.k >= 0 && s.k <= s.n)
  const m = valid.length
  const clampedParentMean = Math.min(0.92, Math.max(0.02, parentMean))

  if (m === 0) {
    const a0 = clampedParentMean * parentConcentration
    const b0 = (1 - clampedParentMean) * parentConcentration
    return {
      studyCount: 0,
      mean: Number(clampedParentMean.toFixed(4)),
      a0: Number(a0.toFixed(4)),
      b0: Number(b0.toFixed(4)),
      concentration: Number(parentConcentration.toFixed(4))
    }
  }

  let sumK = 0
  let sumN = 0
  for (const s of valid) {
    sumK += s.k
    sumN += s.n
  }
  const empMean = Math.min(0.92, Math.max(0.015, sumK / Math.max(1, sumN)))

  let sumSq = 0
  let sumInvN = 0
  for (const s of valid) {
    const p = s.k / s.n
    sumSq += (p - empMean) * (p - empMean)
    sumInvN += 1 / s.n
  }
  const totalVar = m > 1 ? sumSq / (m - 1) : empMean * (1 - empMean) * 0.08
  const binomNoise = empMean * (1 - empMean) * (sumInvN / m)
  const structuralVar = Math.max(empMean * (1 - empMean) * 0.015, totalVar - binomNoise)
  const empConc = Math.min(
    160,
    Math.max(4, (empMean * (1 - empMean)) / Math.max(1e-6, structuralVar) - 1)
  )

  const wParent = pseudoParentStudies / (m + pseudoParentStudies)
  const shrunkMean = (1 - wParent) * empMean + wParent * clampedParentMean
  const shrunkConc = (1 - wParent) * empConc + wParent * parentConcentration

  const a0 = shrunkMean * shrunkConc
  const b0 = (1 - shrunkMean) * shrunkConc

  return {
    studyCount: m,
    mean: Number(shrunkMean.toFixed(4)),
    a0: Number(a0.toFixed(4)),
    b0: Number(b0.toFixed(4)),
    concentration: Number(shrunkConc.toFixed(4))
  }
}

function buildStratumSummary(observations, parentCell, anchor) {
  const rateSamples = observations.map((o) => {
    const siteWeeks = Math.max(1, o.siteCount * o.durationWeeks)
    return {
      rate: o.enrollment / siteWeeks,
      siteWeeks,
      qualityWeight: o.isActualEnrollment ? 1.0 : 0.45
    }
  })

  const parentMean = parentCell
    ? parentCell.siteWeeklyRandomizationGamma.meanRate
    : anchor.siteWeeklyRandMean
  const parentVar = parentCell
    ? Math.pow(
        parentCell.siteWeeklyRandomizationGamma.betweenStudyStd ??
          0.35 * parentCell.siteWeeklyRandomizationGamma.meanRate,
        2
      )
    : Math.pow(0.38 * anchor.siteWeeklyRandMean, 2)

  const randGamma = fitGammaPriorMethodOfMoments(rateSamples, {
    parentMean,
    parentVar,
    pseudoParentCount: 6
  })

  const sfrPairs = observations
    .filter((o) => o.screenedCount > 0 && o.startedCount > 0 && o.screenedCount >= o.startedCount)
    .map((o) => ({
      k: o.screenedCount - o.startedCount,
      n: o.screenedCount
    }))
  const sfrBeta = fitBetaPriorMethodOfMoments(sfrPairs, {
    parentMean: parentCell ? parentCell.screenFailureBeta.mean : anchor.sfrMean,
    parentConcentration: 18,
    pseudoParentStudies: 5
  })

  const dropPairs = observations
    .filter((o) => o.startedCount >= 10 && o.droppedCount >= 0 && o.droppedCount <= o.startedCount)
    .map((o) => ({
      k: o.droppedCount,
      n: o.startedCount
    }))
  const totalDropBeta = fitBetaPriorMethodOfMoments(dropPairs, {
    parentMean: parentCell ? parentCell.studyDropoutBeta.mean : anchor.totalDropMean,
    parentConcentration: 16,
    pseudoParentStudies: 5
  })

  const aePairs = observations
    .filter(
      (o) => o.droppedCount >= 5 && o.aeDroppedCount >= 0 && o.aeDroppedCount <= o.droppedCount
    )
    .map((o) => ({
      k: o.aeDroppedCount,
      n: o.droppedCount
    }))
  const aeShareBeta = fitBetaPriorMethodOfMoments(aePairs, {
    parentMean: parentCell ? parentCell.aeShareOfDropoutBeta.mean : anchor.aeShareOfDrop,
    parentConcentration: 12,
    pseudoParentStudies: 5
  })

  // Convert study-level dropout proportion into per-3w and per-4w cycle hazards
  const treatWeeks = anchor.medianTreatWeeks || 24
  const survProb = Math.max(0.15, 1 - totalDropBeta.mean)
  const perCycle3wDropMean = Number((1 - Math.pow(survProb, 3 / treatWeeks)).toFixed(4))
  const perCycle4wDropMean = Number((1 - Math.pow(survProb, 4 / treatWeeks)).toFixed(4))

  // Implied screening arrival Gamma prior: mu_screen = mu_rand / (1 - sfr)
  const oneMinusSfr = Math.max(0.15, 1 - sfrBeta.mean)
  const screenArrivalMean = Number((randGamma.meanRate / oneMinusSfr).toFixed(4))
  const screenArrivalBeta0 = Number((randGamma.beta0PseudoSiteWeeks * oneMinusSfr).toFixed(4))

  const durations = observations.map((o) => o.durationWeeks).sort((a, b) => a - b)
  const sites = observations.map((o) => o.siteCount).sort((a, b) => a - b)

  return {
    studyCount: observations.length,
    medianDurationWeeks:
      durations.length > 0 ? Number(quantileSorted(durations, 0.5).toFixed(1)) : treatWeeks * 2,
    medianSiteCount: sites.length > 0 ? Math.round(quantileSorted(sites, 0.5)) : 12,
    siteWeeklyRandomizationGamma: randGamma,
    siteWeeklyScreeningGamma: {
      meanRate: screenArrivalMean,
      alpha0: randGamma.alpha0,
      beta0PseudoSiteWeeks: screenArrivalBeta0
    },
    screenFailureBeta: sfrBeta,
    studyDropoutBeta: totalDropBeta,
    perCycleDropoutHazard: {
      q3wMean: perCycle3wDropMean,
      q4wMean: perCycle4wDropMean
    },
    aeShareOfDropoutBeta: aeShareBeta
  }
}

/**
 * Fits a 4-level Hierarchical Empirical Bayes Prior Table:
 *   Level 0: GLOBAL
 *   Level 1: TherapeuticArea
 *   Level 2: TherapeuticArea|Phase
 *   Level 3: TherapeuticArea|Phase|Modality|Region
 */
export function fitHierarchicalEmpiricalBayesPriors(observations, { minFineCellCount = 3 } = {}) {
  const globalCell = buildStratumSummary(observations, null, LITERATURE_BASELINE_ANCHORS.OTHER)

  const byTa = new Map()
  const byTaPhase = new Map()
  const byFine = new Map()

  for (const o of observations) {
    const k1 = o.therapeuticArea
    const k2 = `${o.therapeuticArea}|${o.phase}`
    const k3 = `${o.therapeuticArea}|${o.phase}|${o.modality}|${o.region}`

    if (!byTa.has(k1)) byTa.set(k1, [])
    byTa.get(k1).push(o)

    if (!byTaPhase.has(k2)) byTaPhase.set(k2, [])
    byTaPhase.get(k2).push(o)

    if (!byFine.has(k3)) byFine.set(k3, [])
    byFine.get(k3).push(o)
  }

  const level1Ta = {}
  for (const ta of Object.keys(LITERATURE_BASELINE_ANCHORS)) {
    const anchor = LITERATURE_BASELINE_ANCHORS[ta]
    const list = byTa.get(ta) || []
    level1Ta[ta] = buildStratumSummary(list, null, anchor)
  }

  const level2TaPhase = {}
  for (const [k2, list] of [...byTaPhase.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const [ta] = k2.split('|')
    const anchor = LITERATURE_BASELINE_ANCHORS[ta] || LITERATURE_BASELINE_ANCHORS.OTHER
    level2TaPhase[k2] = buildStratumSummary(list, level1Ta[ta], anchor)
  }

  // Always seed canonical Phase 2 & Phase 3 entries for major therapeutic areas even when local slice is small
  for (const ta of [
    'ONCOLOGY_SOLID',
    'ONCOLOGY_HEME',
    'IMMUNOLOGY_AUTOIMMUNE',
    'CARDIOMETABOLIC'
  ]) {
    for (const ph of ['PHASE2', 'PHASE3']) {
      const k2 = `${ta}|${ph}`
      if (!level2TaPhase[k2]) {
        level2TaPhase[k2] = buildStratumSummary([], level1Ta[ta], LITERATURE_BASELINE_ANCHORS[ta])
      }
    }
  }

  const level3Fine = {}
  for (const [k3, list] of [...byFine.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (list.length < minFineCellCount) continue
    const [ta, ph] = k3.split('|')
    const parent = level2TaPhase[`${ta}|${ph}`] || level1Ta[ta] || globalCell
    const anchor = LITERATURE_BASELINE_ANCHORS[ta] || LITERATURE_BASELINE_ANCHORS.OTHER
    level3Fine[k3] = buildStratumSummary(list, parent, anchor)
  }

  return {
    global: globalCell,
    byTherapeuticArea: level1Ta,
    byTherapeuticAreaAndPhase: level2TaPhase,
    byFineStratum: level3Fine
  }
}

/**
 * Resolves the most specific Empirical Bayes prior stratum with automatic hierarchical backoff.
 */
export function lookupEmpiricalBayesPrior(
  priorTable,
  {
    therapeuticArea = 'OTHER',
    phase = 'PHASE3',
    modality = 'OTHER_INTERVENTION',
    region = 'GLOBAL_MULTI'
  } = {}
) {
  const k3 = `${therapeuticArea}|${phase}|${modality}|${region}`
  if (priorTable.byFineStratum?.[k3]) {
    return { matchedLevel: 'L3_FINE_STRATUM', matchedKey: k3, cell: priorTable.byFineStratum[k3] }
  }
  const k2 = `${therapeuticArea}|${phase}`
  if (priorTable.byTherapeuticAreaAndPhase?.[k2]) {
    return {
      matchedLevel: 'L2_TA_PHASE',
      matchedKey: k2,
      cell: priorTable.byTherapeuticAreaAndPhase[k2]
    }
  }
  if (priorTable.byTherapeuticArea?.[therapeuticArea]) {
    return {
      matchedLevel: 'L1_TA',
      matchedKey: therapeuticArea,
      cell: priorTable.byTherapeuticArea[therapeuticArea]
    }
  }
  return { matchedLevel: 'L0_GLOBAL', matchedKey: 'GLOBAL', cell: priorTable.global }
}

/**
 * Conjugate Empirical Bayes site-level posterior updater for live RTSM/IRT telemetry:
 *   - Randomization rate: Gamma(alpha0 + y_rand, beta0 + weeksOpen)
 *   - Screen failure rate: Beta(a_sfr + n_fail, b_sfr + y_rand)
 *   - Per-cycle dropout: Beta(a_cyc + d_obs, b_cyc + (cycleExposures - d_obs))
 */
export function computeSiteEmpiricalBayesPosterior(
  priorCell,
  {
    weeksOpen = 0,
    observedRandomized = 0,
    observedScreened = 0,
    cycleExposures = 0,
    observedDropouts = 0
  } = {}
) {
  const g = priorCell.siteWeeklyRandomizationGamma
  const t = Math.max(0, weeksOpen)
  const y = Math.max(0, observedRandomized)

  const alphaPost = g.alpha0 + y
  const betaPost = g.beta0PseudoSiteWeeks + t
  const priorShrinkageWeight = g.beta0PseudoSiteWeeks / Math.max(1e-9, betaPost)
  const posteriorRandMean = alphaPost / Math.max(1e-9, betaPost)

  const sfr = priorCell.screenFailureBeta
  const screenFails = Math.max(0, observedScreened - y)
  const sfrAPost = sfr.a0 + (observedScreened >= y ? screenFails : 0)
  const sfrBPost = sfr.b0 + (observedScreened >= y ? y : 0)
  const posteriorSfrMean = sfrAPost / Math.max(1e-9, sfrAPost + sfrBPost)

  const cycPriorMean = priorCell.perCycleDropoutHazard?.q3wMean || 0.035
  const cycConc = 20
  const cycA0 = cycPriorMean * cycConc
  const cycB0 = (1 - cycPriorMean) * cycConc
  const dObs = Math.max(0, observedDropouts)
  const cExp = Math.max(dObs, cycleExposures)
  const cycAPost = cycA0 + dObs
  const cycBPost = cycB0 + (cExp - dObs)

  return {
    priorShrinkageWeight: Number(priorShrinkageWeight.toFixed(4)),
    posteriorSiteWeeklyRandMean: Number(posteriorRandMean.toFixed(4)),
    posteriorSiteWeeklyRandP10: gammaQuantile(alphaPost, betaPost, 0.1),
    posteriorSiteWeeklyRandP50: gammaQuantile(alphaPost, betaPost, 0.5),
    posteriorSiteWeeklyRandP90: gammaQuantile(alphaPost, betaPost, 0.9),
    posteriorSiteWeeklyScreenMean: Number(
      (posteriorRandMean / Math.max(0.1, 1 - posteriorSfrMean)).toFixed(4)
    ),
    posteriorScreenFailureMean: Number(posteriorSfrMean.toFixed(4)),
    posteriorPerCycleDropoutMean: Number((cycAPost / (cycAPost + cycBPost)).toFixed(4)),
    gammaPosterior: {
      alpha: Number(alphaPost.toFixed(4)),
      beta: Number(betaPost.toFixed(4))
    }
  }
}

export function formatPriorTableAsTsv(hierarchy) {
  const header = [
    'level',
    'stratum_key',
    'study_count',
    'rand_rate_mean_per_site_wk',
    'rand_alpha0',
    'rand_beta0_pseudo_site_wks',
    'rand_p10',
    'rand_p50',
    'rand_p90',
    'screen_arrival_mean_per_site_wk',
    'sfr_mean',
    'study_dropout_mean',
    'cycle_q3w_drop_hazard',
    'ae_share_of_dropout'
  ].join('\t')

  const lines = [header]
  const pushRow = (lvl, key, c) => {
    lines.push(
      [
        lvl,
        key,
        c.studyCount,
        c.siteWeeklyRandomizationGamma.meanRate,
        c.siteWeeklyRandomizationGamma.alpha0,
        c.siteWeeklyRandomizationGamma.beta0PseudoSiteWeeks,
        c.siteWeeklyRandomizationGamma.p10,
        c.siteWeeklyRandomizationGamma.p50,
        c.siteWeeklyRandomizationGamma.p90,
        c.siteWeeklyScreeningGamma.meanRate,
        c.screenFailureBeta.mean,
        c.studyDropoutBeta.mean,
        c.perCycleDropoutHazard.q3wMean,
        c.aeShareOfDropoutBeta.mean
      ].join('\t')
    )
  }

  pushRow('L0', 'GLOBAL', hierarchy.global)
  for (const [k, c] of Object.entries(hierarchy.byTherapeuticArea)) pushRow('L1', k, c)
  for (const [k, c] of Object.entries(hierarchy.byTherapeuticAreaAndPhase)) pushRow('L2', k, c)
  for (const [k, c] of Object.entries(hierarchy.byFineStratum)) pushRow('L3', k, c)
  return lines.join('\n') + '\n'
}

export function parseCliArgs(argv) {
  const defaultIsrctn = resolve(
    process.cwd(),
    'data/clinarc-corpus/track-d-isrctn-cleared/train.jsonl'
  )
  const defaultTp = resolve(process.cwd(), 'data/clinarc-corpus/track-m2-trialpanorama/train.jsonl')

  const opts = {
    mode: 'commercial-cleared', // commercial-cleared | research-eval
    ledgerPath: resolve(process.cwd(), 'docs/clinarc/license-ledger.json'),
    aactDir: null,
    aactCsv: null,
    ctgovJsonl: null,
    isrctnJsonl: existsSync(defaultIsrctn) ? defaultIsrctn : null,
    trialPanoramaJsonl: existsSync(defaultTp) ? defaultTp : null,
    fetchHfTrialPanorama: false,
    maxHfRows: 300,
    cutoffYear: 2024,
    minFineCellCount: 3,
    outPath: null,
    outTsvPath: null,
    help: false
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = argv[i + 1]
    switch (arg) {
      case '--mode':
        opts.mode = next
        i += 1
        break
      case '--ledger':
        opts.ledgerPath = resolve(next)
        i += 1
        break
      case '--aact-dir':
        opts.aactDir = resolve(next)
        i += 1
        break
      case '--aact-csv':
        opts.aactCsv = resolve(next)
        i += 1
        break
      case '--ctgov-jsonl':
        opts.ctgovJsonl = resolve(next)
        i += 1
        break
      case '--isrctn-jsonl':
        opts.isrctnJsonl = next === 'none' ? null : resolve(next)
        i += 1
        break
      case '--trialpanorama-jsonl':
        opts.trialPanoramaJsonl = next === 'none' ? null : resolve(next)
        i += 1
        break
      case '--fetch-hf-trialpanorama':
        opts.fetchHfTrialPanorama = true
        break
      case '--max-hf-rows':
        opts.maxHfRows = Math.max(10, Number.parseInt(next, 10) || 300)
        i += 1
        break
      case '--cutoff-year':
        opts.cutoffYear = Number.parseInt(next, 10) || 2024
        i += 1
        break
      case '--min-fine-cell':
        opts.minFineCellCount = Math.max(2, Number.parseInt(next, 10) || 3)
        i += 1
        break
      case '--out':
        opts.outPath = resolve(next)
        i += 1
        break
      case '--out-tsv':
        opts.outTsvPath = resolve(next)
        i += 1
        break
      case '-h':
      case '--help':
        opts.help = true
        break
      default:
        break
    }
  }

  if (!opts.outPath) {
    opts.outPath =
      opts.mode === 'commercial-cleared'
        ? resolve(process.cwd(), 'resources/clinarc-rules/clinical-forecast-priors-v1.json')
        : resolve(process.cwd(), 'data/clinarc-priors/clinical-forecast-priors-eval.json')
  }
  if (!opts.outTsvPath) {
    opts.outTsvPath = opts.outPath.replace(/\.json$/i, '') + '.tsv'
  }
  return opts
}

export async function buildClinicalForecastPriorsArtifact(opts) {
  const ledger = loadLicenseLedger(opts.ledgerPath)
  const allObservations = []
  const sourceAudit = []

  if (opts.fetchHfTrialPanorama) {
    assertSourceClearedForMode({
      sourceKey: 'trialpanorama',
      filePath: null,
      mode: opts.mode,
      ledger
    })
    const hfCachePath = resolve(
      process.cwd(),
      'data/clinarc-corpus/track-m2-trialpanorama/hf-train-cache.jsonl'
    )
    await fetchTrialPanoramaTrainToTempJsonl(hfCachePath, opts.maxHfRows)
    opts.trialPanoramaJsonl = hfCachePath
  }

  if (opts.trialPanoramaJsonl && existsSync(opts.trialPanoramaJsonl)) {
    const entry = assertSourceClearedForMode({
      sourceKey: 'trialpanorama',
      filePath: opts.trialPanoramaJsonl,
      mode: opts.mode,
      ledger
    })
    const res = await ingestTrialPanoramaJsonl(opts.trialPanoramaJsonl, {
      cutoffYear: opts.cutoffYear
    })
    allObservations.push(...res.observations)
    sourceAudit.push({
      sourceKey: 'trialpanorama',
      ledgerSource: entry.source,
      canTrain: entry.canTrain,
      acceptedStudies: res.observations.length,
      skippedStats: res.skippedStats
    })
  }

  if (opts.isrctnJsonl && existsSync(opts.isrctnJsonl)) {
    const entry = assertSourceClearedForMode({
      sourceKey: 'isrctn',
      filePath: opts.isrctnJsonl,
      mode: opts.mode,
      ledger
    })
    const res = await ingestIsrctnJsonl(opts.isrctnJsonl, { cutoffYear: opts.cutoffYear })
    allObservations.push(...res.observations)
    sourceAudit.push({
      sourceKey: 'isrctn',
      ledgerSource: entry.source,
      canTrain: entry.canTrain,
      acceptedStudies: res.observations.length,
      skippedStats: res.skippedStats
    })
  }

  if (opts.aactDir) {
    const entry = assertSourceClearedForMode({
      sourceKey: 'aact',
      filePath: opts.aactDir,
      mode: opts.mode,
      ledger
    })
    const res = await ingestAactFlatFiles(opts.aactDir, { cutoffYear: opts.cutoffYear })
    allObservations.push(...res.observations)
    sourceAudit.push({
      sourceKey: 'aact_flat_files',
      ledgerSource: entry.source,
      canTrain: entry.canTrain,
      acceptedStudies: res.observations.length,
      skippedStats: res.skippedStats
    })
  }

  if (opts.aactCsv) {
    const entry = assertSourceClearedForMode({
      sourceKey: 'aact',
      filePath: opts.aactCsv,
      mode: opts.mode,
      ledger
    })
    const res = await ingestAactSqlCsv(opts.aactCsv, { cutoffYear: opts.cutoffYear })
    allObservations.push(...res.observations)
    sourceAudit.push({
      sourceKey: 'aact_sql_csv',
      ledgerSource: entry.source,
      canTrain: entry.canTrain,
      acceptedStudies: res.observations.length,
      skippedStats: res.skippedStats
    })
  }

  if (opts.ctgovJsonl) {
    const entry = assertSourceClearedForMode({
      sourceKey: 'ctgov',
      filePath: opts.ctgovJsonl,
      mode: opts.mode,
      ledger
    })
    const res = await ingestCtgovV2Jsonl(opts.ctgovJsonl, { cutoffYear: opts.cutoffYear })
    allObservations.push(...res.observations)
    sourceAudit.push({
      sourceKey: 'ctgov_v2_metadata',
      ledgerSource: entry.source,
      canTrain: entry.canTrain,
      acceptedStudies: res.observations.length,
      skippedStats: res.skippedStats
    })
  }

  const hierarchy = fitHierarchicalEmpiricalBayesPriors(allObservations, {
    minFineCellCount: opts.minFineCellCount
  })

  const commercialCleared = opts.mode === 'commercial-cleared'
  const payload = {
    schemaVersion: '1.0.0',
    priorsVersion: '1.0.0',
    generatedAtIso: new Date().toISOString().slice(0, 10),
    governanceMode: opts.mode,
    commercialDistributionCleared: commercialCleared,
    usageRestriction: commercialCleared
      ? 'CLEARED_FOR_COMMERCIAL_COLD_START_PRIOR_SHRINKAGE'
      : 'INTERNAL_RESEARCH_AND_BACKTEST_CALIBRATION_ONLY_PENDING_COUNSEL_REVIEW',
    antiLeakageCutoffYear: opts.cutoffYear,
    totalAcceptedStudies: allObservations.length,
    sourceAudit,
    hierarchy
  }

  const canonicalJson = JSON.stringify(payload, null, 2) + '\n'
  const sha256 = createHash('sha256').update(canonicalJson, 'utf8').digest('hex')
  const tsvText = formatPriorTableAsTsv(hierarchy)

  return { payload, canonicalJson, tsvText, sha256 }
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2))
  if (opts.help) {
    console.log(`ClinArc Public Clinical Trial Prior Extractor & Empirical Bayes Builder

Options:
  --mode <mode>                  commercial-cleared (default) | research-eval
  --aact-dir <dir>               Directory of pipe-delimited CTTI AACT .txt tables
  --aact-csv <file>              CSV exported via scripts/aact-forecast-priors-query.sql
  --ctgov-jsonl <file>           Sanitized ClinicalTrials.gov v2 train.jsonl
  --trialpanorama-jsonl <file>   TrialPanorama train.jsonl (Apache-2.0)
  --fetch-hf-trialpanorama       Pull TrialPanorama train split rows from Hugging Face API
  --max-hf-rows <n>              Max HF rows to pull (default: 300)
  --isrctn-jsonl <file|none>     UK ISRCTN cleared train.jsonl (CC0 / CC BY 4.0)
  --cutoff-year <yyyy>           Temporal anti-leakage cutoff year (default: 2024)
  --out <file.json>              Output Empirical Bayes JSON path
  --out-tsv <file.tsv>           Output flat TSV summary path`)
    return
  }

  const { payload, canonicalJson, tsvText, sha256 } =
    await buildClinicalForecastPriorsArtifact(opts)
  mkdirSync(dirname(opts.outPath), { recursive: true })
  mkdirSync(dirname(opts.outTsvPath), { recursive: true })
  writeFileSync(opts.outPath, canonicalJson, 'utf8')
  writeFileSync(opts.outTsvPath, tsvText, 'utf8')

  console.log(
    `[Clinical Forecast Priors] Mode=${opts.mode} | AcceptedStudies=${payload.totalAcceptedStudies} | ` +
      `L2Cells=${Object.keys(payload.hierarchy.byTherapeuticAreaAndPhase).length} | ` +
      `L3FineCells=${Object.keys(payload.hierarchy.byFineStratum).length}`
  )
  console.log(`[Clinical Forecast Priors] JSON: ${opts.outPath} (sha256=${sha256.slice(0, 16)}...)`)
  console.log(`[Clinical Forecast Priors] TSV:  ${opts.outTsvPath}`)
}

const isDirectRun =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isDirectRun) {
  main().catch((err) => {
    console.error('[Clinical Forecast Priors] Fatal error:', err.message || err)
    process.exitCode = 1
  })
}
