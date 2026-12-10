import { useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { ErrorNotice } from '@/components/error-notice'
import { cn } from '@/lib/utils'
import { tabClass } from '@/components/ui/tab-style'
import { AlertTriangle } from 'lucide-react'
import { paragraphContainsQuote } from '@/lib/finding-filters'
import { parseStatusLabel, roleShortLabel, type DocRole } from '@/lib/labels'
import type {
  ClinArcDocumentPreviewModel,
  ClinArcFindingAnchor,
  ClinArcParseDiagnostic
} from '../../../../shared/clinarc/ipc-contract'

export function SourcePane({
  previews,
  activeRole,
  anchor,
  diagnostics,
  onSelectRole,
  actions
}: {
  previews: readonly ClinArcDocumentPreviewModel[]
  activeRole: DocRole
  anchor: ClinArcFindingAnchor | null
  diagnostics: readonly ClinArcParseDiagnostic[]
  onSelectRole: (role: DocRole) => void
  /** Session-level actions shown at the end of the document toolbar. */
  actions?: React.ReactNode
}): React.JSX.Element {
  const { t } = useTranslation()
  const containerRef = useRef<HTMLDivElement | null>(null)
  const doc = previews.find((p) => p.role === activeRole) ?? previews[0]
  const docDiagnostics = useMemo(
    () => diagnostics.filter((d) => d.documentId === doc?.documentId),
    [diagnostics, doc?.documentId]
  )
  const anchorHere = anchor && doc && anchor.documentRole === doc.role ? anchor : null

  useEffect(() => {
    if (!anchorHere) return
    const frame = requestAnimationFrame(() => {
      const el = containerRef.current?.querySelector<HTMLElement>('[data-anchor-hit="true"]')
      el?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
    })
    return () => cancelAnimationFrame(frame)
  }, [anchorHere, doc?.documentId])

  if (!doc) {
    return <p className="p-6 text-sm text-ink-muted">{t('No document preview is available.')}</p>
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-14 shrink-0 items-center justify-between gap-3 px-5">
        <div role="tablist" aria-label={t('Source documents')} className="flex min-w-0 gap-1">
          {previews.map((p) => (
            <button
              key={p.documentId}
              role="tab"
              type="button"
              aria-selected={p.documentId === doc.documentId}
              title={`${p.fileName}\nSHA-256 ${p.sha256}`}
              onClick={() => onSelectRole(p.role)}
              className={tabClass(p.documentId === doc.documentId)}
            >
              {roleShortLabel(t, p.role)}
              {p.parseStatus !== 'PARSED_CLEAN' ? (
                <>
                  <AlertTriangle className="size-3.5 text-[var(--amber-fg)]" aria-hidden="true" />
                  <span className="sr-only">({parseStatusLabel(t, p.parseStatus)})</span>
                </>
              ) : null}
            </button>
          ))}
        </div>
        <div className="flex min-w-0 items-center gap-3">
          <span
            className="hidden max-w-64 min-w-0 truncate text-xs text-ink-muted xl:inline"
            title={`${doc.filePath}\nSHA-256 ${doc.sha256}`}
          >
            {doc.fileName}
          </span>
          {doc.parseStatus !== 'PARSED_CLEAN' ? (
            <span className="tag tone-amber">{parseStatusLabel(t, doc.parseStatus)}</span>
          ) : null}
          {actions}
        </div>
      </div>

      {docDiagnostics.length > 0 ? (
        <div className="px-5 pb-2">
          <ErrorNotice
            tone="warning"
            title={t('Parts of this document could not be read reliably. Check them by hand.')}
            description={
              <ul className="list-disc space-y-0.5 pl-4 text-xs">
                {docDiagnostics.map((d, i) => (
                  <li key={i}>
                    {t('Page {{page}}', { page: d.startPage })}
                    {d.endPage !== d.startPage ? `–${d.endPage}` : ''}: {d.message}
                  </li>
                ))}
              </ul>
            }
          />
        </div>
      ) : null}

      <div
        ref={containerRef}
        role="tabpanel"
        tabIndex={0}
        aria-label={doc.fileName}
        className="scroll-quiet min-h-0 flex-1 overflow-y-auto px-5 pt-2 pb-10 focus-visible:-outline-offset-2"
      >
        <article className="mx-auto max-w-3xl space-y-1 rounded-xl bg-card py-4 text-[15px] shadow-[0_1px_2px_rgb(23_23_21/0.04),0_4px_16px_rgb(23_23_21/0.04)] dark:shadow-none">
          {doc.sections.length === 0 && doc.tables.length === 0 ? (
            <p className="px-10 py-6 text-sm text-ink-muted">
              {t('No text could be extracted from this document.')}
            </p>
          ) : null}

          {doc.sections.map((sec, sIdx) => (
            <section key={`s-${sIdx}`} className="space-y-2 px-10 py-4">
              <h3 className="flex items-baseline justify-between gap-4">
                <span className="text-sm font-semibold tracking-tight">{sec.heading}</span>
                <span className="shrink-0 font-mono text-[11px] text-ink-muted">
                  {t('p. {{page}}', { page: sec.pageNumber })}
                </span>
              </h3>
              {sec.paragraphs.map((para, pIdx) => {
                const hit =
                  anchorHere !== null &&
                  !anchorHere.cellRef &&
                  anchorHere.pageNumber === sec.pageNumber &&
                  paragraphContainsQuote(para, anchorHere.verbatimQuote)
                return (
                  <p
                    key={`p-${pIdx}`}
                    data-anchor-hit={hit ? 'true' : undefined}
                    className={cn(
                      '-mx-3 rounded-md border border-transparent px-3 py-1 leading-7',
                      hit && 'tone-verify text-foreground shadow-[inset_3px_0_0_var(--amber)]'
                    )}
                  >
                    {para}
                  </p>
                )
              })}
            </section>
          ))}

          {doc.tables.map((tbl) => (
            <section key={tbl.tableId} className="space-y-3 px-10 py-4">
              <h3 className="flex items-baseline justify-between gap-4">
                <span className="text-sm font-semibold tracking-tight">{tbl.tableId}</span>
                <span className="shrink-0 font-mono text-[11px] text-ink-muted">
                  {t('p. {{page}}', { page: tbl.pageNumber })}
                </span>
              </h3>
              <div className="scroll-quiet overflow-x-auto">
                <table className="w-full border-collapse text-left text-[13px]">
                  <thead>
                    <tr className="bg-paper-subtle">
                      {tbl.headers.map((h, hIdx) => (
                        <th
                          key={hIdx}
                          scope="col"
                          className="px-3 py-2 text-xs font-medium text-ink-muted"
                        >
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="[&>tr:nth-child(even)]:bg-paper-subtle/50">
                    {tbl.rows.map((row) => (
                      <tr key={row.rowIndex}>
                        {row.cells.map((cell) => {
                          const hit =
                            anchorHere?.tableId === tbl.tableId &&
                            anchorHere.cellRef === cell.cellRef
                          return (
                            <td
                              key={cell.colIndex}
                              data-anchor-hit={hit ? 'true' : undefined}
                              className={cn(
                                'px-3 py-2',
                                !cell.text && 'text-ink-faint',
                                hit &&
                                  'tone-verify font-semibold text-foreground shadow-[inset_0_0_0_2px_var(--amber)]'
                              )}
                              title={cell.cellRef}
                            >
                              {cell.text || '—'}
                            </td>
                          )
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {tbl.footnotes.length > 0 ? (
                <div className="space-y-0.5 text-xs leading-relaxed text-ink-muted">
                  {tbl.footnotes.map((fn, fIdx) => (
                    <p key={fIdx}>{fn}</p>
                  ))}
                </div>
              ) : null}
            </section>
          ))}
        </article>
      </div>
    </div>
  )
}
