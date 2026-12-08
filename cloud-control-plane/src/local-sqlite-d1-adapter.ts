import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  D1AllResult,
  D1BatchResult,
  D1DatabaseLike,
  D1PreparedStatementLike,
  D1RunResult,
  R2BucketLike,
  R2ObjectBodyLike
} from './d1-r2-storage.ts'

// SQL-faithful Cloudflare D1 + R2 compatibility adapter backed by Node 26 built-in node:sqlite
// Used by automated integration tests and local preview server (`dev-preview.mjs`).

function normalizeD1PositionalSql(sql: string): string {
  // SQLite supports ?1, ?2 positional parameters natively!
  return sql
}

class SqlitePreparedStatementAdapter implements D1PreparedStatementLike {
  readonly #db: DatabaseSync
  readonly #sql: string
  readonly #params: readonly unknown[]

  constructor(db: DatabaseSync, sql: string, params: readonly unknown[] = []) {
    this.#db = db
    this.#sql = normalizeD1PositionalSql(sql)
    this.#params = params
  }

  bind(...values: unknown[]): D1PreparedStatementLike {
    return new SqlitePreparedStatementAdapter(this.#db, this.#sql, values)
  }

  belongsTo(db: DatabaseSync): boolean {
    return this.#db === db
  }

  // D1 reports all rows affected by the statement, including triggers and foreign-key cascades.
  private totalChanges(): number {
    const row = this.#db.prepare('SELECT total_changes() AS count').get()
    return Number(row?.count ?? 0)
  }

  executeBatchStatement(): D1BatchResult {
    const before = this.totalChanges()
    const rows = this.#db.prepare(this.#sql).all(...(this.#params as never[])) as Record<
      string,
      unknown
    >[]
    return { success: true, results: rows, meta: { changes: this.totalChanges() - before } }
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const stmt = this.#db.prepare(this.#sql)
    const row = stmt.get(...(this.#params as never[])) as Record<string, unknown> | undefined
    if (!row) return null
    if (colName) {
      return (row[colName] ?? null) as unknown as T | null
    }
    return row as T
  }

  async run(): Promise<D1RunResult> {
    const stmt = this.#db.prepare(this.#sql)
    const before = this.totalChanges()
    stmt.run(...(this.#params as never[]))
    return {
      success: true,
      meta: { changes: this.totalChanges() - before }
    }
  }

  async all<T = Record<string, unknown>>(): Promise<D1AllResult<T>> {
    const stmt = this.#db.prepare(this.#sql)
    const rows = stmt.all(...(this.#params as never[])) as unknown as T[]
    return { results: rows }
  }
}

export class LocalSqliteD1Adapter implements D1DatabaseLike {
  readonly #db: DatabaseSync

  constructor(filename = ':memory:') {
    this.#db = new DatabaseSync(filename)
  }

  applyMigrations(migrationsDir = join(import.meta.dirname, '../migrations')): void {
    const files = [
      '0001_init_control_plane.sql',
      '0002_admin_dashboard_ledger.sql',
      '0003_seat_activations_and_leases.sql',
      '0004_admin_audit_events.sql',
      '0005_seat_accounting_and_rule_objects.sql',
      '0006_admin_oauth.sql',
      '0007_billing_event_order.sql',
      '0008_sponsor_workspace.sql',
      '0009_sponsor_access_audit.sql',
      '0010_lead_intake.sql',
      '0011_pilot_accounts.sql',
      '0012_checkout_fulfilments.sql'
    ]
    this.#db.exec('CREATE TABLE IF NOT EXISTS clinarc_local_migrations (name TEXT PRIMARY KEY)')
    for (const file of files) {
      const applied = this.#db
        .prepare('SELECT name FROM clinarc_local_migrations WHERE name = ?')
        .get(file)
      if (applied) continue
      const sql = readFileSync(join(migrationsDir, file), 'utf8')
      this.#db.exec('BEGIN IMMEDIATE')
      try {
        this.#db.exec(sql)
        this.#db.prepare('INSERT INTO clinarc_local_migrations (name) VALUES (?)').run(file)
        this.#db.exec('COMMIT')
      } catch (error) {
        this.#db.exec('ROLLBACK')
        throw error
      }
    }
  }

  prepare(query: string): D1PreparedStatementLike {
    return new SqlitePreparedStatementAdapter(this.#db, query)
  }

  async batch(statements: D1PreparedStatementLike[]): Promise<D1BatchResult[]> {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const results = statements.map((statement) => {
        if (
          !(statement instanceof SqlitePreparedStatementAdapter) ||
          !statement.belongsTo(this.#db)
        ) {
          throw new Error('Statement belongs to another D1 adapter')
        }
        return statement.executeBatchStatement()
      })
      this.#db.exec('COMMIT')
      return results
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  close(): void {
    this.#db.close()
  }
}

export class LocalMemoryR2BucketAdapter implements R2BucketLike {
  readonly #objects = new Map<
    string,
    {
      readonly bytes: Uint8Array
      readonly customMetadata?: Readonly<Record<string, string>>
    }
  >()

  async put(
    key: string,
    value: Uint8Array | ArrayBuffer | string,
    options?: {
      readonly httpMetadata?: { readonly contentType?: string }
      readonly customMetadata?: Record<string, string>
    }
  ): Promise<unknown> {
    let bytes: Uint8Array
    if (typeof value === 'string') {
      bytes = new TextEncoder().encode(value)
    } else if (value instanceof Uint8Array) {
      bytes = new Uint8Array(value)
    } else {
      bytes = new Uint8Array(value)
    }
    this.#objects.set(key, {
      bytes,
      customMetadata: options?.customMetadata ? { ...options.customMetadata } : undefined
    })
    return { key, size: bytes.byteLength }
  }

  async get(key: string): Promise<R2ObjectBodyLike | null> {
    const item = this.#objects.get(key)
    if (!item) return null
    const copy = new Uint8Array(item.bytes)
    return {
      key,
      size: copy.byteLength,
      customMetadata: item.customMetadata,
      async arrayBuffer(): Promise<ArrayBuffer> {
        return copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength)
      },
      async text(): Promise<string> {
        return new TextDecoder().decode(copy)
      }
    }
  }

  async delete(key: string): Promise<void> {
    this.#objects.delete(key)
  }

  async head(key: string): Promise<{ readonly key: string; readonly size: number } | null> {
    const item = this.#objects.get(key)
    if (!item) return null
    return { key, size: item.bytes.byteLength }
  }
}
