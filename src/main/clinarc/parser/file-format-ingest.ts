import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import type { ClinicalDocumentRole, DocumentFactIrBundle } from '../../../shared/clinarc/fact-ir.ts'
import type { ClinArcDocumentPreviewModel } from '../../../shared/clinarc/ipc-contract.ts'
import {
  parseClinicalDocumentToFactIr,
  type RawSectionInput,
  type RawTablePageSlice
} from './document-parser.ts'
import { readZipArchiveEntries, unescapeXml } from './ooxml-zip.ts'
import {
  parsePdfBufferWithLayout,
  type OcrPageText,
  type OfflineOcrPageProvider
} from './pdf-flate-layout-parser.ts'

// Real multi-format clinical file adapter (.docx, .xlsx, .csv/.tsv, .md/.txt, .pdf)
// Produces both structured Fact IR (with PDF [xMin,yMin,xMax,yMax] bboxes & cross-page tables)
// and read-only Document Preview Models with exact R{r}C{c} coordinates.

function extractWordParagraphText(pXml: string): string {
  // Strip deleted Track Changes (<w:del>) so superseded protocol text never pollutes active checks
  const withoutDeletions = pXml.replace(/<w:del\b[\s\S]*?<\/w:del>/g, '')
  const parts: string[] = []
  const tokenRe =
    /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:footnoteReference[^>]*w:id="([^"]+)"[^>]*\/>/g
  let m: RegExpExecArray | null
  while ((m = tokenRe.exec(withoutDeletions)) !== null) {
    if (m[1] !== undefined) parts.push(unescapeXml(m[1]))
    else if (m[2] !== undefined) parts.push(`[${m[2]}]`)
  }
  return parts.join('').trim()
}

function parseDocxBuffer(buf: Buffer): {
  sections: RawSectionInput[]
  tables: RawTablePageSlice[]
} {
  const entries = readZipArchiveEntries(buf)
  const docXml = entries.get('word/document.xml')?.toString('utf8') ?? ''
  const fnXml = entries.get('word/footnotes.xml')?.toString('utf8') ?? ''

  const footnoteLines: string[] = []
  const fnRe = /<w:footnote\b[^>]*w:id="([^"]+)"[^>]*>([\s\S]*?)<\/w:footnote>/g
  let fm: RegExpExecArray | null
  while ((fm = fnRe.exec(fnXml)) !== null) {
    const id = fm[1]
    if (id === '-1' || id === '0') continue
    const body = Array.from(fm[2].matchAll(/<w:p\b[\s\S]*?<\/w:p>/g))
      .map((pm) => extractWordParagraphText(pm[0]))
      .filter(Boolean)
      .join(' ')
    if (body) footnoteLines.push(`[${id}] ${body}`)
  }

  const tables: RawTablePageSlice[] = []
  let tblIndex = 0
  const tblRe = /<w:tbl\b[\s\S]*?<\/w:tbl>/g
  let tm: RegExpExecArray | null
  while ((tm = tblRe.exec(docXml)) !== null) {
    tblIndex += 1
    const rowsRaw: string[][] = []
    const prevRowCarry: string[] = []
    const trRe = /<w:tr\b[\s\S]*?<\/w:tr>/g
    let trm: RegExpExecArray | null
    while ((trm = trRe.exec(tm[0])) !== null) {
      const cells: string[] = []
      const tcRe = /<w:tc\b[\s\S]*?<\/w:tc>/g
      let tcm: RegExpExecArray | null
      let colCursor = 0
      while ((tcm = tcRe.exec(trm[0])) !== null) {
        const tcXml = tcm[0]
        const spanMatch = tcXml.match(/<w:gridSpan[^>]*w:val="(\d+)"/)
        const span = spanMatch ? Math.max(1, Number.parseInt(spanMatch[1], 10)) : 1
        const isVMergeContinue = /<w:vMerge\b(?![^>]*w:val="restart")[^>]*\/?>/.test(tcXml)
        let cellText = Array.from(tcXml.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g))
          .map((pm) => extractWordParagraphText(pm[0]))
          .filter(Boolean)
          .join(' ')
        if (isVMergeContinue && !cellText && prevRowCarry[colCursor]) {
          cellText = prevRowCarry[colCursor]
        }
        for (let s = 0; s < span; s += 1) {
          cells.push(cellText)
          prevRowCarry[colCursor + s] = cellText
        }
        colCursor += span
      }
      if (cells.length > 0) rowsRaw.push(cells)
    }
    if (rowsRaw.length >= 2) {
      tables.push({
        tableId: `DOCX-TBL-${tblIndex}`,
        pageNumber: 1,
        headers: rowsRaw[0],
        rows: rowsRaw.slice(1),
        footnoteLines
      })
    }
  }

  const withoutTables = docXml.replace(/<w:tbl\b[\s\S]*?<\/w:tbl>/g, '')
  const sections: RawSectionInput[] = []
  let currentHeading = 'Document Overview'
  let currentParas: string[] = []
  let currentPage = 1
  for (const pm of withoutTables.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)) {
    const pXml = pm[0]
    if (/<w:lastRenderedPageBreak\s*\/>|<w:br[^>]*w:type="page"/.test(pXml)) {
      if (currentParas.length > 0) {
        sections.push({
          pageNumber: currentPage,
          heading: currentHeading,
          paragraphs: currentParas
        })
        currentParas = []
      }
      currentPage += 1
    }
    const text = extractWordParagraphText(pXml)
    if (!text) continue
    const isHeading = /<w:pStyle[^>]*w:val="Heading\d+"/i.test(pXml)
    if (isHeading) {
      if (currentParas.length > 0) {
        sections.push({
          pageNumber: currentPage,
          heading: currentHeading,
          paragraphs: currentParas
        })
        currentParas = []
      }
      currentHeading = text
    } else {
      currentParas.push(text)
    }
  }
  if (currentParas.length > 0) {
    sections.push({ pageNumber: currentPage, heading: currentHeading, paragraphs: currentParas })
  }

  return { sections, tables }
}

function parseXlsxBuffer(buf: Buffer): { tables: RawTablePageSlice[] } {
  const entries = readZipArchiveEntries(buf)
  const sharedXml = entries.get('xl/sharedStrings.xml')?.toString('utf8') ?? ''
  const sharedStrings = Array.from(sharedXml.matchAll(/<si\b[\s\S]*?<\/si>/g)).map((sim) =>
    Array.from(sim[0].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g))
      .map((tm) => unescapeXml(tm[1]))
      .join('')
  )

  const sheetEntries = Array.from(entries.entries())
    .filter(([name]) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
    .sort(([a], [b]) => a.localeCompare(b))

  const tables: RawTablePageSlice[] = []
  let sheetIdx = 0
  for (const [, sheetBuf] of sheetEntries) {
    sheetIdx += 1
    const sheetXml = sheetBuf.toString('utf8')
    const allRows: string[][] = []
    const footnotes: string[] = []
    for (const rm of sheetXml.matchAll(/<row\b[\s\S]*?<\/row>/g)) {
      const rowCells: string[] = []
      for (const cm of rm[0].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
        const attrs = cm[1]
        const inner = cm[2]
        const typeMatch = attrs.match(/\bt="([^"]+)"/)
        const cType = typeMatch?.[1] ?? 'n'
        let val = ''
        if (cType === 's') {
          const idx = Number.parseInt(inner.match(/<v>(\d+)<\/v>/)?.[1] ?? '-1', 10)
          val = idx >= 0 ? (sharedStrings[idx] ?? '') : ''
        } else if (cType === 'inlineStr') {
          val = unescapeXml(inner.match(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/)?.[1] ?? '')
        } else {
          val = unescapeXml(inner.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? '')
        }
        rowCells.push(val.trim())
      }
      if (rowCells.every((c) => !c)) continue
      if (
        rowCells.filter(Boolean).length === 1 &&
        /^([*†‡]|\[\w+\]|[a-z0-9][.)])\s+/i.test(rowCells[0])
      ) {
        footnotes.push(rowCells[0])
      } else {
        allRows.push(rowCells)
      }
    }

    if (allRows.length < 2) continue
    const width = allRows[0].length
    const normalizedRows = allRows.slice(1).map((r) => {
      const padded = [...r]
      while (padded.length < width) padded.push('')
      return padded.slice(0, width)
    })

    tables.push({
      tableId: `XLSX-SOA-${sheetIdx}`,
      pageNumber: sheetIdx,
      headers: allRows[0],
      rows: normalizedRows,
      footnoteLines: footnotes
    })
  }

  return { tables }
}

function buildPreviewModel(options: {
  ir: DocumentFactIrBundle
  filePath: string
  role: 'PROTOCOL' | 'SOA' | 'ICF'
  sections: readonly RawSectionInput[]
  tables: readonly RawTablePageSlice[]
}): ClinArcDocumentPreviewModel {
  let inheritedHeaders: readonly string[] = []
  return {
    documentId: options.ir.documentId,
    role: options.role,
    fileName: basename(options.filePath),
    filePath: options.filePath,
    sha256: options.ir.sha256,
    parseStatus: options.ir.parseStatus,
    sections: options.sections.map((s) => ({
      pageNumber: s.pageNumber,
      heading: s.heading,
      paragraphs: s.paragraphs
    })),
    tables: options.tables.map((t) => {
      if (t.headers && t.headers.length > 0) {
        inheritedHeaders = t.headers
      }
      return {
        tableId: t.tableId,
        pageNumber: t.pageNumber,
        headers: t.headers ?? inheritedHeaders,
        rows: t.rows.map((row, rIdx) => ({
          rowIndex: rIdx,
          cells: row.map((cellText, cIdx) => ({
            colIndex: cIdx,
            cellRef: `R${rIdx + 1}C${cIdx + 1}`,
            text: cellText,
            ...(t.cellBboxes?.[rIdx]?.[cIdx] ? { bbox: t.cellBboxes[rIdx][cIdx] } : {})
          }))
        })),
        footnotes: [...(t.footnoteLines ?? [])]
      }
    })
  }
}

export function ingestClinicalFileWithPreview(options: {
  documentId: string
  documentRole: 'PROTOCOL' | 'SOA' | 'ICF'
  versionId: string
  filePath: string
  ocrProvider?: OfflineOcrPageProvider
  /** Text recognised on the PDF's scanned pages by offline OCR, by page number. */
  ocrPages?: ReadonlyMap<number, OcrPageText>
  extraSynonyms?: Readonly<Record<string, readonly string[]>>
}): {
  readonly ir: DocumentFactIrBundle
  readonly preview: ClinArcDocumentPreviewModel
} {
  const ext = extname(options.filePath).toLowerCase()
  const rawBuf = readFileSync(options.filePath)
  const rawHashSeed = rawBuf.toString('base64')

  let sections: RawSectionInput[] = []
  let tables: RawTablePageSlice[] = []
  let hashInput = rawHashSeed

  if (ext === '.docx') {
    const parsed = parseDocxBuffer(rawBuf)
    sections = parsed.sections
    tables = parsed.tables
  } else if (ext === '.xlsx') {
    const parsed = parseXlsxBuffer(rawBuf)
    tables = parsed.tables
  } else if (ext === '.pdf') {
    const parsed = parsePdfBufferWithLayout(rawBuf, {
      ocrProvider: options.ocrProvider,
      ocrPages: options.ocrPages
    })
    sections = parsed.sections
    tables = parsed.tables
  } else {
    const text = rawBuf.toString('utf8').replace(/^\uFEFF/, '')
    hashInput = text
    if (ext === '.csv' || ext === '.tsv') {
      const delim = ext === '.tsv' ? '\t' : ','
      const lines = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#'))
      const grid = lines.map((l) => l.split(delim).map((c) => c.replace(/^"|"$/g, '').trim()))
      if (grid.length >= 2) {
        tables = [{ tableId: 'CSV-SOA-1', pageNumber: 1, headers: grid[0], rows: grid.slice(1) }]
      }
    } else {
      const paras = text
        .split(/\r?\n\r?\n+/)
        .map((p) => p.trim())
        .filter(Boolean)
      if (paras.length > 0) {
        sections = [{ pageNumber: 1, heading: 'Document Body', paragraphs: paras }]
      }
    }
  }

  const parsedIr = parseClinicalDocumentToFactIr({
    documentId: options.documentId,
    documentRole: options.documentRole,
    versionId: options.versionId,
    rawContentForHash: hashInput,
    sections,
    tables,
    extraSynonyms: options.extraSynonyms
  })

  // File provenance is the digest of the original bytes, never the decoded/base64
  // parser input. This must match the read-only source lease and exported manifest.
  const sourceSha256 = createHash('sha256').update(rawBuf).digest('hex')
  const ir: DocumentFactIrBundle = {
    ...parsedIr,
    sha256: sourceSha256,
    facts: parsedIr.facts.map((fact) => ({
      ...fact,
      evidence: { ...fact.evidence, sha256: sourceSha256 }
    }))
  }

  return {
    ir,
    preview: buildPreviewModel({
      ir,
      filePath: options.filePath,
      role: options.documentRole,
      sections,
      tables
    })
  }
}

export const SUPPORTED_CLINICAL_EXTENSIONS = [
  '.pdf',
  '.docx',
  '.xlsx',
  '.csv',
  '.tsv',
  '.md',
  '.txt'
] as const

export function isSupportedClinicalFile(filePath: string): boolean {
  return (SUPPORTED_CLINICAL_EXTENSIONS as readonly string[]).includes(
    extname(filePath).toLowerCase()
  )
}

/**
 * Like ingestClinicalFileWithPreview, but a document that cannot be parsed (corrupt archive,
 * malformed PDF stream) becomes a PARSE_FAILED bundle with a diagnostic instead of aborting the
 * whole pre-check. Downstream rules then report INSUFFICIENT_EVIDENCE for it.
 */
export function ingestClinicalFileSafely(
  options: Parameters<typeof ingestClinicalFileWithPreview>[0]
): ReturnType<typeof ingestClinicalFileWithPreview> {
  try {
    return ingestClinicalFileWithPreview(options)
  } catch (error) {
    let sha256 = '0'.repeat(64)
    try {
      sha256 = createHash('sha256').update(readFileSync(options.filePath)).digest('hex')
    } catch {
      // The read-only lease already hashed the file; an unreadable file keeps the placeholder.
    }
    const reason = error instanceof Error ? error.message : String(error)
    const ir: DocumentFactIrBundle = {
      documentId: options.documentId,
      documentRole: options.documentRole,
      versionId: options.versionId,
      sha256,
      parseStatus: 'PARSE_FAILED',
      canEvaluateAsComplete: false,
      facts: [],
      diagnostics: [
        {
          status: 'PARSE_FAILED',
          reasonCode: 'EMPTY_OR_UNREADABLE_DOCUMENT',
          pageRange: { startPage: 1, endPage: 1 },
          message: `${basename(options.filePath)} could not be parsed: ${reason}`
        }
      ]
    }
    return {
      ir,
      preview: {
        documentId: options.documentId,
        role: options.documentRole,
        fileName: basename(options.filePath),
        filePath: options.filePath,
        sha256,
        parseStatus: 'PARSE_FAILED',
        sections: [],
        tables: []
      }
    }
  }
}

export function ingestClinicalFileToFactIr(options: {
  documentId: string
  documentRole: ClinicalDocumentRole
  versionId: string
  filePath: string
  ocrProvider?: OfflineOcrPageProvider
  extraSynonyms?: Readonly<Record<string, readonly string[]>>
}): DocumentFactIrBundle {
  const role: 'PROTOCOL' | 'SOA' | 'ICF' =
    options.documentRole === 'SOA' || options.documentRole === 'ICF'
      ? options.documentRole
      : 'PROTOCOL'
  const { ir } = ingestClinicalFileWithPreview({
    documentId: options.documentId,
    documentRole: role,
    versionId: options.versionId,
    filePath: options.filePath,
    ocrProvider: options.ocrProvider,
    extraSynonyms: options.extraSynonyms
  })
  if (options.documentRole === 'OTHER') {
    return { ...ir, documentRole: 'OTHER' }
  }
  return ir
}
