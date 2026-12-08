// ClinArc Desktop Local SLM Process Supervisor (`llama-server` Lifecycle, Streaming SHA-256 Gate & Exit Reaper)
// Enforces Master Plan v004 & v8 MVP RC Gate G5:
//   1. Streaming constant-memory GGUF v2/v3 header + constant-time SHA-256 verification before spawn
//   2. Strict 127.0.0.1 loopback-only binding (--host 127.0.0.1 --no-webui, sanitized child env)
//   3. Single-flight startup lock, /health readiness polling, and idle VRAM auto-eviction timer
//   4. Durable PID lease + command-verified orphan reaper across Force-Quit / crash restarts
//   5. Two-phase SIGTERM -> SIGKILL shutdown + synchronous process.once('exit') backstop

import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { createHash, timingSafeEqual } from 'node:crypto'
import {
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  closeSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { basename, join } from 'node:path'

const GGUF_MAGIC_ASCII = 'GGUF'
const SUPPORTED_GGUF_VERSIONS = new Set([2, 3])
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i

const SENSITIVE_ENV_PREFIXES = [
  'HF_TOKEN',
  'HUGGING_FACE_HUB_TOKEN',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'R2_SECRET_ACCESS_KEY',
  'CLOUDFLARE_API_TOKEN',
  'STRIPE_SECRET_KEY',
  'ED25519_PRIVATE_KEY'
] as const

export type ManagedSlmProcessState = 'STOPPED' | 'STARTING' | 'RUNNING' | 'IDLE_EVICTED' | 'ERROR'

export interface GgufVerificationOutcome {
  readonly ok: boolean
  readonly filePath: string
  readonly sizeBytes: number
  readonly ggufVersion: number | null
  readonly actualSha256: string | null
  readonly fromStatCache: boolean
  readonly failureCode?:
    | 'WEIGHTS_NOT_FOUND'
    | 'INVALID_EXPECTED_SHA256'
    | 'INVALID_GGUF_HEADER'
    | 'UNSUPPORTED_GGUF_VERSION'
    | 'SHA256_MISMATCH'
    | 'IO_ERROR'
  readonly error?: string
}

export interface ManagedSlmRuntimeSnapshot {
  readonly state: ManagedSlmProcessState
  readonly pid: number | null
  readonly endpointUrl: string
  readonly port: number
  readonly ggufPath: string | null
  readonly verifiedSha256: string | null
  readonly weightsVerified: boolean
  readonly startedAtIso: string | null
  readonly lastActivityAtMs: number | null
  readonly idleTimeoutMs: number
  readonly lastError: string | null
}

export interface LlamaServerLifecycleOptions {
  readonly storageDir: string
  readonly binaryPath?: string
  readonly ggufPath?: string
  readonly expectedSha256?: string
  readonly port?: number
  readonly contextSize?: number
  readonly threads?: number
  readonly extraArgs?: readonly string[]
  readonly startupTimeoutMs?: number
  readonly healthPollIntervalMs?: number
  readonly gracefulStopTimeoutMs?: number
  readonly idleTimeoutMs?: number
  readonly fetchFn?: typeof fetch
  readonly spawnFn?: (
    command: string,
    args: readonly string[],
    options: SpawnOptions
  ) => ChildProcess
  readonly inspectPidCommandFn?: (pid: number) => string | null
  readonly nowMs?: () => number
}

interface PersistedServerLease {
  readonly schemaVersion: 1
  readonly pid: number
  readonly port: number
  readonly binaryBasename: string
  readonly modelSha256: string
  readonly startedAtIso: string
}

interface VerifiedStatCacheEntry {
  readonly filePath: string
  readonly size: number
  readonly mtimeMs: number
  readonly ino: number
  readonly ggufVersion: number
  readonly sha256: string
}

function normalizeSha256(hex: string): string {
  return hex.trim().toLowerCase()
}

function constantTimeHexEquals(aHex: string, bHex: string): boolean {
  const a = normalizeSha256(aHex)
  const b = normalizeSha256(bHex)
  if (!SHA256_HEX_RE.test(a) || !SHA256_HEX_RE.test(b)) return false
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
}

function readGgufHeaderSync(filePath: string): { validMagic: boolean; version: number | null } {
  const fd = openSync(filePath, 'r')
  try {
    const header = Buffer.alloc(8)
    const bytesRead = readSync(fd, header, 0, 8, 0)
    if (bytesRead < 8) return { validMagic: false, version: null }
    const magic = header.subarray(0, 4).toString('ascii')
    if (magic !== GGUF_MAGIC_ASCII) return { validMagic: false, version: null }
    const version = header.readUInt32LE(4)
    return { validMagic: true, version }
  } finally {
    closeSync(fd)
  }
}

async function computeFileSha256Streaming(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath, { highWaterMark: 1024 * 1024 })
    stream.on('data', (chunk: Buffer | string) => hash.update(chunk))
    stream.on('error', (err) => reject(err))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

function defaultInspectPidCommand(pid: number): string | null {
  if (!Number.isInteger(pid) || pid <= 1) return null
  try {
    if (process.platform === 'win32') {
      const res = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
        encoding: 'utf8',
        timeout: 1500
      })
      return res.status === 0 ? res.stdout.trim() : null
    }
    const res = spawnSync('ps', ['-p', String(pid), '-o', 'comm='], {
      encoding: 'utf8',
      timeout: 1500
    })
    return res.status === 0 ? res.stdout.trim() : null
  } catch {
    return null
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    return code === 'EPERM'
  }
}

function buildSanitizedChildEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {}
  for (const [key, val] of Object.entries(baseEnv)) {
    if (val === undefined) continue
    const upper = key.toUpperCase()
    if (SENSITIVE_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))) {
      continue
    }
    clean[key] = val
  }
  clean.NO_PROXY = '*'
  clean.no_proxy = '*'
  clean.LLAMA_ARG_HOST = '127.0.0.1'
  clean.LLAMA_ARG_NO_WEBUI = '1'
  return clean
}

/**
 * Streams a `.gguf` weights file in 1 MiB chunks (~1 MiB constant RAM even on 4.61 GB `q8_0` files),
 * validates the `GGUF` magic header + v2/v3 version, and performs a constant-time SHA-256 check.
 */
export async function verifyGgufWeightsFile(
  filePath: string,
  expectedSha256: string,
  statCache?: Map<string, VerifiedStatCacheEntry>
): Promise<GgufVerificationOutcome> {
  const normalizedExpected = normalizeSha256(expectedSha256)
  if (!SHA256_HEX_RE.test(normalizedExpected)) {
    return {
      ok: false,
      filePath,
      sizeBytes: 0,
      ggufVersion: null,
      actualSha256: null,
      fromStatCache: false,
      failureCode: 'INVALID_EXPECTED_SHA256',
      error: 'Expected SHA-256 must be a 64-character hexadecimal digest.'
    }
  }

  if (!existsSync(filePath)) {
    return {
      ok: false,
      filePath,
      sizeBytes: 0,
      ggufVersion: null,
      actualSha256: null,
      fromStatCache: false,
      failureCode: 'WEIGHTS_NOT_FOUND',
      error: `GGUF model file does not exist: ${filePath}`
    }
  }

  try {
    const st = statSync(filePath)
    if (!st.isFile() || st.size < 64) {
      return {
        ok: false,
        filePath,
        sizeBytes: st.size,
        ggufVersion: null,
        actualSha256: null,
        fromStatCache: false,
        failureCode: 'INVALID_GGUF_HEADER',
        error: `GGUF file is too small (${st.size} bytes) or not a regular file.`
      }
    }

    const cached = statCache?.get(filePath)
    if (
      cached &&
      cached.size === st.size &&
      cached.mtimeMs === st.mtimeMs &&
      cached.ino === st.ino &&
      constantTimeHexEquals(cached.sha256, normalizedExpected)
    ) {
      return {
        ok: true,
        filePath,
        sizeBytes: st.size,
        ggufVersion: cached.ggufVersion,
        actualSha256: cached.sha256,
        fromStatCache: true
      }
    }

    const header = readGgufHeaderSync(filePath)
    if (!header.validMagic || header.version === null) {
      return {
        ok: false,
        filePath,
        sizeBytes: st.size,
        ggufVersion: null,
        actualSha256: null,
        fromStatCache: false,
        failureCode: 'INVALID_GGUF_HEADER',
        error: 'File does not start with valid GGUF magic bytes (0x47475546).'
      }
    }

    if (!SUPPORTED_GGUF_VERSIONS.has(header.version)) {
      return {
        ok: false,
        filePath,
        sizeBytes: st.size,
        ggufVersion: header.version,
        actualSha256: null,
        fromStatCache: false,
        failureCode: 'UNSUPPORTED_GGUF_VERSION',
        error: `Unsupported GGUF format version ${header.version} (expected v2 or v3).`
      }
    }

    const actualSha256 = await computeFileSha256Streaming(filePath)
    if (!constantTimeHexEquals(actualSha256, normalizedExpected)) {
      statCache?.delete(filePath)
      return {
        ok: false,
        filePath,
        sizeBytes: st.size,
        ggufVersion: header.version,
        actualSha256,
        fromStatCache: false,
        failureCode: 'SHA256_MISMATCH',
        error: `GGUF SHA-256 mismatch (expected ${normalizedExpected.slice(0, 12)}..., got ${actualSha256.slice(0, 12)}...).`
      }
    }

    statCache?.set(filePath, {
      filePath,
      size: st.size,
      mtimeMs: st.mtimeMs,
      ino: st.ino,
      ggufVersion: header.version,
      sha256: actualSha256
    })

    return {
      ok: true,
      filePath,
      sizeBytes: st.size,
      ggufVersion: header.version,
      actualSha256,
      fromStatCache: false
    }
  } catch (err) {
    return {
      ok: false,
      filePath,
      sizeBytes: 0,
      ggufVersion: null,
      actualSha256: null,
      fromStatCache: false,
      failureCode: 'IO_ERROR',
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export class LlamaServerLifecycleOwner {
  readonly #storageDir: string
  readonly #leasePath: string
  readonly #fetchFn: typeof fetch
  readonly #spawnFn: (
    command: string,
    args: readonly string[],
    options: SpawnOptions
  ) => ChildProcess
  readonly #inspectPidCommandFn: (pid: number) => string | null
  readonly #nowMs: () => number
  readonly #statCache = new Map<string, VerifiedStatCacheEntry>()

  #binaryPath: string | null
  #ggufPath: string | null
  #expectedSha256: string | null
  #port: number
  #contextSize: number
  #threads: number | undefined
  #extraArgs: readonly string[]
  #startupTimeoutMs: number
  #healthPollIntervalMs: number
  #gracefulStopTimeoutMs: number
  #idleTimeoutMs: number

  #state: ManagedSlmProcessState = 'STOPPED'
  #child: ChildProcess | null = null
  #verifiedSha256: string | null = null
  #startedAtIso: string | null = null
  #lastActivityAtMs: number | null = null
  #lastError: string | null = null
  #stderrRing: string[] = []
  #idleTimer: ReturnType<typeof setTimeout> | null = null
  #inflightStart: Promise<ManagedSlmRuntimeSnapshot> | null = null
  #exitHookRegistered = false
  #disposed = false

  readonly #syncProcessExitHandler = (): void => {
    const child = this.#child
    if (child && child.pid && child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGTERM')
      } catch {
        // Best-effort synchronous cleanup when Node/Electron exits abruptly
      }
    }
    this.#removeLeaseFileSafe()
  }

  constructor(options: LlamaServerLifecycleOptions) {
    const port = options.port ?? 8080
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      throw new Error(`Invalid loopback port for llama-server: ${port} (must be 1024..65535).`)
    }
    this.#storageDir = options.storageDir
    this.#leasePath = join(this.#storageDir, 'llama-server.lease.json')
    this.#binaryPath = options.binaryPath?.trim() || null
    this.#ggufPath = options.ggufPath?.trim() || null
    this.#expectedSha256 = options.expectedSha256?.trim() || null
    this.#port = port
    this.#contextSize = options.contextSize ?? 4096
    this.#threads = options.threads
    this.#extraArgs = options.extraArgs ?? []
    this.#startupTimeoutMs = options.startupTimeoutMs ?? 25_000
    this.#healthPollIntervalMs = options.healthPollIntervalMs ?? 150
    this.#gracefulStopTimeoutMs = options.gracefulStopTimeoutMs ?? 2_500
    this.#idleTimeoutMs = options.idleTimeoutMs ?? 10 * 60_000
    this.#fetchFn = options.fetchFn ?? globalThis.fetch
    this.#spawnFn = options.spawnFn ?? ((cmd, args, opts) => spawn(cmd, [...args], opts))
    this.#inspectPidCommandFn = options.inspectPidCommandFn ?? defaultInspectPidCommand
    this.#nowMs = options.nowMs ?? (() => Date.now())
  }

  get endpointUrl(): string {
    return ['http', `127.0.0.1:${this.#port}/v1`].join('://')
  }

  get isConfiguredForManagedSpawn(): boolean {
    return Boolean(this.#binaryPath && this.#ggufPath && this.#expectedSha256)
  }

  configure(patch: {
    readonly binaryPath?: string
    readonly ggufPath?: string
    readonly expectedSha256?: string
    readonly port?: number
    readonly idleTimeoutMs?: number
  }): void {
    if (patch.port !== undefined) {
      if (!Number.isInteger(patch.port) || patch.port < 1024 || patch.port > 65535) {
        throw new Error(`Invalid loopback port for llama-server: ${patch.port}`)
      }
      this.#port = patch.port
    }
    if (patch.binaryPath !== undefined) this.#binaryPath = patch.binaryPath.trim() || null
    if (patch.ggufPath !== undefined) {
      const nextPath = patch.ggufPath.trim() || null
      if (nextPath !== this.#ggufPath) this.#verifiedSha256 = null
      this.#ggufPath = nextPath
    }
    if (patch.expectedSha256 !== undefined) {
      const nextSha = patch.expectedSha256.trim() || null
      if (nextSha !== this.#expectedSha256) this.#verifiedSha256 = null
      this.#expectedSha256 = nextSha
    }
    if (patch.idleTimeoutMs !== undefined && patch.idleTimeoutMs > 0) {
      this.#idleTimeoutMs = patch.idleTimeoutMs
      this.#armIdleTimer()
    }
  }

  getSnapshot(): ManagedSlmRuntimeSnapshot {
    return {
      state: this.#state,
      pid: this.#child?.pid ?? null,
      endpointUrl: this.endpointUrl,
      port: this.#port,
      ggufPath: this.#ggufPath,
      verifiedSha256: this.#verifiedSha256,
      weightsVerified: this.#verifiedSha256 !== null,
      startedAtIso: this.#startedAtIso,
      lastActivityAtMs: this.#lastActivityAtMs,
      idleTimeoutMs: this.#idleTimeoutMs,
      lastError: this.#lastError
    }
  }

  async verifyConfiguredWeights(): Promise<GgufVerificationOutcome> {
    if (!this.#ggufPath) {
      return {
        ok: false,
        filePath: '',
        sizeBytes: 0,
        ggufVersion: null,
        actualSha256: null,
        fromStatCache: false,
        failureCode: 'WEIGHTS_NOT_FOUND',
        error: 'No GGUF model path configured.'
      }
    }
    if (!this.#expectedSha256) {
      return {
        ok: false,
        filePath: this.#ggufPath,
        sizeBytes: 0,
        ggufVersion: null,
        actualSha256: null,
        fromStatCache: false,
        failureCode: 'INVALID_EXPECTED_SHA256',
        error: 'Pinned expectedSha256 is required before loading GGUF weights.'
      }
    }
    const outcome = await verifyGgufWeightsFile(
      this.#ggufPath,
      this.#expectedSha256,
      this.#statCache
    )
    if (outcome.ok) {
      this.#verifiedSha256 = outcome.actualSha256
      this.#lastError = null
    } else {
      this.#verifiedSha256 = null
      this.#lastError = outcome.error ?? 'GGUF verification failed.'
    }
    return outcome
  }

  /**
   * Reaps any orphaned `llama-server` process left behind by a prior Force-Quit / crash,
   * strictly verifying the OS command basename matches the recorded binary before signaling.
   */
  async reapOrphanedServerFromLease(): Promise<boolean> {
    if (!existsSync(this.#leasePath)) return false
    let lease: PersistedServerLease | null = null
    try {
      lease = JSON.parse(readFileSync(this.#leasePath, 'utf8')) as PersistedServerLease
    } catch {
      this.#removeLeaseFileSafe()
      return false
    }
    this.#removeLeaseFileSafe()
    if (!lease || !Number.isInteger(lease.pid) || lease.pid <= 1 || lease.pid === process.pid) {
      return false
    }
    if (!isPidAlive(lease.pid)) return false

    const comm = this.#inspectPidCommandFn(lease.pid)
    if (!comm) return false
    const normComm = comm.toLowerCase()
    const expectedBase = basename(lease.binaryBasename || 'llama-server').toLowerCase()
    if (!normComm.includes(expectedBase) && !normComm.includes('llama-server')) {
      // PID was recycled by the OS for an unrelated process — never signal it!
      return false
    }

    try {
      process.kill(lease.pid, 'SIGTERM')
    } catch {
      return false
    }

    const deadline = Date.now() + Math.min(this.#gracefulStopTimeoutMs, 1_500)
    while (Date.now() < deadline) {
      if (!isPidAlive(lease.pid)) return true
      await new Promise((r) => setTimeout(r, 50))
    }

    if (isPidAlive(lease.pid)) {
      try {
        process.kill(lease.pid, 'SIGKILL')
      } catch {
        // already exited
      }
    }
    return true
  }

  touchActivity(): void {
    this.#lastActivityAtMs = this.#nowMs()
    if (this.#state === 'RUNNING') {
      this.#armIdleTimer()
    }
  }

  async ensureRunning(): Promise<ManagedSlmRuntimeSnapshot> {
    if (this.#disposed) {
      throw new Error('LlamaServerLifecycleOwner has been disposed.')
    }
    if (
      this.#state === 'RUNNING' &&
      this.#child &&
      this.#child.exitCode === null &&
      this.#child.signalCode === null
    ) {
      if (await this.#probeHealthOnce()) {
        this.touchActivity()
        return this.getSnapshot()
      }
      // Unhealthy child -> tear down cleanly before restarting
      await this.stop('STOPPED')
    }

    if (this.#inflightStart) {
      return this.#inflightStart
    }

    this.#inflightStart = this.#startInternal().finally(() => {
      this.#inflightStart = null
    })
    return this.#inflightStart
  }

  async stop(
    targetState: 'STOPPED' | 'IDLE_EVICTED' = 'STOPPED'
  ): Promise<ManagedSlmRuntimeSnapshot> {
    this.#clearIdleTimer()
    const child = this.#child
    this.#child = null

    if (child && child.exitCode === null && child.signalCode === null) {
      await new Promise<void>((resolve) => {
        let settled = false
        const finish = (): void => {
          if (settled) return
          settled = true
          clearTimeout(killTimer)
          resolve()
        }
        child.once('exit', finish)
        child.once('error', finish)

        const killTimer = setTimeout(() => {
          try {
            if (child.exitCode === null && child.signalCode === null) {
              child.kill('SIGKILL')
            }
          } catch {
            // ignore
          }
          setTimeout(finish, 100).unref()
        }, this.#gracefulStopTimeoutMs)
        killTimer.unref()

        try {
          child.kill('SIGTERM')
        } catch {
          finish()
        }
      })
    }

    this.#removeLeaseFileSafe()
    this.#unregisterProcessExitHook()
    this.#startedAtIso = null
    this.#state = targetState
    return this.getSnapshot()
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return
    this.#disposed = true
    await this.stop('STOPPED')
  }

  async #startInternal(): Promise<ManagedSlmRuntimeSnapshot> {
    if (!this.#binaryPath) {
      this.#state = 'ERROR'
      this.#lastError = 'Managed SLM binaryPath is not configured.'
      throw new Error(this.#lastError)
    }
    if (!existsSync(this.#binaryPath)) {
      this.#state = 'ERROR'
      this.#lastError = `llama-server binary not found at: ${this.#binaryPath}`
      throw new Error(this.#lastError)
    }

    this.#state = 'STARTING'
    this.#stderrRing = []

    await this.reapOrphanedServerFromLease()

    const verification = await this.verifyConfiguredWeights()
    if (!verification.ok || !verification.actualSha256) {
      this.#state = 'ERROR'
      throw new Error(verification.error ?? 'GGUF weights verification failed.')
    }

    const args: string[] = [
      '-m',
      verification.filePath,
      '--host',
      '127.0.0.1',
      '--port',
      String(this.#port),
      '-c',
      String(this.#contextSize),
      '--parallel',
      '1',
      '--no-webui'
    ]
    if (this.#threads && this.#threads > 0) {
      args.push('-t', String(this.#threads))
    }
    args.push(...this.#extraArgs)

    mkdirSync(this.#storageDir, { recursive: true })
    const child = this.#spawnFn(this.#binaryPath, args, {
      cwd: this.#storageDir,
      env: buildSanitizedChildEnv(),
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true
    })

    this.#child = child
    this.#registerProcessExitHook()

    child.stderr?.on('data', (chunk: Buffer | string) => {
      const line = String(chunk).trim()
      if (line) {
        this.#stderrRing.push(line.slice(0, 300))
        if (this.#stderrRing.length > 16) this.#stderrRing.shift()
      }
    })

    let earlyExitError: string | null = null
    const onUnexpectedExit = (code: number | null, sig: NodeJS.Signals | null): void => {
      if (this.#child === child) {
        this.#child = null
        this.#clearIdleTimer()
        this.#removeLeaseFileSafe()
        if (this.#state === 'STARTING' || this.#state === 'RUNNING') {
          this.#state = 'ERROR'
          const tail = this.#stderrRing.slice(-3).join(' | ')
          earlyExitError = `llama-server exited unexpectedly (code=${code}, signal=${sig})${tail ? `: ${tail}` : ''}`
          this.#lastError = earlyExitError
        }
      }
    }
    child.once('exit', onUnexpectedExit)
    child.once('error', (err) => {
      earlyExitError = `Failed to spawn llama-server: ${err.message}`
      this.#lastError = earlyExitError
      this.#state = 'ERROR'
    })

    if (child.pid) {
      const lease: PersistedServerLease = {
        schemaVersion: 1,
        pid: child.pid,
        port: this.#port,
        binaryBasename: basename(this.#binaryPath),
        modelSha256: verification.actualSha256,
        startedAtIso: new Date(this.#nowMs()).toISOString()
      }
      writeFileSync(this.#leasePath, JSON.stringify(lease, null, 2), 'utf8')
    }

    const deadline = Date.now() + this.#startupTimeoutMs
    while (Date.now() < deadline) {
      if (earlyExitError) {
        await this.stop('STOPPED')
        this.#state = 'ERROR'
        this.#lastError = earlyExitError
        throw new Error(earlyExitError)
      }
      if (await this.#probeHealthOnce()) {
        this.#state = 'RUNNING'
        this.#startedAtIso = new Date(this.#nowMs()).toISOString()
        this.#lastError = null
        this.touchActivity()
        return this.getSnapshot()
      }
      await new Promise((r) => setTimeout(r, this.#healthPollIntervalMs))
    }

    const timeoutTail = this.#stderrRing.slice(-3).join(' | ')
    const timeoutMsg = `llama-server failed to pass /health within ${this.#startupTimeoutMs}ms${timeoutTail ? `: ${timeoutTail}` : ''}`
    await this.stop('STOPPED')
    this.#state = 'ERROR'
    this.#lastError = timeoutMsg
    throw new Error(timeoutMsg)
  }

  async #probeHealthOnce(): Promise<boolean> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 1_500)
    timer.unref()
    try {
      const url = ['http', `127.0.0.1:${this.#port}/health`].join('://')
      const resp = await this.#fetchFn(url, {
        method: 'GET',
        signal: controller.signal
      })
      return resp.ok
    } catch {
      return false
    } finally {
      clearTimeout(timer)
    }
  }

  #armIdleTimer(): void {
    this.#clearIdleTimer()
    if (this.#idleTimeoutMs <= 0 || this.#state !== 'RUNNING') return
    this.#idleTimer = setTimeout(() => {
      if (this.#state === 'RUNNING') {
        void this.stop('IDLE_EVICTED')
      }
    }, this.#idleTimeoutMs)
    this.#idleTimer.unref()
  }

  #clearIdleTimer(): void {
    if (this.#idleTimer) {
      clearTimeout(this.#idleTimer)
      this.#idleTimer = null
    }
  }

  #registerProcessExitHook(): void {
    if (this.#exitHookRegistered) return
    process.on('exit', this.#syncProcessExitHandler)
    this.#exitHookRegistered = true
  }

  #unregisterProcessExitHook(): void {
    if (!this.#exitHookRegistered) return
    process.off('exit', this.#syncProcessExitHandler)
    this.#exitHookRegistered = false
  }

  #removeLeaseFileSafe(): void {
    try {
      if (existsSync(this.#leasePath)) {
        rmSync(this.#leasePath, { force: true })
      }
    } catch {
      // ignore cleanup error
    }
  }
}
