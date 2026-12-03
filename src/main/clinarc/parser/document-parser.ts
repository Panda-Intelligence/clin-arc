import { createHash } from 'node:crypto'
import type {
  AnchoredClinicalFact,
  ClinicalDocumentRole,
  DocumentFactIrBundle,
  ParseDiagnosticRecord,
  ParseStatus
} from '../../../shared/clinarc/fact-ir.ts'
import { mergeParseStatuses } from '../../../shared/clinarc/fact-ir.ts'
import {
  extractCellAndFootnotes,
  parseFootnoteBlock,
  parseTimepointExpression
} from './timepoint-and-footnotes.ts'

export interface RawTablePageSlice {
  readonly tableId: string
  readonly pageNumber: number
  readonly headers?: readonly string[]
  readonly rows: readonly (readonly string[])[]
  readonly footnoteLines?: readonly string[]
  readonly ocrConfidence?: number
}

export interface RawSectionInput {
  readonly pageNumber: number
  readonly heading: string
  readonly paragraphs: readonly string[]
  readonly ocrConfidence?: number
  readonly isScannedWithoutText?: boolean
}

export interface StructuredDocumentParseInput {
  readonly documentId: string
  readonly documentRole: ClinicalDocumentRole
  readonly versionId: string
  readonly rawContentForHash: string
  readonly sections: readonly RawSectionInput[]
  readonly tables: readonly RawTablePageSlice[]
}

function normalizeProcedureKey(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

export function parseClinicalDocumentToFactIr(
  input: StructuredDocumentParseInput
): DocumentFactIrBundle {
  const sha256 = createHash('sha256').update(input.rawContentForHash, 'utf8').digest('hex')
  const diagnostics: ParseDiagnosticRecord[] = []
  const facts: AnchoredClinicalFact[] = []

  if (!input.rawContentForHash.trim() || (input.sections.length === 0 && input.tables.length === 0)) {
    diagnostics.push({
      status: 'PARSE_FAILED',
      reasonCode: 'EMPTY_OR_UNREADABLE_DOCUMENT',
      pageRange: { startPage: 1, endPage: 1 },
      message: 'Document has zero readable sections or tables.'
    })
    return {
      documentId: input.documentId,
      documentRole: input.documentRole,
      versionId: input.versionId,
      sha256,
      parseStatus: 'PARSE_FAILED',
      canEvaluateAsComplete: false,
      facts: [],
      diagnostics
    }
  }

  let factCounter = 0

  // 1. Parse sections & threshold/ICF statements
  for (const sec of input.sections) {
    let secStatus: ParseStatus = 'PARSED_CLEAN'
    if (sec.isScannedWithoutText) {
      secStatus = 'PARSE_FAILED'
      diagnostics.push({
        status: 'PARSE_FAILED',
        reasonCode: 'SCANNED_PDF_LOW_TEXT_DENSITY',
        pageRange: { startPage: sec.pageNumber, endPage: sec.pageNumber },
        sectionHeading: sec.heading,
        message: `Page ${sec.pageNumber} ("${sec.heading}") is a scanned image without reliable OCR text.`
      })
      continue
    }
    if (sec.ocrConfidence !== undefined && sec.ocrConfidence < 0.85) {
      secStatus = 'PARSE_DEGRADED'
      diagnostics.push({
        status: 'PARSE_DEGRADED',
        reasonCode: 'LOW_OCR_CONFIDENCE',
        pageRange: { startPage: sec.pageNumber, endPage: sec.pageNumber },
        sectionHeading: sec.heading,
        message: `Low OCR confidence (${sec.ocrConfidence}) on page ${sec.pageNumber}.`
      })
    }

    for (const para of sec.paragraphs) {
      if (para.includes('\uFFFD')) {
        diagnostics.push({
          status: 'PARSE_FAILED',
          reasonCode: 'CORRUPTED_PARAGRAPH_STREAM',
          pageRange: { startPage: sec.pageNumber, endPage: sec.pageNumber },
          sectionHeading: sec.heading,
          message: `Corrupted glyph stream detected in section "${sec.heading}".`
        })
        continue
      }

      // Extract inequality eligibility thresholds (e.g., "Age >= 18 years", "ANC >= 1.5 x10^9/L")
      const threshMatch = para.match(
        /\b(Age|ANC|Platelets|Hemoglobin|eGFR)\s*(>=|<=|>|<|≥|≤)\s*(\d+(?:\.\d+)?)\s*([A-Za-z0-9/^%]+)?/i
      )
      const opMap: Record<string, '>=' | '<=' | '>' | '<'> = {
        '>=': '>=',
        '≥': '>=',
        '<=': '<=',
        '≤': '<=',
        '>': '>',
        '<': '<'
      }
      factCounter += 1
      facts.push({
        factId: `${input.documentId}-F-${factCounter}`,
        category:
          input.documentRole === 'ICF'
            ? 'ICF_PROCEDURE_DISCLOSURE'
            : threshMatch
              ? 'ELIGIBILITY_CRITERION'
              : 'PROTOCOL_STATEMENT',
        procedureKey: threshMatch
          ? normalizeProcedureKey(threshMatch[1])
          : normalizeProcedureKey(sec.heading),
        procedureLabel: threshMatch ? threshMatch[1] : sec.heading,
        operator: threshMatch ? opMap[threshMatch[2]] : undefined,
        numericThreshold: threshMatch ? Number.parseFloat(threshMatch[3]) : undefined,
        thresholdUnit: threshMatch?.[4],
        requirementLevel: /\boptional\b/i.test(para) ? 'OPTIONAL' : 'REQUIRED',
        boundFootnotes: [],
        unresolvedFootnoteMarkers: [],
        parseStatus: secStatus,
        evidence: {
          documentId: input.documentId,
          documentRole: input.documentRole,
          versionId: input.versionId,
          sha256,
          pageNumber: sec.pageNumber,
          sectionHeading: sec.heading,
          verbatimQuote: para,
          footnoteMarkers: []
        }
      })
    }
  }

  // 2. Group cross-page SoA table slices by tableId, stitch headers & footnotes
  const byTable = new Map<string, RawTablePageSlice[]>()
  for (const slice of input.tables) {
    const arr = byTable.get(slice.tableId) ?? []
    arr.push(slice)
    byTable.set(slice.tableId, arr)
  }

  for (const [tableId, slices] of byTable.entries()) {
    const footnotes = new Map<string, { marker: string; text: string; isConditional: boolean }>()
    for (const s of slices) {
      for (const [k, v] of parseFootnoteBlock(s.footnoteLines ?? [])) {
        footnotes.set(k, v)
      }
    }

    let activeHeaders: readonly string[] | undefined = slices[0]?.headers
    for (const slice of slices) {
      let sliceStatus: ParseStatus = 'PARSED_CLEAN'
      if (slice.headers && slice.headers.length > 0) {
        if (activeHeaders && slice.headers.length !== activeHeaders.length) {
          diagnostics.push({
            status: 'PARSE_FAILED',
            reasonCode: 'CROSS_PAGE_COLUMN_COUNT_MISMATCH',
            pageRange: { startPage: slice.pageNumber, endPage: slice.pageNumber },
            tableId,
            message: `Cross-page table "${tableId}" changed column count (${activeHeaders.length} -> ${slice.headers.length}).`
          })
          continue
        }
        activeHeaders = slice.headers
      } else if (activeHeaders) {
        sliceStatus = 'PARSE_DEGRADED'
        diagnostics.push({
          status: 'PARSE_DEGRADED',
          reasonCode: 'CROSS_PAGE_HEADER_MISMATCH',
          pageRange: { startPage: slice.pageNumber, endPage: slice.pageNumber },
          tableId,
          message: `Continuation slice of "${tableId}" on page ${slice.pageNumber} omitted repeat headers; inherited prior header row.`
        })
      }

      if (!activeHeaders || activeHeaders.length < 2) {
        diagnostics.push({
          status: 'PARSE_FAILED',
          reasonCode: 'CORRUPTED_TABLE_GRID',
          pageRange: { startPage: slice.pageNumber, endPage: slice.pageNumber },
          tableId,
          message: `Table "${tableId}" on page ${slice.pageNumber} lacks column headers.`
        })
        continue
      }

      for (let r = 0; r < slice.rows.length; r += 1) {
        const row = slice.rows[r]
        if (row.length !== activeHeaders.length) {
          diagnostics.push({
            status: 'PARSE_FAILED',
            reasonCode: 'CORRUPTED_TABLE_GRID',
            pageRange: { startPage: slice.pageNumber, endPage: slice.pageNumber },
            tableId,
            message: `Row ${r + 1} in "${tableId}" has ${row.length} cells vs ${activeHeaders.length} headers.`
          })
          continue
        }

        const procParsed = extractCellAndFootnotes(row[0])
        for (let c = 1; c < row.length; c += 1) {
          const rawCell = row[c].trim()
          if (!rawCell || rawCell === '-' || rawCell === '—') continue

          const headerParsed = extractCellAndFootnotes(activeHeaders[c])
          const cellParsed = extractCellAndFootnotes(rawCell)
          const allMarkers = Array.from(
            new Set([...procParsed.markers, ...headerParsed.markers, ...cellParsed.markers])
          )

          const bound = allMarkers
            .map((m) => footnotes.get(m))
            .filter((x): x is NonNullable<typeof x> => Boolean(x))
          const unresolved = allMarkers.filter((m) => !footnotes.has(m))

          let cellStatus = sliceStatus
          if (unresolved.length > 0) {
            cellStatus = mergeParseStatuses([cellStatus, 'PARSE_DEGRADED'])
            diagnostics.push({
              status: 'PARSE_DEGRADED',
              reasonCode: 'DANGLING_FOOTNOTE_MARKER',
              pageRange: { startPage: slice.pageNumber, endPage: slice.pageNumber },
              tableId,
              message: `Dangling footnote marker(s) [${unresolved.join(', ')}] at ${tableId} R${r + 1}C${c + 1}.`
            })
          }

          const tp = parseTimepointExpression(headerParsed.cleanValue, headerParsed.cleanValue, bound)
          factCounter += 1
          facts.push({
            factId: `${input.documentId}-F-${factCounter}`,
            category: 'SOA_CELL_REQUIREMENT',
            procedureKey: normalizeProcedureKey(procParsed.cleanValue),
            procedureLabel: procParsed.cleanValue,
            visitLabel: headerParsed.cleanValue,
            requirementLevel: tp.isConditional ? 'CONDITIONAL' : 'REQUIRED',
            timepoint: tp,
            boundFootnotes: bound,
            unresolvedFootnoteMarkers: unresolved,
            parseStatus: cellStatus,
            evidence: {
              documentId: input.documentId,
              documentRole: input.documentRole,
              versionId: input.versionId,
              sha256,
              pageNumber: slice.pageNumber,
              tableId,
              cellRef: `R${r + 1}C${c + 1}`,
              verbatimQuote: `${procParsed.cleanValue} @ ${activeHeaders[c]}: ${rawCell}`,
              footnoteMarkers: allMarkers
            }
          })
        }
      }
    }
  }

  const overallStatus = mergeParseStatuses([
    ...facts.map((f) => f.parseStatus),
    ...diagnostics.map((d) => d.status)
  ])

  return {
    documentId: input.documentId,
    documentRole: input.documentRole,
    versionId: input.versionId,
    sha256,
    parseStatus: overallStatus,
    canEvaluateAsComplete: overallStatus === 'PARSED_CLEAN',
    facts,
    diagnostics
  }
}
