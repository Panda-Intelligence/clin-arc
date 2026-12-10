import { useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, LocateFixed } from 'lucide-react'
import { NativeSelect } from '@/components/ui/field'
import { cn } from '@/lib/utils'
import { tabClass } from '@/components/ui/tab-style'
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

  const selectClass = 'h-7 text-xs'

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-hairline px-5">
        <div role="tablist" aria-label={t('Results')} className="flex min-w-0 gap-5">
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
              className={cn(tabClass(tab === key), 'truncate')}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {tab === 'coverage' ? (
        <CoverageTable coverage={coverage} />
      ) : (
        <>
          <div className="shrink-0 space-y-3 border-b border-hairline px-5 py-3.5">
            <div className="flex items-center gap-3">
              <div
                aria-hidden="true"
                className="h-1 flex-1 overflow-hidden rounded-full bg-paper-subtle"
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
            <div className="grid grid-cols-2 gap-2 2xl:grid-cols-4">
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
          </div>

          <ul
            aria-labelledby={`${idBase}-list`}
            className="scroll-quiet min-h-0 flex-1 divide-y divide-hairline overflow-y-auto"
          >
            <span id={`${idBase}-list`} className="sr-only">
              {t('Findings')}
            </span>
            {visible.length === 0 ? (
              <li className="px-8 py-14 text-center text-sm leading-relaxed text-ink-muted">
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
                      'space-y-2.5 px-5 py-4 transition-colors duration-150 motion-reduce:transition-none',
                      selected
                        ? 'bg-paper-subtle shadow-[inset_2px_0_0_var(--ink)]'
                        : 'hover:bg-paper-subtle/60'
                    )}
                  >
                    <button
                      type="button"
                      aria-pressed={selected}
                      onClick={() => onSelect(f)}
                      className="block w-full space-y-2 rounded-sm text-left focus-visible:keyboard-focus"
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
                      <span className="block text-sm leading-relaxed">{f.summary}</span>
                      <span className="block font-mono text-[11px] text-ink-muted">{f.ruleId}</span>
                    </button>
                    {f.anchors && f.anchors.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {f.anchors.map((a, i) => (
                          <button
                            key={i}
                            type="button"
                            onClick={() => onJumpToAnchor(f, a)}
                            className="inline-flex h-6 items-center gap-1 rounded border border-hairline-strong bg-card px-1.5 font-mono text-[11px] text-ink-muted transition-colors hover:border-ink-faint hover:text-foreground focus-visible:keyboard-focus"
                          >
                            <LocateFixed className="size-3" aria-hidden="true" />
                            {roleShortLabel(t, a.documentRole)} ·{' '}
                            {t('p. {{page}}', { page: a.pageNumber })}
                            {a.cellRef ? ` · ${a.cellRef}` : ''}
                          </button>
                        ))}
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
  coverage
}: {
  coverage: readonly ClinArcRuleCoverageRecord[]
}): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <div className="scroll-quiet min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
      <p className="text-sm leading-relaxed text-ink-muted">
        {t(
          'A rule that was not checked found nothing because its documents were missing, not because the documents agree.'
        )}
      </p>
      <div className="overflow-hidden rounded-lg border border-hairline">
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-hairline bg-paper-subtle">
              <th scope="col" className="mono-label px-3 py-2 font-medium">
                {t('Rule')}
              </th>
              <th scope="col" className="mono-label px-3 py-2 font-medium">
                {t('Status')}
              </th>
              <th scope="col" className="mono-label px-3 py-2 font-medium">
                {t('Missing')}
              </th>
              <th scope="col" className="mono-label px-3 py-2 text-right font-medium">
                {t('Findings')}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {coverage.map((c) => (
              <tr key={c.ruleId}>
                <td className="px-3 py-2 font-mono text-xs">{c.ruleId}</td>
                <td className="px-3 py-2">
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
                <td className="px-3 py-2 text-xs text-ink-muted">
                  {c.missingRoles.length
                    ? c.missingRoles.map((r) => roleShortLabel(t, r)).join(', ')
                    : '—'}
                </td>
                <td className="px-3 py-2 text-right font-mono text-xs">{c.findingCount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
