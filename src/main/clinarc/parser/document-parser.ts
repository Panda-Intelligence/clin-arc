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
  canonicalizeClinicalKey,
  detectMentionedProceduresInProse,
  extractParticipantBurdenFromProse,
  extractSampleSizeAndArmsFromProse,
  isInvasiveClinicalProcedure
} from './clinical-synonyms.ts'
import {
  extractCellAndFootnotes,
  parseFootnoteBlock,
  parseTimepointExpression
} from './timepoint-and-footnotes.ts'

export type BoundingBoxTuple = readonly [number, number, number, number]

export interface RawTablePageSlice {
  readonly tableId: string
  readonly pageNumber: number
  readonly headers?: readonly string[]
  readonly rows: readonly (readonly string[])[]
  readonly cellBboxes?: readonly (readonly (BoundingBoxTuple | undefined)[])[]
  readonly footnoteLines?: readonly string[]
  readonly ocrConfidence?: number
}

export interface RawSectionInput {
  readonly pageNumber: number
  readonly heading: string
  readonly paragraphs: readonly string[]
  readonly paragraphBboxes?: readonly (BoundingBoxTuple | undefined)[]
  readonly ocrConfidence?: number
  readonly isScannedWithoutText?: boolean
  /** Text is drawn with a font that has no character mapping (e.g. Type3 glyph procedures). */
  readonly hasUnreadableTextEncoding?: boolean
}

export interface StructuredDocumentParseInput {
  readonly documentId: string
  readonly documentRole: ClinicalDocumentRole
  readonly versionId: string
  readonly rawContentForHash: string
  readonly sections: readonly RawSectionInput[]
  readonly tables: readonly RawTablePageSlice[]
  readonly extraSynonyms?: Readonly<Record<string, readonly string[]>>
}

function inferProseRequirementLevel(para: string): 'REQUIRED' | 'CONDITIONAL' | 'OPTIONAL' {
  if (/\boptional\b/i.test(para)) return 'OPTIONAL'
  if (
    /\b(?:if\s+clinically\s+indicated|pk\s+subset|subset\s+only|wocbp|women\s+of\s+childbearing\s+potential)\b/i.test(
      para
    )
  ) {
    return 'CONDITIONAL'
  }
  return 'REQUIRED'
}

export function isLikelySoaTable(
  slices: readonly RawTablePageSlice[],
  documentRole: ClinicalDocumentRole
): boolean {
  if (documentRole === 'SOA') return true

  const headers = slices.find((s) => s.headers && s.headers.length > 0)?.headers ?? []
  const allRows = slices.flatMap((s) => s.rows)
  if (headers.length < 3 || allRows.length === 0) return false

  const flatCells = [...headers, ...allRows.flat()].map((c) => c.trim()).filter(Boolean)
  const tocDotLeaderCount = flatCells.filter((c) => /\.{5,}\s*\d+$/.test(c)).length
  if (tocDotLeaderCount >= 2) return false

  const headerJoined = headers.join(' ')
  if (/\b(?:signature|printed\s+name|abbreviation|acronym)\b/i.test(headerJoined)) {
    return false
  }

  const visitHeaderHits = headers
    .slice(1)
    .filter((h) =>
      /\b(?:screening|baseline|day\s*-?\d+|week\s*\d+|visit\s*\d+|cycle\s*\d+|c\d+d\d+|eot|end\s+of\s+(?:treatment|therapy)|follow[- ]?up|unscheduled)\b/i.test(
        h
      )
    ).length
  const scheduleMarkHits = allRows
    .flatMap((r) => r.slice(1))
    .filter((cell) => /^(?:\(?x\)?|yes|✓|✔|optional|x\d+|x\[[^\]]+\])$/i.test(cell.trim())).length

  return visitHeaderHits >= 2 || scheduleMarkHits >= 3
}

export function parseClinicalDocumentToFactIr(
  input: StructuredDocumentParseInput
): DocumentFactIrBundle {
  const sha256 = createHash('sha256').update(input.rawContentForHash, 'utf8').digest('hex')
  const diagnostics: ParseDiagnosticRecord[] = []
  const facts: AnchoredClinicalFact[] = []

  if (
    !input.rawContentForHash.trim() ||
    (input.sections.length === 0 && input.tables.length === 0)
  ) {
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
  const nextFactId = (): string => {
    factCounter += 1
    return `${input.documentId}-F-${factCounter}`
  }

  const opMap: Record<string, '>=' | '<=' | '>' | '<' | '='> = {
    '>=': '>=',
    '≥': '>=',
    '<=': '<=',
    '≤': '<=',
    '>': '>',
    '<': '<',
    '=': '='
  }

  // 1. Parse sections & threshold / procedure / burden / sample-size statements
  for (const sec of input.sections) {
    let secStatus: ParseStatus = 'PARSED_CLEAN'
    if (sec.hasUnreadableTextEncoding) {
      diagnostics.push({
        status: 'PARSE_FAILED',
        reasonCode: 'UNREADABLE_TEXT_ENCODING',
        pageRange: { startPage: sec.pageNumber, endPage: sec.pageNumber },
        sectionHeading: sec.heading,
        message: `Page ${sec.pageNumber} draws its text with a font that has no character mapping; the text needs OCR before it can be checked.`
      })
      continue
    }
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

    for (let pIdx = 0; pIdx < sec.paragraphs.length; pIdx += 1) {
      const para = sec.paragraphs[pIdx]
      const paraBbox = sec.paragraphBboxes?.[pIdx]

      // Table-of-contents and list-of-tables lines ("10.3 Informed Consent ........ 42") are
      // navigation, not protocol statements.
      if (/\.{5,}\s*\d{1,4}\s*$/.test(para) || /(?:\.\s?){6,}/.test(para)) continue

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

      const baseEvidence = {
        documentId: input.documentId,
        documentRole: input.documentRole,
        versionId: input.versionId,
        sha256,
        pageNumber: sec.pageNumber,
        sectionHeading: sec.heading,
        verbatimQuote: para,
        ...(paraBbox ? { bbox: paraBbox } : {}),
        footnoteMarkers: [] as readonly string[]
      }

      // Extract inequality eligibility thresholds (e.g., "Age >= 18 years", "ANC >= 1.5 x10^9/L", "ECOG <= 1")
      const threshMatch = para.match(
        /\b(Age|ANC|Platelets|Hemoglobin|eGFR|ECOG|ALT|AST|Bilirubin)\s*(>=|<=|>|<|≥|≤|=)\s*(\d+(?:\.\d+)?)\s*([A-Za-z0-9/^%]+)?/i
      )
      const reqLevel = inferProseRequirementLevel(para)
      const primaryKey = threshMatch
        ? canonicalizeClinicalKey(threshMatch[1], input.extraSynonyms)
        : canonicalizeClinicalKey(sec.heading, input.extraSynonyms)
      const primaryLabel = threshMatch ? threshMatch[1] : sec.heading

      // Check if paragraph defines an explicit visit window (e.g., "Visit 2: Day 15 ± 2 days")
      const visitProseMatch = para.match(
        /\b((?:Visit\s+\d+|Screening|Baseline|Cycle\s+\d+\s+Day\s+\d+|C\d+D\d+|End\s+of\s+Treatment|Follow[- ]?Up))\s*[:(]\s*([^).]+)/i
      )
      const proseTimepoint = visitProseMatch
        ? parseTimepointExpression(
            visitProseMatch[1].trim(),
            `${visitProseMatch[1]} (${visitProseMatch[2]})`,
            []
          )
        : undefined

      const mentionedProcedures = detectMentionedProceduresInProse(para, input.extraSynonyms)
      const primaryMention = mentionedProcedures.find((m) => m.canonicalKey === primaryKey)

      facts.push({
        factId: nextFactId(),
        category:
          input.documentRole === 'ICF'
            ? 'ICF_PROCEDURE_DISCLOSURE'
            : threshMatch
              ? 'ELIGIBILITY_CRITERION'
              : proseTimepoint
                ? 'VISIT_WINDOW'
                : 'PROTOCOL_STATEMENT',
        procedureKey: primaryKey,
        procedureLabel: primaryLabel,
        visitLabel: proseTimepoint?.visitLabel,
        operator: threshMatch ? opMap[threshMatch[2]] : undefined,
        numericThreshold: threshMatch ? Number.parseFloat(threshMatch[3]) : undefined,
        thresholdUnit: threshMatch?.[4],
        expectedCount: primaryMention?.expectedCount,
        isInvasive: isInvasiveClinicalProcedure(primaryLabel, input.extraSynonyms),
        requirementLevel: reqLevel,
        timepoint: proseTimepoint,
        boundFootnotes: [],
        unresolvedFootnoteMarkers: [],
        parseStatus: secStatus,
        evidence: baseEvidence
      })

      // Emit canonical clinical procedure mentions found inside body prose
      for (const proc of mentionedProcedures) {
        if (proc.canonicalKey === primaryKey) continue
        facts.push({
          factId: nextFactId(),
          category:
            input.documentRole === 'ICF' ? 'ICF_PROCEDURE_DISCLOSURE' : 'PROTOCOL_STATEMENT',
          procedureKey: proc.canonicalKey,
          procedureLabel: proc.displayLabel,
          visitLabel: proseTimepoint?.visitLabel,
          expectedCount: proc.expectedCount,
          isInvasive: proc.isInvasive,
          requirementLevel: reqLevel,
          timepoint: proseTimepoint,
          boundFootnotes: [],
          unresolvedFootnoteMarkers: [],
          parseStatus: secStatus,
          evidence: baseEvidence
        })
      }

      // Extract participant visit count & total blood draw volume (mL)
      const burden = extractParticipantBurdenFromProse(para)
      if (burden.totalVisits !== undefined || burden.totalBloodVolumeMl !== undefined) {
        facts.push({
          factId: nextFactId(),
          category: 'PARTICIPANT_BURDEN',
          procedureKey: 'study_visit_burden',
          procedureLabel: 'Participant Study Burden',
          totalVisits: burden.totalVisits,
          bloodVolumeMl: burden.totalBloodVolumeMl,
          requirementLevel: 'REQUIRED',
          boundFootnotes: [],
          unresolvedFootnoteMarkers: [],
          parseStatus: secStatus,
          evidence: baseEvidence
        })
      }

      // Extract study sample size N and randomization arm ratio/count
      const sampleArms = extractSampleSizeAndArmsFromProse(para)
      if (
        sampleArms.sampleSizeN !== undefined ||
        sampleArms.armRatio !== undefined ||
        sampleArms.armCount !== undefined
      ) {
        facts.push({
          factId: nextFactId(),
          category: 'SAMPLE_SIZE_ARMS',
          procedureKey: 'study_sample_size_arms',
          procedureLabel: 'Sample Size & Randomization Arms',
          sampleSizeN: sampleArms.sampleSizeN,
          armRatio: sampleArms.armRatio,
          armCount: sampleArms.armCount,
          requirementLevel: 'REQUIRED',
          boundFootnotes: [],
          unresolvedFootnoteMarkers: [],
          parseStatus: secStatus,
          evidence: baseEvidence
        })
      }
    }
  }

  // 2. Group cross-page SoA table slices by tableId, stitch headers, cell bboxes & footnotes
  const byTable = new Map<string, RawTablePageSlice[]>()
  for (const slice of input.tables) {
    const arr = byTable.get(slice.tableId) ?? []
    arr.push(slice)
    byTable.set(slice.tableId, arr)
  }

  for (const [tableId, slices] of byTable.entries()) {
    // Inside a protocol or ICF, title pages, signature blocks and revision histories are tables
    // too; only a table that looks like a schedule of activities is read as one. A file supplied
    // as the SoA is always read as a schedule, so its unreadable cells are still reported.
    if (
      input.documentRole !== 'SOA' &&
      !(looksLikeScheduleTable(slices) && isLikelySoaTable(slices, input.documentRole))
    ) {
      // Allow 2-column schedule tables that pass looksLikeScheduleTable unless they are TOC/signature tables
      const headers = slices.find((s) => s.headers && s.headers.length > 0)?.headers ?? []
      const allCells = [...headers, ...slices.flatMap((s) => s.rows.flat())].map((c) => c.trim())
      const isTocOrBoilerplate =
        allCells.filter((c) => /\.{5,}\s*\d+$/.test(c)).length >= 2 ||
        /\b(?:signature|printed\s+name|abbreviation|acronym)\b/i.test(headers.join(' '))
      if (isTocOrBoilerplate || !looksLikeScheduleTable(slices)) {
        continue
      }
    }
    const footnotes = new Map<string, { marker: string; text: string; isConditional: boolean }>()
    for (const s of slices) {
      for (const [k, v] of parseFootnoteBlock(s.footnoteLines ?? [])) {
        footnotes.set(k, v)
      }
    }

    let activeHeaders: readonly string[] | undefined = slices[0]?.headers
    for (const slice of slices) {
      let sliceStatus: ParseStatus = 'PARSED_CLEAN'
      if (slice.ocrConfidence !== undefined && slice.ocrConfidence < 0.85) {
        sliceStatus = 'PARSE_DEGRADED'
        diagnostics.push({
          status: 'PARSE_DEGRADED',
          reasonCode: 'LOW_OCR_CONFIDENCE',
          pageRange: { startPage: slice.pageNumber, endPage: slice.pageNumber },
          tableId,
          message: `Low OCR confidence (${slice.ocrConfidence}) in table "${tableId}" on page ${slice.pageNumber}.`
        })
      }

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
        sliceStatus = mergeParseStatuses([sliceStatus, 'PARSE_DEGRADED'])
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
        // Same canonical keys as prose mentions, so "Plasma for PK sampling" in the SoA matches
        // "pharmacokinetic samples" in the protocol body or ICF.
        const rawProcKey =
          canonicalizeClinicalKey(procParsed.cleanValue, input.extraSynonyms) ||
          procParsed.cleanValue
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '')
        const invasiveFlag = isInvasiveClinicalProcedure(procParsed.cleanValue, input.extraSynonyms)

        for (let c = 1; c < row.length; c += 1) {
          const rawCell = row[c].trim()
          if (!rawCell || rawCell === '-' || rawCell === '—') continue

          const headerParsed = extractCellAndFootnotes(activeHeaders[c])
          const cellParsed = extractCellAndFootnotes(rawCell)
          const allMarkers = Array.from(
            new Set([...procParsed.markers, ...headerParsed.markers, ...cellParsed.markers])
          )

          const marker = cellParsed.cleanValue.trim().toLowerCase()
          const notScheduled =
            /^(?:no|n\/a|na|not scheduled|not applicable|not required|none|✗|×)$/.test(marker)
          if (notScheduled && cellParsed.markers.length === 0) continue
          const optional = marker === 'optional'
          // Sponsors mark scheduled activities with X, ticks or bullets (● / ○ for with or without
          // eCRF documentation).
          const required = /^(?:x|yes|✓|✔|√|●|○|•|■|required|scheduled)$/.test(marker)
          if (!required && !optional) {
            diagnostics.push({
              status: 'PARSE_DEGRADED',
              reasonCode: 'UNRECOGNIZED_SCHEDULE_CELL',
              pageRange: { startPage: slice.pageNumber, endPage: slice.pageNumber },
              tableId,
              message: `Schedule cell "${rawCell}" at ${tableId} R${r + 1}C${c + 1} needs manual interpretation; it has not been assumed to schedule an activity.`
            })
            continue
          }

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

          const tp = parseTimepointExpression(
            headerParsed.cleanValue,
            headerParsed.cleanValue,
            bound
          )
          const cellBbox = slice.cellBboxes?.[r]?.[c] ?? slice.cellBboxes?.[r]?.[0]

          facts.push({
            factId: nextFactId(),
            category: 'SOA_CELL_REQUIREMENT',
            procedureKey: rawProcKey,
            procedureLabel: procParsed.cleanValue,
            visitLabel: headerParsed.cleanValue,
            isInvasive: invasiveFlag,
            requirementLevel: optional ? 'OPTIONAL' : tp.isConditional ? 'CONDITIONAL' : 'REQUIRED',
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
              ...(cellBbox ? { bbox: cellBbox } : {}),
              footnoteMarkers: allMarkers
            }
          })
        }
      }
    }
  }

  const overallStatus = documentParseStatus(input, facts, diagnostics)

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

const VISIT_HEADER_RE =
  /\b(?:screen(?:ing)?|baseline|randomi[sz]ation|visit\s*\d+|v\d+|day\s*-?\d+|d-?\d+|week\s*-?\d+|w\d+|month\s*\d+|cycle\s*\d+|c\d+\s*d\d+|eot|eos|end\s+of\s+(?:treatment|study)|follow[- ]?up|unscheduled|early\s+termination|pre-?dose|post-?dose)\b/i
const MARK_RE = /^(?:x|✓|✔|√|●|○|•|■|yes|optional|required)(?:\s*[a-z0-9,*†‡§¶]{0,4})?$/i

/**
 * True when the table looks like a schedule of activities: at least two visit-like column headers,
 * one visit-like header with at least one schedule mark, or a body where most filled cells are marks.
 */
export function looksLikeScheduleTable(slices: readonly RawTablePageSlice[]): boolean {
  const headers = slices.find((s) => s.headers && s.headers.length > 0)?.headers ?? []
  const visitHeaders = headers.slice(1).filter((h) => VISIT_HEADER_RE.test(h)).length
  if (visitHeaders >= 2) return true
  let filled = 0
  let marks = 0
  for (const slice of slices) {
    for (const row of slice.rows) {
      for (const cell of row.slice(1)) {
        const value = cell.trim()
        if (!value || value === '-' || value === '—') continue
        filled += 1
        if (MARK_RE.test(value)) marks += 1
      }
    }
  }
  return (visitHeaders >= 1 && marks >= 1) || (filled >= 4 && marks / filled >= 0.5)
}

/**
 * A document is PARSE_FAILED only when nothing usable was extracted or at least half of its pages
 * could not be read. Otherwise page- and table-level failures stay as diagnostics and the
 * document is PARSE_DEGRADED, so one scanned signature page does not void a 200-page protocol.
 */
function documentParseStatus(
  input: {
    readonly sections: readonly { pageNumber: number }[]
    readonly tables: readonly { pageNumber: number }[]
  },
  facts: readonly { parseStatus: ParseStatus }[],
  diagnostics: readonly ParseDiagnosticRecord[]
): ParseStatus {
  const worst = mergeParseStatuses([
    ...facts.map((f) => f.parseStatus),
    ...diagnostics.map((d) => d.status)
  ])
  if (worst !== 'PARSE_FAILED') return worst
  if (facts.length === 0) return 'PARSE_FAILED'
  const pages = new Set([...input.sections, ...input.tables].map((x) => x.pageNumber))
  const failedPages = new Set<number>()
  for (const d of diagnostics) {
    if (d.status !== 'PARSE_FAILED') continue
    for (let p = d.pageRange.startPage; p <= d.pageRange.endPage; p += 1) failedPages.add(p)
  }
  return pages.size > 0 && failedPages.size / pages.size >= 0.5 ? 'PARSE_FAILED' : 'PARSE_DEGRADED'
}
