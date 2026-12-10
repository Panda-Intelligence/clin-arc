import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, History, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { roleShortLabel } from '@/lib/labels'
import { cn } from '@/lib/utils'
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
    <section aria-labelledby="saved-sessions-title" className="flex min-h-0 flex-col gap-4 lg:pt-2">
      <h2
        id="saved-sessions-title"
        className="mono-label flex items-center gap-2 border-b border-hairline pb-3"
      >
        <History className="size-3.5" aria-hidden="true" />
        {t('Saved sessions')}
      </h2>
      {sessions.length === 0 ? (
        <p className="text-sm leading-relaxed text-ink-muted">
          {t('Sessions you run are saved here so you can continue a review later.')}
        </p>
      ) : (
        <ul className="-mx-3 min-h-0 space-y-1">
          {sessions.map((session) => (
            <li
              key={session.stateFilePath}
              className="group space-y-3 rounded-lg px-3 py-3 text-sm transition-colors hover:bg-paper-subtle"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <p className="truncate font-medium" title={session.outputDir}>
                    {session.outputDir.split(/[\\/]/).filter(Boolean).at(-1) ?? session.sessionId}
                  </p>
                  <p className="text-xs text-ink-muted">
                    {dateFormat.format(new Date(session.updatedAtIso))} ·{' '}
                    {session.roles.map((role) => roleShortLabel(t, role)).join(', ')}
                  </p>
                </div>
                <span
                  className={cn(
                    'tag shrink-0',
                    session.pendingCount === 0 ? 'tone-success' : 'tone-amber'
                  )}
                >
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
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => onResume(session)}
                  >
                    {t('Continue review')}
                    <ArrowRight aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t('Delete session')}
                    title={t('Delete session')}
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
