// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, type Mocked } from 'vitest'
import { i18next } from '@/i18n'
import type {
  ClinArcBridgeApi,
  ClinArcEvidenceVerificationOutcome,
  ClinArcExportOutcome,
  ClinArcLicenseAndRuleStatus,
  ClinArcPreCheckSnapshot,
  ClinArcSavedSessionSummary,
  ClinArcSourceInputItem
} from '../../../../shared/clinarc/ipc-contract'
import { ClinArcReviewWorkbench } from './ClinArcReviewWorkbench'

vi.mock('@/stores/navigation-store', () => ({
  useNavigationStore: (select: (state: { goHome: () => void }) => unknown) =>
    select({ goHome: vi.fn() })
}))

const originalBridge = window.clinarc
const hash = 'a'.repeat(64)
const license: ClinArcLicenseAndRuleStatus = {
  entitlementMode: 'ACTIVE',
  entitledForPreCheck: true,
  readOnlyDegraded: false,
  controlPlaneOrigin: 'https://admin.example',
  activeRulePackVersion: '1.0.0',
  activeRulePackSha256: hash,
  rulePackRuleCount: 8,
  rulePackSource: 'bundled'
}

const makeSnapshot = (
  sessionId: string,
  roles: readonly ClinArcSourceInputItem['role'][]
): ClinArcPreCheckSnapshot => {
  const sources = roles.map((role) => ({
    documentId: sessionId + '-' + role,
    role,
    filePath: '/studies/' + sessionId + '/' + role.toLowerCase() + '.txt'
  }))
  return {
    sessionId,
    outputDir: '/reviews/' + sessionId,
    rulePackVersion: '1.0.0',
    rulePackSha256: hash,
    parseBlindSpots: [],
    findings: [
      {
        findingId: 'finding-' + sessionId,
        ruleId: 'CA-VISIT-WINDOW-002',
        state: 'CONFLICT',
        parseStatus: 'PARSED_CLEAN',
        summary: 'Issue for ' + sessionId,
        remediationGuidance: 'Review ' + sessionId,
        verbatimQuotes: []
      }
    ],
    documentPreviews: sources.map((source) => ({
      ...source,
      fileName: sessionId + '-' + source.role + '.txt',
      sha256: hash,
      parseStatus: 'PARSED_CLEAN' as const,
      sections: [{ pageNumber: 1, heading: sessionId, paragraphs: [sessionId + ' evidence'] }],
      tables: []
    })),
    sources,
    latestEventHash: hash,
    eventCount: 1
  }
}

const sessionA = makeSnapshot('A', ['PROTOCOL', 'SOA', 'ICF'])
const sessionB = makeSnapshot('B', ['PROTOCOL'])
const summaryOf = (snapshot: ClinArcPreCheckSnapshot): ClinArcSavedSessionSummary => ({
  sessionId: snapshot.sessionId,
  outputDir: snapshot.outputDir,
  stateFilePath: snapshot.outputDir + '/ClinArc_Session_State.json',
  updatedAtIso: '2026-12-04T00:00:00.000Z',
  findingCount: snapshot.findings.length,
  pendingCount: snapshot.findings.length,
  latestEventHash: snapshot.latestEventHash,
  roles: (snapshot.sources ?? []).map((source) => source.role)
})
const exportOf = (snapshot: ClinArcPreCheckSnapshot): ClinArcExportOutcome => ({
  outputDir: snapshot.outputDir,
  exportedFiles: [snapshot.outputDir + '/ClinArc_Evidence_Bundle.enc.json'],
  encryptedBundlePath: snapshot.outputDir + '/ClinArc_Evidence_Bundle.enc.json',
  keyDerivation: 'scrypt-passphrase'
})
const verifiedA: ClinArcEvidenceVerificationOutcome = {
  valid: true,
  bundlePath: exportOf(sessionA).encryptedBundlePath!,
  eventCount: 1,
  latestEventHash: hash,
  findingCount: 1,
  parseBlindSpotCount: 0,
  kdf: 'scrypt-passphrase'
}
const deferred = <T,>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: Error) => void
} => {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

const createBridge = (): Mocked<ClinArcBridgeApi> => ({
  runPreCheck: vi.fn<ClinArcBridgeApi['runPreCheck']>().mockResolvedValue(sessionB),
  recordDisposition: vi.fn<ClinArcBridgeApi['recordDisposition']>().mockResolvedValue(sessionA),
  exportQaReport: vi.fn<ClinArcBridgeApi['exportQaReport']>().mockResolvedValue(exportOf(sessionA)),
  exportEdcDraft: vi.fn<ClinArcBridgeApi['exportEdcDraft']>().mockResolvedValue(exportOf(sessionA)),
  pickClinicalFile: vi
    .fn<ClinArcBridgeApi['pickClinicalFile']>()
    .mockResolvedValue({ canceled: true, filePath: null }),
  pickOutputDirectory: vi
    .fn<ClinArcBridgeApi['pickOutputDirectory']>()
    .mockResolvedValue({ canceled: true, directoryPath: null }),
  listSessions: vi
    .fn<ClinArcBridgeApi['listSessions']>()
    .mockResolvedValue([summaryOf(sessionA), summaryOf(sessionB)]),
  loadSession: vi
    .fn<ClinArcBridgeApi['loadSession']>()
    .mockImplementation(async ({ stateFilePath }) =>
      stateFilePath === summaryOf(sessionA).stateFilePath ? sessionA : sessionB
    ),
  verifyEvidenceBundle: vi
    .fn<ClinArcBridgeApi['verifyEvidenceBundle']>()
    .mockResolvedValue(verifiedA),
  getLicenseStatus: vi.fn<ClinArcBridgeApi['getLicenseStatus']>().mockResolvedValue(license),
  activateSeat: vi.fn<ClinArcBridgeApi['activateSeat']>().mockResolvedValue(license),
  refreshLicenseLease: vi
    .fn<ClinArcBridgeApi['refreshLicenseLease']>()
    .mockResolvedValue({ offlineFallback: false, status: license }),
  syncRulePackUpdate: vi.fn<ClinArcBridgeApi['syncRulePackUpdate']>().mockResolvedValue({
    updated: false,
    previousVersion: '1.0.0',
    activeVersion: '1.0.0',
    sha256: hash,
    ruleCount: 8,
    status: license
  }),
  getSlmStatus: vi.fn<ClinArcBridgeApi['getSlmStatus']>().mockResolvedValue({
    enabled: false,
    backend: 'local-llama-cpp',
    modelId: 'clinarc-slm-4b-mvp-rc',
    endpointUrl: ['http', '127.0.0.1:8080/v1'].join('://'),
    reachable: false
  }),
  configureSlm: vi.fn<ClinArcBridgeApi['configureSlm']>().mockResolvedValue({
    enabled: false,
    backend: 'local-llama-cpp',
    modelId: 'clinarc-slm-4b-mvp-rc',
    endpointUrl: ['http', '127.0.0.1:8080/v1'].join('://'),
    reachable: false
  }),
  disambiguateFinding: vi.fn<ClinArcBridgeApi['disambiguateFinding']>().mockResolvedValue({
    findingId: 'finding-A',
    state: 'NEEDS_HUMAN_VERIFICATION',
    note: 'SLM disabled',
    usedLiveModel: false,
    quoteVerified: false,
    overrideBlocked: false
  }),
  resolveDroppedFilePath: vi.fn<ClinArcBridgeApi['resolveDroppedFilePath']>().mockReturnValue('')
})

let container: HTMLDivElement
let root: Root
let bridge: ReturnType<typeof createBridge>

const button = (text: string): HTMLButtonElement => {
  const found = [...container.querySelectorAll('button')].find(
    (element) => element.textContent?.trim() === text
  )
  if (!found) throw new Error('Missing button: ' + text)
  return found
}
const field = (label: string): HTMLInputElement => {
  const found = container.querySelector<HTMLInputElement>('input[aria-label="' + label + '"]')
  if (!found) throw new Error('Missing input: ' + label)
  return found
}
const click = async (text: string): Promise<void> => {
  await act(async () => button(text).click())
}
const fill = async (label: string, value: string): Promise<void> => {
  await act(async () => {
    const input = field(label)
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const renderWorkbench = async (): Promise<void> => {
  await act(async () => root.render(<ClinArcReviewWorkbench />))
}
const assertSessionB = (): void => {
  expect(field('Protocol file path').value).toBe('/studies/B/protocol.txt')
  expect(field('Output directory').value).toBe('/reviews/B')
  expect(container.textContent).toContain('Issue for B')
  expect(container.textContent).not.toContain('Issue for A')
}

beforeEach(async () => {
  await i18next.changeLanguage('en')
  bridge = createBridge()
  window.clinarc = bridge
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  window.clinarc = originalBridge
  vi.restoreAllMocks()
})

describe('ClinArc review session boundaries', () => {
  it('replaces absent source roles and sends only the resumed session sources to a new pre-check', async () => {
    await renderWorkbench()
    await click('Resume session (A)')
    await fill('Rationale note', 'A-only reviewer draft')
    expect(field('SoA file path').value).toBe('/studies/A/soa.txt')
    expect(field('ICF file path').value).toBe('/studies/A/icf.txt')

    await click('Resume session (B)')

    assertSessionB()
    expect(field('SoA file path').value).toBe('')
    expect(field('ICF file path').value).toBe('')
    expect(field('Rationale note').value).toBe('')
    await click('Run pre-check')
    expect(bridge.runPreCheck).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'B',
      outputDir: '/reviews/B',
      actorAlias: 'local.reviewer',
      sources: [
        { documentId: 'DOC-PROTOCOL', role: 'PROTOCOL', filePath: '/studies/B/protocol.txt' }
      ]
    })
  })

  it('forgets the previous bundle path, passphrase and verification when another session is resumed', async () => {
    await renderWorkbench()
    await click('Resume session (A)')
    await fill('Evidence bundle passphrase (min 8 chars)', 'passphrase-A')
    await click('Export QA report')
    await click('Verify bundle')
    expect(container.textContent).toContain('Bundle chain verified')

    await click('Resume session (B)')

    expect(field('Evidence bundle passphrase (min 8 chars)').value).toBe('')
    expect(container.textContent).not.toContain('Bundle chain verified')
    await fill('Evidence bundle passphrase (min 8 chars)', 'passphrase-B')
    await click('Verify bundle')
    expect(bridge.verifyEvidenceBundle).toHaveBeenLastCalledWith({
      bundlePath: '/reviews/B/ClinArc_Evidence_Bundle.enc.json',
      passphrase: 'passphrase-B'
    })
  })

  it('does not keep omitted source metadata from a previous session in an older snapshot', async () => {
    bridge.loadSession.mockResolvedValueOnce(sessionA).mockResolvedValueOnce({
      ...sessionB,
      sources: undefined,
      documentPreviews: undefined
    })
    await renderWorkbench()
    await click('Resume session (A)')
    await click('Resume session (B)')
    for (const label of ['Protocol file path', 'SoA file path', 'ICF file path']) {
      expect(field(label).value).toBe('')
    }
  })

  it('disables review and export actions as soon as a replacement session starts loading', async () => {
    const pending = deferred<ClinArcPreCheckSnapshot>()
    await renderWorkbench()
    await click('Resume session (A)')
    await fill('Rationale note', 'A-only reviewer draft')
    bridge.loadSession.mockReturnValueOnce(pending.promise)

    await click('Resume session (B)')

    expect(button('Export QA report').disabled).toBe(true)
    expect(button('Export EDC draft').disabled).toBe(true)
    expect(button('Verify bundle').disabled).toBe(true)
    expect(container.textContent).not.toContain('Issue for A')
    expect(container.textContent).not.toContain('Confirm issue')
    await act(async () => pending.resolve(sessionB))
    assertSessionB()
  })

  it.each(['resolve', 'reject'] as const)(
    'ignores a %s from a saved-session request superseded by a newer selection',
    async (outcome) => {
      const pending = deferred<ClinArcPreCheckSnapshot>()
      bridge.loadSession.mockReturnValueOnce(pending.promise)
      await renderWorkbench()
      await click('Resume session (A)')
      await click('Resume session (B)')

      await act(async () => {
        if (outcome === 'resolve') pending.resolve(sessionA)
        else pending.reject(new Error('obsolete A load error'))
      })

      assertSessionB()
      expect(container.textContent).not.toContain('obsolete A load error')
      await click('Export QA report')
      expect(bridge.exportQaReport).toHaveBeenLastCalledWith({
        sessionId: 'B',
        actorAlias: 'local.reviewer',
        passphrase: undefined
      })
    }
  )

  it.each(['resolve', 'reject'] as const)(
    'ignores a %s from a pre-check after the user resumes another session',
    async (outcome) => {
      const pending = deferred<ClinArcPreCheckSnapshot>()
      bridge.runPreCheck.mockReturnValueOnce(pending.promise)
      await renderWorkbench()
      await click('Resume session (A)')
      await click('Run pre-check')
      await click('Resume session (B)')

      await act(async () => {
        if (outcome === 'resolve') pending.resolve(sessionA)
        else pending.reject(new Error('obsolete A pre-check error'))
      })

      assertSessionB()
      expect(container.textContent).not.toContain('obsolete A pre-check error')
      await click('Export QA report')
      expect(bridge.exportQaReport).toHaveBeenLastCalledWith({
        sessionId: 'B',
        actorAlias: 'local.reviewer',
        passphrase: undefined
      })
    }
  )

  it.each(['resolve', 'reject'] as const)(
    'ignores a %s from an export owned by the previous session',
    async (outcome) => {
      const pending = deferred<ClinArcExportOutcome>()
      bridge.exportQaReport.mockReturnValueOnce(pending.promise)
      await renderWorkbench()
      await click('Resume session (A)')
      await fill('Evidence bundle passphrase (min 8 chars)', 'passphrase-A')
      await click('Export QA report')
      await click('Resume session (B)')
      bridge.listSessions.mockClear()

      await act(async () => {
        if (outcome === 'resolve') pending.resolve(exportOf(sessionA))
        else pending.reject(new Error('obsolete A export error'))
      })

      assertSessionB()
      expect(container.textContent).not.toContain('obsolete A export error')
      expect(bridge.listSessions).not.toHaveBeenCalled()
      await fill('Evidence bundle passphrase (min 8 chars)', 'passphrase-B')
      await click('Verify bundle')
      expect(bridge.verifyEvidenceBundle).toHaveBeenLastCalledWith({
        bundlePath: '/reviews/B/ClinArc_Evidence_Bundle.enc.json',
        passphrase: 'passphrase-B'
      })
    }
  )

  it.each(['resolve', 'reject'] as const)(
    'ignores a %s from evidence verification owned by the previous session',
    async (outcome) => {
      const pending = deferred<ClinArcEvidenceVerificationOutcome>()
      bridge.verifyEvidenceBundle.mockReturnValueOnce(pending.promise)
      await renderWorkbench()
      await click('Resume session (A)')
      await fill('Evidence bundle passphrase (min 8 chars)', 'passphrase-A')
      await click('Verify bundle')
      await click('Resume session (B)')

      await act(async () => {
        if (outcome === 'resolve') pending.resolve(verifiedA)
        else pending.reject(new Error('obsolete A verification error'))
      })

      assertSessionB()
      expect(container.textContent).not.toContain('Bundle chain verified')
      expect(container.textContent).not.toContain('obsolete A verification error')
    }
  )

  it.each(['resolve', 'reject'] as const)(
    'ignores a %s from a disposition owned by the previous session',
    async (outcome) => {
      const pending = deferred<ClinArcPreCheckSnapshot>()
      bridge.recordDisposition.mockReturnValueOnce(pending.promise)
      await renderWorkbench()
      await click('Resume session (A)')
      await fill('Rationale note', 'A-only review rationale')
      await click('Confirm issue')
      expect(bridge.recordDisposition).toHaveBeenCalledExactlyOnceWith({
        sessionId: 'A',
        findingId: 'finding-A',
        action: 'ACCEPT_CONFLICT',
        rationale: 'A-only review rationale',
        actorAlias: 'local.reviewer'
      })
      await click('Resume session (B)')
      await fill('Rationale note', 'B-only unsaved draft')
      bridge.listSessions.mockClear()

      await act(async () => {
        if (outcome === 'resolve') pending.resolve(sessionA)
        else pending.reject(new Error('obsolete A disposition error'))
      })

      assertSessionB()
      expect(field('Rationale note').value).toBe('B-only unsaved draft')
      expect(container.textContent).not.toContain('obsolete A disposition error')
      expect(bridge.listSessions).not.toHaveBeenCalled()
    }
  )

  it('ignores an export completed after the workbench is unmounted', async () => {
    const pending = deferred<ClinArcExportOutcome>()
    bridge.exportQaReport.mockReturnValueOnce(pending.promise)
    await renderWorkbench()
    await click('Resume session (A)')
    await click('Export QA report')
    bridge.listSessions.mockClear()

    await act(async () => root.render(null))
    await act(async () => pending.resolve(exportOf(sessionA)))

    expect(bridge.listSessions).not.toHaveBeenCalled()
    expect(container.textContent).toBe('')
  })

  it('keeps current-session review, report export and bundle verification usable', async () => {
    bridge.recordDisposition.mockResolvedValueOnce({
      ...sessionA,
      findings: [
        {
          ...sessionA.findings[0]!,
          disposition: 'ACCEPT_CONFLICT',
          reviewerRationale: 'Current review rationale'
        }
      ]
    })
    await renderWorkbench()
    await click('Resume session (A)')
    await fill('Rationale note', 'Current review rationale')
    await click('Confirm issue')
    expect(container.textContent).toContain('ACCEPT_CONFLICT')
    expect(field('Rationale note').value).toBe('')

    await fill('Evidence bundle passphrase (min 8 chars)', 'current-passphrase')
    await click('Export QA report')
    expect(bridge.exportQaReport).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'A',
      actorAlias: 'local.reviewer',
      passphrase: 'current-passphrase'
    })
    await click('Verify bundle')
    expect(bridge.verifyEvidenceBundle).toHaveBeenCalledExactlyOnceWith({
      bundlePath: '/reviews/A/ClinArc_Evidence_Bundle.enc.json',
      passphrase: 'current-passphrase'
    })
    expect(container.textContent).toContain('Bundle chain verified')
    await click('Export EDC draft')
    expect(bridge.exportEdcDraft).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'A',
      studyOid: 'CLINARC-STUDY-01'
    })
  })

  it('binds responses to a new pre-check even when its session ID is unchanged', async () => {
    const pending = deferred<ClinArcExportOutcome>()
    const revision = {
      ...sessionA,
      outputDir: '/reviews/A-revision',
      sources: [
        {
          documentId: 'A-PROTOCOL-REVISION',
          role: 'PROTOCOL' as const,
          filePath: '/studies/A-revision/protocol.txt'
        }
      ]
    }
    bridge.exportQaReport.mockReturnValueOnce(pending.promise)
    bridge.runPreCheck.mockResolvedValueOnce(revision)
    await renderWorkbench()
    await click('Resume session (A)')
    await fill('Evidence bundle passphrase (min 8 chars)', 'old-passphrase')
    await click('Export QA report')
    await fill('Protocol file path', '/studies/A-revision/protocol.txt')
    await fill('Output directory', '/reviews/A-revision')
    await click('Run pre-check')

    await act(async () => pending.resolve(exportOf(sessionA)))

    expect(field('Output directory').value).toBe('/reviews/A-revision')
    await fill('Evidence bundle passphrase (min 8 chars)', 'new-passphrase')
    await click('Verify bundle')
    expect(bridge.verifyEvidenceBundle).toHaveBeenLastCalledWith({
      bundlePath: '/reviews/A-revision/ClinArc_Evidence_Bundle.enc.json',
      passphrase: 'new-passphrase'
    })
  })

  it('rejects old rendered action handlers before the replacement state is committed', async () => {
    const pending = deferred<ClinArcPreCheckSnapshot>()
    await renderWorkbench()
    await click('Resume session (A)')
    await fill('Evidence bundle passphrase (min 8 chars)', 'passphrase-A')
    bridge.loadSession.mockImplementationOnce(() => {
      button('Export QA report').click()
      button('Verify bundle').click()
      button('Confirm issue').click()
      return pending.promise
    })

    await click('Resume session (B)')

    expect(bridge.exportQaReport).not.toHaveBeenCalled()
    expect(bridge.verifyEvidenceBundle).not.toHaveBeenCalled()
    expect(bridge.recordDisposition).not.toHaveBeenCalled()
    await act(async () => pending.resolve(sessionB))
    assertSessionB()
  })

  it.each(['resolve', 'reject'] as const)(
    'ignores a %s from an EDC export owned by the previous session',
    async (outcome) => {
      const pending = deferred<ClinArcExportOutcome>()
      bridge.exportEdcDraft.mockReturnValueOnce(pending.promise)
      await renderWorkbench()
      await click('Resume session (A)')
      await click('Export EDC draft')
      await click('Resume session (B)')

      await act(async () => {
        if (outcome === 'resolve') pending.resolve(exportOf(sessionA))
        else pending.reject(new Error('obsolete A EDC export error'))
      })

      assertSessionB()
      const statuses = [...container.querySelectorAll('[role="status"]')]
      expect(statuses.some((status) => status.textContent?.includes('/reviews/A'))).toBe(false)
      expect(container.textContent).not.toContain('obsolete A EDC export error')
    }
  )

  it('ignores a native file-picker response from the previous session', async () => {
    const pending = deferred<{ canceled: boolean; filePath: string | null }>()
    bridge.pickClinicalFile.mockReturnValueOnce(pending.promise)
    await renderWorkbench()
    await click('Resume session (A)')
    await act(async () => {
      const browse = [...container.querySelectorAll('button')].find(
        (element) => element.textContent?.trim() === 'Browse file'
      )!
      browse.click()
    })
    await click('Resume session (B)')

    await act(async () =>
      pending.resolve({ canceled: false, filePath: '/studies/A-replacement/protocol.txt' })
    )

    assertSessionB()
  })

  it('ignores a native output-picker response from the previous session', async () => {
    const pending = deferred<{ canceled: boolean; directoryPath: string | null }>()
    bridge.pickOutputDirectory.mockReturnValueOnce(pending.promise)
    await renderWorkbench()
    await click('Resume session (A)')
    await click('Select folder')
    await click('Resume session (B)')

    await act(async () =>
      pending.resolve({ canceled: false, directoryPath: '/reviews/A-replacement' })
    )

    assertSessionB()
  })

  it('keeps a new session listed when the initial saved-session read finishes late', async () => {
    const initial = deferred<readonly ClinArcSavedSessionSummary[]>()
    bridge.listSessions
      .mockReturnValueOnce(initial.promise)
      .mockResolvedValueOnce([summaryOf(sessionB)])
    await renderWorkbench()
    await fill('Protocol file path', '/studies/B/protocol.txt')
    await fill('Output directory', '/reviews/B')
    await click('Run pre-check')
    expect(bridge.listSessions).toHaveBeenCalledTimes(2)
    expect(button('Resume session (B)')).toBeDefined()

    await act(async () => initial.resolve([]))

    expect(
      [...container.querySelectorAll('button')].map((element) => element.textContent?.trim())
    ).toContain('Resume session (B)')
    assertSessionB()
  })

  it('keeps the newest catalog after same-session refreshes finish out of order', async () => {
    const older = deferred<readonly ClinArcSavedSessionSummary[]>()
    const newer = deferred<readonly ClinArcSavedSessionSummary[]>()
    const sessionC = makeSnapshot('C', ['PROTOCOL'])
    await renderWorkbench()
    await click('Resume session (A)')
    bridge.listSessions.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
    await click('Export QA report')
    await click('Export QA report')
    expect(bridge.listSessions).toHaveBeenCalledTimes(3)

    await act(async () =>
      newer.resolve([summaryOf(sessionC), summaryOf(sessionB), summaryOf(sessionA)])
    )
    expect(button('Resume session (C)')).toBeDefined()
    await act(async () => older.resolve([summaryOf(sessionA), summaryOf(sessionB)]))

    expect(
      [...container.querySelectorAll('button')].map((element) => element.textContent?.trim())
    ).toContain('Resume session (C)')
    expect(container.textContent).toContain('Issue for A')
  })
})
