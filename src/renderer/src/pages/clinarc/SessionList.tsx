import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { roleShortLabel } from '@/lib/labels'
import { cn } from '@/lib/utils'
import type { ClinArcSavedSessionSummary } from '../../../../shared/clinarc/ipc-contract'

const sessionName = (session: ClinArcSavedSessionSummary): string =>
  session.outputDir.split(/[\\/]/).filter(Boolean).at(-1) ?? session.sessionId

/** Saved sessions as a sidebar list. Date and documents are shown on hover, not inline. */
export function SessionList({
  sessions,
  activeSessionId,
  onResume,
  onDelete
}: {
  sessions: readonly ClinArcSavedSessionSummary[]
  activeSessionId?: string
  onResume: (session: ClinArcSavedSessionSummary) => void
  onDelete: (session: ClinArcSavedSessionSummary) => void
}): React.JSX.Element | null {
  const { t, i18n } = useTranslation()
  const [confirming, setConfirming] = useState<string | null>(null)
  const dateFormat = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'medium',
    timeStyle: 'short'
  })

  if (sessions.length === 0) return null

  return (
    <section aria-labelledby="saved-sessions-title" className="flex min-h-0 flex-col gap-1">
      <h2 id="saved-sessions-title" className="mono-label px-2 pb-1">
        {t('Saved sessions')}
      </h2>
      <ul className="space-y-px">
        {sessions.map((session) => {
          const active = session.sessionId === activeSessionId
          const meta = `${dateFormat.format(new Date(session.updatedAtIso))} · ${session.roles
            .map((role) => roleShortLabel(t, role))
            .join(', ')}`
          if (confirming === session.stateFilePath) {
            return (
              <li key={session.stateFilePath} className="space-y-2 rounded-md bg-card p-2.5">
                <p className="text-xs leading-relaxed">
                  {t('Delete this session? Exported reports are kept.')}
                </p>
                <div className="flex gap-1">
                  <Button
                    type="button"
                    size="xs"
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
                    size="xs"
                    variant="ghost"
                    onClick={() => setConfirming(null)}
                  >
                    {t('Cancel')}
                  </Button>
                </div>
              </li>
            )
          }
          return (
            <li key={session.stateFilePath} className="group relative">
              <button
                type="button"
                aria-current={active ? 'true' : undefined}
                title={`${session.outputDir}\n${meta}`}
                onClick={() => onResume(session)}
                className={cn(
                  'flex h-8 w-full items-center gap-2 rounded-md pr-8 pl-2 text-left text-sm transition-colors focus-visible:keyboard-focus',
                  active
                    ? 'bg-card font-medium text-foreground'
                    : 'text-ink-muted hover:bg-hairline/60 hover:text-foreground'
                )}
              >
                <span className="min-w-0 flex-1 truncate">{sessionName(session)}</span>
                {session.pendingCount > 0 ? (
                  <>
                    <span
                      aria-hidden="true"
                      className="font-mono text-[11px] text-[var(--amber-fg)] group-hover:invisible group-focus-within:invisible"
                    >
                      {session.pendingCount}
                    </span>
                    <span className="sr-only">
                      {t('{{count}} pending', { count: session.pendingCount })}
                    </span>
                  </>
                ) : (
                  <span className="sr-only">{t('All decided')}</span>
                )}
              </button>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={t('Delete session')}
                title={t('Delete session')}
                onClick={() => setConfirming(session.stateFilePath)}
                className="absolute top-1 right-1 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
