import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ClipboardList, Download, KeyRound, Plus, Settings } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ErrorNotice } from '@/components/error-notice'
import { describeError, type UserFacingError } from '@/lib/errors'
import { entitlementLabel, stateLabel, type DocRole } from '@/lib/labels'
import { useReviewTimer } from '@/lib/review-timer'
import type {
  ClinArcFindingAnchor,
  ClinArcLicenseAndRuleStatus,
  ClinArcPreCheckSnapshot,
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
  const [submitting, setSubmitting] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [licenseOpen, setLicenseOpen] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [showStudyDesign, setShowStudyDesign] = useState(false)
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
        setShowStudyDesign(false)
        setLicenseOpen(true)
      }),
    []
  )

  const visibleFindings = useMemo(
    () => (snapshot ? filterFindings(snapshot.findings, filters) : []),
    [snapshot, filters]
  )
  const selected: ClinArcWorkbenchFinding | null =
    snapshot?.findings.find((f) => f.findingId === selectedId) ?? null
  const timer = useReviewTimer(
    snapshot && selected ? `${snapshot.sessionId}:${selected.findingId}` : null
  )

  const selectFinding = (
    finding: ClinArcWorkbenchFinding | null,
    target?: ClinArcFindingAnchor
  ): void => {
    setSelectedId(finding?.findingId ?? null)
    const nextAnchor = target ?? finding?.anchors?.[0] ?? null
    setAnchor(nextAnchor)
    if (nextAnchor) setActiveRole(nextAnchor.documentRole)
  }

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

  if (showStudyDesign) {
    return (
      <SponsorDesignWorkbench
        readOnly={license?.readOnlyDegraded ?? true}
        onBack={() => setShowStudyDesign(false)}
      />
    )
  }

  return (
    <main className="flex h-svh flex-col overflow-hidden bg-paper text-foreground">
      <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-hairline bg-paper px-5">
        <div className="flex min-w-0 items-center gap-3">
          <img src={clinArcMark} alt="" className="size-6 shrink-0" />
          <span className="text-sm font-semibold tracking-tight">ClinArc</span>
          <span className="hidden text-sm text-ink-muted sm:inline">
            {t('Local consistency pre-check')}
          </span>
          {snapshot ? (
            <>
              <span aria-hidden="true" className="hidden h-4 w-px bg-hairline-strong md:block" />
              <span
                className="hidden min-w-0 truncate font-mono text-xs text-ink-muted md:inline"
                title={snapshot.outputDir}
              >
                {snapshot.outputDir}
              </span>
            </>
          ) : null}
        </div>
        <nav aria-label={t('Main')} className="flex shrink-0 items-center gap-1">
          {snapshot ? (
            <>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  beginTransition()
                  setSnapshot(null)
                  setSelectedId(null)
                }}
              >
                <Plus aria-hidden="true" />
                {t('New pre-check')}
              </Button>
              <Button type="button" className="mx-1" onClick={() => setExportOpen(true)}>
                <Download aria-hidden="true" />
                {t('Export…')}
              </Button>
            </>
          ) : null}
          <Button type="button" variant="ghost" onClick={() => setShowStudyDesign(true)}>
            <ClipboardList aria-hidden="true" />
            {t('Study design workspace')}
          </Button>
          {license ? (
            <Button type="button" variant="ghost" onClick={() => setLicenseOpen(true)}>
              <KeyRound aria-hidden="true" />
              {entitlementLabel(t, license)}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t('Settings')}
            title={t('Settings')}
            onClick={() => setSettingsOpen(true)}
          >
            <Settings aria-hidden="true" />
          </Button>
        </nav>
      </header>

      <div className="space-y-2 px-5 pt-4 empty:hidden">
        {readOnly ? (
          <ErrorNotice
            tone="warning"
            title={t(
              'Your license has expired. Saved sessions stay readable; refresh or activate your seat to run new pre-checks.'
            )}
            action={
              <Button
                type="button"
                size="sm"
                variant="outline"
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
        {blockers.length > 0 ? (
          <ErrorNotice
            tone="warning"
            title={t(
              'Some documents were not fully parsed. Their content cannot count as checked.'
            )}
            description={blockers.map((b) => `${b.documentId} (${b.parseStatus})`).join(', ')}
          />
        ) : null}
      </div>

      {!snapshot ? (
        <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto grid w-full max-w-6xl items-start gap-x-12 gap-y-10 px-6 py-10 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:px-10 lg:py-14">
            <SourceSetup
              paths={paths}
              outputDir={outputDir}
              running={running}
              disabledReason={
                readOnly
                  ? t('New pre-checks need an active license.')
                  : firstRun
                    ? t('Set your reviewer name in Settings first.')
                    : undefined
              }
              onPathChange={(role, path) => setPaths((prev) => ({ ...prev, [role]: path }))}
              onBrowse={(role) => void pickFile(role)}
              onOutputDirChange={setOutputDir}
              onBrowseOutput={() => void pickOutput()}
              onRun={() => void runPreCheck()}
            />
            <SessionList
              sessions={sessions}
              onResume={(s) => void resumeSession(s)}
              onDelete={(s) => void deleteSession(s)}
            />
          </div>
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,7fr)_minmax(380px,5fr)]">
          <section aria-label={t('Source documents')} className="flex min-h-0 flex-col bg-paper">
            <SourcePane
              previews={snapshot.documentPreviews ?? []}
              activeRole={activeRole}
              anchor={anchor}
              diagnostics={snapshot.parseDiagnostics ?? []}
              onSelectRole={setActiveRole}
            />
          </section>
          <section
            aria-label={t('Findings')}
            className="flex min-h-0 flex-col border-t border-hairline bg-card lg:border-t-0 lg:border-l"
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
            ) : visibleFindings.length > 0 ? (
              <p className="border-t border-hairline bg-paper-subtle px-5 py-4 text-sm text-muted-foreground">
                {t('Select a finding to review it.')}
              </p>
            ) : null}
            {selected ? (
              <span className="sr-only" aria-live="polite">
                {stateLabel(t, selected.state)}: {selected.summary}
              </span>
            ) : null}
          </section>
        </div>
      )}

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
    </main>
  )
}
