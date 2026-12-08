import { useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { LocateFixed } from 'lucide-react'
import { NativeSelect } from '@/components/ui/field'
import { cn } from '@/lib/utils'
import {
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

const STATE_BADGE: Record<ClinArcWorkbenchFinding['state'], string> = {
  CONFLICT:
    'bg-status-failure-surface text-status-failure-foreground dark:bg-status-failure-dark-surface dark:text-status-failure-dark-foreground',
  NEEDS_HUMAN_VERIFICATION:
    'bg-status-warning-surface text-status-warning-foreground dark:bg-status-warning-dark-surface dark:text-status-warning-dark-foreground',
  INSUFFICIENT_EVIDENCE:
    'bg-status-info-surface text-status-info-foreground dark:bg-status-info-dark-surface dark:text-status-info-dark-foreground'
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

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <div role="tablist" aria-label={t('Results')} className="flex gap-1">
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
              onClick={() => setTab(key)}
              className={cn(
                'rounded-md px-2.5 py-1 text-sm focus-visible:keyboard-focus',
                tab === key
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="text-xs text-muted-foreground">
          {t('{{decided}} of {{count}} decided', { decided, count: findings.length })}
        </span>
      </div>

      {tab === 'coverage' ? (
        <CoverageTable coverage={coverage} />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 xl:grid-cols-4">
            <NativeSelect
              aria-label={t('Filter by result')}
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
              value={filters.role}
              onChange={(e) =>
                onFiltersChange({ ...filters, role: e.target.value as FindingFilters['role'] })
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

          <ul
            aria-labelledby={`${idBase}-list`}
            className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1"
          >
            <span id={`${idBase}-list`} className="sr-only">
              {t('Findings')}
            </span>
            {visible.length === 0 ? (
              <li className="py-10 text-center text-sm text-muted-foreground">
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
                  <li key={f.findingId}>
                    <div
                      className={cn(
                        'space-y-1.5 rounded-lg border p-3',
                        selected ? 'border-ring bg-muted/60' : 'border-border hover:bg-muted/40'
                      )}
                    >
                      <button
                        type="button"
                        aria-pressed={selected}
                        onClick={() => onSelect(f)}
                        className="w-full space-y-1.5 text-left focus-visible:keyboard-focus"
                      >
                        <span className="flex items-center justify-between gap-2">
                          <span
                            className={cn(
                              'rounded px-1.5 py-0.5 text-xs font-medium',
                              STATE_BADGE[f.state]
                            )}
                          >
                            {stateLabel(t, f.state)}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {f.disposition ? decisionLabel(t, f.disposition) : t('Pending')}
                          </span>
                        </span>
                        <span className="block text-sm">{f.summary}</span>
                        <span className="block font-mono text-[11px] text-muted-foreground">
                          {f.ruleId}
                        </span>
                      </button>
                      {f.anchors && f.anchors.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {f.anchors.map((a, i) => (
                            <button
                              key={i}
                              type="button"
                              onClick={() => onJumpToAnchor(f, a)}
                              className="inline-flex items-center gap-1 rounded border border-border bg-card px-1.5 py-0.5 text-[11px] hover:bg-muted focus-visible:keyboard-focus"
                            >
                              <LocateFixed className="size-3" aria-hidden="true" />
                              {roleShortLabel(t, a.documentRole)} ·{' '}
                              {t('p. {{page}}', { page: a.pageNumber })}
                              {a.cellRef ? ` · ${a.cellRef}` : ''}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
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
  coverage
}: {
  coverage: readonly ClinArcRuleCoverageRecord[]
}): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <div className="min-h-0 flex-1 space-y-2 overflow-y-auto">
      <p className="text-sm text-muted-foreground">
        {t(
          'A rule that was not checked found nothing because its documents were missing, not because the documents agree.'
        )}
      </p>
      <table className="w-full border-collapse text-left text-sm">
        <thead>
          <tr className="border-b border-border text-xs text-muted-foreground">
            <th scope="col" className="py-1.5 pr-2 font-medium">
              {t('Rule')}
            </th>
            <th scope="col" className="py-1.5 pr-2 font-medium">
              {t('Status')}
            </th>
            <th scope="col" className="py-1.5 pr-2 font-medium">
              {t('Missing')}
            </th>
            <th scope="col" className="py-1.5 font-medium">
              {t('Findings')}
            </th>
          </tr>
        </thead>
        <tbody>
          {coverage.map((c) => (
            <tr key={c.ruleId} className="border-b border-border/60">
              <td className="py-1.5 pr-2 font-mono text-xs">{c.ruleId}</td>
              <td className="py-1.5 pr-2">
                {coverageLabel(t, c.status)}
                {c.parseLimited ? ` · ${t('parse-limited')}` : ''}
              </td>
              <td className="py-1.5 pr-2 text-xs">
                {c.missingRoles.length
                  ? c.missingRoles.map((r) => roleShortLabel(t, r)).join(', ')
                  : '—'}
              </td>
              <td className="py-1.5">{c.findingCount}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
