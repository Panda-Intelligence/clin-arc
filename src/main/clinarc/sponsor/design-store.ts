import { encodeFieldDictionary } from '../../../shared/clinarc/sponsor-field-csv.ts'
import {
  linkSync,
  mkdirSync,
  openSync,
  closeSync,
  fsyncSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  designSnapshot,
  exportDesign,
  isApprovable,
  projectId,
  readDesign,
  saveDesign,
  type DesignRevision,
  type DesignSnapshot
} from '../../../shared/clinarc/sponsor-design.ts'

export interface DesignVault {
  encrypt: (text: string) => Buffer
  decrypt: (data: Buffer) => string
}

export class SponsorDesignStore {
  private readonly root: string
  private readonly vault: DesignVault

  constructor(root: string, vault: DesignVault) {
    this.root = root
    this.vault = vault
  }

  list(): DesignRevision[] {
    mkdirSync(this.root, { recursive: true, mode: 0o700 })
    const results: DesignRevision[] = []
    for (const dir of readdirSync(this.root, { withFileTypes: true })) {
      if (!dir.isDirectory() || !projectId.safeParse(dir.name).success) continue
      for (const n of this.revisions(dir.name)) {
        try {
          const { project, ...meta } = this.read({ id: dir.name, revision: n })
          results.push({ ...meta, id: project.id, title: project.title })
        } catch (cause) {
          if (String(cause).includes('DESIGN_SECURE_STORAGE_UNAVAILABLE')) throw cause
          results.push({
            id: dir.name,
            title: '',
            revision: n,
            savedAt: '',
            approvedBy: '',
            unreadable: true
          })
        }
      }
    }
    return results.sort((a, b) => b.savedAt.localeCompare(a.savedAt) || b.revision - a.revision)
  }

  private revisions(id: string): number[] {
    return readdirSync(join(this.root, id))
      .filter((name) => /^[1-9]\d{0,5}\.sealed$/.test(name))
      .map((name) => Number(name.split('.')[0]))
  }

  read(req: unknown): DesignSnapshot {
    const { id, revision } = readDesign.parse(req)
    const bytes = readFileSync(join(this.root, id, revision + '.sealed'))
    const record = designSnapshot.parse(JSON.parse(this.vault.decrypt(bytes)))
    if (record.project.id !== id || record.revision !== revision)
      throw new Error('DESIGN_INVALID_RECORD')
    return record
  }

  save(req: unknown): DesignSnapshot {
    const { project, expectedRevision, approvedBy } = saveDesign.parse(req)
    const reviewer = approvedBy.trim()
    if (!project.title.trim() || (reviewer && !isApprovable(project)))
      throw new Error('DESIGN_INCOMPLETE')
    const dir = join(this.root, project.id)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const revisions = this.revisions(project.id)
    if (revisions.reduce((latest, n) => Math.max(latest, n), 0) !== expectedRevision)
      throw new Error('DESIGN_STALE')
    const record = designSnapshot.parse({
      revision: expectedRevision + 1,
      savedAt: new Date().toISOString(),
      approvedBy: reviewer,
      project
    })
    const data = this.vault.encrypt(JSON.stringify(record))
    const tmp = join(dir, '.' + randomUUID() + '.tmp')
    const fd = openSync(tmp, 'wx', 0o600)
    try {
      try {
        writeFileSync(fd, data)
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      // A hard link publishes all bytes atomically and refuses to overwrite another writer.
      linkSync(tmp, join(dir, record.revision + '.sealed'))
    } finally {
      unlinkSync(tmp)
    }
    return record
  }

  export(req: unknown): { text: string; extension: string; basename: string } {
    const { id, revision, format } = exportDesign.parse(req)
    const record = this.read({ id, revision })
    if (!record.approvedBy) throw new Error('DESIGN_APPROVAL_REQUIRED')
    return {
      text: format === 'csv' ? encodeFieldDictionary(record.project.fields) : designReport(record),
      extension: format === 'csv' ? 'csv' : 'md',
      basename: 'ClinArc-' + id + '-v' + revision
    }
  }
}

function plain(s: string): string {
  // Escape report markup from registry records and user input.
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(/([\\`*_{}[\]()#+.!|~-])/g, '\\$1')
    .replace(/\s+/g, ' ')
    .trim()
}

export function designReport(record: DesignSnapshot): string {
  const p = record.project
  const lines = [
    '# ' + plain(p.title),
    '',
    'ClinArc study design report · Revision ' + record.revision,
    '',
    'Reviewed by ' + plain(record.approvedBy) + ' · ' + record.savedAt,
    '',
    '## Protocol synopsis'
  ]
  for (const [label, value] of Object.entries({
    Objective: p.objective,
    Population: p.population,
    Eligibility: p.eligibility,
    'Primary endpoint': p.primaryEndpoint,
    'Secondary endpoints': p.secondaryEndpoints,
    Visits: p.visits,
    'Design rationale and evidence': p.designBasis
  })) {
    lines.push('', '**' + label + '** ' + plain(value))
  }
  lines.push(
    '',
    '## Comparator studies',
    '',
    'ClinicalTrials.gov registry snapshots. Titles, sponsors, phases, source dates and primary outcomes are extracted from the imported records. Selection and interpretation are recorded by the reviewer.'
  )
  for (const e of p.trials) {
    lines.push(
      '',
      '### ' + e.id + ' · ' + plain(e.title),
      '',
      'https://clinicaltrials.gov/study/' + e.id,
      '',
      [e.sponsor, e.phase, e.date].map(plain).join(' · '),
      '',
      e.primaryEndpoints.map(plain).join(' / '),
      '',
      'Selection: ' + e.decision + ' · ' + plain(e.rationale)
    )
    if (e.importedSha256) lines.push('', 'Imported file SHA-256: ' + e.importedSha256)
    if (e.registryProvenance) {
      const context = e.registryProvenance
      lines.push(
        '',
        'Registry data: ' +
          plain(context.sourceDataTimestamp) +
          ' · Retrieved: ' +
          plain(context.retrievedAt),
        '',
        'Public query: ' +
          [context.condition, context.phase, context.status]
            .filter((v): v is string => Boolean(v))
            .map(plain)
            .join(' · ')
      )
    }
  }
  if (p.acceptedSummary) {
    const summary = p.acceptedSummary
    lines.push(
      '',
      '## Reviewed comparator summary',
      '',
      plain(summary.summary),
      '',
      'Mode: ' +
        summary.mode +
        ' · Model: ' +
        plain(summary.model) +
        ' · Prompt: ' +
        plain(summary.promptVersion) +
        ' · ' +
        summary.elapsedMs +
        ' ms · Evidence revision: ' +
        summary.basisRevision,
      '',
      'Accepted by ' + plain(summary.acceptedBy) + ' · ' + summary.citations.join(', ')
    )
  }
  lines.push('', '## CRF field specification')
  for (const f of p.fields)
    lines.push(
      '',
      '### ' + plain(f.question),
      '',
      [
        f.form,
        f.visit,
        f.type,
        f.unit,
        f.values,
        f.required ? 'Required' : 'Optional',
        f.condition,
        f.endpoint ?? '',
        f.repeating ? 'Repeating field' : '',
        f.repeatingForm ? 'Repeating form' : '',
        f.validation ?? '',
        f.basis
      ]
        .filter(Boolean)
        .map(plain)
        .join(' · ')
    )
  lines.push(
    '',
    '## eCOA instrument selection',
    '',
    'Instrument metadata and review decisions. Permission status applies only to the recorded scope.'
  )
  for (const q of p.instruments)
    lines.push(
      '',
      '### ' + plain(q.name),
      '',
      [
        q.concept,
        q.population,
        q.language,
        q.recall,
        q.burden,
        q.source,
        q.permission,
        q.decision,
        q.rationale
      ]
        .filter(Boolean)
        .map(plain)
        .join(' · ')
    )
  return lines.join('\n') + '\n'
}
