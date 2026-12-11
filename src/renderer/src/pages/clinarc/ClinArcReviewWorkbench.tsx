import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ClipboardList, Download, KeyRound, Plus, Settings } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ErrorNotice } from '@/components/error-notice'
import { describeError, type UserFacingError } from '@/lib/errors'
import { cn } from '@/lib/utils'
import { entitlementLabel, stateLabel, type DocRole } from '@/lib/labels'
import { useReviewTimer } from '@/lib/review-timer'
import { isPlainShortcut } from '@/lib/shortcuts'
import type {
  ClinArcFindingAnchor,
  ClinArcLicenseAndRuleStatus,
  ClinArcPreCheckSnapshot,
  ClinArcRunProgress,
  ClinArcSavedSessionSummary,
  ClinArcSettings,
  ClinArcWorkbenchFinding
} from '../../../../shared/clinarc/ipc-contract'
import { ExportDialog } from './ExportDialog'
import { FindingDecision } from './FindingDecision'
import { FindingsPanel } from './FindingsPanel'
import { LicenseDialog } from './LicenseDialog'
import { DEFAULT_FILTERS, filterFindings, type FindingFilters } from '@/lib/finding-filters'
import { SessionList } from './SessionList'
import { SettingsDialog } from './SettingsDialog'
import { SourcePane } from './SourcePane'
import { SourceSetup, type SourcePaths } from './SourceSetup'
import { SponsorDesignWorkbench } from './SponsorDesignWorkbench'
import clinArcMark from '@/assets/clinarc-mark.svg'

const EMPTY_PATHS: SourcePaths = { PROTOCOL: '', SOA: '', ICF: '' }
const newSessionId = (): string => `session-${new Date().toISOString().replace(/[:.]/g, '-')}`

export const ClinArcReviewWorkbench = (): React.JSX.Element => {
  const { t } = useTranslation()

  const [settings, setSettings] = useState<ClinArcSettings | null>(null)
  const [license, setLicense] = useState<ClinArcLicenseAndRuleStatus | null>(null)
  const [sessions, setSessions] = useState<readonly ClinArcSavedSessionSummary[]>([])
  const [paths, setPaths] = useState<SourcePaths>(EMPTY_PATHS)
  const [outputDir, setOutputDir] = useState('')
  const [snapshot, setSnapshot] = useState<ClinArcPreCheckSnapshot | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [activeRole, setActiveRole] = useState<DocRole>('PROTOCOL')
  const [anchor, setAnchor] = useState<ClinArcFindingAnchor | null>(null)
  const [filters, setFilters] = useState<FindingFilters>(DEFAULT_FILTERS)
  const [error, setError] = useState<UserFacingError | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [running, setRunning] = useState(false)
  const [runProgress, setRunProgress] = useState<ClinArcRunProgress | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [licenseOpen, setLicenseOpen] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [showStudyDesign, setShowStudyDesign] = useState(false)
  const [studyDirty, setStudyDirty] = useState(false)
  const [linkedCode, setLinkedCode] = useState<string | undefined>()
  const generationRef = useRef(0)

  const firstRun = settings !== null && !settings.actorAlias
  const readOnly = Boolean(license?.readOnlyDegraded)
  const licensed = license?.licensingMode === 'LICENSED'

  const reportError = useCallback((err: unknown) => setError(describeError(t, err)), [t])
  const refreshSessions = useCallback(async () => {
    try {
      setSessions(await window.clinarc.listSessions())
    } catch (err) {
      reportError(err)
    }
  }, [reportError])

  useEffect(() => {
    let active = true
    void Promise.all([
      window.clinarc.getSettings(),
      window.clinarc.getLicenseStatus(),
      window.clinarc.listSessions()
    ])
      .then(([loadedSettings, status, list]) => {
        if (!active) return
        setSettings(loadedSettings)
        setOutputDir((prev) => prev || loadedSettings.defaultOutputDir)
        setLicense(status)
        setSessions(list)
        if (!loadedSettings.actorAlias) setSettingsOpen(true)
      })
      .catch((err: unknown) => active && reportError(err))
    return () => {
      active = false
    }
  }, [reportError])

  // clinarc://activate links from the post-payment page or the activation email.
  useEffect(
    () =>
      window.clinarc.onActivationLink((code) => {
        setLinkedCode(code)
        setLicenseOpen(true)
      }),
    []
  )

  useEffect(() => {
    if (!running) return
    return window.clinarc.onRunProgress(setRunProgress)
  }, [running])

  const selected: ClinArcWorkbenchFinding | null =
    snapshot?.findings.find((f) => f.findingId === selectedId) ?? null
  const timer = useReviewTimer(
    snapshot && selected ? `${snapshot.sessionId}:${selected.findingId}` : null
  )

  const selectFinding = useCallback(
    (finding: ClinArcWorkbenchFinding | null, target?: ClinArcFindingAnchor): void => {
      setSelectedId(finding?.findingId ?? null)
      const nextAnchor = target ?? finding?.anchors?.[0] ?? null
      setAnchor(nextAnchor)
      if (nextAnchor) setActiveRole(nextAnchor.documentRole)
    },
    []
  )

  // J / K step through the findings in their current filtered order.
  useEffect(() => {
    if (!snapshot || showStudyDesign) return
    const onKeyDown = (event: KeyboardEvent): void => {
      const key = event.key.toLowerCase()
      if ((key !== 'j' && key !== 'k') || !isPlainShortcut(event)) return
      const order = filterFindings(snapshot.findings, filters)
      if (order.length === 0) return
      const index = order.findIndex((f) => f.findingId === selectedId)
      const next =
        index === -1
          ? order[0]
          : order[key === 'j' ? Math.min(index + 1, order.length - 1) : Math.max(index - 1, 0)]
      event.preventDefault()
      if (next.findingId !== selectedId) selectFinding(next)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [snapshot, filters, selectedId, showStudyDesign, selectFinding])

  const openSnapshot = (next: ClinArcPreCheckSnapshot): void => {
    setSnapshot(next)
    setFilters(DEFAULT_FILTERS)
    const first = next.findings.find((f) => !f.disposition) ?? next.findings[0] ?? null
    selectFinding(first)
    if (!first) setActiveRole(next.documentPreviews?.[0]?.role ?? 'PROTOCOL')
  }

  const beginTransition = (): number => {
    setError(null)
    setNotice(null)
    return ++generationRef.current
  }

  const runPreCheck = async (): Promise<void> => {
    if (!settings) return
    const generation = beginTransition()
    setRunProgress(null)
    setRunning(true)
    try {
      const sources = (['PROTOCOL', 'SOA', 'ICF'] as const)
        .filter((role) => paths[role].trim())
        .map((role) => ({ documentId: `DOC-${role}`, role, filePath: paths[role].trim() }))
      const result = await window.clinarc.runPreCheck({
        sessionId: newSessionId(),
        outputDir: outputDir.trim(),
        actorAlias: settings.actorAlias,
        sources
      })
      if (generation !== generationRef.current) return
      openSnapshot(result)
      await refreshSessions()
    } catch (err) {
      if (generation === generationRef.current) reportError(err)
    } finally {
      setRunning(false)
    }
  }

  const resumeSession = async (session: ClinArcSavedSessionSummary): Promise<void> => {
    const generation = beginTransition()
    try {
      const restored = await window.clinarc.loadSession({ stateFilePath: session.stateFilePath })
      if (generation !== generationRef.current) return
      openSnapshot(restored)
    } catch (err) {
      if (generation === generationRef.current) reportError(err)
    }
  }

  const deleteSession = async (session: ClinArcSavedSessionSummary): Promise<void> => {
    setError(null)
    try {
      setSessions(await window.clinarc.deleteSession({ stateFilePath: session.stateFilePath }))
    } catch (err) {
      reportError(err)
    }
  }

  const recordDecision = async (
    decision: Parameters<React.ComponentProps<typeof FindingDecision>['onSubmit']>[0]
  ): Promise<void> => {
    if (!snapshot || !selected || !settings) return
    const generation = generationRef.current
    setSubmitting(true)
    setError(null)
    try {
      const updated = await window.clinarc.recordDisposition({
        sessionId: snapshot.sessionId,
        findingId: selected.findingId,
        action: decision.action,
        reasonCode: decision.reasonCode,
        rationale: decision.rationale || undefined,
        actorAlias: settings.actorAlias,
        elapsedMs: timer.readElapsedMs()
      })
      if (generation !== generationRef.current) return
      setSnapshot(updated)
      // Move to the next pending finding in the current filtered order.
      const order = filterFindings(updated.findings, filters)
      const index = order.findIndex((f) => f.findingId === selected.findingId)
      const next =
        order.slice(index + 1).find((f) => !f.disposition) ??
        order.find((f) => !f.disposition && f.findingId !== selected.findingId)
      if (next) selectFinding(next)
      else timer.restart()
      void refreshSessions()
    } catch (err) {
      reportError(err)
    } finally {
      setSubmitting(false)
    }
  }

  const pickFile = async (role: DocRole): Promise<void> => {
    try {
      const res = await window.clinarc.pickClinicalFile({ role })
      if (!res.canceled && res.filePath) setPaths((prev) => ({ ...prev, [role]: res.filePath! }))
    } catch (err) {
      reportError(err)
    }
  }

  const pickOutput = async (): Promise<void> => {
    try {
      const res = await window.clinarc.pickOutputDirectory()
      if (!res.canceled && res.directoryPath) setOutputDir(res.directoryPath)
    } catch (err) {
      reportError(err)
    }
  }

  const blockers = snapshot?.parseBlindSpots ?? []

  /** Leaves the study design workspace, asking first if it has unsaved changes. */
  const leaveStudyDesign = (): boolean => {
    if (!showStudyDesign) return true
    if (studyDirty && !window.confirm(t('Discard unsaved study changes?'))) return false
    setShowStudyDesign(false)
    setStudyDirty(false)
    return true
  }

  const navItem =
    'h-8 w-full justify-start gap-2.5 px-2 font-normal text-ink-muted hover:bg-hairline/60 hover:text-foreground'

  return (
    <div className="flex h-svh overflow-hidden bg-paper text-foreground">
      <aside className="flex w-56 shrink-0 flex-col bg-paper-subtle">
        <div className="flex h-14 shrink-0 items-center gap-2.5 px-4">
          <img src={clinArcMark} alt="" className="size-6 shrink-0" />
          <span className="text-sm font-semibold tracking-tight">ClinArc</span>
        </div>
        <nav aria-label={t('Main')} className="flex min-h-0 flex-1 flex-col gap-5 px-2 pb-2">
          <Button
            type="button"
            variant="ghost"
            aria-current={snapshot || showStudyDesign ? undefined : 'page'}
            className={cn(
              navItem,
              !snapshot && !showStudyDesign && 'bg-card font-medium text-foreground'
            )}
            onClick={() => {
              if (!leaveStudyDesign()) return
              beginTransition()
              setSnapshot(null)
              setSelectedId(null)
            }}
          >
            <Plus aria-hidden="true" />
            {t('New pre-check')}
          </Button>
          <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto">
            <SessionList
              sessions={sessions}
              activeSessionId={showStudyDesign ? undefined : snapshot?.sessionId}
              onResume={(s) => {
                if (leaveStudyDesign()) void resumeSession(s)
              }}
              onDelete={(s) => void deleteSession(s)}
            />
          </div>
          <div className="space-y-px">
            <Button
              type="button"
              variant="ghost"
              aria-current={showStudyDesign ? 'page' : undefined}
              className={cn(navItem, showStudyDesign && 'bg-card font-medium text-foreground')}
              onClick={() => setShowStudyDesign(true)}
            >
              <ClipboardList aria-hidden="true" />
              {t('Study design workspace')}
            </Button>
            {license ? (
              <Button
                type="button"
                variant="ghost"
                className={navItem}
                onClick={() => setLicenseOpen(true)}
              >
                <KeyRound aria-hidden="true" />
                {entitlementLabel(t, license)}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              className={navItem}
              onClick={() => setSettingsOpen(true)}
            >
              <Settings aria-hidden="true" />
              {t('Settings')}
            </Button>
          </div>
        </nav>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        <div className="space-y-2 px-6 pt-4 empty:hidden">
          {readOnly && !showStudyDesign ? (
            <ErrorNotice
              tone="warning"
              title={t(
                'Your license has expired. Saved sessions stay readable; refresh or activate your seat to run new pre-checks.'
              )}
              action={
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => setLicenseOpen(true)}
                >
                  {t('Open license')}
                </Button>
              }
            />
          ) : null}
          {error ? (
            <ErrorNotice
              title={error.title}
              description={error.detail}
              onDismiss={() => setError(null)}
              dismissLabel={t('Dismiss')}
            />
          ) : null}
          {notice ? (
            <ErrorNotice
              tone="success"
              title={notice}
              onDismiss={() => setNotice(null)}
              dismissLabel={t('Dismiss')}
            />
          ) : null}
          {blockers.length > 0 && !showStudyDesign ? (
            <ErrorNotice
              tone="warning"
              title={t(
                'Some documents were not fully parsed. Their content cannot count as checked.'
              )}
              description={blockers.map((b) => `${b.documentId} (${b.parseStatus})`).join(', ')}
            />
          ) : null}
        </div>

        {showStudyDesign ? (
          <SponsorDesignWorkbench
            readOnly={license?.readOnlyDegraded ?? true}
            onDirtyChange={setStudyDirty}
          />
        ) : !snapshot ? (
          <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto w-full max-w-xl px-8 pt-[12vh] pb-16">
              <SourceSetup
                paths={paths}
                outputDir={outputDir}
                running={running}
                progress={runProgress}
                disabledReason={
                  readOnly
                    ? t('New pre-checks need an active license.')
                    : firstRun
                      ? t('Set your reviewer name in Settings first.')
                      : undefined
                }
                onPathChange={(role, path) => setPaths((prev) => ({ ...prev, [role]: path }))}
                onBrowse={(role) => void pickFile(role)}
                onBrowseOutput={() => void pickOutput()}
                onRun={() => void runPreCheck()}
              />
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1">
            <section aria-label={t('Source documents')} className="flex min-w-0 flex-1 flex-col">
              <SourcePane
                previews={snapshot.documentPreviews ?? []}
                activeRole={activeRole}
                anchor={anchor}
                diagnostics={snapshot.parseDiagnostics ?? []}
                onSelectRole={setActiveRole}
                actions={
                  <Button type="button" size="sm" onClick={() => setExportOpen(true)}>
                    <Download aria-hidden="true" />
                    {t('Export…')}
                  </Button>
                }
              />
            </section>
            <section
              aria-label={t('Findings')}
              className="flex w-[380px] shrink-0 flex-col bg-paper-subtle xl:w-[440px]"
            >
              <FindingsPanel
                findings={snapshot.findings}
                coverage={snapshot.ruleCoverage ?? []}
                selectedId={selectedId}
                filters={filters}
                onFiltersChange={setFilters}
                onSelect={(f) => selectFinding(f)}
                onJumpToAnchor={(f, a) => selectFinding(f, a)}
              />
              {selected ? (
                <FindingDecision
                  key={`${snapshot.sessionId}:${selected.findingId}`}
                  finding={selected}
                  readOnly={readOnly}
                  submitting={submitting}
                  onSubmit={(d) => void recordDecision(d)}
                />
              ) : null}
              {selected ? (
                <span className="sr-only" aria-live="polite">
                  {stateLabel(t, selected.state)}: {selected.summary}
                </span>
              ) : null}
            </section>
          </div>
        )}
      </main>

      {settings ? (
        <SettingsDialog
          open={settingsOpen}
          firstRun={firstRun}
          settings={settings}
          licensed={licensed}
          onOpenChange={setSettingsOpen}
          onSaved={(saved) => {
            setSettings(saved)
            setOutputDir((prev) => prev || saved.defaultOutputDir)
          }}
        />
      ) : null}
      {license ? (
        <LicenseDialog
          key={linkedCode ?? 'manual'}
          open={licenseOpen}
          status={license}
          prefillCode={linkedCode}
          onOpenChange={setLicenseOpen}
          onStatusChange={setLicense}
        />
      ) : null}
      {snapshot && settings ? (
        <ExportDialog
          open={exportOpen}
          snapshot={snapshot}
          actorAlias={settings.actorAlias}
          onOpenChange={setExportOpen}
          onExported={() => void refreshSessions()}
        />
      ) : null}
    </div>
  )
}
