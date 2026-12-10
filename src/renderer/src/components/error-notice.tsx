// Inline notice for errors, warnings and confirmations. Callers pass translated copy; this
// component holds none.
import type { ReactNode } from 'react'
import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react'
import { cn } from '@/lib/utils'

export type NoticeTone = 'error' | 'warning' | 'info' | 'success'

// Tones come from the shared ClinArc palette (assets/main.css, mirrored on the website).
const TONE: Record<NoticeTone, { className: string; Icon: typeof Info; role: 'alert' | 'status' }> =
  {
    error: { className: 'tone-conflict', Icon: XCircle, role: 'alert' },
    warning: { className: 'tone-amber', Icon: AlertTriangle, role: 'alert' },
    info: { className: 'tone-neutral text-foreground', Icon: Info, role: 'status' },
    success: { className: 'tone-success', Icon: CheckCircle2, role: 'status' }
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
        'flex items-start gap-2.5 rounded-lg border px-3.5 py-3 text-sm',
        toneClass,
        className
      )}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="font-medium">{title}</p>
        {description ? (
          <div className="leading-relaxed break-words opacity-90">{description}</div>
        ) : null}
      </div>
      {action}
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          className="shrink-0 rounded px-1.5 text-xs font-medium underline-offset-2 opacity-80 hover:underline hover:opacity-100 focus-visible:keyboard-focus"
        >
          {dismissLabel}
        </button>
      ) : null}
    </div>
  )
}
