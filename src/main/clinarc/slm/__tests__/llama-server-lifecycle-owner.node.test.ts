import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  LlamaServerLifecycleOwner,
  verifyGgufWeightsFile
} from '../llama-server-lifecycle-owner.ts'

function createSyntheticGgufBuffer(
  version = 3,
  payloadText = 'clinarc-q8_0-mock-weights-tensor-block'
): {
  readonly buf: Buffer
  readonly sha256: string
} {
  const header = Buffer.alloc(24)
  header.write('GGUF', 0, 'ascii')
  header.writeUInt32LE(version, 4)
  header.writeBigUInt64LE(1n, 8) // tensor_count
  header.writeBigUInt64LE(0n, 16) // metadata_kv_count
  const payload = Buffer.alloc(128, payloadText)
  const buf = Buffer.concat([header, payload])
  const sha256 = createHash('sha256').update(buf).digest('hex')
  return { buf, sha256 }
}

/**
 * Writes a real OS child executable that validates loopback CLI flags & sanitized env,
 * writes a readiness marker in its working directory (works even in socket-restricted CI sandboxes),
 * and optionally ignores SIGTERM to test SIGKILL escalation.
 */
function writeMockLlamaServerExecutable(
  dir: string,
  options?: { readonly filename?: string; readonly ignoreSigterm?: boolean }
): string {
  const filename = options?.filename ?? 'mock-llama-server'
  const ignoreSigterm = Boolean(options?.ignoreSigterm)
  const binPath = join(dir, filename)
  const script = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const hostIdx = args.indexOf('--host');
const portIdx = args.indexOf('--port');
const host = hostIdx >= 0 ? args[hostIdx + 1] : '';
const port = portIdx >= 0 ? Number(args[portIdx + 1]) : 0;

if (process.env.HF_TOKEN || process.env.OPENAI_API_KEY || process.env.AWS_SECRET_ACCESS_KEY) {
  console.error('LEAKED_CLOUD_SECRET_INTO_CHILD_ENV');
  process.exit(99);
}
if (host !== '127.0.0.1') {
  console.error('NON_LOOPBACK_BIND_FORBIDDEN:' + host);
  process.exit(98);
}
if (!args.includes('--no-webui')) {
  console.error('MISSING_NO_WEBUI_FLAG');
  process.exit(97);
}
if (process.env.NO_PROXY !== '*') {
  console.error('MISSING_NO_PROXY_ENV');
  process.exit(96);
}

const readyFile = path.join(process.cwd(), 'mock-ready-' + port + '.json');
fs.writeFileSync(readyFile, JSON.stringify({ pid: process.pid, port, args }));

const timer = setInterval(() => {}, 5000);
process.on('SIGTERM', () => {
  if (${ignoreSigterm ? 'true' : 'false'}) {
    return; // Simulate hung process to verify SIGKILL escalation
  }
  clearInterval(timer);
  try { fs.unlinkSync(readyFile); } catch {}
  process.exit(0);
});
`
  writeFileSync(binPath, script, 'utf8')
  chmodSync(binPath, 0o755)
  return binPath
}

function createMarkerBackedHealthFetch(stateDir: string, port: number): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input)
    const markerPath = join(stateDir, `mock-ready-${port}.json`)
    if (url.endsWith(`:${port}/health`) && existsSync(markerPath)) {
      const info = JSON.parse(readFileSync(markerPath, 'utf8')) as { pid: number }
      try {
        process.kill(info.pid, 0)
        return new Response(JSON.stringify({ status: 'ok', pid: info.pid }), { status: 200 })
      } catch {
        return new Response('dead', { status: 503 })
      }
    }
    return new Response('not ready', { status: 503 })
  }) as typeof fetch
}

test('verifyGgufWeightsFile validates GGUF header, constant-time SHA-256, stat cache, and tamper invalidation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clinarc-gguf-verify-'))
  try {
    const ggufPath = join(dir, 'clinarc-slm-4b-mvp-rc-q8_0.gguf')
    const { buf, sha256 } = createSyntheticGgufBuffer(3)
    writeFileSync(ggufPath, buf)

    const cache = new Map()
    const ok1 = await verifyGgufWeightsFile(ggufPath, sha256.toUpperCase(), cache)
    assert.equal(ok1.ok, true)
    assert.equal(ok1.ggufVersion, 3)
    assert.equal(ok1.fromStatCache, false)

    // Second check with unchanged stat hits fast cache
    const ok2 = await verifyGgufWeightsFile(ggufPath, sha256, cache)
    assert.equal(ok2.ok, true)
    assert.equal(ok2.fromStatCache, true)

    // Wrong SHA-256 fails closed
    const badSha = await verifyGgufWeightsFile(ggufPath, '0'.repeat(64), cache)
    assert.equal(badSha.ok, false)
    assert.equal(badSha.failureCode, 'SHA256_MISMATCH')

    // Tampered file with updated mtime invalidates cache and fails SHA-256
    const tampered = Buffer.from(buf)
    tampered[tampered.length - 1] ^= 0xff
    writeFileSync(ggufPath, tampered)
    const future = new Date(Date.now() + 5_000)
    utimesSync(ggufPath, future, future)
    const afterTamper = await verifyGgufWeightsFile(ggufPath, sha256, cache)
    assert.equal(afterTamper.ok, false)
    assert.equal(afterTamper.failureCode, 'SHA256_MISMATCH')

    // Non-GGUF HTML error page fails header check before hashing
    const fakeHtmlPath = join(dir, 'corrupt.gguf')
    writeFileSync(
      fakeHtmlPath,
      '<!DOCTYPE html><html><body>404 Not Found padding bytes to exceed 64 bytes minimum check</body></html>'
    )
    const badMagic = await verifyGgufWeightsFile(fakeHtmlPath, sha256)
    assert.equal(badMagic.ok, false)
    assert.equal(badMagic.failureCode, 'INVALID_GGUF_HEADER')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LlamaServerLifecycleOwner spawns loopback server, deduplicates concurrent starts, strips secrets, idle-evicts, and cleans up on dispose', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clinarc-llama-life-'))
  const prevHfToken = process.env.HF_TOKEN
  process.env.HF_TOKEN = 'hf_should_never_leak_into_llama_server'
  try {
    const port = 18480
    const stateDir = join(dir, 'state')
    const binPath = writeMockLlamaServerExecutable(dir)
    const ggufPath = join(dir, 'model.gguf')
    const { buf, sha256 } = createSyntheticGgufBuffer(3)
    writeFileSync(ggufPath, buf)

    const owner = new LlamaServerLifecycleOwner({
      storageDir: stateDir,
      binaryPath: binPath,
      ggufPath,
      expectedSha256: sha256,
      port,
      idleTimeoutMs: 180,
      healthPollIntervalMs: 30,
      fetchFn: createMarkerBackedHealthFetch(stateDir, port)
    })

    // Single-flight concurrent start returns the exact same PID
    const [s1, s2] = await Promise.all([owner.ensureRunning(), owner.ensureRunning()])
    assert.equal(s1.state, 'RUNNING')
    assert.equal(s1.pid, s2.pid)
    assert.ok(s1.pid && s1.pid > 1)
    assert.equal(s1.weightsVerified, true)
    assert.equal(existsSync(join(stateDir, 'llama-server.lease.json')), true)

    // Wait for idle auto-eviction (180ms) to free laptop RAM/VRAM
    await new Promise((r) => setTimeout(r, 340))
    const evicted = owner.getSnapshot()
    assert.equal(evicted.state, 'IDLE_EVICTED')
    assert.equal(evicted.pid, null)
    assert.equal(existsSync(join(stateDir, 'llama-server.lease.json')), false)

    // Lazy wake-up on next finding check
    const woken = await owner.ensureRunning()
    assert.equal(woken.state, 'RUNNING')
    assert.ok(woken.pid && woken.pid !== s1.pid)
    const wokenPid = woken.pid!

    // Graceful dispose stops child and deletes lease
    await owner.dispose()
    assert.equal(owner.getSnapshot().state, 'STOPPED')
    assert.equal(existsSync(join(stateDir, 'llama-server.lease.json')), false)
    assert.throws(() => process.kill(wokenPid, 0), /ESRCH/)
  } finally {
    if (prevHfToken === undefined) delete process.env.HF_TOKEN
    else process.env.HF_TOKEN = prevHfToken
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LlamaServerLifecycleOwner escalates SIGTERM -> SIGKILL when a hung child ignores SIGTERM', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clinarc-llama-sigkill-'))
  try {
    const port = 18481
    const stateDir = join(dir, 'state')
    const binPath = writeMockLlamaServerExecutable(dir, {
      filename: 'hung-llama-server',
      ignoreSigterm: true
    })
    const ggufPath = join(dir, 'model.gguf')
    const { buf, sha256 } = createSyntheticGgufBuffer(3)
    writeFileSync(ggufPath, buf)

    const owner = new LlamaServerLifecycleOwner({
      storageDir: stateDir,
      binaryPath: binPath,
      ggufPath,
      expectedSha256: sha256,
      port,
      gracefulStopTimeoutMs: 150,
      healthPollIntervalMs: 30,
      fetchFn: createMarkerBackedHealthFetch(stateDir, port)
    })

    const snap = await owner.ensureRunning()
    assert.equal(snap.state, 'RUNNING')
    const hungPid = snap.pid!

    await owner.stop()
    await new Promise((r) => setTimeout(r, 80))
    assert.equal(owner.getSnapshot().state, 'STOPPED')
    assert.throws(() => process.kill(hungPid, 0), /ESRCH/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LlamaServerLifecycleOwner reaps orphaned llama-server from stale lease while protecting recycled unrelated PIDs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clinarc-llama-orphan-'))
  try {
    const port = 18482
    const stateDir = join(dir, 'state')
    mkdirSync(stateDir, { recursive: true })
    const binPath = writeMockLlamaServerExecutable(dir, { filename: 'llama-server-mock' })
    const ggufPath = join(dir, 'model.gguf')
    const { buf, sha256 } = createSyntheticGgufBuffer(3)
    writeFileSync(ggufPath, buf)

    // Simulate a prior crashed Electron session by spawning a live orphan process & writing a stale lease
    const orphan = spawn(binPath, ['--host', '127.0.0.1', '--port', String(port), '--no-webui'], {
      cwd: stateDir,
      env: { ...process.env, NO_PROXY: '*' },
      stdio: 'ignore'
    })
    assert.ok(orphan.pid)
    const leasePath = join(stateDir, 'llama-server.lease.json')

    // Case 1: Recycled PID belonging to an unrelated process ("postgres") MUST NOT be killed!
    writeFileSync(
      leasePath,
      JSON.stringify({
        schemaVersion: 1,
        pid: orphan.pid,
        port,
        binaryBasename: 'llama-server-mock',
        modelSha256: sha256,
        startedAtIso: new Date().toISOString()
      })
    )
    const guardedOwner = new LlamaServerLifecycleOwner({
      storageDir: stateDir,
      inspectPidCommandFn: () => '/usr/local/bin/postgres'
    })
    const reapedWrong = await guardedOwner.reapOrphanedServerFromLease()
    assert.equal(reapedWrong, false)
    process.kill(orphan.pid, 0)

    // Case 2: Command matches `llama-server-mock` -> cleanly reaped!
    writeFileSync(
      leasePath,
      JSON.stringify({
        schemaVersion: 1,
        pid: orphan.pid,
        port,
        binaryBasename: 'llama-server-mock',
        modelSha256: sha256,
        startedAtIso: new Date().toISOString()
      })
    )
    const realOwner = new LlamaServerLifecycleOwner({
      storageDir: stateDir,
      inspectPidCommandFn: () => 'node /tmp/llama-server-mock'
    })
    const reapedRight = await realOwner.reapOrphanedServerFromLease()
    assert.equal(reapedRight, true)
    await new Promise((r) => setTimeout(r, 80))
    assert.throws(() => process.kill(orphan.pid!, 0), /ESRCH/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
