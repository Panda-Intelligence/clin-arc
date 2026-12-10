import { useId, type DragEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { FileText, FolderOpen, Play, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { roleLabel, type DocRole } from '@/lib/labels'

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
  const handleDrop = (role: DocRole, event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    const file = event.dataTransfer.files?.[0]
    if (!file) return
    const resolved = window.clinarc.resolveDroppedFilePath(file)
    if (resolved) onPathChange(role, resolved)
  }
  const runBlocked = !hasSource || !outputDir.trim() || Boolean(disabledReason)

  return (
    <section aria-labelledby={`${idBase}-title`} className="space-y-4">
      <div className="space-y-1">
        <h2 id={`${idBase}-title`} className="text-base font-semibold">
          {t('New pre-check')}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t(
            'Add the documents for one study. Files are opened read-only and never leave this computer.'
          )}
        </p>
      </div>

      <div className="space-y-2.5">
        {ROLES.map((role) => {
          const inputId = `${idBase}-${role}`
          return (
            <div
              key={role}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => handleDrop(role, e)}
              className="space-y-1.5 rounded-lg border border-dashed border-border p-2.5"
            >
              <label htmlFor={inputId} className="flex items-center gap-1.5 text-sm font-medium">
                <FileText className="size-3.5 text-muted-foreground" aria-hidden="true" />
                {roleLabel(t, role)}
              </label>
              <div className="flex gap-2">
                <Input
                  id={inputId}
                  value={paths[role]}
                  onChange={(e) => onPathChange(role, e.target.value)}
                  placeholder={t('Drop a file here or choose one')}
                  className="font-mono text-xs"
                />
                <Button type="button" variant="outline" onClick={() => onBrowse(role)}>
                  <Upload aria-hidden="true" />
                  {t('Choose…')}
                </Button>
              </div>
            </div>
          )
        })}
      </div>

      <div className="space-y-1.5">
        <label htmlFor={`${idBase}-out`} className="text-sm font-medium">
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
        <p id={`${idBase}-out-hint`} className="text-xs text-muted-foreground">
          {t('Must be outside the folder that holds the source files.')}
        </p>
      </div>

      <div className="flex items-center gap-3">
        <Button type="button" size="lg" disabled={runBlocked || running} onClick={onRun}>
          <Play aria-hidden="true" />
          {running ? t('Running pre-check…') : t('Run pre-check')}
        </Button>
        {running ? (
          <p className="text-sm text-muted-foreground" role="status">
            {t('Scanned pages are read on this computer. This can take a minute or two.')}
          </p>
        ) : disabledReason ? (
          <p className="text-sm text-muted-foreground">{disabledReason}</p>
        ) : !hasSource ? (
          <p className="text-sm text-muted-foreground">{t('Add at least one document.')}</p>
        ) : !outputDir.trim() ? (
          <p className="text-sm text-muted-foreground">{t('Choose an output folder.')}</p>
        ) : null}
      </div>
    </section>
  )
}
