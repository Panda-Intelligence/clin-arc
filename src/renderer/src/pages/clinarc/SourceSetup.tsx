import { useId, useState, type DragEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, FileText, FolderOpen, Play, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { roleLabel, roleShortLabel, type DocRole } from '@/lib/labels'
import { cn } from '@/lib/utils'
import type { ClinArcRunProgress } from '../../../../shared/clinarc/ipc-contract'

export type SourcePaths = Record<DocRole, string>

const ROLES: readonly DocRole[] = ['PROTOCOL', 'SOA', 'ICF']

const baseName = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path

export function SourceSetup({
  paths,
  outputDir,
  running,
  progress = null,
  disabledReason,
  onPathChange,
  onBrowse,
  onBrowseOutput,
  onRun
}: {
  paths: SourcePaths
  outputDir: string
  running: boolean
  /** Progress of the running pre-check, once the main process has reported any. */
  progress?: ClinArcRunProgress | null
  /** Translated reason the run button is unavailable that the user can act on, if any. */
  disabledReason?: string
  onPathChange: (role: DocRole, path: string) => void
  onBrowse: (role: DocRole) => void
  onBrowseOutput: () => void
  onRun: () => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const idBase = useId()
  const hasSource = ROLES.some((role) => paths[role].trim())
  const [dragRole, setDragRole] = useState<DocRole | null>(null)
  const handleDrop = (role: DocRole, event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    setDragRole(null)
    const file = event.dataTransfer.files?.[0]
    if (!file) return
    const resolved = window.clinarc.resolveDroppedFilePath(file)
    if (resolved) onPathChange(role, resolved)
  }
  const runBlocked = !hasSource || !outputDir.trim() || Boolean(disabledReason)

  return (
    <section aria-labelledby={`${idBase}-title`} className="space-y-6">
      <h2 id={`${idBase}-title`} className="text-2xl font-semibold tracking-tight">
        {t('New pre-check')}
      </h2>

      <div className="space-y-1.5">
        {ROLES.map((role) => {
          const labelId = `${idBase}-${role}`
          const path = paths[role].trim()
          return (
            <div
              key={role}
              data-drop-target={dragRole === role ? 'true' : undefined}
              onDragOver={(e) => {
                e.preventDefault()
                if (dragRole !== role) setDragRole(role)
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragRole(null)
              }}
              onDrop={(e) => handleDrop(role, e)}
              className="flex h-14 items-center gap-3 rounded-lg bg-paper-subtle pr-2 pl-3 transition-colors duration-150 data-drop-target:bg-[var(--amber-bg)] motion-reduce:transition-none"
            >
              <span
                aria-hidden="true"
                className={cn(
                  'flex size-8 shrink-0 items-center justify-center rounded-md',
                  path ? 'tone-success' : 'bg-card text-ink-muted'
                )}
              >
                {path ? <Check className="size-4" /> : <FileText className="size-4" />}
              </span>
              <div className="min-w-0 flex-1">
                <p id={labelId} className="text-sm font-medium">
                  {roleLabel(t, role)}
                </p>
                {path ? (
                  <p className="truncate font-mono text-xs text-ink-muted" title={path}>
                    {baseName(path)}
                  </p>
                ) : null}
              </div>
              {path ? (
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t('Remove file')}
                  aria-describedby={labelId}
                  title={t('Remove file')}
                  onClick={() => onPathChange(role, '')}
                >
                  <X aria-hidden="true" />
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-describedby={labelId}
                onClick={() => onBrowse(role)}
              >
                {t('Choose…')}
              </Button>
            </div>
          )
        })}
      </div>

      <div className="flex h-10 items-center gap-3 pr-2 pl-3 text-sm">
        <FolderOpen className="size-4 shrink-0 text-ink-muted" aria-hidden="true" />
        <span id={`${idBase}-out`} className="shrink-0 text-ink-muted">
          {t('Output folder')}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-xs" title={outputDir}>
          {outputDir || '—'}
        </span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-describedby={`${idBase}-out`}
          onClick={onBrowseOutput}
        >
          {t('Choose…')}
        </Button>
      </div>

      <div className="flex items-center justify-end gap-4 pt-2">
        {running ? (
          <RunProgress progress={progress} />
        ) : disabledReason ? (
          <p className="text-sm text-ink-muted">{disabledReason}</p>
        ) : null}
        <Button type="button" size="lg" disabled={runBlocked || running} onClick={onRun}>
          <Play aria-hidden="true" />
          {running ? t('Running pre-check…') : t('Run pre-check')}
        </Button>
      </div>
    </section>
  )
}

function RunProgress({ progress }: { progress: ClinArcRunProgress | null }): React.JSX.Element {
  const { t } = useTranslation()
  const label =
    progress?.stage === 'OCR'
      ? t('Reading scanned pages: {{document}}', { document: roleShortLabel(t, progress.role) })
      : progress?.stage === 'CHECK'
        ? t('Checking documents…')
        : ''
  return (
    <div className="min-w-0 flex-1 space-y-1.5">
      <p role="status" className="truncate text-sm text-ink-muted">
        {label}
      </p>
      {progress?.stage === 'OCR' ? (
        <div className="flex items-center gap-3">
          <div
            role="progressbar"
            aria-label={label}
            aria-valuemin={0}
            aria-valuemax={progress.pages}
            aria-valuenow={progress.page}
            aria-valuetext={`${progress.page} / ${progress.pages}`}
            className="h-1 flex-1 overflow-hidden rounded-full bg-hairline"
          >
            <div
              className="h-full rounded-full bg-ink transition-[width] duration-300 motion-reduce:transition-none"
              style={{ width: `${(progress.page / progress.pages) * 100}%` }}
            />
          </div>
          <span className="shrink-0 font-mono text-[11px] text-ink-muted tabular-nums">
            {progress.page} / {progress.pages}
          </span>
        </div>
      ) : null}
    </div>
  )
}
