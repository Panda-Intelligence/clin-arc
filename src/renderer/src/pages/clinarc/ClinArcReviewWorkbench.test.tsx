import { act } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '@/i18n'
import type {
  ClinArcBridgeApi,
  ClinArcLicenseAndRuleStatus,
  ClinArcPreCheckSnapshot,
  ClinArcRunProgress,
  ClinArcSettings
} from '../../../../shared/clinarc/ipc-contract'
import { ClinArcReviewWorkbench } from './ClinArcReviewWorkbench'

const LICENSE: ClinArcLicenseAndRuleStatus = {
  licensingMode: 'EVALUATION',
  entitlementMode: 'UNACTIVATED',
  entitledForPreCheck: true,
  readOnlyDegraded: false,
  controlPlaneOrigin: 'http://127.0.0.1:8788',
  activeRulePackVersion: '1.1.0',
  activeRulePackSha256: 'a'.repeat(64),
  rulePackRuleCount: 8,
  rulePackSource: 'bundled'
}

const SNAPSHOT: ClinArcPreCheckSnapshot = {
  sessionId: 'session-1',
  outputDir: '/tmp/out',
  rulePackVersion: '1.1.0',
  rulePackSha256: 'a'.repeat(64),
  parseBlindSpots: [],
  latestEventHash: 'b'.repeat(64),
  eventCount: 1,
  ruleCoverage: [
    {
      ruleId: 'CA-ICF-INVASIVE-004',
      category: 'ICF_INVASIVE_PROCEDURE_CONSISTENCY',
      status: 'NOT_EVALUATED',
      requiredRoles: ['SOA', 'ICF'],
      missingRoles: ['ICF'],
      parseLimited: false,
      findingCount: 0
    }
  ],
  parseDiagnostics: [],
  documentPreviews: [
    {
      documentId: 'DOC-PROTOCOL',
      role: 'PROTOCOL',
      fileName: 'Protocol.pdf',
      filePath: '/src/Protocol.pdf',
      sha256: 'c'.repeat(64),
      parseStatus: 'PARSED_CLEAN',
      sections: [
        { pageNumber: 3, heading: 'Eligibility', paragraphs: ['Participants aged >= 18 years.'] }
      ],
      tables: []
    }
  ],
  findings: [
    {
      findingId: 'FIND-0001',
      ruleId: 'CA-ELIGIBILITY-005',
      state: 'CONFLICT',
      parseStatus: 'PARSED_CLEAN',
      summary: 'Age threshold differs between sections.',
      remediationGuidance: 'Align the age criterion.',
      verbatimQuotes: ['aged >= 18 years'],
      anchors: [
        {
          documentId: 'DOC-PROTOCOL',
          documentRole: 'PROTOCOL',
          pageNumber: 3,
          verbatimQuote: 'aged >= 18 years',
          footnoteMarkers: []
        }
      ]
    },
    {
      findingId: 'FIND-0002',
      ruleId: 'CA-VISIT-WINDOW-002',
      state: 'NEEDS_HUMAN_VERIFICATION',
      parseStatus: 'PARSED_CLEAN',
      summary: 'Visit window needs checking.',
      remediationGuidance: '',
      verbatimQuotes: []
    }
  ]
}

let activationListener: ((code: string) => void) | undefined
let progressListener: ((progress: ClinArcRunProgress) => void) | undefined

function mockBridge(settings: ClinArcSettings): ClinArcBridgeApi {
  const fn = <T,>(value: T): ReturnType<typeof vi.fn> => vi.fn(async () => value)
  return {
    runPreCheck: fn(SNAPSHOT),
    recordDisposition: vi.fn(async (req) => ({
      ...SNAPSHOT,
      findings: SNAPSHOT.findings.map((f) =>
        f.findingId === req.findingId
          ? { ...f, disposition: req.action, reviewedBy: req.actorAlias }
          : f
      )
    })),
    exportQaReport: fn({
      outputDir: '/tmp/out',
      exportedFiles: ['/tmp/out/ClinArc_QA_Review_Report.docx']
    }),
    exportEdcDraft: fn({ outputDir: '/tmp/out', exportedFiles: [] }),
    revealOutputDir: fn(undefined),
    deleteSession: fn([]),
    pickEvidenceBundle: fn({ canceled: true, filePath: null }),
    getSettings: fn(settings),
    updateSettings: vi.fn(async (patch) => ({ ...settings, ...patch })),
    pickClinicalFile: fn({ canceled: false, filePath: '/src/Protocol.pdf' }),
    pickOutputDirectory: fn({ canceled: false, directoryPath: '/tmp/out' }),
    listSessions: fn([]),
    loadSession: fn(SNAPSHOT),
    verifyEvidenceBundle: fn({
      valid: true,
      bundlePath: '',
      eventCount: 1,
      latestEventHash: '',
      findingCount: 0,
      parseBlindSpotCount: 0,
      kdf: 'scrypt'
    }),
    getLicenseStatus: fn(LICENSE),
    activateSeat: fn(LICENSE),
    refreshLicenseLease: fn({ offlineFallback: false, status: LICENSE }),
    syncRulePackUpdate: fn({
      updated: false,
      previousVersion: '1.1.0',
      activeVersion: '1.1.0',
      sha256: '',
      ruleCount: 8,
      status: LICENSE
    }),
    getSlmStatus: fn({
      enabled: false,
      backend: 'local-llama-cpp',
      modelId: '',
      endpointUrl: '',
      reachable: false
    }),
    configureSlm: fn({
      enabled: false,
      backend: 'local-llama-cpp',
      modelId: '',
      endpointUrl: '',
      reachable: false
    }),
    disambiguateFinding: vi.fn(),
    resolveDroppedFilePath: () => '',
    openPurchasePage: vi.fn(async () => undefined),
    openBillingPortal: vi.fn(async () => undefined),
    onActivationLink: vi.fn((listener: (code: string) => void) => {
      activationListener = listener
      return () => undefined
    }),
    onRunProgress: vi.fn((listener: (progress: ClinArcRunProgress) => void) => {
      progressListener = listener
      return () => {
        progressListener = undefined
      }
    })
  } as unknown as ClinArcBridgeApi
}

beforeAll(() => {
  initI18n('en')
})

beforeEach(() => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('ClinArcReviewWorkbench', () => {
  it('asks for a reviewer name on first run', async () => {
    const bridge = mockBridge({ actorAlias: '', defaultOutputDir: '', shareUsageCounters: true })
    window.clinarc = bridge
    render(<ClinArcReviewWorkbench />)
    expect(await screen.findByText('Welcome to ClinArc')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Reviewer name'), { target: { value: 'Dana' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(bridge.updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({ actorAlias: 'Dana' })
      )
    )
  })

  it('runs a pre-check, shows coverage gaps, and records a decision with reason and review time', async () => {
    const bridge = mockBridge({
      actorAlias: 'Dana',
      defaultOutputDir: '/tmp/out',
      shareUsageCounters: true
    })
    window.clinarc = bridge
    render(<ClinArcReviewWorkbench />)

    fireEvent.click(await screen.findAllByRole('button', { name: 'Choose…' }).then((b) => b[0]))
    const run = await screen.findByRole('button', { name: 'Run pre-check' })
    await waitFor(() => expect((run as HTMLButtonElement).disabled).toBe(false))
    await act(async () => fireEvent.click(run))

    expect(bridge.runPreCheck).toHaveBeenCalledWith(
      expect.objectContaining({
        actorAlias: 'Dana',
        outputDir: '/tmp/out',
        sources: [{ documentId: 'DOC-PROTOCOL', role: 'PROTOCOL', filePath: '/src/Protocol.pdf' }]
      })
    )
    expect(await screen.findByText('Age threshold differs between sections.')).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Rule coverage (1 not fully checked)' })).toBeTruthy()

    // Dismissing requires a reason and a note.
    fireEvent.click(screen.getByRole('radio', { name: 'Dismiss as false positive' }))
    const record = screen.getByRole('button', { name: 'Record decision' }) as HTMLButtonElement
    expect(record.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Reason (required)'), {
      target: { value: 'EQUIVALENT_WORDING' }
    })
    fireEvent.change(screen.getByLabelText('Note (required)'), {
      target: { value: 'Same criterion, reworded.' }
    })
    expect(record.disabled).toBe(false)
    await act(async () => fireEvent.click(record))

    expect(bridge.recordDisposition).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'session-1',
        findingId: 'FIND-0001',
        action: 'DISMISS_FALSE_POSITIVE',
        reasonCode: 'EQUIVALENT_WORDING',
        rationale: 'Same criterion, reworded.',
        actorAlias: 'Dana',
        elapsedMs: expect.any(Number)
      })
    )
    // The next pending finding is selected automatically.
    expect(
      await screen.findByRole('button', { name: /Visit window needs checking/, pressed: true })
    ).toBeTruthy()
  })

  it('opens the license dialog with the code from a clinarc://activate link', async () => {
    const bridge = mockBridge({
      actorAlias: 'Dana',
      defaultOutputDir: '/tmp/out',
      shareUsageCounters: true
    })
    bridge.getLicenseStatus = vi.fn(async () => ({
      ...LICENSE,
      licensingMode: 'LICENSED' as const
    }))
    window.clinarc = bridge
    render(<ClinArcReviewWorkbench />)
    await screen.findByRole('button', { name: 'Run pre-check' })
    await waitFor(() => expect(activationListener).toBeDefined())
    act(() => activationListener!('CLINARC-ACT-ABCD-EFGH-JK23'))
    const input = (await screen.findByLabelText('Activation code')) as HTMLInputElement
    expect(input.value).toBe('CLINARC-ACT-ABCD-EFGH-JK23')
    // A pre-filled code hides the purchase prompt; without one, it offers the trial.
    expect(screen.queryByRole('button', { name: 'Buy or start a free trial' })).toBeNull()
  })

  it('shows a translated message for a main-process error code', async () => {
    const bridge = mockBridge({
      actorAlias: 'Dana',
      defaultOutputDir: '/tmp/out',
      shareUsageCounters: true
    })
    bridge.runPreCheck = vi.fn(async () => {
      throw new Error(
        'Error invoking remote method \'clinarc:run-pre-check\': Error: UNSUPPORTED_FILE_TYPE: PROTOCOL file "/a.doc" is not supported.'
      )
    })
    window.clinarc = bridge
    render(<ClinArcReviewWorkbench />)
    fireEvent.click(await screen.findAllByRole('button', { name: 'Choose…' }).then((b) => b[0]))
    const run = await screen.findByRole('button', { name: 'Run pre-check' })
    await waitFor(() => expect((run as HTMLButtonElement).disabled).toBe(false))
    await act(async () => fireEvent.click(run))
    expect(
      await screen.findByText(
        'This file type is not supported. Use PDF, DOCX, XLSX, CSV, TSV, Markdown or plain text.'
      )
    ).toBeTruthy()
  })
})

const SAVED_SESSION = {
  sessionId: 'session-1',
  outputDir: '/tmp/out',
  stateFilePath: '/tmp/out/state.json',
  updatedAtIso: '2026-12-01T00:00:00Z',
  findingCount: 2,
  pendingCount: 2,
  latestEventHash: 'b'.repeat(64),
  roles: ['PROTOCOL' as const]
}

async function openSavedSession(): Promise<ClinArcBridgeApi> {
  const bridge = mockBridge({
    actorAlias: 'Dana',
    defaultOutputDir: '/tmp/out',
    shareUsageCounters: true
  })
  bridge.listSessions = vi.fn(async () => [SAVED_SESSION])
  window.clinarc = bridge
  render(<ClinArcReviewWorkbench />)
  const session = (await screen.findByText('out')).closest('button')!
  await act(async () => fireEvent.click(session))
  await screen.findByText('Age threshold differs between sections.')
  return bridge
}

describe('review shortcuts', () => {
  it('steps through findings with J and K and records a decision from the keyboard', async () => {
    const bridge = await openSavedSession()

    fireEvent.keyDown(window, { key: 'j' })
    expect(
      screen.getByRole('button', { name: /Visit window needs checking/, pressed: true })
    ).toBeTruthy()
    fireEvent.keyDown(window, { key: 'k' })
    expect(
      screen.getByRole('button', { name: /Age threshold differs/, pressed: true })
    ).toBeTruthy()

    fireEvent.keyDown(window, { key: '1' })
    expect(screen.getByRole('radio', { name: 'Confirm issue' }).getAttribute('aria-checked')).toBe(
      'true'
    )
    await act(async () => fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true }))

    expect(bridge.recordDisposition).toHaveBeenCalledWith(
      expect.objectContaining({ findingId: 'FIND-0001', action: 'ACCEPT_CONFLICT' })
    )
  })

  it('moves to the reason after a keyboard choice and ignores single keys while typing', async () => {
    const bridge = await openSavedSession()

    fireEvent.keyDown(window, { key: '3' })
    const reason = screen.getByLabelText('Reason (required)')
    await waitFor(() => expect(document.activeElement).toBe(reason))

    const note = screen.getByLabelText('Note (required)')
    fireEvent.keyDown(note, { key: '1' })
    fireEvent.keyDown(note, { key: 'j' })
    expect(
      screen.getByRole('radio', { name: 'Dismiss as false positive' }).getAttribute('aria-checked')
    ).toBe('true')
    expect(
      screen.getByRole('button', { name: /Age threshold differs/, pressed: true })
    ).toBeTruthy()

    // The reason and note are still missing, so the submit shortcut does nothing.
    fireEvent.keyDown(note, { key: 'Enter', ctrlKey: true })
    expect(bridge.recordDisposition).not.toHaveBeenCalled()
  })
})

describe('on-demand detail', () => {
  it('shows guidance and rule details only for the selected finding', async () => {
    await openSavedSession()
    expect(screen.getByText('Align the age criterion.')).toBeTruthy()
    expect(screen.getByText('CA-ELIGIBILITY-005')).toBeTruthy()
    expect(screen.queryByText('CA-VISIT-WINDOW-002')).toBeNull()
  })

  it('keeps filters behind a toggle that stays open while a filter is active', async () => {
    await openSavedSession()
    expect(screen.queryByLabelText('Filter by result')).toBeNull()

    const toggle = screen.getByRole('button', { name: 'Filters' })
    fireEvent.click(toggle)
    fireEvent.change(screen.getByLabelText('Filter by result'), { target: { value: 'CONFLICT' } })
    expect(screen.queryByText('Visit window needs checking.')).toBeNull()

    fireEvent.click(toggle)
    expect(screen.getByLabelText('Filter by result')).toBeTruthy()
  })

  it('removes a chosen document', async () => {
    window.clinarc = mockBridge({
      actorAlias: 'Dana',
      defaultOutputDir: '/tmp/out',
      shareUsageCounters: true
    })
    render(<ClinArcReviewWorkbench />)
    fireEvent.click((await screen.findAllByRole('button', { name: 'Choose…' }))[0])
    expect(await screen.findByText('Protocol.pdf')).toBeTruthy()
    const run = screen.getByRole('button', { name: 'Run pre-check' }) as HTMLButtonElement
    expect(run.disabled).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Remove file' }))
    expect(screen.queryByText('Protocol.pdf')).toBeNull()
    expect(run.disabled).toBe(true)
  })

  it('deletes a saved session only after confirmation', async () => {
    const bridge = mockBridge({
      actorAlias: 'Dana',
      defaultOutputDir: '/tmp/out',
      shareUsageCounters: true
    })
    bridge.listSessions = vi.fn(async () => [SAVED_SESSION])
    window.clinarc = bridge
    render(<ClinArcReviewWorkbench />)

    fireEvent.click(await screen.findByRole('button', { name: 'Delete session' }))
    expect(screen.getByText('Delete this session? Exported reports are kept.')).toBeTruthy()
    expect(bridge.deleteSession).not.toHaveBeenCalled()
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Delete' })))
    expect(bridge.deleteSession).toHaveBeenCalledWith({ stateFilePath: '/tmp/out/state.json' })
  })

  it('states the privacy promise on welcome and offers no close button', async () => {
    window.clinarc = mockBridge({ actorAlias: '', defaultOutputDir: '', shareUsageCounters: true })
    render(<ClinArcReviewWorkbench />)
    expect(
      await screen.findByText('Files are opened read-only and never leave this computer.')
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
  })
})

describe('run progress', () => {
  it('shows which document is being read and how far, then the checking step', async () => {
    const bridge = mockBridge({
      actorAlias: 'Dana',
      defaultOutputDir: '/tmp/out',
      shareUsageCounters: true
    })
    let finish: (snapshot: ClinArcPreCheckSnapshot) => void = () => undefined
    bridge.runPreCheck = vi.fn(
      () => new Promise<ClinArcPreCheckSnapshot>((resolve) => (finish = resolve))
    )
    window.clinarc = bridge
    render(<ClinArcReviewWorkbench />)
    fireEvent.click((await screen.findAllByRole('button', { name: 'Choose…' }))[0])
    const run = await screen.findByRole('button', { name: 'Run pre-check' })
    await waitFor(() => expect((run as HTMLButtonElement).disabled).toBe(false))
    await act(async () => fireEvent.click(run))

    act(() => progressListener?.({ stage: 'OCR', role: 'SOA', page: 3, pages: 12 }))
    expect(screen.getByRole('status').textContent).toBe('Reading scanned pages: SoA')
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('3')
    expect(screen.getByText('3 / 12')).toBeTruthy()

    act(() => progressListener?.({ stage: 'CHECK' }))
    expect(screen.getByRole('status').textContent).toBe('Checking documents…')
    expect(screen.queryByRole('progressbar')).toBeNull()

    await act(async () => finish(SNAPSHOT))
    expect(await screen.findByText('Age threshold differs between sections.')).toBeTruthy()
    expect(progressListener).toBeUndefined()
  })
})

describe('find in document', () => {
  it('opens with Ctrl+F, steps through matches and closes with Escape', async () => {
    await openSavedSession()
    expect(screen.queryByRole('search')).toBeNull()

    fireEvent.keyDown(window, { key: 'f', ctrlKey: true })
    const input = screen.getByRole('textbox', { name: 'Find in document' })
    await waitFor(() => expect(document.activeElement).toBe(input))

    // Case-insensitive: "Eligibility", "aged", "years".
    fireEvent.change(input, { target: { value: 'E' } })
    expect(document.querySelectorAll('mark')).toHaveLength(3)
    expect(screen.getByText('1 / 3')).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByText('2 / 3')).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(screen.getByText('3 / 3')).toBeTruthy()
    expect(document.querySelector('mark[data-find-current="true"]')?.textContent).toBe('e')

    // Typing in the find field does not move between findings.
    fireEvent.keyDown(input, { key: 'j' })
    expect(
      screen.getByRole('button', { name: /Age threshold differs/, pressed: true })
    ).toBeTruthy()

    fireEvent.change(input, { target: { value: '>= 18 y' } })
    expect(screen.getByText('1 / 1')).toBeTruthy()
    fireEvent.change(input, { target: { value: 'zzz' } })
    expect(screen.getByText('No matches')).toBeTruthy()

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('search')).toBeNull()
    expect(document.querySelectorAll('mark')).toHaveLength(0)
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Find in document' }))
    )
  })
})

describe('study design workspace', () => {
  async function openStudyDesign(): Promise<ClinArcBridgeApi> {
    const bridge = await openSavedSession()
    ;(bridge as { sponsorDesign?: unknown }).sponsorDesign = {
      list: vi.fn(async () => []),
      read: vi.fn(),
      save: vi.fn(),
      export: vi.fn(),
      suggestSummary: vi.fn(),
      searchRegistry: vi.fn(),
      openStudyReference: vi.fn()
    }
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Study design workspace' }))
    )
    return bridge
  }

  it('opens beside the sidebar and leaves directly when nothing changed', async () => {
    await openStudyDesign()
    expect(screen.getByRole('heading', { name: 'Study design workspace' })).toBeTruthy()
    expect(
      screen.getByRole('button', { name: 'Study design workspace' }).getAttribute('aria-current')
    ).toBe('page')
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeTruthy()
    // The review underneath is unmounted, so its shortcuts are off.
    expect(screen.queryByText('Age threshold differs between sections.')).toBeNull()

    const confirm = vi.spyOn(window, 'confirm')
    fireEvent.click(screen.getByRole('button', { name: 'New pre-check' }))
    expect(confirm).not.toHaveBeenCalled()
    expect(screen.queryByRole('heading', { name: 'Study design workspace' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Run pre-check' })).toBeTruthy()
  })

  it('asks before discarding unsaved study changes', async () => {
    await openStudyDesign()
    fireEvent.change(screen.getByLabelText('Study title'), { target: { value: 'ABC-123' } })

    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    fireEvent.click(screen.getByRole('button', { name: 'New pre-check' }))
    expect(confirm).toHaveBeenCalledWith('Discard unsaved study changes?')
    expect((screen.getByLabelText('Study title') as HTMLInputElement).value).toBe('ABC-123')

    confirm.mockReturnValue(true)
    await act(async () => fireEvent.click(screen.getByText('out').closest('button')!))
    expect(screen.queryByLabelText('Study title')).toBeNull()
    expect(await screen.findByText('Age threshold differs between sections.')).toBeTruthy()
  })
})
