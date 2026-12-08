import { useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { ErrorNotice } from '@/components/error-notice'
import { cn } from '@/lib/utils'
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
    return (
      <p className="p-4 text-sm text-muted-foreground">{t('No document preview is available.')}</p>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div role="tablist" aria-label={t('Source documents')} className="flex flex-wrap gap-1">
        {previews.map((p) => (
          <button
            key={p.documentId}
            role="tab"
            type="button"
            aria-selected={p.documentId === doc.documentId}
            onClick={() => onSelectRole(p.role)}
            className={cn(
              'rounded-md px-2.5 py-1 text-sm focus-visible:keyboard-focus',
              p.documentId === doc.documentId
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
            )}
          >
            {roleShortLabel(t, p.role)}
            {p.parseStatus !== 'PARSED_CLEAN' ? ' ⚠' : ''}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="truncate font-medium text-foreground" title={doc.filePath}>
          {doc.fileName}
        </span>
        <span className="flex items-center gap-2">
          <span>{parseStatusLabel(t, doc.parseStatus)}</span>
          <span className="font-mono" title={doc.sha256}>
            SHA-256 {doc.sha256.slice(0, 12)}…
          </span>
        </span>
      </div>

      {docDiagnostics.length > 0 ? (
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
      ) : null}

      <div
        ref={containerRef}
        role="tabpanel"
        tabIndex={0}
        aria-label={doc.fileName}
        className="min-h-0 flex-1 space-y-3 overflow-y-auto rounded-lg border border-border bg-bg-10 p-3 text-sm"
      >
        {doc.sections.length === 0 && doc.tables.length === 0 ? (
          <p className="text-muted-foreground">
            {t('No text could be extracted from this document.')}
          </p>
        ) : null}

        {doc.sections.map((sec, sIdx) => (
          <section key={`s-${sIdx}`} className="space-y-1.5 rounded-md bg-card p-2.5">
            <h3 className="flex items-center justify-between text-xs font-semibold text-muted-foreground">
              <span>{sec.heading}</span>
              <span className="font-mono">{t('p. {{page}}', { page: sec.pageNumber })}</span>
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
                    'rounded px-2 py-1 leading-6',
                    hit &&
                      'bg-status-warning-surface ring-2 ring-ring dark:bg-status-warning-dark-surface'
                  )}
                >
                  {para}
                </p>
              )
            })}
          </section>
        ))}

        {doc.tables.map((tbl) => (
          <section key={tbl.tableId} className="space-y-2 rounded-md bg-card p-2.5">
            <h3 className="flex items-center justify-between text-xs font-semibold text-muted-foreground">
              <span>{tbl.tableId}</span>
              <span className="font-mono">{t('p. {{page}}', { page: tbl.pageNumber })}</span>
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border bg-muted">
                    {tbl.headers.map((h, hIdx) => (
                      <th key={hIdx} scope="col" className="px-2 py-1.5 font-semibold">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {tbl.rows.map((row) => (
                    <tr key={row.rowIndex} className="border-b border-border/60">
                      {row.cells.map((cell) => {
                        const hit =
                          anchorHere?.tableId === tbl.tableId && anchorHere.cellRef === cell.cellRef
                        return (
                          <td
                            key={cell.colIndex}
                            data-anchor-hit={hit ? 'true' : undefined}
                            className={cn(
                              'px-2 py-1.5',
                              hit &&
                                'bg-status-warning-surface font-semibold ring-2 ring-ring dark:bg-status-warning-dark-surface'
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
              <div className="space-y-0.5 border-t border-border pt-1.5 text-xs text-muted-foreground">
                {tbl.footnotes.map((fn, fIdx) => (
                  <p key={fIdx}>{fn}</p>
                ))}
              </div>
            ) : null}
          </section>
        ))}
      </div>
    </div>
  )
}
