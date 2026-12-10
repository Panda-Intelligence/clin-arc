import { useId, useState, type DragEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckCircle2, FileText, FolderOpen, Play, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { roleLabel, type DocRole } from '@/lib/labels'
import { cn } from '@/lib/utils'

export type SourcePaths = Record<DocRole, string>

const ROLES: readonly DocRole[] = ['PROTOCOL', 'SOA', 'ICF']

export function SourceSetup({
  paths,
  outputDir,
  running,
  disabledReason,
  onPathChange,
  onBrowse,
  onOutputDirChange,
  onBrowseOutput,
  onRun
}: {
  paths: SourcePaths
  outputDir: string
  running: boolean
  /** Translated reason the run button is unavailable, if any. */
  disabledReason?: string
  onPathChange: (role: DocRole, path: string) => void
  onBrowse: (role: DocRole) => void
  onOutputDirChange: (dir: string) => void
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
    <section aria-labelledby={`${idBase}-title`} className="space-y-8">
      <div className="space-y-2">
        <h2 id={`${idBase}-title`} className="text-3xl font-semibold tracking-tight">
          {t('New pre-check')}
        </h2>
        <p className="max-w-prose text-[15px] leading-relaxed text-ink-muted">
          {t(
            'Add the documents for one study. Files are opened read-only and never leave this computer.'
          )}
        </p>
      </div>

      <div className="divide-y divide-hairline overflow-hidden rounded-xl border border-hairline bg-card">
        {ROLES.map((role) => {
          const inputId = `${idBase}-${role}`
          const filled = Boolean(paths[role].trim())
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
              className="flex items-center gap-4 px-4 py-3.5 transition-colors duration-150 data-drop-target:bg-[var(--amber-bg)] motion-reduce:transition-none"
            >
              <span
                aria-hidden="true"
                className={cn(
                  'flex size-9 shrink-0 items-center justify-center rounded-md border',
                  filled ? 'tone-success' : 'border-hairline bg-paper-subtle text-ink-muted'
                )}
              >
                {filled ? <CheckCircle2 className="size-4" /> : <FileText className="size-4" />}
              </span>
              <div className="min-w-0 flex-1">
                <label htmlFor={inputId} className="block text-sm font-medium">
                  {roleLabel(t, role)}
                </label>
                <Input
                  id={inputId}
                  value={paths[role]}
                  onChange={(e) => onPathChange(role, e.target.value)}
                  placeholder={t('Drop a file here or choose one')}
                  className="-ml-2 h-7 w-[calc(100%+0.5rem)] border-transparent bg-transparent px-2 font-mono text-xs text-ink-muted hover:border-hairline focus-visible:text-foreground"
                />
              </div>
              <Button type="button" variant="outline" size="sm" onClick={() => onBrowse(role)}>
                <Upload aria-hidden="true" />
                {t('Choose…')}
              </Button>
            </div>
          )
        })}
      </div>

      <div className="space-y-2">
        <label htmlFor={`${idBase}-out`} className="block text-sm font-medium">
          {t('Output folder')}
        </label>
        <div className="flex gap-2">
          <Input
            id={`${idBase}-out`}
            value={outputDir}
            onChange={(e) => onOutputDirChange(e.target.value)}
            placeholder={t('Where reports and the session are saved')}
            aria-describedby={`${idBase}-out-hint`}
            className="font-mono text-xs"
          />
          <Button type="button" variant="outline" onClick={onBrowseOutput}>
            <FolderOpen aria-hidden="true" />
            {t('Choose…')}
          </Button>
        </div>
        <p id={`${idBase}-out-hint`} className="text-xs text-ink-muted">
          {t('Must be outside the folder that holds the source files.')}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-hairline pt-6">
        <Button type="button" size="lg" disabled={runBlocked || running} onClick={onRun}>
          <Play aria-hidden="true" />
          {running ? t('Running pre-check…') : t('Run pre-check')}
        </Button>
        {running ? (
          <p className="text-sm text-ink-muted" role="status">
            {t('Scanned pages are read on this computer. This can take a minute or two.')}
          </p>
        ) : disabledReason ? (
          <p className="text-sm text-ink-muted">{disabledReason}</p>
        ) : !hasSource ? (
          <p className="text-sm text-ink-muted">{t('Add at least one document.')}</p>
        ) : !outputDir.trim() ? (
          <p className="text-sm text-ink-muted">{t('Choose an output folder.')}</p>
        ) : null}
      </div>
    </section>
  )
}
