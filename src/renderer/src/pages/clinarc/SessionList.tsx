import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { History, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { roleShortLabel } from '@/lib/labels'
import type { ClinArcSavedSessionSummary } from '../../../../shared/clinarc/ipc-contract'

export function SessionList({
  sessions,
  onResume,
  onDelete
}: {
  sessions: readonly ClinArcSavedSessionSummary[]
  onResume: (session: ClinArcSavedSessionSummary) => void
  onDelete: (session: ClinArcSavedSessionSummary) => void
}): React.JSX.Element {
  const { t, i18n } = useTranslation()
  const [confirming, setConfirming] = useState<string | null>(null)
  const dateFormat = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'medium',
    timeStyle: 'short'
  })

  return (
    <section aria-labelledby="saved-sessions-title" className="flex min-h-0 flex-col gap-3">
      <h2 id="saved-sessions-title" className="flex items-center gap-1.5 text-base font-semibold">
        <History className="size-4 text-muted-foreground" aria-hidden="true" />
        {t('Saved sessions')}
      </h2>
      {sessions.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t('Sessions you run are saved here so you can continue a review later.')}
        </p>
      ) : (
        <ul className="min-h-0 space-y-2 overflow-y-auto">
          {sessions.map((session) => (
            <li
              key={session.stateFilePath}
              className="space-y-2 rounded-lg border border-border p-3 text-sm"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 space-y-0.5">
                  <p className="truncate font-medium" title={session.outputDir}>
                    {session.outputDir.split(/[\\/]/).filter(Boolean).at(-1) ?? session.sessionId}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {dateFormat.format(new Date(session.updatedAtIso))} ·{' '}
                    {session.roles.map((role) => roleShortLabel(t, role)).join(', ')}
                  </p>
                </div>
                <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-xs">
                  {session.pendingCount === 0
                    ? t('All decided')
                    : t('{{count}} pending', { count: session.pendingCount })}
                </span>
              </div>
              {confirming === session.stateFilePath ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs">
                    {t('Delete this session? Exported reports are kept.')}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    onClick={() => {
                      setConfirming(null)
                      onDelete(session)
                    }}
                  >
                    {t('Delete')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setConfirming(null)}
                  >
                    {t('Cancel')}
                  </Button>
                </div>
              ) : (
                <div className="flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => onResume(session)}
                  >
                    {t('Continue review')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={t('Delete session')}
                    onClick={() => setConfirming(session.stateFilePath)}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
