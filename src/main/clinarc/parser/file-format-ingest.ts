import { readFileSync } from 'node:fs'
import { extname } from 'node:path'
import type { ClinicalDocumentRole, DocumentFactIrBundle } from '../../../shared/clinarc/fact-ir.ts'
import {
  parseClinicalDocumentToFactIr,
  type RawSectionInput,
  type RawTablePageSlice
} from './document-parser.ts'
import { readZipArchiveEntries, unescapeXml } from './ooxml-zip.ts'

// Real multi-format clinical file adapter (.docx, .xlsx, .csv/.tsv, .md/.txt, .pdf)

function extractWordParagraphText(pXml: string): string {
  const parts: string[] = []
  const tokenRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:footnoteReference[^>]*w:id="([^"]+)"[^>]*\/>/g
  let m: RegExpExecArray | null
  while ((m = tokenRe.exec(pXml)) !== null) {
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

  // Extract tables first, then strip tables from docXml for section paragraphs
  const tables: RawTablePageSlice[] = []
  let tblIndex = 0
  const tblRe = /<w:tbl\b[\s\S]*?<\/w:tbl>/g
  let tm: RegExpExecArray | null
  while ((tm = tblRe.exec(docXml)) !== null) {
    tblIndex += 1
    const rowsRaw: string[][] = []
    const trRe = /<w:tr\b[\s\S]*?<\/w:tr>/g
    let trm: RegExpExecArray | null
    while ((trm = trRe.exec(tm[0])) !== null) {
      const cells: string[] = []
      const tcRe = /<w:tc\b[\s\S]*?<\/w:tc>/g
      let tcm: RegExpExecArray | null
      while ((tcm = tcRe.exec(trm[0])) !== null) {
        const spanMatch = tcm[0].match(/<w:gridSpan[^>]*w:val="(\d+)"/)
        const span = spanMatch ? Math.max(1, Number.parseInt(spanMatch[1], 10)) : 1
        const cellText = Array.from(tcm[0].matchAll(/<w:p\b[\s\S]*?<\/w:p>/g))
          .map((pm) => extractWordParagraphText(pm[0]))
          .filter(Boolean)
          .join(' ')
        for (let s = 0; s < span; s += 1) cells.push(cellText)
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
  for (const pm of withoutTables.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)) {
    const pXml = pm[0]
    const text = extractWordParagraphText(pXml)
    if (!text) continue
    const isHeading = /<w:pStyle[^>]*w:val="Heading\d+"/i.test(pXml)
    if (isHeading) {
      if (currentParas.length > 0) {
        sections.push({ pageNumber: 1, heading: currentHeading, paragraphs: currentParas })
        currentParas = []
      }
      currentHeading = text
    } else {
      currentParas.push(text)
    }
  }
  if (currentParas.length > 0) {
    sections.push({ pageNumber: 1, heading: currentHeading, paragraphs: currentParas })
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

  const sheetXml = entries.get('xl/worksheets/sheet1.xml')?.toString('utf8') ?? ''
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
    if (rowCells.filter(Boolean).length === 1 && /^([*†‡]|\[\w+\]|[a-z0-9][.)])\s+/i.test(rowCells[0])) {
      footnotes.push(rowCells[0])
    } else {
      allRows.push(rowCells)
    }
  }

  if (allRows.length < 2) return { tables: [] }
  const width = allRows[0].length
  const normalizedRows = allRows.slice(1).map((r) => {
    const padded = [...r]
    while (padded.length < width) padded.push('')
    return padded.slice(0, width)
  })

  return {
    tables: [
      {
        tableId: 'XLSX-SOA-1',
        pageNumber: 1,
        headers: allRows[0],
        rows: normalizedRows,
        footnoteLines: footnotes
      }
    ]
  }
}

function parsePdfBuffer(buf: Buffer): { sections: RawSectionInput[] } {
  const latin = buf.toString('latin1')
  const textMatches = Array.from(latin.matchAll(/\(([^()\\]{2,200})\)\s*Tj/g)).map((m) =>
    m[1].trim()
  )
  const hasImageXObject = /\/Subtype\s*\/Image\b/.test(latin)
  if (textMatches.length === 0 && hasImageXObject) {
    return {
      sections: [
        {
          pageNumber: 1,
          heading: 'Scanned PDF Page 1',
          paragraphs: [],
          isScannedWithoutText: true
        }
      ]
    }
  }
  return {
    sections:
      textMatches.length > 0
        ? [{ pageNumber: 1, heading: 'PDF Extracted Content', paragraphs: textMatches }]
        : []
  }
}

export function ingestClinicalFileToFactIr(options: {
  documentId: string
  documentRole: ClinicalDocumentRole
  versionId: string
  filePath: string
}): DocumentFactIrBundle {
  const ext = extname(options.filePath).toLowerCase()
  const rawBuf = readFileSync(options.filePath)
  const rawHashSeed = rawBuf.toString('base64')

  if (ext === '.docx') {
    const { sections, tables } = parseDocxBuffer(rawBuf)
    return parseClinicalDocumentToFactIr({
      documentId: options.documentId,
      documentRole: options.documentRole,
      versionId: options.versionId,
      rawContentForHash: rawHashSeed,
      sections,
      tables
    })
  }

  if (ext === '.xlsx') {
    const { tables } = parseXlsxBuffer(rawBuf)
    return parseClinicalDocumentToFactIr({
      documentId: options.documentId,
      documentRole: options.documentRole,
      versionId: options.versionId,
      rawContentForHash: rawHashSeed,
      sections: [],
      tables
    })
  }

  if (ext === '.pdf') {
    const { sections } = parsePdfBuffer(rawBuf)
    return parseClinicalDocumentToFactIr({
      documentId: options.documentId,
      documentRole: options.documentRole,
      versionId: options.versionId,
      rawContentForHash: rawHashSeed,
      sections,
      tables: []
    })
  }

  // .csv / .tsv / .md / .txt
  const text = rawBuf.toString('utf8').replace(/^\uFEFF/, '')
  if (ext === '.csv' || ext === '.tsv') {
    const delim = ext === '.tsv' ? '\t' : ','
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
    const grid = lines.map((l) => l.split(delim).map((c) => c.replace(/^"|"$/g, '').trim()))
    return parseClinicalDocumentToFactIr({
      documentId: options.documentId,
      documentRole: options.documentRole,
      versionId: options.versionId,
      rawContentForHash: text,
      sections: [],
      tables:
        grid.length >= 2
          ? [{ tableId: 'CSV-SOA-1', pageNumber: 1, headers: grid[0], rows: grid.slice(1) }]
          : []
    })
  }

  const paras = text
    .split(/\r?\n\r?\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
  return parseClinicalDocumentToFactIr({
    documentId: options.documentId,
    documentRole: options.documentRole,
    versionId: options.versionId,
    rawContentForHash: text,
    sections: paras.length > 0 ? [{ pageNumber: 1, heading: 'Document Body', paragraphs: paras }] : [],
    tables: []
  })
}
