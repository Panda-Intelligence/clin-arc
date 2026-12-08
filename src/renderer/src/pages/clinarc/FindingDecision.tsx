import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { NativeSelect, Textarea } from '@/components/ui/field'
import { actionLabel, decisionLabel, formatDuration, reasonLabel } from '@/lib/labels'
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

  return (
    <section aria-labelledby={`${idBase}-title`} className="space-y-3 border-t border-border pt-3">
      <div className="space-y-1">
        <h3 id={`${idBase}-title`} className="text-sm font-semibold">
          {t('Your decision')}
        </h3>
        {finding.remediationGuidance ? (
          <p className="text-xs text-muted-foreground">{finding.remediationGuidance}</p>
        ) : null}
        {finding.disposition ? (
          <p className="text-xs">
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
        ) : null}
      </div>

      <div role="radiogroup" aria-label={t('Decision')} className="flex flex-wrap gap-2">
        {ACTIONS.map((a) => (
          <Button
            key={a}
            type="button"
            size="sm"
            role="radio"
            aria-checked={action === a}
            variant={action === a ? 'default' : 'outline'}
            disabled={readOnly}
            onClick={() => {
              setAction(a)
              setReasonCode('')
            }}
          >
            {actionLabel(t, a)}
          </Button>
        ))}
      </div>

      {action ? (
        <div className="grid gap-2">
          <NativeSelect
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
              disabled={readOnly || submitting || missing !== null}
              onClick={() =>
                action &&
                onSubmit({ action, reasonCode: reasonCode || undefined, rationale: note.trim() })
              }
            >
              {finding.disposition ? t('Replace decision') : t('Record decision')}
            </Button>
            {missing ? <span className="text-xs text-muted-foreground">{missing}</span> : null}
          </div>
        </div>
      ) : null}
    </section>
  )
}
