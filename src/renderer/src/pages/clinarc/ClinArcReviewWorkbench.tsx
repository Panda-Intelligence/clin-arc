import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, AlertTriangle, CheckCircle2, FileSpreadsheet, FileText, Play } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useNavigationStore } from '@/stores/navigation-store'
import type {
  ClinArcPreCheckSnapshot,
  ClinArcWorkbenchFinding
} from '../../../../shared/clinarc/ipc-contract'

type FilterState = 'ALL' | 'CONFLICT' | 'NEEDS_HUMAN_VERIFICATION' | 'INSUFFICIENT_EVIDENCE'

export const ClinArcReviewWorkbench = (): React.JSX.Element => {
  const { t } = useTranslation()
  const goHome = useNavigationStore((state) => state.goHome)

  const [protocolPath, setProtocolPath] = useState('')
  const [soaPath, setSoaPath] = useState('')
  const [icfPath, setIcfPath] = useState('')
  const [outputDir, setOutputDir] = useState('')
  const [snapshot, setSnapshot] = useState<ClinArcPreCheckSnapshot | null>(null)
  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(null)
  const [filter, setFilter] = useState<FilterState>('ALL')
  const [rationale, setRationale] = useState('')
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const visibleFindings: readonly ClinArcWorkbenchFinding[] =
    snapshot?.findings.filter((f) => filter === 'ALL' || f.state === filter) ?? []

  const selectedFinding =
    visibleFindings.find((f) => f.findingId === selectedFindingId) ?? visibleFindings[0] ?? null

  const handleRunPreCheck = async (): Promise<void> => {
    setErrorMessage(null)
    setStatusMessage(null)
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
        sessionId: 'local-workbench-session',
        outputDir: outputDir.trim(),
        actorAlias: 'local.reviewer',
        sources
      })
      setSnapshot(res)
      setSelectedFindingId(res.findings[0]?.findingId ?? null)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    }
  }

  const handleDisposition = async (
    action: 'ACCEPT_CONFLICT' | 'DISMISS_FALSE_POSITIVE' | 'DEFER_WITH_NOTE'
  ): Promise<void> => {
    if (!snapshot || !selectedFinding) return
    setErrorMessage(null)
    try {
      const updated = await window.clinarc.recordDisposition({
        sessionId: snapshot.sessionId,
        findingId: selectedFinding.findingId,
        action,
        rationale,
        actorAlias: 'local.reviewer'
      })
      setSnapshot(updated)
      setRationale('')
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    }
  }

  const handleExportQa = async (): Promise<void> => {
    if (!snapshot) return
    setErrorMessage(null)
    try {
      const out = await window.clinarc.exportQaReport({
        sessionId: snapshot.sessionId,
        actorAlias: 'local.reviewer'
      })
      setStatusMessage(out.outputDir)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    }
  }

  const handleExportEdc = async (): Promise<void> => {
    if (!snapshot) return
    setErrorMessage(null)
    try {
      const out = await window.clinarc.exportEdcDraft({
        sessionId: snapshot.sessionId,
        studyOid: 'CLINARC-STUDY-01'
      })
      setStatusMessage(out.outputDir)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <main className="flex h-svh flex-col overflow-hidden bg-bg-10 text-text-000">
      <header className="flex shrink-0 items-center justify-between border-b border-border px-6 py-4">
        <div className="flex items-center gap-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => goHome('user')}
            aria-label={t('Back to Home')}
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            <span>{t('Back to Home')}</span>
          </Button>
          <span className="font-serif text-lg font-medium">ClinArc</span>
          <span className="rounded-md bg-bg-300 px-2 py-0.5 text-xs text-text-100">
            {t('Local consistency pre-check')}
          </span>
        </div>
        <div className="flex items-center gap-2">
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
            disabled={!snapshot}
            onClick={() => void handleExportEdc()}
          >
            <FileSpreadsheet className="size-3.5" aria-hidden="true" />
            <span>{t('Export EDC draft')}</span>
          </Button>
        </div>
      </header>

      {errorMessage ? (
        <div role="alert" className="mx-6 mt-3 rounded-xl border border-danger-000/40 bg-danger-900 px-4 py-2.5 text-xs text-danger-000">
          {errorMessage}
        </div>
      ) : null}
      {statusMessage ? (
        <div role="status" className="mx-6 mt-3 flex items-center gap-2 rounded-xl border border-border bg-bg-000 px-4 py-2.5 text-xs text-text-000">
          <CheckCircle2 className="size-4 text-success-000" aria-hidden="true" />
          <span>{statusMessage}</span>
        </div>
      ) : null}

      {snapshot && snapshot.parseBlindSpots.length > 0 ? (
        <div role="alert" className="mx-6 mt-3 flex items-center gap-2 rounded-xl border border-danger-000/40 bg-danger-900 px-4 py-2.5 text-xs text-danger-000">
          <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
          <span className="font-medium">{t('Parse blind-spot warning')}</span>
          <span>
            {snapshot.parseBlindSpots.map((b) => `${b.documentId} (${b.parseStatus})`).join(', ')}
          </span>
        </div>
      ) : null}

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 p-6 lg:grid-cols-12">
        {/* Left Pane: Read-Only Source Paths & Verbatim Evidence Anchors */}
        <section className="flex min-h-0 flex-col gap-4 rounded-2xl bg-bg-000 p-4 shadow-card lg:col-span-5">
          <h2 className="text-sm font-semibold">{t('Source files')}</h2>
          <div className="space-y-2.5">
            <Input
              value={protocolPath}
              onChange={(e) => setProtocolPath(e.target.value)}
              placeholder={t('Protocol file path')}
              aria-label={t('Protocol file path')}
            />
            <Input
              value={soaPath}
              onChange={(e) => setSoaPath(e.target.value)}
              placeholder={t('SoA file path')}
              aria-label={t('SoA file path')}
            />
            <Input
              value={icfPath}
              onChange={(e) => setIcfPath(e.target.value)}
              placeholder={t('ICF file path')}
              aria-label={t('ICF file path')}
            />
            <Input
              value={outputDir}
              onChange={(e) => setOutputDir(e.target.value)}
              placeholder={t('Output directory')}
              aria-label={t('Output directory')}
            />
            <Button type="button" size="sm" className="w-full gap-1.5" onClick={() => void handleRunPreCheck()}>
              <Play className="size-3.5" aria-hidden="true" />
              <span>{t('Run pre-check')}</span>
            </Button>
          </div>

          <div className="mt-2 flex min-h-0 flex-1 flex-col border-t border-border pt-3">
            <h3 className="mb-2 text-xs font-semibold text-text-100">{t('Source quotes and anchors')}</h3>
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto text-xs">
              {selectedFinding ? (
                selectedFinding.verbatimQuotes.map((quote, idx) => (
                  <div key={idx} className="rounded-lg border border-border bg-bg-10 p-3 leading-5">
                    {quote}
                  </div>
                ))
              ) : (
                <p className="text-muted-foreground">{t('No findings match the current filter.')}</p>
              )}
            </div>
          </div>
        </section>

        {/* Right Pane: Tri-State Findings & Human Disposition Controls */}
        <section className="flex min-h-0 flex-col gap-3 rounded-2xl bg-bg-000 p-4 shadow-card lg:col-span-7">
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
              visibleFindings.map((f) => (
                <button
                  key={f.findingId}
                  type="button"
                  onClick={() => setSelectedFindingId(f.findingId)}
                  className="flex w-full flex-col gap-1 rounded-xl border border-border p-3 text-left hover:bg-bg-200"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold">{f.ruleId}</span>
                    <span className="rounded bg-bg-300 px-1.5 py-0.5 text-[11px]">
                      {f.disposition ?? f.state}
                    </span>
                  </div>
                  <p className="text-xs text-text-100">{f.summary}</p>
                </button>
              ))
            )}
          </div>

          {selectedFinding ? (
            <div className="space-y-2 border-t border-border pt-3">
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
