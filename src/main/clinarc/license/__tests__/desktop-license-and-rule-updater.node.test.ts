import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  MinimalControlPlaneService,
  generatePinnedEd25519KeyPairPem
} from '../../../../../cloud-control-plane/src/control-plane-core.ts'
import { createControlPlaneWorker } from '../../../../../cloud-control-plane/src/worker.ts'
import { CLINARC_IPC_CHANNELS } from '../../../../shared/clinarc/ipc-contract.ts'
import { ClinArcMainCoordinator, registerClinArcIpcHandlers } from '../../ipc-handlers.ts'
import { readBuildConfig, resolveLicensing } from '../../../build-config.ts'
import { DesktopLicenseAndRuleUpdater } from '../desktop-license-and-rule-updater.ts'

const HTTPS_CONTROL_ORIGIN = ['https', '//control.clinarc.uk'].join(':')
const INSECURE_HTTP_EXTERNAL = ['http', '//insecure.clinarc.uk'].join(':')

test('pilot build fixes the issuer and key, locks unactivated writes and preserves demo access', async () => {
  const key = generatePinnedEd25519KeyPairPem()
  const resolve = (pem?: string): ReturnType<typeof resolveLicensing> =>
    resolveLicensing(readBuildConfig(pem ? { MAIN_VITE_CLINARC_PUBLIC_KEY_PEM: pem } : {}))
  assert.throws(() => resolve(key.privateKeyPem), /public key/i)
  assert.equal(resolve().mode, 'EVALUATION')
  const licensed = resolve(key.publicKeyPem)
  const policy = {
    enforceActivationGate: true,
    pinnedControlPlaneOrigin: licensed.controlPlaneOrigin,
    pinnedPublicKeyPem: licensed.publicKeyPem
  }
  const dir = mkdtempSync(join(tmpdir(), 'clinarc-pilot-'))
  try {
    let networkRequests = 0
    const coordinator = new ClinArcMainCoordinator({
      sessionIndexDir: dir,
      ...policy,
      fetchFn: async () => {
        networkRequests++
        throw new Error('Unexpected network request.')
      }
    })
    const status = coordinator.getLicenseStatus()
    assert.equal(status.controlPlaneOrigin, 'https://app.clinarc.io')
    assert.equal(status.entitledForPreCheck, false)
    assert.equal(status.readOnlyDegraded, true)
    assert.throws(
      () =>
        coordinator.recordDisposition({
          sessionId: 'review',
          findingId: '1',
          action: 'DEFER_WITH_NOTE',
          actorAlias: 'reviewer',
          rationale: 'review'
        }),
      /READ_ONLY/
    )
    await assert.rejects(
      coordinator.activateSeat({
        activationCode: 'CLINARC-ACT-AAAA-BBBB-CCCC',
        controlPlaneOrigin: HTTPS_CONTROL_ORIGIN
      }),
      /configured control-plane origin/
    )
    await assert.rejects(
      coordinator.syncRulePackUpdate({ controlPlaneOrigin: HTTPS_CONTROL_ORIGIN }),
      /configured control-plane origin/
    )
    assert.equal(networkRequests, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Desktop seat activation, 72h Ed25519 offline lease persistence, expired read-only degradation, and signed rule-pack hot-update work end-to-end', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clinarc-w8-license-'))
  try {
    const srcDir = join(root, 'sources')
    const outDir = join(root, 'out')
    const sessionDir = join(root, 'sessions')
    const licenseDir = join(root, 'license')
    mkdirSync(srcDir, { recursive: true })
    mkdirSync(outDir, { recursive: true })

    // Create sample clinical inputs
    const protoPath = join(srcDir, 'proto.md')
    const soaPath = join(srcDir, 'soa.csv')
    writeFileSync(
      protoPath,
      'Synopsis\n\nAge >= 18 years.\n\nEligibility\n\nAge > 18 years.\n',
      'utf8'
    )
    writeFileSync(soaPath, 'Procedure,Screening,C1D1\nVital Signs,X,X\n', 'utf8')

    // 1. Set up isolated cloud control plane with pinned Ed25519 key pair
    let simulatedNowSec = Math.floor(Date.now() / 1000)
    const keys = generatePinnedEd25519KeyPairPem()
    const cpService = new MinimalControlPlaneService({
      ed25519PrivateKeyPem: keys.privateKeyPem
    })
    cpService.upsertSubscriptionDirect({
      subscriptionId: 'sub_uk_imperial_ctu_01',
      customerId: 'cus_uk_imperial',
      status: 'active',
      currentPeriodEndSec: simulatedNowSec + 24 * 3600 // valid for 24h, +72h offline grace
    })
    const minted = cpService.issueSeatActivationCode({
      subscriptionId: 'sub_uk_imperial_ctu_01',
      maxSeats: 3,
      ttlDays: 30,
      nowSec: simulatedNowSec
    })

    // Also sign and publish an updated rule pack v1.2.0 on the control plane
    const basePackRaw = readFileSync(
      join(process.cwd(), 'resources/clinarc-rules/core-consistency-v1.json'),
      'utf8'
    )
    const upgradedPackObj = {
      ...JSON.parse(basePackRaw),
      rulePackVersion: '1.2.0'
    }
    cpService.signRulePack('1.2.0', Buffer.from(JSON.stringify(upgradedPackObj, null, 2), 'utf8'), {
      channel: 'stable',
      signedAtSec: simulatedNowSec
    })

    const worker = createControlPlaneWorker(cpService)
    let simulateOfflineNetwork = false

    const mockFetch: typeof fetch = async (input, init) => {
      if (simulateOfflineNetwork) {
        throw new Error('ENETUNREACH: workstation is offline')
      }
      const req = new Request(String(input), init)
      return worker.fetch(req, {})
    }

    // 2. Wire desktop coordinator + IPC handlers
    const handlers = new Map<string, (_ev: unknown, payload: never) => unknown>()
    const coordinator = new ClinArcMainCoordinator({
      sessionIndexDir: sessionDir,
      licenseStorageDir: licenseDir,
      fetchFn: mockFetch,
      pinnedPublicKeyPem: keys.publicKeyPem,
      clockNowSec: () => simulatedNowSec
    })
    registerClinArcIpcHandlers((ch, fn) => handlers.set(ch, fn), coordinator)

    const invoke = async <T>(ch: string, payload?: unknown): Promise<T> => {
      const fn = handlers.get(ch)
      assert.ok(fn, `Missing IPC handler for ${ch}`)
      return (await fn({}, payload as never)) as T
    }

    // Initial state is UNACTIVATED using bundled v1.1.0 rule pack
    const initialStatus = await invoke<ReturnType<ClinArcMainCoordinator['getLicenseStatus']>>(
      CLINARC_IPC_CHANNELS.getLicenseStatus
    )
    assert.equal(initialStatus.entitlementMode, 'UNACTIVATED')
    assert.equal(initialStatus.activeRulePackVersion, '1.1.0')
    assert.equal(initialStatus.rulePackSource, 'bundled')

    // Reject non-HTTPS external control-plane origins via network egress guard
    await assert.rejects(
      () =>
        invoke(CLINARC_IPC_CHANNELS.activateSeat, {
          activationCode: minted.activationCode,
          controlPlaneOrigin: INSECURE_HTTP_EXTERNAL
        }),
      /HTTPS/
    )

    // 3. Redeem seat activation code over HTTPS control-plane origin
    const activated = await invoke<ReturnType<ClinArcMainCoordinator['getLicenseStatus']>>(
      CLINARC_IPC_CHANNELS.activateSeat,
      {
        activationCode: minted.activationCode,
        controlPlaneOrigin: HTTPS_CONTROL_ORIGIN
      }
    )
    assert.equal(activated.entitlementMode, 'ACTIVE')
    assert.equal(activated.entitledForPreCheck, true)
    assert.equal(activated.readOnlyDegraded, false)
    assert.equal(activated.subscriptionId, 'sub_uk_imperial_ctu_01')
    assert.equal(activated.seatsUsed, 1)
    assert.equal(activated.maxSeats, 3)

    // 4. Simulate cold restart: new ClinArcMainCoordinator reads & re-verifies Ed25519 lease from disk
    const restartedCoordinator = new ClinArcMainCoordinator({
      sessionIndexDir: sessionDir,
      licenseStorageDir: licenseDir,
      fetchFn: mockFetch,
      pinnedPublicKeyPem: keys.publicKeyPem,
      clockNowSec: () => simulatedNowSec
    })
    const restoredStatus = restartedCoordinator.getLicenseStatus()
    assert.equal(restoredStatus.entitlementMode, 'ACTIVE')
    assert.equal(restoredStatus.subscriptionId, 'sub_uk_imperial_ctu_01')

    // 5. Hot-update signed rule pack to v1.2.0 and run pre-check without restarting
    const syncOutcome = await invoke<
      Awaited<ReturnType<ClinArcMainCoordinator['syncRulePackUpdate']>>
    >(CLINARC_IPC_CHANNELS.syncRulePackUpdate, {
      controlPlaneOrigin: HTTPS_CONTROL_ORIGIN
    })
    assert.equal(syncOutcome.updated, true)
    assert.equal(syncOutcome.previousVersion, '1.1.0')
    assert.equal(syncOutcome.activeVersion, '1.2.0')
    assert.equal(syncOutcome.status.rulePackSource, 'hot-updated')

    const snapV12 = await invoke<ReturnType<ClinArcMainCoordinator['runPreCheck']>>(
      CLINARC_IPC_CHANNELS.runPreCheck,
      {
        sessionId: 'w8-session-v12',
        outputDir: outDir,
        actorAlias: 'reviewer.uk',
        sources: [
          { documentId: 'DOC-P', role: 'PROTOCOL', filePath: protoPath },
          { documentId: 'DOC-S', role: 'SOA', filePath: soaPath }
        ]
      }
    )
    assert.equal(snapV12.rulePackVersion, '1.2.0')
    assert.ok(snapV12.findings.some((f) => f.ruleId === 'CA-ELIGIBILITY-005'))

    // 6. Simulate offline air-gapped workstation inside 72h grace window (24h period + 36h = +60h)
    simulatedNowSec += 60 * 3600
    simulateOfflineNetwork = true
    const offlineRefresh = await invoke<
      Awaited<ReturnType<ClinArcMainCoordinator['refreshLicenseLease']>>
    >(CLINARC_IPC_CHANNELS.refreshLicenseLease)
    assert.equal(offlineRefresh.offlineFallback, true)
    assert.equal(offlineRefresh.status.entitlementMode, 'OFFLINE_GRACE')
    assert.equal(offlineRefresh.status.readOnlyDegraded, false)
    assert.ok((offlineRefresh.status.graceRemainingHours ?? 0) > 30)

    // Pre-check still runs cleanly during 72h offline grace!
    const snapGrace = coordinator.runPreCheck({
      sessionId: 'w8-session-grace',
      outputDir: join(root, 'out-grace'),
      actorAlias: 'reviewer.uk',
      sources: [{ documentId: 'DOC-P2', role: 'PROTOCOL', filePath: protoPath }]
    })
    assert.equal(snapGrace.rulePackVersion, '1.2.0')

    // 7. Advance clock past 72h offline grace window (+40h more -> past 24h + 72h = 96h)
    simulatedNowSec += 40 * 3600
    const expiredStatus = coordinator.getLicenseStatus()
    assert.equal(expiredStatus.entitlementMode, 'EXPIRED_READ_ONLY')
    assert.equal(expiredStatus.readOnlyDegraded, true)

    // New pre-check fails closed in read-only mode, while saved session loading remains open!
    assert.throws(
      () =>
        coordinator.runPreCheck({
          sessionId: 'w8-blocked',
          outputDir: join(root, 'out-blocked'),
          actorAlias: 'reviewer.uk',
          sources: [{ documentId: 'DOC-P3', role: 'PROTOCOL', filePath: protoPath }]
        }),
      /LICENSE_LEASE_EXPIRED_READ_ONLY/
    )
    const savedList = coordinator.listSessions()
    assert.ok(savedList.length >= 1)
    const loadedReadOnly = coordinator.loadSession({ stateFilePath: savedList[0].stateFilePath })
    assert.ok(loadedReadOnly.sessionId)

    // 8. Verify rule-pack tamper protection: corrupting hot-updated JSON reverts fail-safely to bundled v1.1.0
    const hotPackPath = join(licenseDir, 'rule-packs', 'core-consistency-1.2.0.json')
    writeFileSync(hotPackPath, '{"tampered":true}', 'utf8')
    const afterTamperStatus = coordinator.getLicenseStatus()
    assert.equal(afterTamperStatus.activeRulePackVersion, '1.1.0')
    assert.equal(afterTamperStatus.rulePackSource, 'bundled')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

async function createBoundLeaseFixture(): Promise<{
  root: string
  clock: { nowSec: number }
  network: { offline: boolean; refreshResponse?: () => Response }
  refreshBodies: unknown[]
  keys: ReturnType<typeof generatePinnedEd25519KeyPairPem>
  service: MinimalControlPlaneService
  subscriptionId: string
  code: ReturnType<MinimalControlPlaneService['issueSeatActivationCode']>
  updater: DesktopLicenseAndRuleUpdater
  adminPost: (path: string, body: unknown) => Promise<Response>
  activated: Awaited<ReturnType<DesktopLicenseAndRuleUpdater['activateSeat']>>
}> {
  const root = mkdtempSync(join(tmpdir(), 'clinarc-w11-bound-lease-'))
  const clock = { nowSec: Math.floor(Date.now() / 1000) }
  const network: { offline: boolean; refreshResponse?: () => Response } = { offline: false }
  const refreshBodies: unknown[] = []
  const keys = generatePinnedEd25519KeyPairPem()
  const service = new MinimalControlPlaneService({ ed25519PrivateKeyPem: keys.privateKeyPem })
  const subscriptionId = 'sub_w11_bound_lease'
  service.upsertSubscriptionDirect({
    subscriptionId,
    customerId: 'cus_w11_bound_lease',
    status: 'active',
    currentPeriodEndSec: clock.nowSec + 86400
  })
  const code = service.issueSeatActivationCode({
    subscriptionId,
    maxSeats: 1,
    nowSec: clock.nowSec
  })
  const worker = createControlPlaneWorker(service)
  const env = { CONTROL_PLANE_ADMIN_TOKEN: 'synthetic_w11_admin_token' }
  const updater = new DesktopLicenseAndRuleUpdater({
    storageDir: join(root, 'license'),
    bundledRulePackPath: join(process.cwd(), 'resources/clinarc-rules/core-consistency-v1.json'),
    pinnedPublicKeyPem: keys.publicKeyPem,
    enforceActivationGate: true,
    clockNowSec: () => clock.nowSec,
    fetchFn: async (input, init) => {
      const req = new Request(String(input), init)
      if (new URL(req.url).pathname === '/v1/licenses/refresh') {
        refreshBodies.push(await req.clone().json())
        if (network.offline) throw new Error('Synthetic offline transport')
        if (network.refreshResponse) return network.refreshResponse()
      }
      return worker.fetch(req, env)
    }
  })
  const adminPost = (path: string, body: unknown): Promise<Response> =>
    worker.fetch(
      new Request(`${HTTPS_CONTROL_ORIGIN}/v1/admin/${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${env.CONTROL_PLANE_ADMIN_TOKEN}`
        },
        body: JSON.stringify(body)
      }),
      env
    )
  try {
    const activated = await updater.activateSeat({
      activationCode: code.activationCode,
      controlPlaneOrigin: HTTPS_CONTROL_ORIGIN
    })
    assert.ok(activated.seatId)
    return {
      root,
      clock,
      network,
      refreshBodies,
      keys,
      service,
      subscriptionId,
      code,
      updater,
      adminPost,
      activated
    }
  } catch (error) {
    rmSync(root, { recursive: true, force: true })
    throw error
  }
}

test('Desktop bound refresh survives code revocation, rejects released seats, and never extends the cached offline deadline', async () => {
  const fixture = await createBoundLeaseFixture()
  const {
    updater,
    service,
    subscriptionId,
    code,
    activated,
    clock,
    network,
    refreshBodies,
    adminPost
  } = fixture
  try {
    const extendedPeriodEnd = clock.nowSec + 2 * 86400
    service.upsertSubscriptionDirect({
      subscriptionId,
      customerId: 'cus_w11_bound_lease',
      status: 'active',
      currentPeriodEndSec: extendedPeriodEnd
    })
    const refreshed = await updater.refreshLease()
    assert.equal(refreshed.offlineFallback, false)
    assert.equal(refreshed.status.validUntilIso, new Date(extendedPeriodEnd * 1000).toISOString())
    assert.deepEqual(refreshBodies[0], {
      subscriptionId,
      seatId: activated.seatId,
      deviceFingerprintSha256: updater.deviceFingerprintSha256
    })

    // Revoking a reusable code prevents future activations; existing seats retain renewal.
    const revoked = await adminPost('activations/revoke', { codePrefix: code.codePrefix })
    assert.equal(revoked.status, 200)
    assert.equal((await updater.refreshLease()).offlineFallback, false)

    const savedBeforeRelease = readFileSync(updater.stateFilePath, 'utf8')
    const released = await adminPost('seats/release', { seatId: activated.seatId })
    assert.equal(released.status, 200)
    service.upsertSubscriptionDirect({
      subscriptionId,
      customerId: 'cus_w11_bound_lease',
      status: 'active',
      currentPeriodEndSec: clock.nowSec + 30 * 86400
    })
    await assert.rejects(() => updater.refreshLease(), /SEAT_NOT_ACTIVE_REACTIVATE/)
    assert.equal(readFileSync(updater.stateFilePath, 'utf8'), savedBeforeRelease)
    assert.equal(updater.getStatus().validUntilIso, refreshed.status.validUntilIso)

    // The already signed cache remains usable only until its original grace deadline.
    clock.nowSec = extendedPeriodEnd + 72 * 3600 + 1
    network.offline = true
    const offline = await updater.refreshLease()
    assert.equal(offline.offlineFallback, true)
    assert.equal(offline.status.entitlementMode, 'EXPIRED_READ_ONLY')
    assert.equal(offline.status.readOnlyDegraded, true)
    assert.equal(readFileSync(updater.stateFilePath, 'utf8'), savedBeforeRelease)
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('Legacy or lost device binding requires reactivation without sending an anonymous refresh or deleting the valid lease', async () => {
  const fixture = await createBoundLeaseFixture()
  try {
    const { updater, refreshBodies, clock } = fixture
    const saved = readFileSync(updater.stateFilePath, 'utf8')
    const legacy = JSON.parse(saved) as { seatId?: string }
    delete legacy.seatId
    writeFileSync(updater.stateFilePath, JSON.stringify(legacy), { mode: 0o600 })
    await assert.rejects(() => updater.refreshLease(), /SEAT_BINDING_REQUIRED_REACTIVATE/)
    assert.equal(refreshBodies.length, 0)
    assert.equal(updater.getStatus().entitlementMode, 'ACTIVE')

    // A seat ID without its original per-install seed is also insufficient proof.
    writeFileSync(updater.stateFilePath, saved, { mode: 0o600 })
    rmSync(join(fixture.root, 'license', 'device-seed.bin'))
    await assert.rejects(() => updater.refreshLease(), /SEAT_BINDING_REQUIRED_REACTIVATE/)
    assert.equal(refreshBodies.length, 0)
    assert.equal(readFileSync(updater.stateFilePath, 'utf8'), saved)

    clock.nowSec += 86400 + 72 * 3600 + 1
    assert.equal(updater.getStatus().entitlementMode, 'EXPIRED_READ_ONLY')
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('Desktop refresh rejects a validly signed lease for another subscription and surfaces server binding refusal', async () => {
  const fixture = await createBoundLeaseFixture()
  try {
    const { updater, network, service, keys, clock } = fixture
    const saved = readFileSync(updater.stateFilePath, 'utf8')
    network.refreshResponse = () =>
      Response.json({
        lease: service.signLeasePayload('sub_unrelated', 'active', clock.nowSec + 90 * 86400, 72),
        publicKeyPem: keys.publicKeyPem
      })
    assert.equal((await updater.refreshLease()).offlineFallback, true)
    assert.equal(readFileSync(updater.stateFilePath, 'utf8'), saved)

    network.refreshResponse = () =>
      Response.json({ error: 'SEAT_BINDING_REQUIRED' }, { status: 400 })
    await assert.rejects(() => updater.refreshLease(), /SEAT_BINDING_REQUIRED_REACTIVATE/)
    assert.equal(readFileSync(updater.stateFilePath, 'utf8'), saved)
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('Admin default rule publication hot-updates the real desktop with eight complete versioned rules', async () => {
  const fixture = await createBoundLeaseFixture()
  try {
    const publication = await fixture.adminPost('rules/sign', {
      version: '2.0.0',
      channel: 'stable'
    })
    assert.equal(publication.status, 201)
    const sync = await fixture.updater.syncSignedRulePack()
    assert.equal(sync.updated, true)
    assert.equal(sync.activeVersion, '2.0.0')
    assert.equal(sync.ruleCount, 8)
    assert.equal(sync.status.rulePackSource, 'hot-updated')
    const pack = JSON.parse(readFileSync(fixture.updater.resolveActiveRulePackPath(), 'utf8')) as {
      rulePackVersion: string
      rules: Array<{ rulePackVersion: string }>
    }
    assert.equal(pack.rulePackVersion, '2.0.0')
    assert.ok(pack.rules.every((rule) => rule.rulePackVersion === '2.0.0'))
    const duplicate = await fixture.adminPost('rules/sign', { version: '2.0.0', channel: 'stable' })
    assert.equal(duplicate.status, 409)
    assert.equal(fixture.updater.getStatus().activeRulePackVersion, '2.0.0')
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})
