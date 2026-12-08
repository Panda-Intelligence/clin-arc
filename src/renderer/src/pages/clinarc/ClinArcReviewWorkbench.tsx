import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  History,
  KeyRound,
  LocateFixed,
  Play,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Upload
} from 'lucide-react'
import { SponsorDesignWorkbench } from './SponsorDesignWorkbench'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type {
  ClinArcDocumentPreviewModel,
  ClinArcEvidenceVerificationOutcome,
  ClinArcFindingAnchor,
  ClinArcLicenseAndRuleStatus,
  ClinArcPreCheckSnapshot,
  ClinArcSavedSessionSummary,
  ClinArcSlmDisambiguationOutcome,
  ClinArcSlmStatus,
  ClinArcWorkbenchFinding
} from '../../../../shared/clinarc/ipc-contract'

type FilterState = 'ALL' | 'CONFLICT' | 'NEEDS_HUMAN_VERIFICATION' | 'INSUFFICIENT_EVIDENCE'
type DocRole = 'PROTOCOL' | 'SOA' | 'ICF'

export const ClinArcReviewWorkbench = ({ onGoHome }: { onGoHome?: () => void } = {}): React.JSX.Element => {
  const { t } = useTranslation()

  const [showStudyDesign, setShowStudyDesign] = useState(false)
  const [protocolPath, setProtocolPath] = useState('')
  const [soaPath, setSoaPath] = useState('')
  const [icfPath, setIcfPath] = useState('')
  const [outputDir, setOutputDir] = useState('')
  const [sessionIdInput, setSessionIdInput] = useState(() => `session-${Date.now()}`)

  const [savedSessions, setSavedSessions] = useState<readonly ClinArcSavedSessionSummary[]>([])
  const [snapshot, setSnapshot] = useState<ClinArcPreCheckSnapshot | null>(null)
  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(null)
  const [activePreviewRole, setActivePreviewRole] = useState<DocRole>('PROTOCOL')
  const [activeAnchor, setActiveAnchor] = useState<ClinArcFindingAnchor | null>(null)

  const [licenseStatus, setLicenseStatus] = useState<ClinArcLicenseAndRuleStatus | null>(null)
  const [showLicenseDrawer, setShowLicenseDrawer] = useState(false)
  const [controlPlaneOriginInput, setControlPlaneOriginInput] = useState('')
  const [activationCodeInput, setActivationCodeInput] = useState('')
  const [targetRuleVersionInput, setTargetRuleVersionInput] = useState('')
  const [slmStatus, setSlmStatus] = useState<ClinArcSlmStatus | null>(null)
  const [slmEndpointInput, setSlmEndpointInput] = useState('')
  const [slmModelInput, setSlmModelInput] = useState('')
  const [slmBusy, setSlmBusy] = useState(false)
  const [slmOutcomeByFindingId, setSlmOutcomeByFindingId] = useState<
    Record<string, ClinArcSlmDisambiguationOutcome>
  >({})

  const [filter, setFilter] = useState<FilterState>('ALL')
  const [rationale, setRationale] = useState('')
  const [bundlePassphrase, setBundlePassphrase] = useState('')
  const [lastEncryptedBundlePath, setLastEncryptedBundlePath] = useState<string | null>(null)
  const [verificationOutcome, setVerificationOutcome] =
    useState<ClinArcEvidenceVerificationOutcome | null>(null)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const previewContainerRef = useRef<HTMLDivElement | null>(null)
  const sessionGenerationRef = useRef(0)
  const savedSessionsRequestRef = useRef(0)
  const activeSnapshotRef = useRef<ClinArcPreCheckSnapshot | null>(null)

  const refreshSavedSessions = useCallback(async (generation: number) => {
    if (generation !== sessionGenerationRef.current || !window.clinarc?.listSessions) return
    const requestId = ++savedSessionsRequestRef.current
    try {
      const list = await window.clinarc.listSessions()
      if (
        generation === sessionGenerationRef.current &&
        requestId === savedSessionsRequestRef.current
      ) {
        setSavedSessions(list)
      }
    } catch {
      // Ignore if registry is empty before first run
    }
  }, [])

  useEffect(() => {
    let active = true
    try {
      if (window.clinarc?.listSessions) {
        const requestId = ++savedSessionsRequestRef.current
        void window.clinarc
          .listSessions()
          .then((list) => {
            if (active && requestId === savedSessionsRequestRef.current) setSavedSessions(list)
          })
          .catch(() => {
            // 首次启动尚无会话时保留空列表。
          })
      }
    } catch {
      // 桥接尚未就绪时保留本地默认状态。
    }

    try {
      if (window.clinarc?.getLicenseStatus) {
        void window.clinarc
          .getLicenseStatus()
          .then((status) => {
            if (!active) return
            setLicenseStatus(status)
            setControlPlaneOriginInput((previous) => previous || status.controlPlaneOrigin)
            if (status.readOnlyDegraded) setShowLicenseDrawer(true)
          })
          .catch(() => {
            // 状态读取失败时沿用现有离线默认状态。
          })
      }
    } catch {
      // 桥接尚未就绪时保留本地默认状态。
    }

    try {
      if (window.clinarc?.getSlmStatus) {
        void window.clinarc
          .getSlmStatus()
          .then((status) => {
            if (!active) return
            setSlmStatus(status)
            setSlmEndpointInput((previous) => previous || status.endpointUrl)
            setSlmModelInput((previous) => previous || status.modelId)
          })
          .catch(() => {
            // 默认保持本地 SLM 关闭状态。
          })
      }
    } catch {
      // 桥接尚未就绪时保留默认关闭状态。
    }

    return () => {
      active = false
      sessionGenerationRef.current += 1
      activeSnapshotRef.current = null
    }
  }, [])

  const visibleFindings: readonly ClinArcWorkbenchFinding[] = useMemo(
    () => snapshot?.findings.filter((f) => filter === 'ALL' || f.state === filter) ?? [],
    [snapshot, filter]
  )

  const selectedFinding = useMemo(
    () =>
      visibleFindings.find((f) => f.findingId === selectedFindingId) ?? visibleFindings[0] ?? null,
    [visibleFindings, selectedFindingId]
  )

  const jumpToAnchor = useCallback((anchor: ClinArcFindingAnchor) => {
    setActivePreviewRole(anchor.documentRole)
    setActiveAnchor(anchor)
    requestAnimationFrame(() => {
      const container = previewContainerRef.current
      if (!container) return
      const selector = anchor.cellRef
        ? `[data-anchor-cell="${anchor.tableId ?? ''}:${anchor.cellRef}"]`
        : `[data-anchor-page="${anchor.pageNumber}"]`
      const el = container.querySelector<HTMLElement>(selector)
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
  }, [])

  const handleSelectFinding = (finding: ClinArcWorkbenchFinding): void => {
    setSelectedFindingId(finding.findingId)
    const firstAnchor = finding.anchors?.[0]
    if (firstAnchor) {
      jumpToAnchor(firstAnchor)
    }
  }

  const handleActivateSeat = async (): Promise<void> => {
    if (!activationCodeInput.trim()) return
    setErrorMessage(null)
    setStatusMessage(null)
    try {
      const updated = await window.clinarc.activateSeat({
        activationCode: activationCodeInput.trim(),
        controlPlaneOrigin: controlPlaneOriginInput.trim() || undefined
      })
      setLicenseStatus(updated)
      setActivationCodeInput('')
      setStatusMessage(
        `${t('Seat activated')}: ${updated.subscriptionId ?? ''} (${updated.entitlementMode})`
      )
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    }
  }

  const handleRefreshLease = async (): Promise<void> => {
    setErrorMessage(null)
    setStatusMessage(null)
    try {
      const res = await window.clinarc.refreshLicenseLease({
        controlPlaneOrigin: controlPlaneOriginInput.trim() || undefined
      })
      setLicenseStatus(res.status)
      setStatusMessage(
        res.offlineFallback
          ? `${t('Offline 72h grace active')} (${t('{{hours}}h', { hours: res.status.graceRemainingHours ?? 0 })})`
          : `${t('Lease verified')}: ${res.status.entitlementMode}`
      )
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    }
  }

  const handleConfigureSlm = async (enabled: boolean): Promise<void> => {
    setErrorMessage(null)
    setStatusMessage(null)
    try {
      if (!window.clinarc?.configureSlm) {
        throw new Error(t('Local SLM bridge is unavailable in this environment.'))
      }
      const next = await window.clinarc.configureSlm({
        enabled,
        endpointUrl: slmEndpointInput.trim() || undefined,
        modelId: slmModelInput.trim() || undefined
      })
      setSlmStatus(next)
      setSlmEndpointInput(next.endpointUrl)
      setSlmModelInput(next.modelId)
      setStatusMessage(
        next.enabled
          ? next.reachable
            ? t('Local SLM enabled and reachable at {{url}}', { url: next.endpointUrl })
            : t('Local SLM enabled, but {{url}} is currently unreachable (fail-closed).', {
                url: next.endpointUrl
              })
          : t('Local SLM disabled (fail-closed).')
      )
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    }
  }

  const handleCheckSlmHealth = async (): Promise<void> => {
    setErrorMessage(null)
    try {
      if (!window.clinarc?.getSlmStatus) return
      const next = await window.clinarc.getSlmStatus()
      setSlmStatus(next)
      setStatusMessage(
        next.reachable
          ? t('Local SLM reachable ({{model}})', { model: next.modelId })
          : t('Local SLM not reachable (fail-closed).')
      )
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    }
  }

  const handleRunSlmDisambiguation = async (): Promise<void> => {
    if (!snapshot || !selectedFinding) return
    setErrorMessage(null)
    setSlmBusy(true)
    try {
      if (!window.clinarc?.disambiguateFinding) {
        throw new Error(t('Local SLM bridge is unavailable in this environment.'))
      }
      const outcome = await window.clinarc.disambiguateFinding({
        sessionId: snapshot.sessionId,
        findingId: selectedFinding.findingId
      })
      setSlmOutcomeByFindingId((prev) => ({
        ...prev,
        [selectedFinding.findingId]: outcome
      }))
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setSlmBusy(false)
    }
  }

  const handleSyncRulePack = async (): Promise<void> => {
    setErrorMessage(null)
    setStatusMessage(null)
    try {
      const outcome = await window.clinarc.syncRulePackUpdate({
        controlPlaneOrigin: controlPlaneOriginInput.trim() || undefined,
        targetVersion: targetRuleVersionInput.trim() || undefined
      })
      setLicenseStatus(outcome.status)
      setStatusMessage(
        outcome.updated
          ? `${t('Rule pack hot-updated')}: v${outcome.previousVersion} -> v${outcome.activeVersion} (${t('{{count}} rules', { count: outcome.ruleCount, defaultValue_one: '{{count}} rule' })} · ${t('SHA-256')} ${outcome.sha256.slice(0, 12)})`
          : `${t('Rule pack already up to date')}: v${outcome.activeVersion}`
      )
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    }
  }

  const handlePickClinicalFile = async (role: DocRole): Promise<void> => {
    const generation = sessionGenerationRef.current
    setErrorMessage(null)
    try {
      const res = await window.clinarc.pickClinicalFile({ role })
      if (generation !== sessionGenerationRef.current || res.canceled || !res.filePath) return
      if (role === 'PROTOCOL') setProtocolPath(res.filePath)
      else if (role === 'SOA') setSoaPath(res.filePath)
      else setIcfPath(res.filePath)
    } catch (err) {
      if (generation === sessionGenerationRef.current) {
        setErrorMessage(err instanceof Error ? err.message : String(err))
      }
    }
  }

  const handleDropFile = (role: DocRole, event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    const file = event.dataTransfer.files?.[0]
    if (!file || !window.clinarc.resolveDroppedFilePath) return
    const resolved = window.clinarc.resolveDroppedFilePath(file)
    if (!resolved) return
    if (role === 'PROTOCOL') setProtocolPath(resolved)
    else if (role === 'SOA') setSoaPath(resolved)
    else setIcfPath(resolved)
  }

  const handlePickOutputDirectory = async (): Promise<void> => {
    const generation = sessionGenerationRef.current
    setErrorMessage(null)
    try {
      const res = await window.clinarc.pickOutputDirectory()
      if (generation === sessionGenerationRef.current && !res.canceled && res.directoryPath) {
        setOutputDir(res.directoryPath)
      }
    } catch (err) {
      if (generation === sessionGenerationRef.current) {
        setErrorMessage(err instanceof Error ? err.message : String(err))
      }
    }
  }

  const beginSessionTransition = (): number => {
    const generation = ++sessionGenerationRef.current
    // Invalidate synchronously: callbacks from the previous render must not act
    // on its snapshot while React is committing the new selection.
    activeSnapshotRef.current = null
    setSnapshot(null)
    setSelectedFindingId(null)
    setActivePreviewRole('PROTOCOL')
    setActiveAnchor(null)
    setFilter('ALL')
    setRationale('')
    setBundlePassphrase('')
    setLastEncryptedBundlePath(null)
    setVerificationOutcome(null)
    setErrorMessage(null)
    setStatusMessage(null)
    return generation
  }

  const applyLoadedSnapshot = (res: ClinArcPreCheckSnapshot): void => {
    activeSnapshotRef.current = res
    setSnapshot(res)
    setSessionIdInput(res.sessionId)
    setOutputDir(res.selectedOutputDir ?? res.outputDir)
    setProtocolPath(res.sources?.find((source) => source.role === 'PROTOCOL')?.filePath ?? '')
    setSoaPath(res.sources?.find((source) => source.role === 'SOA')?.filePath ?? '')
    setIcfPath(res.sources?.find((source) => source.role === 'ICF')?.filePath ?? '')
    const firstFinding = res.findings[0] ?? null
    setSelectedFindingId(firstFinding?.findingId ?? null)
    const firstAnchor = firstFinding?.anchors?.[0] ?? null
    setActivePreviewRole(firstAnchor?.documentRole ?? res.documentPreviews?.[0]?.role ?? 'PROTOCOL')
    setActiveAnchor(firstAnchor)
  }

  const handleRunPreCheck = async (): Promise<void> => {
    const generation = beginSessionTransition()
    try {
      const sources = [
        protocolPath.trim()
          ? { documentId: 'DOC-PROTOCOL', role: 'PROTOCOL' as const, filePath: protocolPath.trim() }
          : null,
        soaPath.trim()
          ? { documentId: 'DOC-SOA', role: 'SOA' as const, filePath: soaPath.trim() }
          : null,
        icfPath.trim()
          ? { documentId: 'DOC-ICF', role: 'ICF' as const, filePath: icfPath.trim() }
          : null
      ].filter((item): item is NonNullable<typeof item> => item !== null)

      const res = await window.clinarc.runPreCheck({
        sessionId: sessionIdInput,
        outputDir: outputDir.trim(),
        actorAlias: 'local.reviewer',
        sources
      })
      if (generation !== sessionGenerationRef.current) return
      applyLoadedSnapshot(res)
      await refreshSavedSessions(generation)
    } catch (err) {
      if (generation === sessionGenerationRef.current) {
        setErrorMessage(err instanceof Error ? err.message : String(err))
      }
    }
  }

  const handleResumeSavedSession = async (stateFilePath: string): Promise<void> => {
    const generation = beginSessionTransition()
    try {
      const restored = await window.clinarc.loadSession({ stateFilePath })
      if (generation !== sessionGenerationRef.current) return
      applyLoadedSnapshot(restored)
      setStatusMessage(restored.outputDir)
    } catch (err) {
      if (generation === sessionGenerationRef.current) {
        setErrorMessage(err instanceof Error ? err.message : String(err))
      }
    }
  }

  const handleDisposition = async (
    action:
      'ACCEPT_CONFLICT' | 'DISMISS_FALSE_POSITIVE' | 'DEFER_WITH_NOTE' | 'RESOLVE_VERIFICATION'
  ): Promise<void> => {
    if (!snapshot || activeSnapshotRef.current !== snapshot || !selectedFinding) return
    const generation = sessionGenerationRef.current
    setErrorMessage(null)
    try {
      const updated = await window.clinarc.recordDisposition({
        sessionId: snapshot.sessionId,
        findingId: selectedFinding.findingId,
        action,
        rationale,
        actorAlias: 'local.reviewer'
      })
      if (generation !== sessionGenerationRef.current) return
      activeSnapshotRef.current = updated
      setSnapshot(updated)
      setRationale('')
      await refreshSavedSessions(generation)
    } catch (err) {
      if (generation === sessionGenerationRef.current) {
        setErrorMessage(err instanceof Error ? err.message : String(err))
      }
    }
  }

  const handleExportQa = async (): Promise<void> => {
    if (!snapshot || activeSnapshotRef.current !== snapshot) return
    const generation = sessionGenerationRef.current
    setErrorMessage(null)
    setVerificationOutcome(null)
    try {
      const out = await window.clinarc.exportQaReport({
        sessionId: snapshot.sessionId,
        actorAlias: 'local.reviewer',
        passphrase: bundlePassphrase.trim() || undefined
      })
      if (generation !== sessionGenerationRef.current) return
      setStatusMessage(out.outputDir)
      setLastEncryptedBundlePath(out.encryptedBundlePath ?? null)
      await refreshSavedSessions(generation)
    } catch (err) {
      if (generation === sessionGenerationRef.current) {
        setErrorMessage(err instanceof Error ? err.message : String(err))
      }
    }
  }

  const handleVerifyBundle = async (): Promise<void> => {
    if (!snapshot || activeSnapshotRef.current !== snapshot) return
    const generation = sessionGenerationRef.current
    const targetPath =
      lastEncryptedBundlePath ??
      (snapshot ? `${snapshot.outputDir}/ClinArc_Evidence_Bundle.enc.json` : '')
    if (!targetPath || !bundlePassphrase.trim()) return
    setErrorMessage(null)
    setVerificationOutcome(null)
    try {
      const result = await window.clinarc.verifyEvidenceBundle({
        bundlePath: targetPath,
        passphrase: bundlePassphrase.trim()
      })
      if (generation !== sessionGenerationRef.current) return
      setVerificationOutcome(result)
    } catch (err) {
      if (generation === sessionGenerationRef.current) {
        setErrorMessage(err instanceof Error ? err.message : String(err))
      }
    }
  }

  const handleExportEdc = async (): Promise<void> => {
    if (!snapshot || activeSnapshotRef.current !== snapshot) return
    const generation = sessionGenerationRef.current
    setErrorMessage(null)
    try {
      const out = await window.clinarc.exportEdcDraft({
        sessionId: snapshot.sessionId,
        studyOid: 'CLINARC-STUDY-01'
      })
      if (generation !== sessionGenerationRef.current) return
      setStatusMessage(out.outputDir)
    } catch (err) {
      if (generation === sessionGenerationRef.current) {
        setErrorMessage(err instanceof Error ? err.message : String(err))
      }
    }
  }

  const activeDocumentPreview: ClinArcDocumentPreviewModel | null = useMemo(() => {
    const previews = snapshot?.documentPreviews ?? []
    return previews.find((d) => d.role === activePreviewRole) ?? previews[0] ?? null
  }, [snapshot, activePreviewRole])

  const isReadOnlyDegraded = Boolean(licenseStatus?.readOnlyDegraded)

  if (showStudyDesign) return <SponsorDesignWorkbench readOnly={licenseStatus?.readOnlyDegraded ?? true} onBack={() => setShowStudyDesign(false)} />

  return (
    <main className="flex h-svh flex-col overflow-hidden bg-bg-10 text-text-000">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-6 py-3.5">
        <div className="flex flex-wrap items-center gap-2.5">
          {onGoHome && (<Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onGoHome}
            aria-label={t('Back to Home')}
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            <span>{t('Back to Home')}</span>
          </Button>)}
          <span className="font-serif text-lg font-medium">ClinArc</span>
          <Button type="button" size="sm" variant="outline" onClick={() => setShowStudyDesign(true)}>{t('Study design workspace')}</Button>
          <span className="rounded-md bg-bg-300 px-2 py-0.5 text-xs text-text-100">
            {t('Local consistency pre-check')}
          </span>
          {licenseStatus ? (
            <span className="rounded-md border border-border px-2 py-0.5 font-mono text-[11px] text-text-100">
              v{licenseStatus.activeRulePackVersion} ·{' '}
              {t('{{count}} rules', {
                count: licenseStatus.rulePackRuleCount,
                defaultValue_one: '{{count}} rule'
              })}{' '}
              ({licenseStatus.rulePackSource})
            </span>
          ) : null}
          {snapshot?.latestEventHash ? (
            <span className="rounded-md border border-border px-2 py-0.5 font-mono text-[11px] text-text-100">
              {t('Event chain')}: {snapshot.eventCount ?? 1} ·{' '}
              {snapshot.latestEventHash.slice(0, 12)}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant={showLicenseDrawer ? 'default' : 'outline'}
            size="sm"
            onClick={() => setShowLicenseDrawer((v) => !v)}
          >
            <SlidersHorizontal className="size-3.5" aria-hidden="true" />
            <span>
              {t('Seat & rules')}
              {licenseStatus && licenseStatus.entitlementMode !== 'UNACTIVATED'
                ? ` · ${licenseStatus.entitlementMode}`
                : ''}
            </span>
          </Button>
          <div className="flex items-center gap-1.5">
            <KeyRound className="size-3.5 text-text-100" aria-hidden="true" />
            <Input
              type="password"
              value={bundlePassphrase}
              onChange={(e) => setBundlePassphrase(e.target.value)}
              placeholder={t('Evidence bundle passphrase (min 8 chars)')}
              aria-label={t('Evidence bundle passphrase (min 8 chars)')}
              className="h-8 w-52 text-xs"
            />
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!snapshot}
            onClick={() => void handleExportQa()}
          >
            <FileText className="size-3.5" aria-hidden="true" />
            <span>{t('Export QA report')}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!bundlePassphrase.trim() || (!snapshot && !lastEncryptedBundlePath)}
            onClick={() => void handleVerifyBundle()}
          >
            <ShieldCheck className="size-3.5" aria-hidden="true" />
            <span>{t('Verify bundle')}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!snapshot}
            onClick={() => void handleExportEdc()}
          >
            <FileSpreadsheet className="size-3.5" aria-hidden="true" />
            <span>{t('Export EDC draft')}</span>
          </Button>
        </div>
      </header>

      {showLicenseDrawer ? (
        <section className="mx-6 mt-3 space-y-2.5 rounded-xl border border-border bg-bg-000 p-3.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{t('Seat license & signed rule pack')}</span>
              {licenseStatus ? (
                <span className="rounded bg-bg-200 px-2 py-0.5 font-mono text-[11px]">
                  {licenseStatus.entitlementMode}
                  {licenseStatus.subscriptionId ? ` · ${licenseStatus.subscriptionId}` : ''}
                  {licenseStatus.seatsUsed !== undefined && licenseStatus.maxSeats !== undefined
                    ? ` · ${t('{{used}}/{{count}} seats', {
                        used: licenseStatus.seatsUsed,
                        count: licenseStatus.maxSeats,
                        defaultValue_one: '{{used}}/{{count}} seat'
                      })}`
                    : ''}
                  {licenseStatus.graceRemainingHours !== undefined
                    ? ` · ${t('{{hours}}h grace', { hours: licenseStatus.graceRemainingHours })}`
                    : ''}
                </span>
              ) : null}
            </div>
            {licenseStatus ? (
              <span className="font-mono text-[11px] text-text-100">
                {t('SHA-256')} {licenseStatus.activeRulePackSha256.slice(0, 16)}...
              </span>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-2 lg:grid-cols-12">
            <Input
              value={controlPlaneOriginInput}
              onChange={(e) => setControlPlaneOriginInput(e.target.value)}
              placeholder={t('Control-plane HTTPS endpoint')}
              aria-label={t('Control-plane HTTPS endpoint')}
              className="h-8 text-xs lg:col-span-4"
            />
            <div className="flex items-center gap-1.5 lg:col-span-4">
              <Input
                value={activationCodeInput}
                onChange={(e) => setActivationCodeInput(e.target.value)}
                placeholder={t('CLINARC-ACT-XXXX-XXXX-XXXX')}
                aria-label={t('Seat activation code')}
                className="h-8 flex-1 font-mono text-xs"
              />
              <Button
                type="button"
                size="sm"
                className="h-8 shrink-0 px-3 text-xs"
                disabled={!activationCodeInput.trim()}
                onClick={() => void handleActivateSeat()}
              >
                {t('Activate seat')}
              </Button>
            </div>
            <div className="flex items-center gap-1.5 lg:col-span-4">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 shrink-0 gap-1 px-2.5 text-xs"
                disabled={!licenseStatus?.subscriptionId}
                onClick={() => void handleRefreshLease()}
              >
                <RefreshCw className="size-3" aria-hidden="true" />
                <span>{t('Refresh 72h lease')}</span>
              </Button>
              <Input
                value={targetRuleVersionInput}
                onChange={(e) => setTargetRuleVersionInput(e.target.value)}
                placeholder={t('Target version (optional)')}
                aria-label={t('Target version (optional)')}
                className="h-8 w-28 font-mono text-xs"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 shrink-0 px-2.5 text-xs"
                onClick={() => void handleSyncRulePack()}
              >
                {t('Update rule pack')}
              </Button>
            </div>
          </div>
          <div className="mt-2.5 grid grid-cols-1 gap-2 border-t border-border/60 pt-2.5 lg:grid-cols-12">
            <div className="flex items-center gap-2 text-xs lg:col-span-3">
              <span className="font-medium">{t('Local SLM (llama-server)')}</span>
              <span className="rounded bg-bg-300 px-1.5 py-0.5 font-mono text-[10px]">
                {slmStatus?.enabled
                  ? slmStatus.reachable
                    ? t('Ready')
                    : t('Offline')
                  : t('Disabled')}
              </span>
            </div>
            <Input
              value={slmEndpointInput}
              onChange={(e) => setSlmEndpointInput(e.target.value)}
              placeholder={t('Loopback endpoint (127.0.0.1:8080/v1)')}
              aria-label={t('Local SLM endpoint')}
              className="h-8 font-mono text-xs lg:col-span-3"
            />
            <Input
              value={slmModelInput}
              onChange={(e) => setSlmModelInput(e.target.value)}
              placeholder={t('Model ID (clinarc-slm-4b-v1)')}
              aria-label={t('Local SLM model ID')}
              className="h-8 font-mono text-xs lg:col-span-3"
            />
            <div className="flex items-center gap-1.5 lg:col-span-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 shrink-0 px-2.5 text-xs"
                onClick={() => void handleConfigureSlm(!slmStatus?.enabled)}
              >
                {slmStatus?.enabled ? t('Disable SLM') : t('Enable local SLM')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 shrink-0 px-2.5 text-xs"
                onClick={() => void handleCheckSlmHealth()}
              >
                {t('Check health')}
              </Button>
            </div>
          </div>
        </section>
      ) : null}

      {isReadOnlyDegraded ? (
        <div
          role="alert"
          className="mx-6 mt-3 flex items-center gap-2 rounded-xl border border-danger-000/40 bg-danger-900 px-4 py-2 text-xs text-danger-000"
        >
          <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
          <span className="font-medium">{t('Read-only mode (72h offline lease expired)')}</span>
          <span>
            {t(
              'Saved sessions and bundle verification remain accessible; refresh or activate your seat to run new pre-checks.'
            )}
          </span>
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          className="mx-6 mt-3 rounded-xl border border-danger-000/40 bg-danger-900 px-4 py-2 text-xs text-danger-000"
        >
          {errorMessage}
        </div>
      ) : null}

      {statusMessage ? (
        <div
          role="status"
          className="mx-6 mt-3 flex items-center gap-2 rounded-xl border border-border bg-bg-000 px-4 py-2 text-xs text-text-000"
        >
          <CheckCircle2 className="size-4 text-success-000" aria-hidden="true" />
          <span>{statusMessage}</span>
        </div>
      ) : null}

      {verificationOutcome ? (
        <div
          role="status"
          className={`mx-6 mt-3 flex items-center justify-between gap-2 rounded-xl border px-4 py-2 text-xs ${
            verificationOutcome.valid
              ? 'border-border bg-bg-000 text-text-000'
              : 'border-danger-000/40 bg-danger-900 text-danger-000'
          }`}
        >
          <div className="flex items-center gap-2">
            <ShieldCheck className="size-4 shrink-0" aria-hidden="true" />
            <span className="font-medium">
              {verificationOutcome.valid
                ? t('Bundle chain verified')
                : t('Bundle verification failed')}
            </span>
            <span>
              {verificationOutcome.valid
                ? `${t('{{count}} events', {
                    count: verificationOutcome.eventCount,
                    defaultValue_one: '{{count}} event'
                  })} · ${t('SHA-256')} ${verificationOutcome.latestEventHash.slice(0, 16)}...`
                : verificationOutcome.failureReason}
            </span>
          </div>
          <span className="font-mono text-[11px]">{verificationOutcome.kdf}</span>
        </div>
      ) : null}

      {snapshot && snapshot.parseBlindSpots.length > 0 ? (
        <div
          role="alert"
          className="mx-6 mt-3 flex items-center gap-2 rounded-xl border border-danger-000/40 bg-danger-900 px-4 py-2 text-xs text-danger-000"
        >
          <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
          <span className="font-medium">{t('Parse blind-spot warning')}</span>
          <span>
            {snapshot.parseBlindSpots.map((b) => `${b.documentId} (${b.parseStatus})`).join(', ')}
          </span>
        </div>
      ) : null}

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 p-6 lg:grid-cols-12">
        {/* Left Pane: Native Source Pickers + Saved Sessions + Structured Anchor Document Preview */}
        <section className="flex min-h-0 flex-col gap-3 rounded-2xl bg-bg-000 p-4 shadow-card lg:col-span-6">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">{t('Source files')}</h2>
            {savedSessions.length > 0 ? (
              <div className="flex max-h-28 flex-wrap items-center gap-1.5 overflow-y-auto text-xs">
                <History className="size-3.5 text-text-100" aria-hidden="true" />
                <span className="text-text-100">{t('Saved review sessions')}:</span>
                {savedSessions.map((sess) => (
                  <Button
                    key={sess.stateFilePath}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-6 px-2 text-[11px]"
                    onClick={() => void handleResumeSavedSession(sess.stateFilePath)}
                    title={[sess.outputDir, sess.stateFilePath].join('\n')}
                  >
                    {t('Resume session')} ({sess.sessionId})
                  </Button>
                ))}
              </div>
            ) : null}
          </div>

          <div className="grid gap-2">
            {(
              [
                ['PROTOCOL', protocolPath, setProtocolPath, t('Protocol file path')],
                ['SOA', soaPath, setSoaPath, t('SoA file path')],
                ['ICF', icfPath, setIcfPath, t('ICF file path')]
              ] as const
            ).map(([role, val, setter, placeholder]) => (
              <div
                key={role}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => handleDropFile(role, e)}
                className="flex items-center gap-2 rounded-lg border border-dashed border-border p-1.5"
                title={t('Drop clinical file here or browse')}
              >
                <span className="w-16 shrink-0 rounded bg-bg-200 px-1.5 py-1 text-center font-mono text-[11px] font-medium">
                  {role}
                </span>
                <Input
                  value={val}
                  onChange={(e) => setter(e.target.value)}
                  placeholder={placeholder}
                  aria-label={placeholder}
                  className="h-7 flex-1 text-xs"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 shrink-0 gap-1 px-2 text-xs"
                  onClick={() => void handlePickClinicalFile(role)}
                >
                  <Upload className="size-3" aria-hidden="true" />
                  <span>{t('Browse file')}</span>
                </Button>
              </div>
            ))}

            <div className="flex items-center gap-2">
              <Input
                value={outputDir}
                onChange={(e) => setOutputDir(e.target.value)}
                placeholder={t('Output directory')}
                aria-label={t('Output directory')}
                className="h-8 flex-1 text-xs"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 shrink-0 gap-1 px-2.5 text-xs"
                onClick={() => void handlePickOutputDirectory()}
              >
                <FolderOpen className="size-3.5" aria-hidden="true" />
                <span>{t('Select folder')}</span>
              </Button>
              <Button
                type="button"
                size="sm"
                className="h-8 shrink-0 gap-1.5 px-3 text-xs"
                disabled={isReadOnlyDegraded}
                onClick={() => void handleRunPreCheck()}
              >
                <Play className="size-3.5" aria-hidden="true" />
                <span>{t('Run pre-check')}</span>
              </Button>
            </div>
          </div>

          <div className="flex min-h-0 flex-1 flex-col border-t border-border pt-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-text-100">
                {t('Document anchor preview')}
              </h3>
              <div className="flex items-center gap-1">
                {(snapshot?.documentPreviews ?? []).map((doc) => (
                  <Button
                    key={doc.documentId}
                    type="button"
                    size="sm"
                    variant={
                      activeDocumentPreview?.documentId === doc.documentId ? 'default' : 'outline'
                    }
                    className="h-6 px-2 text-[11px]"
                    onClick={() => setActivePreviewRole(doc.role)}
                  >
                    {doc.role} · {doc.fileName}
                  </Button>
                ))}
              </div>
            </div>

            <div
              ref={previewContainerRef}
              className="min-h-0 flex-1 space-y-3 overflow-y-auto rounded-xl border border-border bg-bg-10 p-3 text-xs"
            >
              {!activeDocumentPreview ? (
                <div className="space-y-2">
                  <p className="text-muted-foreground">{t('Source quotes and anchors')}</p>
                  {selectedFinding?.verbatimQuotes.map((quote, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg border border-border bg-bg-000 p-3 leading-5"
                    >
                      {quote}
                    </div>
                  ))}
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2 text-[11px] text-text-100">
                    <span className="font-medium">
                      {activeDocumentPreview.fileName} ({activeDocumentPreview.parseStatus})
                    </span>
                    <span className="font-mono">
                      {t('SHA-256')} {activeDocumentPreview.sha256.slice(0, 16)}...
                    </span>
                  </div>

                  {activeDocumentPreview.sections.map((sec, sIdx) => (
                    <div
                      key={`sec-${sIdx}`}
                      data-anchor-page={sec.pageNumber}
                      className="space-y-1.5 rounded-lg bg-bg-000 p-2.5"
                    >
                      <div className="flex items-center justify-between text-[11px] font-semibold text-text-100">
                        <span>{sec.heading}</span>
                        <span className="font-mono">P{sec.pageNumber}</span>
                      </div>
                      {sec.paragraphs.map((para, pIdx) => {
                        const isMatchedQuote =
                          activeAnchor?.documentRole === activeDocumentPreview.role &&
                          !activeAnchor.cellRef &&
                          activeAnchor.verbatimQuote === para
                        return (
                          <p
                            key={`p-${pIdx}`}
                            className={`rounded px-2 py-1 leading-5 ${
                              isMatchedQuote ? 'bg-bg-300 font-medium ring-2 ring-text-000' : ''
                            }`}
                          >
                            {para}
                          </p>
                        )
                      })}
                    </div>
                  ))}

                  {activeDocumentPreview.tables.map((tbl) => (
                    <div key={tbl.tableId} className="space-y-2 rounded-lg bg-bg-000 p-2.5">
                      <div className="flex items-center justify-between text-[11px] font-semibold text-text-100">
                        <span>{tbl.tableId}</span>
                        <span className="font-mono">P{tbl.pageNumber}</span>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full border-collapse text-left text-[11px]">
                          <thead>
                            <tr className="border-b border-border bg-bg-200">
                              {tbl.headers.map((h, hIdx) => (
                                <th key={hIdx} className="px-2 py-1.5 font-semibold">
                                  {h}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {tbl.rows.map((row) => (
                              <tr key={row.rowIndex} className="border-b border-border/60">
                                {row.cells.map((cell) => {
                                  const isHighlightedCell =
                                    activeAnchor?.documentRole === activeDocumentPreview.role &&
                                    activeAnchor.tableId === tbl.tableId &&
                                    activeAnchor.cellRef === cell.cellRef
                                  return (
                                    <td
                                      key={cell.colIndex}
                                      data-anchor-cell={`${tbl.tableId}:${cell.cellRef}`}
                                      className={`px-2 py-1.5 ${
                                        isHighlightedCell
                                          ? 'bg-bg-300 font-semibold ring-2 ring-text-000'
                                          : ''
                                      }`}
                                      title={
                                        cell.bbox
                                          ? `${cell.cellRef} · bbox [${cell.bbox.map((n) => Math.round(n)).join(',')}]`
                                          : cell.cellRef
                                      }
                                    >
                                      {cell.text || '—'}
                                    </td>
                                  )
                                })}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {tbl.footnotes.length > 0 ? (
                        <div className="space-y-0.5 border-t border-border pt-1.5 text-[11px] text-text-100">
                          {tbl.footnotes.map((fn, fIdx) => (
                            <p key={fIdx}>{fn}</p>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>
        </section>

        {/* Right Pane: Tri-State Findings, Clickable Anchor Chips & Human Disposition Controls */}
        <section className="flex min-h-0 flex-col gap-3 rounded-2xl bg-bg-000 p-4 shadow-card lg:col-span-6">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['ALL', t('All states')],
                ['CONFLICT', t('Confirmed conflict')],
                ['NEEDS_HUMAN_VERIFICATION', t('Needs verification')],
                ['INSUFFICIENT_EVIDENCE', t('Insufficient evidence')]
              ] as const
            ).map(([key, label]) => (
              <Button
                key={key}
                type="button"
                variant={filter === key ? 'default' : 'outline'}
                size="sm"
                className="h-7 text-xs"
                onClick={() => setFilter(key)}
              >
                {label}
              </Button>
            ))}
          </div>

          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto">
            {visibleFindings.length === 0 ? (
              <p className="py-10 text-center text-xs text-muted-foreground">
                {t('No findings match the current filter.')}
              </p>
            ) : (
              visibleFindings.map((f) => {
                const isSelected = selectedFinding?.findingId === f.findingId
                return (
                  <div
                    key={f.findingId}
                    onClick={() => handleSelectFinding(f)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') handleSelectFinding(f)
                    }}
                    className={`flex w-full cursor-pointer flex-col gap-1.5 rounded-xl border p-3 text-left hover:bg-bg-200 ${
                      isSelected ? 'border-text-000 bg-bg-10' : 'border-border'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold">{f.ruleId}</span>
                      <span className="rounded bg-bg-300 px-1.5 py-0.5 text-[11px]">
                        {f.disposition ?? f.state}
                      </span>
                    </div>
                    <p className="text-xs text-text-100">{f.summary}</p>
                    {f.anchors && f.anchors.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        {f.anchors.map((anc, aIdx) => (
                          <button
                            key={aIdx}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              setSelectedFindingId(f.findingId)
                              jumpToAnchor(anc)
                            }}
                            className="inline-flex items-center gap-1 rounded border border-border bg-bg-000 px-1.5 py-0.5 font-mono text-[10px] hover:bg-bg-300"
                            title={
                              anc.bbox
                                ? `${t('Jump to anchor')} · bbox [${anc.bbox.map((n) => Math.round(n)).join(', ')}]`
                                : t('Jump to anchor')
                            }
                          >
                            <LocateFixed className="size-2.5" aria-hidden="true" />
                            <span>
                              {anc.documentRole} · P{anc.pageNumber}
                              {anc.cellRef ? ` · ${anc.cellRef}` : ''}
                              {anc.bbox
                                ? ` · [${Math.round(anc.bbox[0])},${Math.round(anc.bbox[1])}]`
                                : ''}
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                )
              })
            )}
          </div>

          {selectedFinding ? (
            <div className="space-y-2 border-t border-border pt-3">
              <p className="text-[11px] text-text-100">{selectedFinding.remediationGuidance}</p>
              {selectedFinding.state === 'NEEDS_HUMAN_VERIFICATION' ? (
                <div className="space-y-1.5 rounded-lg border border-border bg-bg-100 p-2 text-[11px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-text-100">
                      {t('Optional local SLM advisory (never auto-passes)')}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-[11px]"
                      disabled={!slmStatus?.enabled || slmBusy}
                      onClick={() => void handleRunSlmDisambiguation()}
                    >
                      {slmBusy ? t('Checking...') : t('Run local SLM check')}
                    </Button>
                  </div>
                  {slmOutcomeByFindingId[selectedFinding.findingId] ? (
                    <div className="space-y-1 text-[11px] text-text-100">
                      <p>{slmOutcomeByFindingId[selectedFinding.findingId].note}</p>
                      <div className="flex flex-wrap gap-2 font-mono text-[10px] text-muted-foreground">
                        <span>
                          quoteVerified:{' '}
                          {String(slmOutcomeByFindingId[selectedFinding.findingId].quoteVerified)}
                        </span>
                        {slmOutcomeByFindingId[selectedFinding.findingId].latencyMs !== undefined ? (
                          <span>
                            {t('{{ms}} ms', {
                              ms: slmOutcomeByFindingId[selectedFinding.findingId].latencyMs
                            })}
                          </span>
                        ) : null}
                        {slmOutcomeByFindingId[selectedFinding.findingId].overrideBlocked ? (
                          <span>{t('Autonomous PASS blocked')}</span>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
              <Input
                value={rationale}
                onChange={(e) => setRationale(e.target.value)}
                placeholder={t('Rationale note')}
                aria-label={t('Rationale note')}
              />
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void handleDisposition('ACCEPT_CONFLICT')}
                >
                  {t('Confirm issue')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void handleDisposition('RESOLVE_VERIFICATION')}
                >
                  {t('Resolve verification')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void handleDisposition('DISMISS_FALSE_POSITIVE')}
                >
                  {t('Dismiss false positive')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void handleDisposition('DEFER_WITH_NOTE')}
                >
                  {t('Defer with note')}
                </Button>
              </div>
            </div>
          ) : null}
        </section>
      </div>
    </main>
  )
}
