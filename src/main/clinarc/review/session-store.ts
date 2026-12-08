import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ClinArcSavedSessionSummary } from '../../../shared/clinarc/ipc-contract.ts'

/** The desktop supplies Electron safeStorage after app readiness. Node-only test/eval profiles are separate. */
export interface SessionKeyProtector {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
  getSelectedStorageBackend?(): string
}

interface Checkpoint<T> {
  readonly state: T
  readonly summary: ClinArcSavedSessionSummary
}

function seal(key: Buffer, data: unknown, identity: string): Buffer {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(identity))
  const bytes = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), bytes])
}

function unseal<T>(key: Buffer, bytes: Uint8Array, identity: string): T {
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
  decipher.setAuthTag(bytes.subarray(12, 28))
  decipher.setAAD(Buffer.from(identity))
  try {
    return JSON.parse(
      Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')
    ) as T
  } catch (cause) {
    throw new Error('ClinArc session could not be authenticated or read.', { cause })
  }
}

function withDb<T>(path: string, readOnly: boolean, fn: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path, { readOnly })
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    return fn(db)
  } finally {
    db.close()
  }
}

export class ClinArcSessionStore<T> {
  readonly #dir: string
  readonly #protector?: SessionKeyProtector
  #key?: Buffer

  constructor(profileDir: string, protector?: SessionKeyProtector) {
    this.#dir = join(resolve(profileDir), 'review-rounds')
    this.#protector = protector
  }

  #profileKey(): Buffer {
    if (this.#key) return this.#key
    const protector = this.#protector
    if (
      protector &&
      (!protector.isEncryptionAvailable() ||
        (process.platform === 'linux' && protector.getSelectedStorageBackend?.() === 'basic_text'))
    ) {
      throw new Error(
        'Unlock the operating system credential store before opening or saving a ClinArc session.'
      )
    }
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 })
    const path = join(this.#dir, protector ? 'desktop.key' : 'headless.key')
    if (!existsSync(path)) {
      if (
        readdirSync(this.#dir).some(
          (name) =>
            this.isManaged(join(this.#dir, name)) && statSync(join(this.#dir, name)).size > 0
        )
      ) {
        throw new Error(
          'The ClinArc profile recovery key is missing. Restore it before opening saved sessions.'
        )
      }
      const temp = join(this.#dir, randomUUID() + '.tmp')
      const key = randomBytes(32)
      try {
        writeFileSync(temp, protector ? protector.encryptString(key.toString('base64')) : key, {
          flag: 'wx',
          mode: 0o600,
          flush: true
        })
        // Publish only a complete key. Two first launches must converge on the same winner.
        try {
          linkSync(temp, path)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        }
      } finally {
        rmSync(temp, { force: true })
      }
    }
    const bytes = readFileSync(path)
    const key = protector ? Buffer.from(protector.decryptString(bytes), 'base64') : bytes
    if (key.length !== 32) throw new Error('Invalid ClinArc profile encryption key.')
    this.#key = key
    return key
  }

  #path(prefix: string, id: string): string {
    return join(this.#dir, prefix + createHash('sha256').update(id).digest('hex') + '.sqlite')
  }

  isManaged(path: string): boolean {
    return (
      dirname(resolve(path)) === this.#dir &&
      /^(?:round|legacy)-[a-f0-9]{64}\.sqlite$/.test(basename(path))
    )
  }

  legacyPath(path: string): string {
    return this.#path('legacy-', resolve(path))
  }

  allocate(requestedId: string): { sessionId: string; stateFilePath: string } {
    this.#profileKey()
    let sessionId = requestedId
    for (;;) {
      const stateFilePath = this.#path('round-', sessionId)
      try {
        closeSync(openSync(stateFilePath, 'wx', 0o600))
        return { sessionId, stateFilePath }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        sessionId = requestedId + '-' + randomUUID()
      }
    }
  }

  commit<R>(path: string, revision: number, build: () => Checkpoint<T> & { result: R }): R {
    const key = this.#profileKey()
    if (!this.isManaged(path)) throw new Error('Invalid ClinArc recovery path.')
    return withDb(path, false, (db) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        db.exec(
          'CREATE TABLE IF NOT EXISTS checkpoint(id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, summary BLOB NOT NULL, state BLOB NOT NULL)'
        )
        const existing = db.prepare('SELECT revision FROM checkpoint WHERE id=1').get()
        if (Number(existing?.revision ?? 0) !== revision) {
          throw new Error(
            'Session changed since it was opened. Resume the saved session before making another change.'
          )
        }
        const checkpoint = build()
        const identity = basename(path) + '/' + (revision + 1)
        db.prepare(
          'INSERT OR REPLACE INTO checkpoint (id,revision,summary,state) VALUES (1,?,?,?)'
        ).run(
          revision + 1,
          seal(key, checkpoint.summary, identity + '/summary'),
          seal(key, checkpoint.state, identity + '/state')
        )
        db.exec('COMMIT')
        return checkpoint.result
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    })
  }

  read(path: string): { state: T; revision: number } {
    if (!this.isManaged(path)) throw new Error('Invalid ClinArc recovery path.')
    return withDb(path, true, (db) => {
      const row = db.prepare('SELECT revision,state FROM checkpoint WHERE id=1').get()
      if (!row || !(row.state instanceof Uint8Array))
        throw new Error('Missing ClinArc session checkpoint.')
      const revision = Number(row.revision)
      const state = unseal<T>(
        this.#profileKey(),
        row.state,
        basename(path) + '/' + revision + '/state'
      )
      return { state, revision }
    })
  }

  /** Deletes a managed checkpoint database and its SQLite side files. */
  remove(path: string): void {
    if (!this.isManaged(path)) throw new Error('Only managed review rounds can be deleted.')
    for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(path + suffix, { force: true })
  }

  summaries(): ClinArcSavedSessionSummary[] {
    if (!existsSync(this.#dir)) return []
    const paths = readdirSync(this.#dir)
      .map((name) => join(this.#dir, name))
      .filter((p) => this.isManaged(p))
    const items: ClinArcSavedSessionSummary[] = []
    for (const path of paths) {
      if (statSync(path).size === 0) continue // interrupted before the first transaction
      const item = withDb(path, true, (db) => {
        if (
          !db
            .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='checkpoint'")
            .get()
        )
          return
        const row = db.prepare('SELECT revision,summary FROM checkpoint WHERE id=1').get()
        if (row?.summary instanceof Uint8Array) {
          return unseal<ClinArcSavedSessionSummary>(
            this.#profileKey(),
            row.summary,
            basename(path) + '/' + row.revision + '/summary'
          )
        }
        return undefined
      })
      if (item) items.push({ ...item, stateFilePath: path })
    }
    return items
  }
}

/** Replace only the verified, registered v1 recovery file after the protected replacement is durable. */
export function replaceLegacyRecoveryFile(path: string): void {
  const temp = join(dirname(path), '.' + randomUUID() + '.tmp')
  try {
    writeFileSync(temp, JSON.stringify({ schemaVersion: 2, migratedToProfile: true }), {
      flag: 'wx',
      mode: 0o600,
      flush: true
    })
    renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
}
