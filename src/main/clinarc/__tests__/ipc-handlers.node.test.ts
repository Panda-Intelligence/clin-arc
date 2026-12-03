import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CLINARC_IPC_CHANNELS } from '../../../shared/clinarc/ipc-contract.ts'
import { ClinArcMainCoordinator, registerClinArcIpcHandlers } from '../ipc-handlers.ts'
import { buildXlsxBuffer } from '../export/ooxml-qa-report-exporter.ts'

test('registerClinArcIpcHandlers wires all 4 IPC channels and runs full pre-check -> disposition -> OOXML QA & EDC export', () => {
  const registered = new Map<string, (_ev: unknown, payload: never) => unknown>()
  registerClinArcIpcHandlers((channel, listener) => {
    registered.set(channel, listener)
  }, new ClinArcMainCoordinator())

  assert.equal(registered.has(CLINARC_IPC_CHANNELS.runPreCheck), true)
  assert.equal(registered.has(CLINARC_IPC_CHANNELS.recordDisposition), true)
  assert.equal(registered.has(CLINARC_IPC_CHANNELS.exportQaReport), true)
  assert.equal(registered.has(CLINARC_IPC_CHANNELS.exportEdcDraft), true)

  const root = mkdtempSync(join(tmpdir(), 'clinarc-ipc-'))
  const srcDir = join(root, 'src')
  const outDir = join(root, 'out')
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

  const runHandler = registered.get(CLINARC_IPC_CHANNELS.runPreCheck)!
  const snap = runHandler(null, {
    sessionId: 'sess-1',
    outputDir: outDir,
    actorAlias: 'reviewer.1',
    sources: [
      { documentId: 'P1', role: 'PROTOCOL', filePath: protoPath },
      { documentId: 'S1', role: 'SOA', filePath: soaPath },
      { documentId: 'I1', role: 'ICF', filePath: icfPath }
    ]
  } as never) as { findings: Array<{ findingId: string }> }

  assert.ok(snap.findings.length >= 2)

  const dispHandler = registered.get(CLINARC_IPC_CHANNELS.recordDisposition)!
  dispHandler(null, {
    sessionId: 'sess-1',
    findingId: snap.findings[0].findingId,
    action: 'ACCEPT_CONFLICT',
    rationale: 'Verified conflict.',
    actorAlias: 'reviewer.1'
  } as never)

  const qaOut = registered.get(CLINARC_IPC_CHANNELS.exportQaReport)!(null, {
    sessionId: 'sess-1',
    actorAlias: 'reviewer.1'
  } as never) as { exportedFiles: string[] }
  assert.ok(qaOut.exportedFiles.some((f) => f.endsWith('.docx') && existsSync(f)))
  assert.ok(qaOut.exportedFiles.some((f) => f.endsWith('.xlsx') && existsSync(f)))

  const edcOut = registered.get(CLINARC_IPC_CHANNELS.exportEdcDraft)!(null, {
    sessionId: 'sess-1',
    studyOid: 'ONC-IPC-01'
  } as never) as { exportedFiles: string[] }
  assert.equal(edcOut.exportedFiles.length, 4)
})
