import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CLINARC_IPC_CHANNELS,
  type ClinArcEvidenceVerificationOutcome,
  type ClinArcExportOutcome,
  type ClinArcPreCheckSnapshot,
  type ClinArcSavedSessionSummary
} from '../../../shared/clinarc/ipc-contract.ts'
import { ClinArcMainCoordinator, registerClinArcIpcHandlers } from '../ipc-handlers.ts'
import { buildXlsxBuffer } from '../export/ooxml-qa-report-exporter.ts'

test('registerClinArcIpcHandlers supports native file dialogs, anchor previews, durable session recovery, and passphrase scrypt bundle verification', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clinarc-ipc-v2-'))
  const srcDir = join(root, 'src')
  const outDir = join(root, 'out')
  const indexDir = join(root, 'session-index')
  mkdirSync(srcDir, { recursive: true })

  const protoPath = join(srcDir, 'Protocol.txt')
  const soaPath = join(srcDir, 'SoA.xlsx')
  const icfPath = join(srcDir, 'ICF.txt')
  writeFileSync(protoPath, 'Age >= 18 years\n\nAge > 18 years')
  writeFileSync(
    soaPath,
    buildXlsxBuffer({
      sheetName: 'SoA',
      rows: [
        ['Procedure', 'C1D1 (±1 day)'],
        ['Tumor Biopsy', 'X']
      ]
    })
  )
  writeFileSync(icfPath, 'Standard blood collection.')

  const registered = new Map<string, (_ev: unknown, payload: never) => unknown>()
  const coordinator1 = new ClinArcMainCoordinator({ sessionIndexDir: indexDir })
  registerClinArcIpcHandlers(
    (channel, listener) => {
      registered.set(channel, listener)
    },
    coordinator1,
    {
      showOpenDialog: async (opts) => {
        if (opts.properties.includes('openDirectory')) {
          return { canceled: false, filePaths: [outDir] }
        }
        return { canceled: false, filePaths: [protoPath] }
      }
    }
  )

  // 1. Verify native file & output directory dialog IPC channels
  const pickedFile = (await registered.get(CLINARC_IPC_CHANNELS.pickClinicalFile)!(null, {
    role: 'PROTOCOL'
  } as never)) as { canceled: boolean; filePath: string | null }
  assert.equal(pickedFile.canceled, false)
  assert.equal(pickedFile.filePath, protoPath)

  const pickedDir = (await registered.get(CLINARC_IPC_CHANNELS.pickOutputDirectory)!(
    null,
    undefined as never
  )) as { canceled: boolean; directoryPath: string | null }
  assert.equal(pickedDir.canceled, false)
  assert.equal(pickedDir.directoryPath, outDir)

  // 2. Run pre-check and verify structured documentPreviews + cellRef anchors
  const snap = registered.get(CLINARC_IPC_CHANNELS.runPreCheck)!(null, {
    sessionId: 'sess-durable-01',
    outputDir: outDir,
    actorAlias: 'reviewer.1',
    sources: [
      { documentId: 'P1', role: 'PROTOCOL', filePath: protoPath },
      { documentId: 'S1', role: 'SOA', filePath: soaPath },
      { documentId: 'I1', role: 'ICF', filePath: icfPath }
    ]
  } as never) as ClinArcPreCheckSnapshot

  assert.ok(snap.findings.length >= 2)
  assert.equal(snap.documentPreviews?.length, 3)
  const soaPreview = snap.documentPreviews?.find((d) => d.role === 'SOA')
  assert.ok(soaPreview)
  assert.equal(soaPreview.tables[0]?.rows[0]?.cells[1]?.cellRef, 'R1C2')

  const biopsyFinding = snap.findings.find((f) => f.ruleId === 'CA-ICF-INVASIVE-004')
  assert.ok(biopsyFinding)
  assert.equal(biopsyFinding.anchors?.[0]?.documentRole, 'SOA')
  assert.equal(biopsyFinding.anchors?.[0]?.cellRef, 'R1C2')

  // 3. Record disposition and export QA report with user passphrase (scrypt + AES-256-GCM)
  registered.get(CLINARC_IPC_CHANNELS.recordDisposition)!(null, {
    sessionId: 'sess-durable-01',
    findingId: snap.findings[0].findingId,
    action: 'ACCEPT_CONFLICT',
    rationale: 'Verified conflict across Synopsis and Eligibility.',
    actorAlias: 'reviewer.1'
  } as never)

  assert.throws(() => {
    registered.get(CLINARC_IPC_CHANNELS.exportQaReport)!(null, {
      sessionId: 'sess-durable-01',
      actorAlias: 'reviewer.1',
      passphrase: 'short'
    } as never)
  }, /at least 8 characters/)

  const qaOut = registered.get(CLINARC_IPC_CHANNELS.exportQaReport)!(null, {
    sessionId: 'sess-durable-01',
    actorAlias: 'reviewer.1',
    passphrase: 'ClinArc-Pilot-Passphrase-2026!'
  } as never) as ClinArcExportOutcome

  assert.equal(qaOut.keyDerivation, 'scrypt-passphrase')
  assert.ok(qaOut.encryptedBundlePath && existsSync(qaOut.encryptedBundlePath))
  assert.ok(qaOut.exportedFiles.some((f) => f.endsWith('.docx') && existsSync(f)))
  assert.ok(qaOut.exportedFiles.some((f) => f.endsWith('.xlsx') && existsSync(f)))

  // Verify bundle succeeds with right passphrase and fails closed with wrong passphrase
  const verifiedOk = registered.get(CLINARC_IPC_CHANNELS.verifyEvidenceBundle)!(null, {
    bundlePath: qaOut.encryptedBundlePath!,
    passphrase: 'ClinArc-Pilot-Passphrase-2026!'
  } as never) as ClinArcEvidenceVerificationOutcome
  assert.equal(verifiedOk.valid, true)
  assert.equal(verifiedOk.eventCount, 3)
  assert.equal(verifiedOk.kdf, 'scrypt-n16384-r8-p1')

  const verifiedWrong = registered.get(CLINARC_IPC_CHANNELS.verifyEvidenceBundle)!(null, {
    bundlePath: qaOut.encryptedBundlePath!,
    passphrase: 'Wrong-Passphrase-9999!'
  } as never) as ClinArcEvidenceVerificationOutcome
  assert.equal(verifiedWrong.valid, false)

  // 4. Simulate cold restart with a brand-new ClinArcMainCoordinator instance and restore from disk
  const coordinator2 = new ClinArcMainCoordinator({ sessionIndexDir: indexDir })
  const savedList = coordinator2.listSessions() as readonly ClinArcSavedSessionSummary[]
  assert.equal(savedList.length, 1)
  assert.equal(savedList[0].sessionId, 'sess-durable-01')

  const restored = coordinator2.loadSession({ stateFilePath: savedList[0].stateFilePath })
  assert.equal(restored.sessionId, 'sess-durable-01')
  assert.equal(restored.findings[0].disposition, 'ACCEPT_CONFLICT')
  assert.equal(restored.eventCount, 3)

  // 5. Tampering with persisted event hash chain on disk must fail closed on loadSession
  const stateJson = JSON.parse(readFileSync(savedList[0].stateFilePath, 'utf8'))
  stateJson.reviewOwner.events[1].actorAlias = 'tampered.actor'
  writeFileSync(savedList[0].stateFilePath, JSON.stringify(stateJson, null, 2), 'utf8')
  assert.throws(() => {
    coordinator2.loadSession({ stateFilePath: savedList[0].stateFilePath })
  }, /Tampered review event chain/)

  const edcOut = registered.get(CLINARC_IPC_CHANNELS.exportEdcDraft)!(null, {
    sessionId: 'sess-durable-01',
    studyOid: 'ONC-IPC-01'
  } as never) as ClinArcExportOutcome
  assert.equal(edcOut.exportedFiles.length, 4)
})
