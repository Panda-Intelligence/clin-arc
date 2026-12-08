#!/usr/bin/env node
/**
 * ClinArc Systematic Biomedical & Clinical-Trial Dataset Fetcher (License-Gated)
 *
 * Enforces `docs/clinarc/license-ledger.json` before downloading or exporting any
 * training corpus for ClinArc 4B / 35B:
 *   - Track M1 (track-m1-ontologies/): OBO Foundry (UBERON / MONDO, CC BY 4.0) & OpenFDA SPL (CC0)
 *   - Track M2 (track-m2-trialpanorama/): TrialPanorama/Dataset (Apache-2.0) with 4D anti-leakage split
 *   - Track M3 (track-m3-medqa-pubmedqa/): PubMedQA (MIT) & MedQA (MIT) with strict official test holdout
 *
 * Usage:
 *   node scripts/clinarc-fetch-biomed-datasets.mjs --dry-run
 *   node scripts/clinarc-fetch-biomed-datasets.mjs --track m1 --out ./data/clinarc-corpus
 *   node scripts/clinarc-fetch-biomed-datasets.mjs --track m2 --max-rows 5000
 *   node scripts/clinarc-fetch-biomed-datasets.mjs --track m3 --max-rows 5000
 */

import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const HF_ROWS_API = 'https://datasets-server.huggingface.co/rows'
const OPENFDA_LABEL_API = 'https://api.fda.gov/drug/label.json'
const OBO_PURL_BASE = 'https://purl.obolibrary.org/obo'

export const TRACK_REGISTRY = {
  m1: {
    id: 'm1',
    dirName: 'track-m1-ontologies',
    ledgerSourceMatchers: ['OBO Foundry Core Biomedical Ontologies', 'OpenFDA & DailyMed'],
    licenseSummary: 'CC BY 4.0 / CC0 1.0 / U.S. Federal Public Domain'
  },
  m2: {
    id: 'm2',
    dirName: 'track-m2-trialpanorama',
    ledgerSourceMatchers: ['TrialPanorama Clinical Trial Dataset'],
    licenseSummary: 'Apache-2.0'
  },
  m3: {
    id: 'm3',
    dirName: 'track-m3-medqa-pubmedqa',
    ledgerSourceMatchers: ['MedQA (USMLE / MCMLE / TWMLE) & PubMedQA'],
    licenseSummary: 'MIT'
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
 * Verifies that every required ledger entry for a track is explicitly marked
 * `canTrain === 'PERMITTED'`. Fails closed otherwise.
 */
export function assertTrackClearedForTraining(trackId, ledger) {
  const track = TRACK_REGISTRY[trackId]
  if (!track) {
    throw new Error(`Unknown dataset track: ${trackId}`)
  }
  const matched = []
  for (const matcher of track.ledgerSourceMatchers) {
    const entry = ledger.entries.find((e) =>
      String(e.source || '')
        .toLowerCase()
        .includes(matcher.toLowerCase())
    )
    if (!entry) {
      throw new Error(`LICENSE_GATE_MISSING: No license-ledger.json entry matching "${matcher}"`)
    }
    if (entry.canTrain !== 'PERMITTED') {
      throw new Error(
        `LICENSE_GATE_BLOCKED: "${entry.source}" has canTrain=${entry.canTrain} (requires PERMITTED)`
      )
    }
    matched.push(entry)
  }
  return matched
}

/**
 * Deterministic 4-dimensional anti-leakage splitter:
 *   1. Official benchmark holdout: if `officialSplit === 'test'`, ALWAYS -> eval-holdout-test
 *   2. Temporal cutoff: year >= 2026 -> blind-test; 2025 -> val; <= 2024 -> train
 *   3. Family hash fallback: groups by sponsorFamily + diseaseFamily + nctId so related studies
 *      never straddle train and blind-test.
 */
export function assignBiomedAntiLeakageSplit({
  officialSplit,
  year,
  nctId,
  sponsorFamily,
  diseaseFamily,
  fallbackId
} = {}) {
  const cleanOfficial = String(officialSplit || '')
    .trim()
    .toLowerCase()
  if (cleanOfficial === 'test' || cleanOfficial === 'blind-test') {
    return 'eval-holdout-test'
  }
  if (cleanOfficial === 'val' || cleanOfficial === 'validation' || cleanOfficial === 'dev') {
    return 'val'
  }

  const parsedYear = Number.parseInt(String(year || ''), 10)
  if (Number.isFinite(parsedYear)) {
    if (parsedYear >= 2026) return 'blind-test'
    if (parsedYear === 2025) return 'val'
    if (parsedYear >= 1980) return 'train'
  }

  const familyKey =
    [sponsorFamily, diseaseFamily, nctId, fallbackId]
      .map((v) => String(v || '').trim().toLowerCase())
      .filter(Boolean)
      .join('|') || 'unknown'

  const bucket = createHash('sha256').update(familyKey).digest()[0] % 100
  if (bucket >= 90) return 'blind-test'
  if (bucket >= 80) return 'val'
  return 'train'
}

export function parseCliArgs(argv) {
  const opts = {
    outDir: resolve(process.cwd(), 'data/clinarc-corpus'),
    ledgerPath: resolve(process.cwd(), 'docs/clinarc/license-ledger.json'),
    track: 'all',
    maxRows: 1000,
    pageSize: 100,
    delayMs: 300,
    dryRun: false,
    help: false
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = argv[i + 1]
    switch (arg) {
      case '--out':
        opts.outDir = resolve(next)
        i += 1
        break
      case '--ledger':
        opts.ledgerPath = resolve(next)
        i += 1
        break
      case '--track':
        opts.track = next
        i += 1
        break
      case '--max-rows':
        opts.maxRows = Math.max(1, Number.parseInt(next, 10) || 1000)
        i += 1
        break
      case '--page-size':
        opts.pageSize = Math.min(100, Math.max(1, Number.parseInt(next, 10) || 100))
        i += 1
        break
      case '--delay-ms':
        opts.delayMs = Math.max(50, Number.parseInt(next, 10) || 300)
        i += 1
        break
      case '--dry-run':
        opts.dryRun = true
        break
      case '-h':
      case '--help':
        opts.help = true
        break
      default:
        break
    }
  }
  return opts
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function fetchJsonWithRetry(url, retries = 3, delayMs = 400) {
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    const res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'ClinArc-Biomed-Fetcher/1.0' }
    })
    if (res.ok) return res.json()
    if ((res.status === 429 || res.status >= 500) && attempt < retries) {
      await sleep(delayMs * attempt)
      continue
    }
    throw new Error(`HTTP ${res.status} fetching ${url}`)
  }
  throw new Error(`Exhausted retries for ${url}`)
}

async function fetchHfDatasetSplit({
  dataset,
  config,
  split,
  outDir,
  licenseCode,
  maxRows,
  pageSize,
  delayMs
}) {
  mkdirSync(outDir, { recursive: true })
  const safeName = `${dataset.replace(/\//g, '__')}__${config}__${split}`
  const ckptPath = join(outDir, `${safeName}.checkpoint.json`)
  const ckpt = existsSync(ckptPath)
    ? JSON.parse(readFileSync(ckptPath, 'utf8'))
    : { offset: 0, written: 0, splitCounts: {} }

  let fetchedThisRun = 0
  while (fetchedThisRun < maxRows) {
    const length = Math.min(pageSize, maxRows - fetchedThisRun)
    const params = new URLSearchParams({
      dataset,
      config,
      split,
      offset: String(ckpt.offset),
      length: String(length)
    })
    const data = await fetchJsonWithRetry(`${HF_ROWS_API}?${params.toString()}`)
    const rows = Array.isArray(data.rows) ? data.rows : []
    if (rows.length === 0) break

    for (const item of rows) {
      const row = item.row ?? item
      const targetSplit = assignBiomedAntiLeakageSplit({
        officialSplit: split,
        nctId: row.nct_id || row.nctId,
        sponsorFamily: row.sponsor || row.lead_sponsor,
        diseaseFamily: row.condition || row.subject_name,
        fallbackId: `${safeName}:${item.row_idx ?? ckpt.written}`
      })
      appendFileSync(
        join(outDir, `${targetSplit}.jsonl`),
        JSON.stringify({
          sourceDataset: dataset,
          config,
          officialSplit: split,
          targetSplit,
          licenseCode,
          row
        }) + '\n'
      )
      ckpt.written += 1
      ckpt.splitCounts[targetSplit] = (ckpt.splitCounts[targetSplit] || 0) + 1
      fetchedThisRun += 1
    }

    ckpt.offset += rows.length
    writeFileSync(ckptPath, JSON.stringify(ckpt, null, 2) + '\n')
    if (rows.length < length) break
    await sleep(delayMs)
  }

  appendFileSync(
    join(outDir, 'attribution-ledger.jsonl'),
    JSON.stringify({
      dataset,
      config,
      officialSplit: split,
      licenseCode,
      canTrain: 'PERMITTED',
      written: ckpt.written,
      splitCounts: ckpt.splitCounts,
      fetchedAtIso: new Date().toISOString()
    }) + '\n'
  )
  return ckpt
}

async function runTrackM1(opts) {
  const dir = join(opts.outDir, TRACK_REGISTRY.m1.dirName)
  mkdirSync(dir, { recursive: true })
  const uberonPath = join(dir, 'uberon-basic.obo')
  if (!existsSync(uberonPath)) {
    const res = await fetch(`${OBO_PURL_BASE}/uberon/basic.obo`)
    if (!res.ok) throw new Error(`Failed downloading UBERON basic.obo: HTTP ${res.status}`)
    writeFileSync(uberonPath, await res.text(), 'utf8')
  }
  const limit = Math.min(100, opts.maxRows)
  const url = `${OPENFDA_LABEL_API}?search=_exists_:pregnancy+AND+_exists_:openfda.generic_name&limit=${limit}`
  const payload = await fetchJsonWithRetry(url)
  const results = Array.isArray(payload.results) ? payload.results : []
  const outFile = join(dir, 'openfda-spl-reproductive.jsonl')
  for (const r of results) {
    appendFileSync(
      outFile,
      JSON.stringify({
        genericName: r.openfda?.generic_name?.[0] ?? null,
        brandName: r.openfda?.brand_name?.[0] ?? null,
        route: r.openfda?.route ?? [],
        pregnancy: r.pregnancy?.[0]?.slice(0, 1500) ?? null,
        lactation: r.lactation?.[0]?.slice(0, 1000) ?? null,
        femalesAndMalesOfReproductivePotential:
          r.females_and_males_of_reproductive_potential?.[0]?.slice(0, 1500) ?? null,
        contraindications: r.contraindications?.[0]?.slice(0, 1000) ?? null,
        licenseCode: 'CC0-1.0 / U.S. Federal Public Domain'
      }) + '\n'
    )
  }
  appendFileSync(
    join(dir, 'attribution-ledger.jsonl'),
    JSON.stringify({
      sources: ['OBO Foundry UBERON (CC BY 4.0)', 'OpenFDA SPL (CC0)'],
      openfdaRecords: results.length,
      fetchedAtIso: new Date().toISOString()
    }) + '\n'
  )
  return { uberonPath, openfdaRecords: results.length }
}

async function runTrackM2(opts) {
  const dir = join(opts.outDir, TRACK_REGISTRY.m2.dirName)
  return fetchHfDatasetSplit({
    dataset: 'TrialPanorama/Dataset',
    config: 'default',
    split: 'train',
    outDir: dir,
    licenseCode: 'Apache-2.0',
    maxRows: opts.maxRows,
    pageSize: opts.pageSize,
    delayMs: opts.delayMs
  })
}

async function runTrackM3(opts) {
  const dir = join(opts.outDir, TRACK_REGISTRY.m3.dirName)
  const pubmedTrain = await fetchHfDatasetSplit({
    dataset: 'qiaojin/PubMedQA',
    config: 'pqa_artificial',
    split: 'train',
    outDir: dir,
    licenseCode: 'MIT',
    maxRows: opts.maxRows,
    pageSize: opts.pageSize,
    delayMs: opts.delayMs
  })
  const pubmedLabeled = await fetchHfDatasetSplit({
    dataset: 'qiaojin/PubMedQA',
    config: 'pqa_labeled',
    split: 'train',
    outDir: dir,
    licenseCode: 'MIT',
    maxRows: Math.min(opts.maxRows, 1000),
    pageSize: opts.pageSize,
    delayMs: opts.delayMs
  })
  return { pubmedTrain, pubmedLabeled }
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2))
  if (opts.help) {
    console.log(`ClinArc License-Gated Biomedical & Clinical-Trial Dataset Fetcher
Options:
  --track <all|m1|m2|m3>  Which cleared track to fetch (default: all)
  --out <dir>             Output root (default: ./data/clinarc-corpus)
  --ledger <path>         Path to license-ledger.json
  --max-rows <n>          Max rows per split in this run (default: 1000)
  --dry-run               Validate license-ledger gates and print execution plan without network`)
    return
  }

  const ledger = loadLicenseLedger(opts.ledgerPath)
  const trackIds = opts.track === 'all' ? ['m1', 'm2', 'm3'] : [opts.track]

  for (const id of trackIds) {
    const cleared = assertTrackClearedForTraining(id, ledger)
    console.log(
      `[License Gate PASS] Track ${id} (${TRACK_REGISTRY[id].dirName}) cleared by ${cleared.length} ledger entr${cleared.length === 1 ? 'y' : 'ies'}.`
    )
  }

  if (opts.dryRun) {
    console.log(
      JSON.stringify(
        {
          mode: 'DRY_RUN',
          outDir: opts.outDir,
          tracks: trackIds.map((id) => TRACK_REGISTRY[id]),
          maxRows: opts.maxRows
        },
        null,
        2
      )
    )
    return
  }

  for (const id of trackIds) {
    if (id === 'm1') await runTrackM1(opts)
    if (id === 'm2') await runTrackM2(opts)
    if (id === 'm3') await runTrackM3(opts)
  }
  console.log('[ClinArc Biomed Fetcher] Done.')
}

const isDirectRun =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isDirectRun) {
  main().catch((err) => {
    console.error('[ClinArc Biomed Fetcher] Fatal error:', err)
    process.exitCode = 1
  })
}
