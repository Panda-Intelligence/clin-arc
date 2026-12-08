// Inline notice for errors, warnings and confirmations. Callers pass translated copy; this
// component holds none.
import type { ReactNode } from 'react'
import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react'
import { cn } from '@/lib/utils'

export type NoticeTone = 'error' | 'warning' | 'info' | 'success'

const TONE: Record<NoticeTone, { className: string; Icon: typeof Info; role: 'alert' | 'status' }> =
  {
    error: {
      className:
        'border-status-failure-border bg-status-failure-surface text-status-failure-foreground dark:border-status-failure-dark-border dark:bg-status-failure-dark-surface dark:text-status-failure-dark-foreground',
      Icon: XCircle,
      role: 'alert'
    },
    warning: {
      className:
        'border-border bg-status-warning-surface text-status-warning-foreground dark:bg-status-warning-dark-surface dark:text-status-warning-dark-foreground',
      Icon: AlertTriangle,
      role: 'alert'
    },
    info: {
      className:
        'border-border bg-status-info-surface text-status-info-foreground dark:bg-status-info-dark-surface dark:text-status-info-dark-foreground',
      Icon: Info,
      role: 'status'
    },
    success: {
      className:
        'border-border bg-status-success-surface text-status-success-foreground dark:bg-status-success-dark-surface dark:text-status-success-dark-foreground',
      Icon: CheckCircle2,
      role: 'status'
    }
  }

export function ErrorNotice({
  tone = 'error',
  title,
  description,
  action,
  onDismiss,
  dismissLabel,
  className
}: {
  tone?: NoticeTone
  title: string
  description?: ReactNode
  action?: ReactNode
  onDismiss?: () => void
  dismissLabel?: string
  className?: string
}): React.JSX.Element {
  const { className: toneClass, Icon, role } = TONE[tone]
  return (
    <div
      role={role}
      className={cn(
        'flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-sm',
        toneClass,
        className
      )}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="font-medium">{title}</p>
        {description ? <div className="break-words opacity-90">{description}</div> : null}
      </div>
      {action}
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          className="rounded px-1.5 text-xs underline-offset-2 hover:underline focus-visible:keyboard-focus"
        >
          {dismissLabel}
        </button>
      ) : null}
    </div>
  )
}
