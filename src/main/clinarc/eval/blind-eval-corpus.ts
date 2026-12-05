import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ClinArcSourceInputItem } from '../../../shared/clinarc/ipc-contract.ts'

export type SourceRole = ClinArcSourceInputItem['role']
export type GoldState = 'CONFLICT' | 'NEEDS_HUMAN_VERIFICATION'
export interface GoldLocation {
  role: SourceRole
  pageNumber?: number
  cellRef?: string
  quote?: string
}
export interface GoldFinding {
  id: string
  ruleId: string
  state: GoldState
  summaryContains?: string
  anchors: GoldLocation[]
}
export interface FrozenSource {
  role: SourceRole
  filename: string
  sha256: string
  ledgerSource: string
  rightsEvidenceRef: string
}
export interface FrozenCase {
  caseId: string
  studyFamily: string
  therapeuticArea: string
  language: string
  templateFamily: string
  groundTruthSha256: string
  annotationEvidenceRef: string
  reviewerAliases: [string, string]
  reviewTiming?: { manualMinutes: number; assistedMinutes: number; qualityAccepted: boolean }
  sources: FrozenSource[]
}
export interface GroundTruth {
  caseId: string
  studyFamily: string
  findings: GoldFinding[]
  blindSpots: GoldLocation[]
}
export const documentExtensions = new Set(['.pdf', '.docx', '.xlsx', '.csv', '.tsv', '.md', '.txt'])
const roles = new Set(['PROTOCOL', 'SOA', 'ICF'])
const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
export const fileHash = (path: string): string => sha256(readFileSync(path))

/** Includes parser, rules, coordinator, scoring and the locked dependency graph. */
export function pipelineFingerprint(): string {
  const root = fileURLToPath(new URL('../../../../', import.meta.url))
  const files = ['package-lock.json', 'scripts/clinarc-run-blind-eval.mjs']
  function collect(dir: string): void {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const name = dir + '/' + entry.name
      if (entry.isDirectory() && entry.name !== '__tests__') collect(name)
      if (entry.isFile() && name.endsWith('.ts') && !name.endsWith('.test.ts')) files.push(name)
    }
  }
  collect('src/main/clinarc')
  collect('src/shared/clinarc')
  const hash = createHash('sha256')
  for (const name of files.sort()) hash.update(name + '\0' + fileHash(join(root, name)) + '\n')
  return hash.digest('hex')
}

function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error('EVAL_CORPUS_INVALID: ' + message)
}
function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.trim() === value
}
function digest(value: unknown): boolean {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}
function simpleName(value: unknown): value is string {
  return (
    text(value) &&
    !['.', '..'].includes(value) &&
    !/[\\/]/.test(value) &&
    Array.from(value).every((c) => c.charCodeAt(0) >= 32)
  )
}
function recordFile(parent: string, name: string): string {
  check(simpleName(name), 'invalid file name')
  const path = join(parent, name)
  check(
    lstatSync(path).isFile() && realpathSync(path) === path,
    'expected regular input file: ' + name
  )
  return path
}
function validateLocation(
  location: GoldLocation,
  sourceRoles: Set<string>,
  detailed: boolean
): void {
  check(location && sourceRoles.has(location.role), 'unknown source role for anchor')
  if (location.pageNumber !== undefined)
    check(
      Number.isSafeInteger(location.pageNumber) && location.pageNumber > 0,
      'invalid page number'
    )
  if (location.cellRef !== undefined) check(text(location.cellRef), 'invalid cell reference')
  if (location.quote !== undefined) check(text(location.quote), 'invalid quote')
  if (detailed)
    check(
      location.pageNumber !== undefined && (location.cellRef || location.quote),
      'a finding requires a page and a quote or cell reference'
    )
}

export function openCorpus(options: {
  root: string
  ledgerPath: string
  syntheticDemo?: boolean
  manifestSha256: string | undefined
  rulePackSha256: string
  pipelineSha256: string
}): {
  cases: Array<{ frozen: FrozenCase; truth: GroundTruth; dir: string }>
  manifestSha256: string
  ledgerSha256: string
} {
  const ledgerBytes = readFileSync(options.ledgerPath)
  const ledger = JSON.parse(ledgerBytes.toString('utf8')) as {
    entries: Array<{ source: string; canProcess: string }>
    fixturePartitions: {
      dev: Array<{ studyFamily: string }>
      blindEval: Array<{ studyFamily: string }>
    }
  }
  check(
    Array.isArray(ledger.entries) &&
      Array.isArray(ledger.fixturePartitions?.dev) &&
      Array.isArray(ledger.fixturePartitions?.blindEval),
    'missing ledger entries or partitions'
  )
  const approvedFamilies = new Set(ledger.fixturePartitions.blindEval.map((e) => e.studyFamily))
  const devFamilies = new Set(ledger.fixturePartitions.dev.map((e) => e.studyFamily))
  const ledgerSha256 = sha256(ledgerBytes)
  const manifestBytes = readFileSync(recordFile(options.root, 'corpus-manifest.json'))
  const manifestSha256 = sha256(manifestBytes)
  check(
    digest(options.manifestSha256) && options.manifestSha256 === manifestSha256,
    'expected frozen manifest SHA-256'
  )
  const manifest = JSON.parse(manifestBytes.toString('utf8')) as {
    purpose: string
    schemaVersion: number
    cases: FrozenCase[]
    ledgerSha256: string
    rulePackSha256: string
    pipelineSha256: string
  }
  check(
    manifest.purpose ===
      (options.syntheticDemo ? 'SYNTHETIC_DEMONSTRATION' : 'FROZEN_CORPUS_EVALUATION'),
    'evaluation purpose mismatch'
  )
  check(
    manifest.schemaVersion === 1 &&
      manifest.ledgerSha256 === ledgerSha256 &&
      manifest.rulePackSha256 === options.rulePackSha256 &&
      manifest.pipelineSha256 === options.pipelineSha256,
    'version, ledger, rules or pipeline differ from manifest'
  )
  check(Array.isArray(manifest.cases) && manifest.cases.length > 0, 'empty case manifest')
  const seen = new Set<string>()
  const cases = manifest.cases.map((frozen) => {
    check(
      frozen && simpleName(frozen.caseId) && !seen.has(frozen.caseId),
      'invalid/duplicate case ID'
    )
    seen.add(frozen.caseId)
    check(text(frozen.studyFamily), 'missing study family')
    if (devFamilies.has(frozen.studyFamily))
      throw new Error('PARTITION_LEAK_DETECTED: ' + frozen.studyFamily)
    check(
      approvedFamilies.has(frozen.studyFamily),
      'study family absent from approved blind partition'
    )
    check(
      [frozen.therapeuticArea, frozen.language, frozen.templateFamily].every(text),
      'missing study area, language or template family'
    )
    check(text(frozen.annotationEvidenceRef), 'missing independent annotation evidence reference')
    check(
      Array.isArray(frozen.reviewerAliases) &&
        frozen.reviewerAliases.length === 2 &&
        frozen.reviewerAliases.every(text) &&
        new Set(frozen.reviewerAliases).size === 2,
      'two distinct reviewer aliases required'
    )
    if (frozen.reviewTiming !== undefined) {
      const t = frozen.reviewTiming
      check(
        t &&
          Number.isFinite(t.manualMinutes) &&
          t.manualMinutes > 0 &&
          Number.isFinite(t.assistedMinutes) &&
          t.assistedMinutes > 0 &&
          typeof t.qualityAccepted === 'boolean',
        'invalid paired review timing'
      )
    }
    const dir = join(options.root, frozen.caseId)
    check(
      lstatSync(dir).isDirectory() && realpathSync(dir) === dir,
      'expected regular case directory'
    )
    const annotation = readFileSync(recordFile(dir, 'ground-truth.json'))
    check(sha256(annotation) === frozen.groundTruthSha256, 'annotation hash mismatch')
    const truth = JSON.parse(annotation.toString('utf8')) as GroundTruth
    check(
      truth.caseId === frozen.caseId && truth.studyFamily === frozen.studyFamily,
      'annotation identity differs from manifest'
    )
    check(Array.isArray(frozen.sources) && frozen.sources.length > 0, 'missing clinical inputs')
    const files = new Set<string>()
    const sourceRoles = new Set<string>()
    for (const source of frozen.sources) {
      check(
        roles.has(source.role) && !sourceRoles.has(source.role),
        'invalid/duplicate source role'
      )
      check(
        simpleName(source.filename) &&
          documentExtensions.has(extname(source.filename).toLowerCase()) &&
          !files.has(source.filename),
        'invalid/duplicate source filename'
      )
      sourceRoles.add(source.role)
      files.add(source.filename)
      const entry = ledger.entries.filter((e) => e.source === source.ledgerSource)
      check(
        entry.length === 1 && entry[0].canProcess === 'PERMITTED' && text(source.rightsEvidenceRef),
        'source lacks evaluation clearance'
      )
      check(
        digest(source.sha256) && fileHash(recordFile(dir, source.filename)) === source.sha256,
        'source hash mismatch'
      )
    }
    for (const file of readdirSync(dir)) {
      if (documentExtensions.has(extname(file).toLowerCase()))
        check(files.has(file), 'unlisted source document')
    }
    check(
      Array.isArray(truth.findings) && Array.isArray(truth.blindSpots),
      'missing findings or blind spots'
    )
    const ids = new Set<string>()
    for (const f of truth.findings) {
      check(
        f && text(f.id) && !ids.has(f.id) && text(f.ruleId),
        'invalid/duplicate annotation ID or missing rule'
      )
      ids.add(f.id)
      if (f.summaryContains !== undefined)
        check(text(f.summaryContains), 'invalid same-anchor finding qualifier')
      check(
        ['CONFLICT', 'NEEDS_HUMAN_VERIFICATION'].includes(f.state) &&
          Array.isArray(f.anchors) &&
          f.anchors.length > 0,
        'invalid finding state or anchors'
      )
      for (const anchor of f.anchors) validateLocation(anchor, sourceRoles, true)
    }
    const regions = new Set<string>()
    for (const spot of truth.blindSpots) {
      validateLocation(spot, sourceRoles, false)
      const id = JSON.stringify([
        spot.role,
        spot.pageNumber ?? null,
        spot.cellRef ?? null,
        spot.quote ?? null
      ])
      check(!regions.has(id), 'duplicate gold blind spot')
      regions.add(id)
    }
    return { frozen, truth, dir }
  })
  for (const entry of readdirSync(options.root, { withFileTypes: true })) {
    check(!entry.isSymbolicLink(), 'unexpected corpus symlink')
    if (entry.isDirectory()) check(seen.has(entry.name), 'unlisted case directory')
  }
  return { cases, manifestSha256, ledgerSha256 }
}
