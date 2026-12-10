import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  readdirSync,
  rmSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { spawnSync } from 'node:child_process'
import { ClinArcSessionStore } from '../review/session-store.ts'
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
  const snap = (await registered.get(CLINARC_IPC_CHANNELS.runPreCheck)!(null, {
    sessionId: 'sess-durable-01',
    outputDir: outDir,
    actorAlias: 'reviewer.1',
    sources: [
      { documentId: 'P1', role: 'PROTOCOL', filePath: protoPath },
      { documentId: 'S1', role: 'SOA', filePath: soaPath },
      { documentId: 'I1', role: 'ICF', filePath: icfPath }
    ]
  } as never)) as ClinArcPreCheckSnapshot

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

  // Corruption is detected before untrusted checkpoint bytes reach the review UI.
  const database = new DatabaseSync(savedList[0].stateFilePath)
  database.exec('UPDATE checkpoint SET state=zeroblob(length(state))')
  database.close()
  assert.throws(
    () => coordinator2.loadSession({ stateFilePath: savedList[0].stateFilePath }),
    /authenticated/
  )

  const edcOut = registered.get(CLINARC_IPC_CHANNELS.exportEdcDraft)!(null, {
    sessionId: 'sess-durable-01',
    studyOid: 'ONC-IPC-01'
  } as never) as ClinArcExportOutcome
  assert.equal(edcOut.exportedFiles.length, 4)
})

test('EDC export refuses missing, empty, incomplete, or non-schedule SoA without fabricating files', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'clinarc-edc-negative-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cases = [
    { name: 'missing', expected: /EDC_SOA_REQUIRED/ },
    { name: 'empty', soa: '', expected: /EDC_SOA_PARSE_INCOMPLETE/ },
    {
      name: 'no-schedule',
      soa: 'A schedule will be provided separately.',
      expected: /EDC_SOA_FACTS_REQUIRED/
    },
    {
      name: 'unresolved-footnote',
      soa: buildXlsxBuffer({
        sheetName: 'SoA',
        rows: [
          ['Procedure', 'Screening'],
          ['Vital Signs', 'X*']
        ]
      }),
      expected: /EDC_SOA_PARSE_INCOMPLETE/
    }
  ]
  for (const item of cases) {
    const src = join(root, item.name, 'src')
    const out = join(root, item.name, 'out')
    mkdirSync(src, { recursive: true })
    const protocol = join(src, 'Protocol.txt')
    writeFileSync(protocol, 'Age >= 18 years')
    const sources: Array<{ documentId: string; role: 'PROTOCOL' | 'SOA'; filePath: string }> = [
      { documentId: 'P1', role: 'PROTOCOL', filePath: protocol }
    ]
    if (item.soa !== undefined) {
      const soa = join(src, Buffer.isBuffer(item.soa) ? 'SoA.xlsx' : 'SoA.txt')
      writeFileSync(soa, item.soa)
      sources.push({ documentId: 'S1', role: 'SOA', filePath: soa })
    }
    const coordinator = new ClinArcMainCoordinator({
      sessionIndexDir: join(root, item.name, 'index')
    })
    const run = coordinator.runPreCheck({
      sessionId: item.name,
      outputDir: out,
      actorAlias: 'reviewer',
      sources
    })
    assert.throws(
      () => coordinator.exportEdcDraft({ sessionId: item.name, studyOid: 'STUDY-1' }),
      item.expected
    )
    assert.deepEqual(
      readdirSync(run.outputDir).filter((file) => file.endsWith('.csv')),
      []
    )
  }
})

test('Source-backed EDC export preserves unknown timing and does not invent CRF fields or repeating status', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'clinarc-edc-provenance-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const src = join(root, 'src')
  const out = join(root, 'out')
  mkdirSync(src)
  const soa = join(src, 'SoA.xlsx')
  writeFileSync(
    soa,
    buildXlsxBuffer({
      sheetName: 'SoA',
      rows: [
        [
          'Procedure',
          'Screening',
          'C1D1',
          'Day 14 (±48 hours)',
          'Day 0 (±0 days)',
          'Days -28 to -1'
        ],
        ['Vital Signs', 'X', 'X', 'X', 'X', 'X']
      ]
    })
  )
  const coordinator = new ClinArcMainCoordinator({ sessionIndexDir: join(root, 'index') })
  coordinator.runPreCheck({
    sessionId: 'source-backed',
    outputDir: out,
    actorAlias: 'reviewer',
    sources: [{ documentId: 'S1', role: 'SOA', filePath: soa }]
  })
  const result = coordinator.exportEdcDraft({ sessionId: 'source-backed', studyOid: 'STUDY-1' })
  assert.equal(result.exportedFiles.length, 4)
  const rows = readFileSync(join(result.outputDir, 'Visits.csv'), 'utf8')
    .trim()
    .split(/\r?\n/)
    .slice(2)
    .map((line) => line.split(','))
  const visit = (label: string): string[] => rows.find((row) => row[2] === label)!
  assert.deepEqual(visit('Screening').slice(3, 6), ['', '', ''])
  assert.deepEqual(visit('C1D1').slice(3, 6), ['1', '', ''])
  assert.deepEqual(visit('Day 14 (±48 hours)').slice(3, 6), ['14', '2', '2'])
  assert.deepEqual(visit('Day 0 (±0 days)').slice(3, 6), ['0', '0', '0'])
  assert.deepEqual(visit('Days -28 to -1').slice(3, 6), ['', '', ''])
  for (const row of rows) assert.match(row[7], /^S1:sha256:[a-f0-9]{64}:P1:.*:R1C[2-6]:S1-F-/)
  const fieldLines = readFileSync(join(result.outputDir, 'Fields.csv'), 'utf8')
    .trim()
    .split(/\r?\n/)
  assert.equal(fieldLines.length, 2, 'SoA does not establish CRF questions or field types')
  const form = readFileSync(join(result.outputDir, 'Forms.csv'), 'utf8')
    .trim()
    .split(/\r?\n/)[2]
    .split(',')
  assert.equal(form[3], '', 'A repeating-form setting must not be invented')
})

test('One-sided windows remain in source text instead of being mirrored into opposite-side day margins', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'clinarc-edc-signed-window-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const src = join(root, 'src')
  const out = join(root, 'out')
  mkdirSync(src)
  const soa = join(src, 'SoA.xlsx')
  writeFileSync(
    soa,
    buildXlsxBuffer({
      sheetName: 'SoA',
      rows: [
        ['Procedure', 'Day 14 (-2/-1 days)', 'Day 14 (+2/+4 days)'],
        ['Vital Signs', 'X', 'X']
      ]
    })
  )
  const coordinator = new ClinArcMainCoordinator({ sessionIndexDir: join(root, 'index') })
  coordinator.runPreCheck({
    sessionId: 'signed-window',
    outputDir: out,
    actorAlias: 'reviewer',
    sources: [{ documentId: 'S1', role: 'SOA', filePath: soa }]
  })
  const result = coordinator.exportEdcDraft({ sessionId: 'signed-window', studyOid: 'STUDY-1' })
  const rows = readFileSync(join(result.outputDir, 'Visits.csv'), 'utf8')
    .trim()
    .split(/\r?\n/)
    .slice(2)
    .map((line) => line.split(','))
  assert.equal(rows.length, 2)
  for (const row of rows) {
    assert.deepEqual(row.slice(3, 6), ['14', '', ''])
    assert.equal(row[8], row[2])
  }
})

test('Real SoA cell semantics exclude negative marks, preserve optional activities, and reject unknown marks', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'clinarc-edc-cell-semantics-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const src = join(root, 'src')
  mkdirSync(src)
  const soa = join(src, 'SoA.xlsx')
  writeFileSync(
    soa,
    buildXlsxBuffer({
      sheetName: 'SoA',
      rows: [
        ['Procedure', 'Day 1'],
        ['Vital Signs', 'X'],
        ['Optional ECG', 'Optional'],
        ['No biopsy', 'No'],
        ['N/A procedure', 'N/A'],
        ['Unscheduled procedure', 'Not scheduled']
      ]
    })
  )
  const coordinator = new ClinArcMainCoordinator({ sessionIndexDir: join(root, 'index') })
  const out = join(root, 'out')
  const snapshot = coordinator.runPreCheck({
    sessionId: 'cells',
    outputDir: out,
    actorAlias: 'reviewer',
    sources: [{ documentId: 'S1', role: 'SOA', filePath: soa }]
  })
  assert.equal(snapshot.parseBlindSpots.length, 0)
  const result = coordinator.exportEdcDraft({ sessionId: 'cells', studyOid: 'STUDY-1' })
  const forms = readFileSync(join(result.outputDir, 'Forms.csv'), 'utf8')
  assert.ok(forms.includes('Vital Signs'))
  assert.ok(forms.includes('Optional ECG'))
  for (const excluded of ['No biopsy', 'N/A procedure', 'Unscheduled procedure'])
    assert.ok(!forms.includes(excluded))
  const matrixRows = readFileSync(join(result.outputDir, 'Matrix.csv'), 'utf8')
    .trim()
    .split(/\r?\n/)
    .slice(2)
    .map((line) => line.split(','))
  assert.equal(matrixRows.length, 2)
  assert.equal(matrixRows.filter((row) => row[3] === 'true').length, 1)
  assert.ok(matrixRows.some((row) => row[4] === 'Optional activity per source.'))

  const unknown = join(src, 'Unknown.xlsx')
  writeFileSync(
    unknown,
    buildXlsxBuffer({
      sheetName: 'SoA',
      rows: [
        ['Procedure', 'Day 1'],
        ['Vital Signs', 'See protocol']
      ]
    })
  )
  const unknownOut = join(root, 'unknown-out')
  const unknownSnapshot = coordinator.runPreCheck({
    sessionId: 'unknown-cells',
    outputDir: unknownOut,
    actorAlias: 'reviewer',
    sources: [{ documentId: 'S2', role: 'SOA', filePath: unknown }]
  })
  assert.equal(unknownSnapshot.parseBlindSpots[0]?.parseStatus, 'PARSE_DEGRADED')
  assert.throws(
    () => coordinator.exportEdcDraft({ sessionId: 'unknown-cells', studyOid: 'STUDY-1' }),
    /EDC_SOA_PARSE_INCOMPLETE/
  )
  assert.deepEqual(
    readdirSync(unknownSnapshot.outputDir).filter((file) => file.endsWith('.csv')),
    []
  )
})

test('rounds sharing an output folder retain distinct immutable inputs, reports and encrypted checkpoints', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'clinarc-review-rounds-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const profile = join(root, 'profile')
  const outputDir = join(root, 'out')
  const coordinator = new ClinArcMainCoordinator({ sessionIndexDir: profile })
  const run = (name: string): ClinArcPreCheckSnapshot => {
    const src = join(root, name)
    mkdirSync(src)
    const filePath = join(src, 'Protocol.txt')
    writeFileSync(filePath, 'Age >= 18 years. Sensitive project ' + name)
    return coordinator.runPreCheck({
      sessionId: 'Study A',
      outputDir,
      actorAlias: 'writer',
      sources: [{ documentId: 'P1', role: 'PROTOCOL', filePath }]
    })
  }
  const first = run('A1')
  const qa = coordinator.exportQaReport({ sessionId: first.sessionId, actorAlias: 'writer' })
  const bytes = readFileSync(qa.exportedFiles[0])
  const second = run('A2')
  coordinator.exportQaReport({ sessionId: second.sessionId, actorAlias: 'writer' })
  assert.notEqual(first.sessionId, second.sessionId)
  assert.notEqual(first.outputDir, second.outputDir)
  assert.equal(first.selectedOutputDir, second.selectedOutputDir)
  assert.deepEqual(readFileSync(qa.exportedFiles[0]), bytes)
  assert.equal(existsSync(join(outputDir, 'ClinArc_Session_State.json')), false)
  const cold = new ClinArcMainCoordinator({ sessionIndexDir: profile })
  const sessions = cold.listSessions()
  assert.equal(sessions.length, 2)
  for (const session of sessions) {
    const raw = readFileSync(session.stateFilePath)
    assert.equal(raw.includes(Buffer.from('Sensitive project')), false)
    assert.equal(raw.includes(Buffer.from(root)), false)
    assert.equal(
      cold.loadSession({ stateFilePath: session.stateFilePath }).sessionId,
      session.sessionId
    )
  }
  const stored = sessions.find((entry) => entry.sessionId === first.sessionId)!
  // Simulate a process dying with an uncommitted update. The previous checkpoint must survive.
  const child = spawnSync(process.execPath, [
    '-e',
    `
    const {DatabaseSync}=require('node:sqlite')
    const db=new DatabaseSync(process.argv[1])
    db.exec('BEGIN IMMEDIATE; UPDATE checkpoint SET state=zeroblob(length(state))')
    process.exit(17)
  `,
    stored.stateFilePath
  ])
  assert.equal(child.status, 17)
  assert.equal(cold.loadSession({ stateFilePath: stored.stateFilePath }).eventCount, 2)
  cold.exportQaReport({ sessionId: first.sessionId, actorAlias: 'second operator' })
  assert.throws(
    () => coordinator.exportQaReport({ sessionId: first.sessionId, actorAlias: 'stale operator' }),
    /Session changed/
  )
  assert.equal(coordinator.loadSession({ stateFilePath: stored.stateFilePath }).eventCount, 3)
})

test('a registered v1 session is integrity-checked before protecting its recovery file', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'clinarc-legacy-round-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const profile = join(root, 'profile')
  const src = join(root, 'src')
  mkdirSync(src)
  const filePath = join(src, 'Protocol.txt')
  writeFileSync(filePath, 'Age >= 18 years')
  const coordinator = new ClinArcMainCoordinator({ sessionIndexDir: profile })
  const snapshot = coordinator.runPreCheck({
    sessionId: 'legacy',
    actorAlias: 'writer',
    outputDir: join(root, 'out'),
    sources: [{ documentId: 'P1', role: 'PROTOCOL', filePath }]
  })
  const [item] = coordinator.listSessions()
  const store = new ClinArcSessionStore<{ reviewOwner: { events: { actorAlias: string }[] } }>(
    profile
  )
  const original = store.read(item.stateFilePath).state
  const legacyFile = join(snapshot.outputDir, 'ClinArc_Session_State.json')
  rmSync(item.stateFilePath)
  writeFileSync(
    join(profile, 'sessions-index.json'),
    JSON.stringify([{ ...item, stateFilePath: legacyFile }])
  )
  const modified = structuredClone(original)
  modified.reviewOwner.events[0].actorAlias = 'changed'
  writeFileSync(legacyFile, JSON.stringify(modified))
  const cold = new ClinArcMainCoordinator({ sessionIndexDir: profile })
  assert.throws(
    () => cold.loadSession({ stateFilePath: legacyFile }),
    /Tampered review event chain/
  )
  writeFileSync(legacyFile, JSON.stringify(original))
  assert.equal(cold.loadSession({ stateFilePath: legacyFile }).sessionId, snapshot.sessionId)
  assert.deepEqual(JSON.parse(readFileSync(legacyFile, 'utf8')), {
    schemaVersion: 2,
    migratedToProfile: true
  })
  const migrated = cold.listSessions()
  assert.equal(migrated.length, 1)
  assert.notEqual(migrated[0].stateFilePath, legacyFile)
  assert.equal(cold.loadSession({ stateFilePath: legacyFile }).sessionId, snapshot.sessionId)
})

test('desktop checkpoints require an unlocked credential store and reopen with its wrapped key', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'clinarc-desktop-key-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const profile = join(root, 'profile')
  const src = join(root, 'src')
  mkdirSync(src)
  const filePath = join(src, 'Protocol.txt')
  writeFileSync(filePath, 'Private clinical source')
  let available = true
  let protectedKey: string | undefined
  const sessionKeyProtector = {
    isEncryptionAvailable: () => available,
    encryptString(value: string) {
      protectedKey = value
      return Buffer.from('OS-KEY-HANDLE')
    },
    decryptString(value: Buffer) {
      assert.equal(value.toString(), 'OS-KEY-HANDLE')
      assert.ok(protectedKey)
      return protectedKey
    }
  }
  const open = (): ClinArcMainCoordinator =>
    new ClinArcMainCoordinator({ sessionIndexDir: profile, sessionKeyProtector })
  const coordinator = open()
  const snapshot = coordinator.runPreCheck({
    sessionId: 'os-protected',
    actorAlias: 'writer',
    outputDir: join(root, 'out'),
    sources: [{ documentId: 'P1', role: 'PROTOCOL', filePath }]
  })
  const [saved] = coordinator.listSessions()
  const keys = join(profile, 'review-rounds')
  assert.equal(readFileSync(join(keys, 'desktop.key'), 'utf8'), 'OS-KEY-HANDLE')
  assert.equal(existsSync(join(keys, 'headless.key')), false)
  available = false
  assert.throws(() => open().loadSession({ stateFilePath: saved.stateFilePath }), /Unlock/)
  available = true
  assert.equal(
    open().loadSession({ stateFilePath: saved.stateFilePath }).sessionId,
    snapshot.sessionId
  )
  rmSync(join(keys, 'desktop.key'))
  assert.throws(() => open().loadSession({ stateFilePath: saved.stateFilePath }), /key is missing/)
  assert.equal(existsSync(join(keys, 'desktop.key')), false)
})

test('malformed legacy registry data never hides current rounds or rewrites the old file', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'clinarc-corrupt-registry-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const profile = join(root, 'profile')
  mkdirSync(join(root, 'sources'))
  const source = join(root, 'sources', 'Protocol.txt')
  writeFileSync(source, 'Age >= 18 years')
  const open = (): ClinArcMainCoordinator =>
    new ClinArcMainCoordinator({ sessionIndexDir: profile })
  const snapshot = open().runPreCheck({
    sessionId: 'protected',
    actorAlias: 'reviewer',
    outputDir: join(root, 'out'),
    sources: [{ documentId: 'P1', role: 'PROTOCOL', filePath: source }]
  })
  const [saved] = open().listSessions()
  const registry = join(profile, 'sessions-index.json')
  const validLegacy = { ...saved, sessionId: 'registered', stateFilePath: source }
  for (const damaged of ['{truncated', '{}', JSON.stringify([null, { stateFilePath: source }])]) {
    writeFileSync(registry, damaged)
    const reopened = open()
    assert.deepEqual(
      reopened.listSessions().map((item) => item.sessionId),
      [snapshot.sessionId]
    )
    assert.equal(
      reopened.loadSession({ stateFilePath: saved.stateFilePath }).sessionId,
      snapshot.sessionId
    )
    assert.throws(() => reopened.loadSession({ stateFilePath: source }), /Unregistered/)
    assert.equal(readFileSync(registry, 'utf8'), damaged)
  }
  writeFileSync(registry, JSON.stringify([validLegacy, { stateFilePath: source }]))
  assert.equal(open().listSessions().length, 2)
})

test('ClinArcMainCoordinator SLM IPC channels stay disabled by default, enforce loopback, and block CONFLICT override', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clinarc-slm-ipc-'))
  const srcDir = join(dir, 'sources')
  const outDir = join(dir, 'outputs')
  mkdirSync(srcDir, { recursive: true })
  mkdirSync(outDir, { recursive: true })

  const protoPath = join(srcDir, 'protocol.txt')
  const icfPath = join(srcDir, 'icf.txt')
  writeFileSync(
    protoPath,
    'Planned total sample size is N = 200 participants. Eligibility: Age >= 18 years.',
    'utf8'
  )
  writeFileSync(
    icfPath,
    'Informed Consent Form states approximately 250 participants will be enrolled.',
    'utf8'
  )

  const loopback = ['http', '127.0.0.1:8080/v1'].join('://')
  const coordinator = new ClinArcMainCoordinator({
    sessionIndexDir: join(dir, 'index'),
    slmFetchFn: async (input) => {
      const url = String(input)
      if (url.endsWith('/health')) {
        return new Response(JSON.stringify({ status: 'ok' }), { status: 200 })
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  status: 'NO_CONFLICT',
                  leftQuote: 'Age >= 18 years',
                  rightQuote: '250 participants',
                  rationale: 'Mock advisory response'
                })
              }
            }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    }
  })

  const handlers = new Map<string, (_ev: unknown, payload: never) => unknown>()
  registerClinArcIpcHandlers((ch, fn) => handlers.set(ch, fn), coordinator)

  // Default disabled & fail-closed
  const initStatus = await (
    handlers.get(CLINARC_IPC_CHANNELS.getSlmStatus) as () => Promise<{
      enabled: boolean
      reachable: boolean
    }>
  )()
  assert.equal(initStatus.enabled, false)
  assert.equal(initStatus.reachable, false)

  // Rejects non-loopback endpoint
  await assert.rejects(
    async () =>
      (
        handlers.get(CLINARC_IPC_CHANNELS.configureSlm) as (
          ev: unknown,
          req: unknown
        ) => Promise<unknown>
      )(null, {
        enabled: true,
        endpointUrl: ['https', 'api.external-cloud.example/v1'].join('://')
      }),
    /localhost|loopback/i
  )

  // Accepts loopback endpoint and reports reachable health
  const enabledStatus = await (
    handlers.get(CLINARC_IPC_CHANNELS.configureSlm) as (
      ev: unknown,
      req: unknown
    ) => Promise<{ enabled: boolean; reachable: boolean; modelId: string }>
  )(null, {
    enabled: true,
    endpointUrl: loopback,
    modelId: 'clinarc-slm-4b-v1'
  })
  assert.equal(enabledStatus.enabled, true)
  assert.equal(enabledStatus.reachable, true)
  assert.equal(enabledStatus.modelId, 'clinarc-slm-4b-v1')

  // Run pre-check and verify deterministic CONFLICT cannot be overridden by SLM
  const snap = coordinator.runPreCheck({
    sessionId: 'sess-slm-1',
    outputDir: outDir,
    actorAlias: 'qa.reviewer',
    sources: [
      { documentId: 'DOC-P', role: 'PROTOCOL', filePath: protoPath },
      { documentId: 'DOC-I', role: 'ICF', filePath: icfPath }
    ]
  })
  const conflictFinding = snap.findings.find((f) => f.state === 'CONFLICT')
  if (conflictFinding) {
    const blocked = await coordinator.disambiguateFinding({
      sessionId: 'sess-slm-1',
      findingId: conflictFinding.findingId
    })
    assert.equal(blocked.state, 'CONFLICT')
    assert.equal(blocked.overrideBlocked, true)
    assert.equal(blocked.usedLiveModel, false)
  }
})

test('ClinArcMainCoordinator manages local llama-server spawn, blocks tampered GGUF SHA-256, and stops cleanly on dispose', async () => {
  const { createHash } = await import('node:crypto')
  const { chmodSync, existsSync, readFileSync, rmSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'clinarc-coord-managed-slm-'))
  try {
    const port = 18489
    const runtimeDir = join(dir, 'slm-rt')
    const binPath = join(dir, 'mock-llama-server')
    writeFileSync(
      binPath,
      `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
fs.writeFileSync(path.join(process.cwd(), 'ready.json'), JSON.stringify({ pid: process.pid }));
const t = setInterval(() => {}, 5000);
process.on('SIGTERM', () => { clearInterval(t); process.exit(0); });
`,
      'utf8'
    )
    chmodSync(binPath, 0o755)

    const header = Buffer.alloc(24)
    header.write('GGUF', 0, 'ascii')
    header.writeUInt32LE(3, 4)
    const ggufBuf = Buffer.concat([header, Buffer.alloc(96, 'q8_0')])
    const goodSha256 = createHash('sha256').update(ggufBuf).digest('hex')
    const ggufPath = join(dir, 'clinarc-slm-4b-mvp-rc-q8_0.gguf')
    writeFileSync(ggufPath, ggufBuf)

    const coordinator = new ClinArcMainCoordinator({
      sessionIndexDir: join(dir, 'index'),
      slmLifecycleOptions: {
        storageDir: runtimeDir,
        port,
        healthPollIntervalMs: 30
      },
      slmFetchFn: (async (input: RequestInfo | URL) => {
        const url = String(input)
        const readyPath = join(runtimeDir, 'ready.json')
        if (url.endsWith(`:${port}/health`) && existsSync(readyPath)) {
          const { pid } = JSON.parse(readFileSync(readyPath, 'utf8')) as { pid: number }
          try {
            process.kill(pid, 0)
            return new Response(JSON.stringify({ status: 'ok' }), { status: 200 })
          } catch {
            return new Response('dead', { status: 503 })
          }
        }
        return new Response('down', { status: 503 })
      }) as typeof fetch
    })

    // 1. Tampered / mismatched SHA-256 MUST fail closed before spawning llama-server
    await assert.rejects(
      () =>
        coordinator.configureSlm({
          enabled: true,
          autoManageProcess: true,
          binaryPath: binPath,
          ggufPath,
          expectedSha256: 'f'.repeat(64)
        }),
      /SHA-256 mismatch/i
    )
    const failedStatus = await coordinator.getSlmStatus()
    assert.equal(failedStatus.managedProcessState, 'ERROR')
    assert.equal(failedStatus.pid, null)

    // 2. Valid SHA-256 verifies GGUF header, spawns child, and reports RUNNING + verified hash
    const liveStatus = await coordinator.configureSlm({
      enabled: true,
      autoManageProcess: true,
      binaryPath: binPath,
      ggufPath,
      expectedSha256: goodSha256
    })
    assert.equal(liveStatus.enabled, true)
    assert.equal(liveStatus.reachable, true)
    assert.equal(liveStatus.managedProcessState, 'RUNNING')
    assert.equal(liveStatus.weightsVerified, true)
    assert.equal(liveStatus.verifiedModelSha256, goodSha256)
    assert.ok(liveStatus.pid && liveStatus.pid > 1)
    const spawnedPid = liveStatus.pid!

    // 3. Coordinator dispose() stops llama-server and cleans up lease
    await coordinator.dispose()
    const afterDispose = await coordinator.getSlmStatus()
    assert.equal(afterDispose.managedProcessState, 'STOPPED')
    assert.equal(afterDispose.pid, null)
    assert.throws(() => process.kill(spawnedPid, 0), /ESRCH/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
