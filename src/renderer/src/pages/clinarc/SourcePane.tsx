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
  onSelectRole
}: {
  previews: readonly ClinArcDocumentPreviewModel[]
  activeRole: DocRole
  anchor: ClinArcFindingAnchor | null
  diagnostics: readonly ClinArcParseDiagnostic[]
  onSelectRole: (role: DocRole) => void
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
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 border-b border-hairline px-5">
        <div role="tablist" aria-label={t('Source documents')} className="flex gap-5">
          {previews.map((p) => (
            <button
              key={p.documentId}
              role="tab"
              type="button"
              aria-selected={p.documentId === doc.documentId}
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
        <div className="flex min-w-0 items-center gap-3 py-2 text-xs text-ink-muted">
          <span className="truncate font-medium text-foreground" title={doc.filePath}>
            {doc.fileName}
          </span>
          <span
            className={cn(
              'tag',
              doc.parseStatus === 'PARSED_CLEAN' ? 'tone-neutral' : 'tone-amber'
            )}
          >
            {parseStatusLabel(t, doc.parseStatus)}
          </span>
          <span className="hidden font-mono xl:inline" title={doc.sha256}>
            SHA-256 {doc.sha256.slice(0, 12)}…
          </span>
        </div>
      </div>

      {docDiagnostics.length > 0 ? (
        <div className="px-5 pt-4">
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
        className="scroll-quiet min-h-0 flex-1 overflow-y-auto px-5 py-6 focus-visible:-outline-offset-2"
      >
        <article className="mx-auto max-w-3xl divide-y divide-hairline overflow-hidden rounded-xl border border-hairline bg-card text-[15px]">
          {doc.sections.length === 0 && doc.tables.length === 0 ? (
            <p className="px-8 py-10 text-sm text-ink-muted">
              {t('No text could be extracted from this document.')}
            </p>
          ) : null}

          {doc.sections.map((sec, sIdx) => (
            <section key={`s-${sIdx}`} className="space-y-2 px-8 py-6">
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
            <section key={tbl.tableId} className="space-y-3 px-8 py-6">
              <h3 className="flex items-baseline justify-between gap-4">
                <span className="text-sm font-semibold tracking-tight">{tbl.tableId}</span>
                <span className="shrink-0 font-mono text-[11px] text-ink-muted">
                  {t('p. {{page}}', { page: tbl.pageNumber })}
                </span>
              </h3>
              <div className="scroll-quiet overflow-x-auto rounded-lg border border-hairline">
                <table className="w-full border-collapse text-left text-[13px]">
                  <thead>
                    <tr className="border-b border-hairline bg-paper-subtle">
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
                  <tbody className="divide-y divide-hairline">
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
