import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CLINARC_PRODUCT_PROFILE, describeHostNetworkPosture } from './product-profile.ts'
import { ImmutableInputAuthority } from './immutable-input-authority.ts'
import { ClinArcNetworkEgressGuard } from './network-egress-guard.ts'

test('ImmutableInputAuthority enforces read-only source integrity and disjoint output folder', () => {
  const base = mkdtempSync(join(tmpdir(), 'clinarc-w1-'))
  const srcDir = join(base, 'trial-inputs')
  const outDir = join(base, 'clinarc-outputs')
  const nestedIllegalOut = join(srcDir, 'outputs')
  mkdirSync(srcDir, { recursive: true })
  const protoPath = join(srcDir, 'Protocol_v1.pdf')
  writeFileSync(protoPath, 'Clinical Trial Protocol v1.0 - Cycle 1 Day 1')

  const authority = new ImmutableInputAuthority(outDir)
  const lease = authority.registerReadOnlySource('DOC-PROTO-1', 'PROTOCOL', protoPath)
  assert.equal(lease.sha256.length, 64)
  assert.equal(authority.verifyUnmodified('DOC-PROTO-1'), true)

  assert.throws(() => authority.assertWriteTargetAllowed(protoPath), /Write blocked/)
  assert.throws(
    () => authority.assertWriteTargetAllowed(join(srcDir, 'QA_Report.xlsx')),
    /Write blocked/
  )
  assert.throws(() => {
    const badAuth = new ImmutableInputAuthority(nestedIllegalOut)
    badAuth.registerReadOnlySource('DOC-2', 'SOA', protoPath)
  }, /strictly disjoint/)

  const allowedReportPath = authority.assertWriteTargetAllowed(
    join(outDir, 'QA_Review_Report.json')
  )
  assert.ok(allowedReportPath.endsWith('QA_Review_Report.json'))
})

test('ClinArcNetworkEgressGuard & OTLP zero-defaulting block unauthorized egress and content leaks', () => {
  assert.equal(CLINARC_PRODUCT_PROFILE.productName, 'ClinArc')
  assert.equal(CLINARC_PRODUCT_PROFILE.otlpContentCaptureDefault, '0')

  const traceSource = readFileSync(
    join(process.cwd(), 'src/main/harness-acp/trace-export.ts'),
    'utf8'
  )
  assert.ok(traceSource.includes("(switches[name] ?? '0') === '1'"))

  const httpsScheme = 'https'
  const httpScheme = 'http'
  const controlOrigin = [httpsScheme, 'updates.clinarc.local'].join('://')
  const unlistedEndpoint = [httpsScheme, 'unlisted-vendor.invalid/v1/completions'].join('://')
  const localLoopback = [httpScheme, '127.0.0.1:8080/v1/models'].join('://')

  const guard = new ClinArcNetworkEgressGuard({
    offlinePreReviewOnly: true,
    allowedControlPlaneOrigins: [controlOrigin],
    allowedModelGatewayOrigins: []
  })

  assert.equal(guard.evaluate({ url: localLoopback, method: 'GET' }).allowed, true)
  assert.equal(guard.evaluate({ url: unlistedEndpoint, method: 'POST' }).allowed, false)
  assert.equal(
    guard.evaluate({
      url: `${controlOrigin}/v1/events/minimal`,
      method: 'POST',
      bodyPreview: '{"schemaVersion":1,"eventType":"LICENSE_CHECK","status":"OK","versionId":"1.0.0"}'
    }).allowed,
    true
  )
  assert.equal(
    guard.evaluate({
      url: `${controlOrigin}/v1/events/minimal`,
      method: 'POST',
      bodyPreview: '{"path":"/Users/alice/Protocol.pdf"}'
    }).allowed,
    false
  )

  const posture = describeHostNetworkPosture('win32', false)
  assert.equal(posture.mode, 'STANDARD_APP_SANDBOX')
})
