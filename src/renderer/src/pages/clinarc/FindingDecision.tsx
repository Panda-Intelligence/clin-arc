import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { NativeSelect, Textarea } from '@/components/ui/field'
import { actionLabel, decisionLabel, formatDuration, reasonLabel } from '@/lib/labels'
import {
  isPlainShortcut,
  isSubmitShortcut,
  submitShortcutAria,
  submitShortcutLabel
} from '@/lib/shortcuts'
import {
  CLINARC_REVIEW_REASON_CODES,
  type ClinArcDispositionAction,
  type ClinArcReviewReasonCode,
  type ClinArcWorkbenchFinding
} from '../../../../shared/clinarc/ipc-contract'

const ACTIONS: readonly ClinArcDispositionAction[] = [
  'ACCEPT_CONFLICT',
  'RESOLVE_VERIFICATION',
  'DISMISS_FALSE_POSITIVE',
  'DEFER_WITH_NOTE'
]

const needsNote = (action: ClinArcDispositionAction): boolean =>
  action === 'DISMISS_FALSE_POSITIVE' || action === 'DEFER_WITH_NOTE'

export function FindingDecision({
  finding,
  readOnly,
  submitting,
  onSubmit
}: {
  finding: ClinArcWorkbenchFinding
  readOnly: boolean
  submitting: boolean
  onSubmit: (decision: {
    action: ClinArcDispositionAction
    reasonCode?: ClinArcReviewReasonCode
    rationale: string
  }) => void
}): React.JSX.Element {
  const { t, i18n } = useTranslation()
  const idBase = useId()
  const [action, setAction] = useState<ClinArcDispositionAction | null>(null)
  const [reasonCode, setReasonCode] = useState<ClinArcReviewReasonCode | ''>('')
  const [note, setNote] = useState('')

  const reasons = action ? CLINARC_REVIEW_REASON_CODES[action] : []
  const noteRequired = action !== null && needsNote(action)
  const reasonRequired = noteRequired
  const missing =
    action === null
      ? t('Choose a decision.')
      : reasonRequired && !reasonCode
        ? t('Choose a reason.')
        : noteRequired && note.trim().length < 5
          ? t('Add a note of at least 5 characters.')
          : null
  const canSubmit = action !== null && missing === null && !readOnly && !submitting
  const reasonRef = useRef<HTMLSelectElement | null>(null)
  const focusReasonNext = useRef(false)

  const choose = (next: ClinArcDispositionAction, fromKeyboard = false): void => {
    setAction(next)
    setReasonCode('')
    // A keyboard choice that needs a reason moves focus on to the reason, so the whole decision
    // can be made without the mouse.
    focusReasonNext.current = fromKeyboard && needsNote(next)
  }

  const submit = (): void => {
    if (!canSubmit || !action) return
    onSubmit({ action, reasonCode: reasonCode || undefined, rationale: note.trim() })
  }

  useEffect(() => {
    if (!focusReasonNext.current) return
    focusReasonNext.current = false
    reasonRef.current?.focus()
  }, [action])

  // 1–4 choose a decision; Cmd/Ctrl+Enter records it, also from inside the note.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isSubmitShortcut(event)) {
        if (!canSubmit) return
        event.preventDefault()
        submit()
        return
      }
      if (readOnly || !isPlainShortcut(event)) return
      const index = ['1', '2', '3', '4'].indexOf(event.key)
      if (index === -1) return
      event.preventDefault()
      choose(ACTIONS[index], true)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  })

  return (
    <section
      aria-labelledby={`${idBase}-title`}
      className="m-2 mt-0 shrink-0 space-y-3 rounded-xl bg-card p-3 shadow-[0_1px_2px_rgb(23_23_21/0.05)]"
    >
      <h3 id={`${idBase}-title`} className="sr-only">
        {t('Your decision')}
      </h3>
      {finding.disposition ? (
        <div>
          <p className="text-xs leading-relaxed text-ink-muted">
            {t('Current: {{decision}} by {{reviewer}}', {
              decision: decisionLabel(t, finding.disposition),
              reviewer: finding.reviewedBy ?? '—'
            })}
            {finding.reviewedAtIso
              ? ` · ${new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(finding.reviewedAtIso))}`
              : ''}
            {finding.reviewElapsedMs
              ? ` · ${t('review time {{time}}', { time: formatDuration(t, finding.reviewElapsedMs) })}`
              : ''}
            {finding.reviewerRationale ? ` · “${finding.reviewerRationale}”` : ''}
          </p>
        </div>
      ) : null}

      <div
        role="radiogroup"
        aria-label={t('Decision')}
        className="group/decisions grid grid-cols-2 gap-1.5"
      >
        {ACTIONS.map((a, i) => (
          <Button
            key={a}
            type="button"
            size="sm"
            role="radio"
            aria-checked={action === a}
            aria-keyshortcuts={String(i + 1)}
            title={`${actionLabel(t, a)} · ${i + 1}`}
            variant={action === a ? 'default' : 'secondary'}
            className="group/choice justify-between"
            disabled={readOnly}
            onClick={() => choose(a)}
          >
            {actionLabel(t, a)}
            <kbd
              aria-hidden="true"
              className={cn(
                'font-mono text-[10px] opacity-0 transition-opacity group-hover/decisions:opacity-60 motion-reduce:transition-none',
                action === a && 'opacity-60'
              )}
            >
              {i + 1}
            </kbd>
          </Button>
        ))}
      </div>

      {action ? (
        <div className="grid gap-2">
          <NativeSelect
            ref={reasonRef}
            aria-label={reasonRequired ? t('Reason (required)') : t('Reason (optional)')}
            value={reasonCode}
            disabled={readOnly}
            onChange={(e) => setReasonCode(e.target.value as ClinArcReviewReasonCode | '')}
          >
            <option value="">
              {reasonRequired ? t('Choose a reason…') : t('No specific reason')}
            </option>
            {reasons.map((code) => (
              <option key={code} value={code}>
                {reasonLabel(t, code)}
              </option>
            ))}
          </NativeSelect>
          <Textarea
            aria-label={noteRequired ? t('Note (required)') : t('Note (optional)')}
            placeholder={
              noteRequired ? t('Explain the decision for the QA record') : t('Optional note')
            }
            value={note}
            disabled={readOnly}
            onChange={(e) => setNote(e.target.value)}
            className="min-h-16"
          />
          <div className="flex items-center gap-3">
            <Button
              type="button"
              disabled={!canSubmit}
              aria-keyshortcuts={submitShortcutAria()}
              title={submitShortcutLabel()}
              onClick={submit}
            >
              {finding.disposition ? t('Replace decision') : t('Record decision')}
            </Button>
            {missing ? <span className="text-xs text-ink-muted">{missing}</span> : null}
          </div>
        </div>
      ) : null}
    </section>
  )
}
