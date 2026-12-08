import { act } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '@/i18n'
import type {
  ClinArcBridgeApi,
  ClinArcLicenseAndRuleStatus,
  ClinArcPreCheckSnapshot,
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
