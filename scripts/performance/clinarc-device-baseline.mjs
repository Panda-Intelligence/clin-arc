import os from 'node:os'
import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'

const sampleBuf = Buffer.alloc(4 * 1024 * 1024, 'Protocol Cycle 1 Day 1 ± 2 days ')
const t0 = performance.now()
const digest = createHash('sha256').update(sampleBuf).digest('hex')
const shaMs = Number((performance.now() - t0).toFixed(2))

const report = {
  recordedAt: new Date().toISOString(),
  platform: os.platform(),
  arch: os.arch(),
  cpuModel: os.cpus()[0]?.model ?? 'unknown',
  cpuCores: os.cpus().length,
  totalMemGb: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
  nodeVersion: process.version,
  sha256Throughput4MbMs: shaMs,
  sampleDigestPrefix: digest.slice(0, 16)
}
console.log(JSON.stringify(report, null, 2))
