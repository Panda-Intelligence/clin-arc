import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ListFilter, LocateFixed } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/field'
import { cn } from '@/lib/utils'
import { tabClass } from '@/components/ui/tab-style'
import {
  DEFAULT_FILTERS,
  filterFindings,
  type DecisionFilter,
  type FindingFilters,
  type StateFilter
} from '@/lib/finding-filters'
import { coverageLabel, decisionLabel, roleShortLabel, stateLabel } from '@/lib/labels'
import type {
  ClinArcFindingAnchor,
  ClinArcRuleCoverageRecord,
  ClinArcWorkbenchFinding
} from '../../../../shared/clinarc/ipc-contract'

// Same tones as the website's finding badges (badge-conflict / -verify / -insufficient).
const STATE_BADGE: Record<ClinArcWorkbenchFinding['state'], string> = {
  CONFLICT: 'tone-conflict',
  NEEDS_HUMAN_VERIFICATION: 'tone-verify',
  INSUFFICIENT_EVIDENCE: 'tone-insufficient'
}

export function FindingsPanel({
  findings,
  coverage,
  selectedId,
  filters,
  onFiltersChange,
  onSelect,
  onJumpToAnchor
}: {
  findings: readonly ClinArcWorkbenchFinding[]
  coverage: readonly ClinArcRuleCoverageRecord[]
  selectedId: string | null
  filters: FindingFilters
  onFiltersChange: (next: FindingFilters) => void
  onSelect: (finding: ClinArcWorkbenchFinding) => void
  onJumpToAnchor: (finding: ClinArcWorkbenchFinding, anchor: ClinArcFindingAnchor) => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const idBase = useId()
  const [tab, setTab] = useState<'findings' | 'coverage'>('findings')
  const visible = useMemo(() => filterFindings(findings, filters), [findings, filters])
  const decided = findings.filter((f) => f.disposition).length
  const ruleIds = useMemo(() => [...new Set(findings.map((f) => f.ruleId))].sort(), [findings])
  const notChecked = coverage.filter((c) => c.status !== 'EVALUATED').length

  const filtersActive = (Object.keys(DEFAULT_FILTERS) as (keyof FindingFilters)[]).some(
    (key) => filters[key] !== DEFAULT_FILTERS[key]
  )
  const [filtersOpen, setFiltersOpen] = useState(false)
  const listRef = useRef<HTMLUListElement | null>(null)
  const filterToggleRef = useRef<HTMLButtonElement | null>(null)

  // Keep the selected finding in view when it changes from the keyboard or after a decision.
  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>('[aria-pressed="true"]')
      ?.scrollIntoView?.({ block: 'nearest' })
  }, [selectedId])
  const showFilters = filtersOpen || filtersActive
  const selectClass = 'h-7 border-transparent bg-card text-xs'

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-14 shrink-0 items-center justify-between gap-2 px-3">
        <div role="tablist" aria-label={t('Results')} className="flex min-w-0 gap-1">
          {(
            [
              ['findings', t('Findings ({{count}})', { count: findings.length })],
              [
                'coverage',
                notChecked > 0
                  ? t('Rule coverage ({{count}} not fully checked)', { count: notChecked })
                  : t('Rule coverage')
              ]
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              title={key === 'findings' ? `${label} · J / K` : label}
              onClick={() => setTab(key)}
              className={cn(tabClass(tab === key), key === 'coverage' && 'min-w-0 shrink')}
            >
              <span className="truncate">{label}</span>
            </button>
          ))}
        </div>
        {tab === 'findings' ? (
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={t('Filters')}
            title={t('Filters')}
            aria-expanded={showFilters}
            aria-controls={`${idBase}-filters`}
            ref={filterToggleRef}
            onClick={() => setFiltersOpen((open) => !open)}
            className="relative shrink-0"
          >
            <ListFilter aria-hidden="true" />
            {filtersActive ? (
              <span
                aria-hidden="true"
                className="absolute top-1 right-1 size-1.5 rounded-full bg-amber-accent"
              />
            ) : null}
          </Button>
        ) : null}
      </div>

      {tab === 'coverage' ? (
        <CoverageTable coverage={coverage} notChecked={notChecked} />
      ) : (
        <>
          <div className="shrink-0 space-y-3 px-5 pb-3">
            <div className="flex items-center gap-3">
              <div
                aria-hidden="true"
                className="h-1 flex-1 overflow-hidden rounded-full bg-hairline"
              >
                <div
                  className="h-full rounded-full bg-ink transition-[width] duration-300 motion-reduce:transition-none"
                  style={{
                    width: `${findings.length ? Math.round((decided / findings.length) * 100) : 0}%`
                  }}
                />
              </div>
              <span className="shrink-0 font-mono text-[11px] text-ink-muted">
                {t('{{decided}} of {{count}} decided', { decided, count: findings.length })}
              </span>
            </div>
            {showFilters ? (
              <div
                id={`${idBase}-filters`}
                className="grid grid-cols-2 gap-1.5"
                onKeyDown={(e) => {
                  if (e.key !== 'Escape' || filtersActive) return
                  e.preventDefault()
                  setFiltersOpen(false)
                  filterToggleRef.current?.focus()
                }}
              >
                <NativeSelect
                  aria-label={t('Filter by result')}
                  className={selectClass}
                  value={filters.state}
                  onChange={(e) =>
                    onFiltersChange({ ...filters, state: e.target.value as StateFilter })
                  }
                >
                  <option value="ALL">{t('All results')}</option>
                  <option value="CONFLICT">{stateLabel(t, 'CONFLICT')}</option>
                  <option value="NEEDS_HUMAN_VERIFICATION">
                    {stateLabel(t, 'NEEDS_HUMAN_VERIFICATION')}
                  </option>
                  <option value="INSUFFICIENT_EVIDENCE">
                    {stateLabel(t, 'INSUFFICIENT_EVIDENCE')}
                  </option>
                </NativeSelect>
                <NativeSelect
                  aria-label={t('Filter by decision')}
                  className={selectClass}
                  value={filters.decision}
                  onChange={(e) =>
                    onFiltersChange({ ...filters, decision: e.target.value as DecisionFilter })
                  }
                >
                  <option value="ALL">{t('Decided and pending')}</option>
                  <option value="PENDING">{t('Pending only')}</option>
                  <option value="DECIDED">{t('Decided only')}</option>
                </NativeSelect>
                <NativeSelect
                  aria-label={t('Filter by rule')}
                  className={selectClass}
                  value={filters.ruleId}
                  onChange={(e) => onFiltersChange({ ...filters, ruleId: e.target.value })}
                >
                  <option value="ALL">{t('All rules')}</option>
                  {ruleIds.map((id) => (
                    <option key={id} value={id}>
                      {id}
                    </option>
                  ))}
                </NativeSelect>
                <NativeSelect
                  aria-label={t('Filter by document')}
                  className={selectClass}
                  value={filters.role}
                  onChange={(e) =>
                    onFiltersChange({
                      ...filters,
                      role: e.target.value as FindingFilters['role']
                    })
                  }
                >
                  <option value="ALL">{t('All documents')}</option>
                  {(['PROTOCOL', 'SOA', 'ICF'] as const).map((role) => (
                    <option key={role} value={role}>
                      {roleShortLabel(t, role)}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            ) : null}
          </div>

          <ul
            ref={listRef}
            aria-labelledby={`${idBase}-list`}
            className="scroll-quiet min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3"
          >
            <span id={`${idBase}-list`} className="sr-only">
              {t('Findings')}
            </span>
            {visible.length === 0 ? (
              <li className="px-6 py-14 text-center text-sm leading-relaxed text-ink-muted">
                {findings.length === 0
                  ? t(
                      'No findings. Check rule coverage and parse warnings before treating this as clean.'
                    )
                  : t('No findings match these filters.')}
              </li>
            ) : (
              visible.map((f) => {
                const selected = selectedId === f.findingId
                return (
                  <li
                    key={f.findingId}
                    className={cn(
                      'rounded-lg px-3 py-3 transition-colors duration-150 motion-reduce:transition-none',
                      selected
                        ? 'bg-card shadow-[0_1px_2px_rgb(23_23_21/0.05)]'
                        : 'hover:bg-hairline/40'
                    )}
                  >
                    <button
                      type="button"
                      aria-pressed={selected}
                      onClick={() => onSelect(f)}
                      className="block w-full space-y-1.5 rounded-sm text-left focus-visible:keyboard-focus"
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className={cn('tag', STATE_BADGE[f.state])}>
                          {stateLabel(t, f.state)}
                        </span>
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 text-xs',
                            f.disposition ? 'text-foreground' : 'text-ink-muted'
                          )}
                        >
                          {f.disposition ? <Check className="size-3" aria-hidden="true" /> : null}
                          {f.disposition ? decisionLabel(t, f.disposition) : t('Pending')}
                        </span>
                      </span>
                      <span
                        className={cn(
                          'block text-sm leading-relaxed',
                          !selected && 'line-clamp-2 text-ink-muted'
                        )}
                      >
                        {f.summary}
                      </span>
                    </button>
                    {selected ? (
                      <div className="mt-2.5 space-y-2.5">
                        {f.remediationGuidance ? (
                          <p className="text-[13px] leading-relaxed text-ink-muted">
                            {f.remediationGuidance}
                          </p>
                        ) : null}
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="mr-1 font-mono text-[11px] text-ink-muted">
                            {f.ruleId}
                          </span>
                          {(f.anchors ?? []).map((a, i) => (
                            <button
                              key={i}
                              type="button"
                              onClick={() => onJumpToAnchor(f, a)}
                              className="inline-flex h-6 items-center gap-1 rounded bg-paper-subtle px-1.5 font-mono text-[11px] text-ink-muted transition-colors hover:bg-hairline hover:text-foreground focus-visible:keyboard-focus"
                            >
                              <LocateFixed className="size-3" aria-hidden="true" />
                              {roleShortLabel(t, a.documentRole)} ·{' '}
                              {t('p. {{page}}', { page: a.pageNumber })}
                              {a.cellRef ? ` · ${a.cellRef}` : ''}
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </li>
                )
              })
            )}
          </ul>
        </>
      )}
    </div>
  )
}

function CoverageTable({
  coverage,
  notChecked
}: {
  coverage: readonly ClinArcRuleCoverageRecord[]
  notChecked: number
}): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <div className="scroll-quiet min-h-0 flex-1 space-y-4 overflow-y-auto px-5 pb-4">
      {notChecked > 0 ? (
        <p className="text-[13px] leading-relaxed text-ink-muted">
          {t(
            'A rule that was not checked found nothing because its documents were missing, not because the documents agree.'
          )}
        </p>
      ) : null}
      <table className="w-full border-collapse text-left text-sm">
        <thead>
          <tr className="text-xs text-ink-muted">
            <th scope="col" className="py-2 pr-2 font-medium">
              {t('Rule')}
            </th>
            <th scope="col" className="py-2 pr-2 font-medium">
              {t('Status')}
            </th>
            <th scope="col" className="py-2 pr-2 font-medium">
              {t('Missing')}
            </th>
            <th scope="col" className="py-2 text-right font-medium">
              {t('Findings')}
            </th>
          </tr>
        </thead>
        <tbody>
          {coverage.map((c) => (
            <tr key={c.ruleId}>
              <td className="py-2 pr-2 font-mono text-xs">{c.ruleId}</td>
              <td className="py-2 pr-2">
                <span
                  className={cn(
                    'tag',
                    c.status === 'EVALUATED' && !c.parseLimited ? 'tone-neutral' : 'tone-amber'
                  )}
                >
                  {coverageLabel(t, c.status)}
                  {c.parseLimited ? ` · ${t('parse-limited')}` : ''}
                </span>
              </td>
              <td className="py-2 pr-2 text-xs text-ink-muted">
                {c.missingRoles.length
                  ? c.missingRoles.map((r) => roleShortLabel(t, r)).join(', ')
                  : '—'}
              </td>
              <td className="py-2 text-right font-mono text-xs">{c.findingCount}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
