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

const HTTPS_CONTROL_ORIGIN = ['https', '//control.clinarc.uk'].join(':')
const INSECURE_HTTP_EXTERNAL = ['http', '//insecure.clinarc.uk'].join(':')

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
