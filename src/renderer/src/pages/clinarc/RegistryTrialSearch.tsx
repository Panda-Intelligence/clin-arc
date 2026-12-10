import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'
import { controlClass } from '@/components/ui/field'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ErrorNotice } from '@/components/error-notice'
import {
  registryPhases,
  registryStatuses,
  type RegistrySearchRequest,
  type RegistrySearchResult
} from '../../../../shared/clinarc/registry-search'
import type { TrialEvidence } from '../../../../shared/clinarc/sponsor-design'

interface Props {
  search: (request: RegistrySearchRequest) => Promise<RegistrySearchResult>
  onImport: (incoming: TrialEvidence[]) => void
  disabled?: boolean
}

export function RegistryTrialSearch({
  search,
  onImport,
  disabled = false
}: Props): React.JSX.Element {
  const { t } = useTranslation()
  const [condition, setCondition] = useState('')
  const [phase, setPhase] = useState<RegistrySearchRequest['phase']>(undefined)
  const [status, setStatus] = useState<RegistrySearchRequest['status']>(undefined)
  const [page, setPage] = useState<RegistrySearchResult | null>(null)
  const [added, setAdded] = useState<string[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const generation = useRef(0)
  const pending = useRef(false)
  useEffect(
    () => () => {
      generation.current++
    },
    []
  )
  function reset(): void {
    generation.current++
    pending.current = false
    setPage(null)
    setLoading(false)
    setError('')
    setAdded([])
  }
  async function run(next: boolean): Promise<void> {
    if (pending.current || disabled || !condition.trim()) return
    const current = ++generation.current
    pending.current = true
    setLoading(true)
    setError('')
    try {
      const result = await search({
        condition: condition.trim(),
        ...(phase ? { phase } : {}),
        ...(status ? { status } : {}),
        ...(next && page?.nextPageToken ? { pageToken: page.nextPageToken } : {})
      })
      if (generation.current === current) setPage(result)
    } catch {
      if (generation.current === current)
        setError(t('Could not retrieve this registry page. Start a new search or retry.'))
    } finally {
      if (current === generation.current) {
        pending.current = false
        setLoading(false)
      }
    }
  }
  function add(trial: TrialEvidence): void {
    try {
      onImport([trial])
      setAdded((previous) => [...previous, trial.id])
      setError('')
    } catch {
      setError(t('The registry file is invalid or conflicts with a saved record.'))
    }
  }
  return (
    <section className="grid gap-2" aria-label={t('Search ClinicalTrials.gov')}>
      <p className="text-sm text-muted-foreground">
        {t('Only enter public search terms. These filters are sent to ClinicalTrials.gov.')}
      </p>
      <div className="grid gap-2 sm:grid-cols-3">
        <label>
          {t('Condition')}
          <Input
            maxLength={120}
            value={condition}
            onChange={(e) => {
              reset()
              setCondition(e.target.value)
            }}
          />
        </label>
        <label>
          {t('Phase')}
          <select
            className={cn(controlClass, 'mt-1 block h-8 cursor-pointer pr-7')}
            value={phase ?? ''}
            onChange={(e) => {
              reset()
              setPhase(registryPhases.find((p) => p === e.target.value))
            }}
          >
            <option value="">{t('Any')}</option>
            {registryPhases.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('Recruitment status')}
          <select
            className={cn(controlClass, 'mt-1 block h-8 cursor-pointer pr-7')}
            value={status ?? ''}
            onChange={(e) => {
              reset()
              setStatus(registryStatuses.find((s) => s === e.target.value))
            }}
          >
            <option value="">{t('Any')}</option>
            {registryStatuses.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div>
        <Button
          type="button"
          disabled={disabled || loading || !condition.trim()}
          onClick={() => void run(false)}
        >
          {t('Search ClinicalTrials.gov')}
        </Button>
      </div>
      {error && <ErrorNotice title={error} />}
      {page && (
        <div aria-live="polite" className="grid gap-2">
          <p className="text-sm">
            {t('Registry data timestamp: {{date}}', { date: page.sourceDataTimestamp })}
          </p>
          {page.trials.length === 0 && <p>{t('No matching studies.')}</p>}
          {page.trials.map((trial) => (
            <div key={trial.id} className="flex items-center justify-between gap-2">
              <span>
                {trial.id} · {trial.title}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={disabled || added.includes(trial.id)}
                onClick={() => add(trial)}
              >
                {t('Add comparator')}
              </Button>
            </div>
          ))}
          {page.nextPageToken && (
            <div>
              <Button
                type="button"
                variant="outline"
                disabled={disabled || loading}
                onClick={() => void run(true)}
              >
                {t('Next page')}
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
