import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { ErrorNotice } from '@/components/error-notice'
import type {
  DesignSnapshot,
  SponsorDesignBridge,
  StudyDesign
} from '../../../../shared/clinarc/sponsor-design'
import { compareStudyDesigns } from '../../../../shared/clinarc/sponsor-revision-diff'

export function StudyRevisionChanges({
  bridge,
  current,
  saved,
  dirty
}: {
  bridge: SponsorDesignBridge
  current: StudyDesign
  saved: DesignSnapshot
  dirty: boolean
}): React.JSX.Element {
  const { t } = useTranslation()
  const [prior, setPrior] = useState<DesignSnapshot | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [shown, setShown] = useState(false)
  const base = dirty ? saved : prior
  const diff = shown && base ? compareStudyDesigns(base.project, current) : null
  const labels = {
    title: t('Study title'),
    objective: t('Study objective'),
    population: t('Study population'),
    eligibility: t('Eligibility criteria'),
    primaryEndpoint: t('Primary endpoint'),
    secondaryEndpoints: t('Secondary endpoints'),
    visits: t('Visit schedule'),
    designBasis: t('Design rationale and evidence'),
    field: t('CRF fields'),
    instrument: t('eCOA selection'),
    trial: t('Comparator studies')
  }
  async function toggle(): Promise<void> {
    if (shown) {
      setShown(false)
      return
    }
    setError(false)
    setBusy(true)
    try {
      if (!dirty && !prior)
        setPrior(await bridge.read({ id: current.id, revision: saved.revision - 1 }))
      setShown(true)
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="grid gap-3">
      <div>
        <Button
          variant="outline"
          disabled={busy || (!dirty && saved.revision < 2)}
          aria-expanded={shown}
          onClick={() => void toggle()}
        >
          {t('Compare revisions')}
        </Button>
      </div>
      {error && <ErrorNotice inline title={t('Could not open the local study archive.')} />}
      {diff && base && (
        <div className="grid gap-2 rounded-md border border-border p-3">
          {diff.changes.length === 0 ? (
            <p>{t('No design changes.')}</p>
          ) : (
            <table className="w-full table-fixed text-left text-sm">
              <thead>
                <tr>
                  <th>{t('Design changes')}</th>
                  <th>
                    {t('Previous value')} · v{base.revision}
                  </th>
                  <th>{t('Current value')}</th>
                </tr>
              </thead>
              <tbody>
                {diff.changes.map((c) => (
                  <tr key={c.key + c.id} className="border-t border-border">
                    <th scope="row" className="break-words py-2">
                      {labels[c.key]}
                    </th>
                    <td className="whitespace-pre-wrap break-words">{c.before || '—'}</td>
                    <td className="whitespace-pre-wrap break-words">{c.after || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {diff.fieldsToReview.length > 0 && (
            <div>
              <strong>{t('Recheck CRF links after endpoint or visit changes.')}</strong>
              <ul className="list-inside list-disc">
                {diff.fieldsToReview.map((f, i) => (
                  <li key={i}>{f}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
