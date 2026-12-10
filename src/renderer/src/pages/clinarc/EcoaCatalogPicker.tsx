import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'
import { controlClass } from '@/components/ui/field'
import { StudyReferenceLink } from './StudyReferenceLink'
import { Button } from '@/components/ui/button'
import { ErrorNotice } from '@/components/error-notice'
import { Input } from '@/components/ui/input'
import {
  catalogCandidate,
  findInstruments,
  importEcoaCatalog,
  type EcoaCatalogEntry,
  type EcoaFilter
} from '../../../../shared/clinarc/ecoa-catalog'
import type { InstrumentCandidate } from '../../../../shared/clinarc/sponsor-design'

interface Props {
  entries: EcoaCatalogEntry[]
  onEntriesChange: (entries: EcoaCatalogEntry[]) => void
  onAdd: (candidate: Omit<InstrumentCandidate, 'id'>) => void
}
export function EcoaCatalogPicker({ entries, onEntriesChange, onAdd }: Props): React.JSX.Element {
  const { t } = useTranslation()
  const [filters, setFilters] = useState<EcoaFilter>({
    term: '',
    population: '',
    language: '',
    permission: ''
  })
  const [error, setError] = useState('')
  const [reasons, setReasons] = useState<Record<string, string>>({})
  const [processed, setProcessed] = useState<Set<string>>(new Set())
  const generation = useRef(0)
  useEffect(
    () => () => {
      generation.current++
    },
    []
  )
  const latest = useRef(entries)
  useEffect(() => {
    latest.current = entries
  }, [entries])
  async function importFile(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const id = ++generation.current
    setError('')
    try {
      if (file.size > 512 * 1024) throw new Error('ECOA_FILE_LIMIT')
      const payload: unknown = JSON.parse(await file.text())
      if (id !== generation.current) return
      onEntriesChange(importEcoaCatalog(latest.current, payload))
    } catch {
      if (id === generation.current)
        setError(
          t('Import an authorized metadata catalog without questionnaire items or scoring content.')
        )
    }
  }
  const results = findInstruments(entries, filters)
  function add(item: EcoaCatalogEntry, decision: 'candidate' | 'excluded'): void {
    const key = JSON.stringify([item.id, item.version])
    try {
      onAdd(catalogCandidate(item, decision, reasons[key] ?? ''))
      setProcessed((previous) => new Set([...previous, key]))
      setError('')
    } catch {
      setError(t('Could not add this instrument decision.'))
    }
  }
  const permissionOptions: Record<EcoaCatalogEntry['reportedPermission'], string> = {
    unknown: t('Unverified'),
    metadata: t('Metadata only'),
    'study-use-reported': t('Study permission reported')
  }
  return (
    <section className="grid gap-3" aria-label={t('Instrument catalog')}>
      <label>
        {t('Import authorized instrument metadata')}
        <Input type="file" accept=".json,application/json" onChange={(e) => void importFile(e)} />
      </label>
      <div className="grid gap-2 sm:grid-cols-2">
        <label>
          {t('Instrument or measurement concept')}
          <Input
            value={filters.term}
            onChange={(e) => setFilters({ ...filters, term: e.target.value })}
          />
        </label>
        <label>
          {t('Population')}
          <Input
            value={filters.population}
            onChange={(e) => setFilters({ ...filters, population: e.target.value })}
          />
        </label>
        <label>
          {t('Language tag')}
          <Input
            value={filters.language}
            onChange={(e) => setFilters({ ...filters, language: e.target.value })}
          />
        </label>
        <label>
          {t('Reported permission')}
          <select
            className={cn(controlClass, 'mt-1 block h-8 w-auto cursor-pointer pr-7')}
            value={filters.permission}
            onChange={(e) =>
              setFilters({ ...filters, permission: e.target.value as EcoaFilter['permission'] })
            }
          >
            <option value="">{t('Any')}</option>
            {Object.entries(permissionOptions).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && <ErrorNotice title={error} />}
      {!results.length && <p role="status">{t('No instruments match these filters.')}</p>}
      {results.map((item) => {
        const key = JSON.stringify([item.id, item.version])
        return (
          <article key={key} className="grid gap-2 rounded-lg border border-hairline bg-card p-4">
            <div>
              <strong>{item.name}</strong> · {item.concept} ·{' '}
              {permissionOptions[item.reportedPermission]}
            </div>
            <div className="text-sm">
              {[item.population, item.languages.join(', '), item.recall, item.burden]
                .filter(Boolean)
                .join(' · ')}
            </div>
            <div className="text-sm">
              <StudyReferenceLink reference={{ kind: 'instrument', entry: item, link: 'source' }}>
                {t('Instrument source')}
              </StudyReferenceLink>
              {' · '}
              <StudyReferenceLink
                reference={{ kind: 'instrument', entry: item, link: 'permission' }}
              >
                {t('Permission contact')}
              </StudyReferenceLink>
              {item.rightsReference && ' · ' + item.rightsReference}
            </div>
            <label>
              {t('Selection or exclusion reason')}
              <Input
                maxLength={2000}
                value={reasons[key] ?? ''}
                onChange={(e) => setReasons({ ...reasons, [key]: e.target.value })}
              />
            </label>
            <div className="flex gap-2">
              <Button
                variant="outline"
                type="button"
                size="sm"
                disabled={processed.has(key)}
                onClick={() => add(item, 'candidate')}
              >
                {t('Add to shortlist')}
              </Button>
              <Button
                variant="outline"
                type="button"
                size="sm"
                disabled={processed.has(key) || !(reasons[key] ?? '').trim()}
                onClick={() => add(item, 'excluded')}
              >
                {t('Record exclusion')}
              </Button>
            </div>
          </article>
        )
      })}
    </section>
  )
}
