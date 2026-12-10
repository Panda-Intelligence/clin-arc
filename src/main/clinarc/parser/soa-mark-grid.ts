import type { PdfBoundingBox, PositionedTextSpan } from './pdf-flate-layout-parser.ts'

// Rebuilds a schedule-of-activities grid from positioned word spans. Line-by-line table detection
// fails on real SoAs: headers wrap over several lines, group headers span columns, and marks sit
// in narrow columns. Here the columns come from the schedule marks themselves: every cluster of
// "X" marks at the same x position is a visit column, text left of the first column is the
// activity label, and the text stacked above each column is its header.

// A mark may be drawn twice (fake bold), which yields "XX".
const MARK_RE = /^(X|x|✓|✔|√|●|○|•|■)\1?$/
const MARK_WITH_SUFFIX_RE = /^(X|x|✓|✔|√|●|○|•|■)([a-z0-9,*†‡]{1,6})$/
const FOOTNOTE_MARKER_RE = /^[a-z0-9*†‡]{1,3}(?:,[a-z0-9*†‡]{1,3})*$/i

export interface MarkGridTable {
  readonly headers: string[]
  readonly rows: string[][]
  readonly cellBboxes: Array<Array<PdfBoundingBox | undefined>>
  readonly footnoteLines: string[]
  /** Spans that belong to the table (header, body, footnotes); the rest of the page is prose. */
  readonly consumed: ReadonlySet<PositionedTextSpan>
  /** Column centres, so a continuation page without repeated headers can reuse them. */
  readonly columnCenters: number[]
  /** True when the footnote block runs to the bottom of the page and may continue overleaf. */
  readonly footnotesReachPageEnd: boolean
}

export interface PreviousGridColumns {
  readonly columnCenters: readonly number[]
  readonly headers: readonly string[]
}

interface Line {
  y: number
  spans: PositionedTextSpan[]
}

const centerX = (s: PositionedTextSpan): number => (s.bbox[0] + s.bbox[2]) / 2
const centerY = (s: PositionedTextSpan): number => (s.bbox[1] + s.bbox[3]) / 2

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

function markOf(text: string): { mark: string; markers: string[] } | undefined {
  // OCR of a scanned grid often keeps a sliver of the cell border with the mark ("[x]", "|X|").
  const t = text.trim().replace(/^[[|({]+(?=[Xx✓✔])|(?<=[Xx✓✔])[\]|)}]+$/g, '')
  const plain = t.match(MARK_RE)
  if (plain) return { mark: plain[1], markers: [] }
  // OCR reads a bold X as "xX" or "XxX", and a smudge after it as punctuation ("X&", "x\"").
  const ocrMark = t.match(/^([Xx])[Xx]{0,2}[^A-Za-z0-9\s]{0,2}$/)
  if (ocrMark) return { mark: ocrMark[1], markers: [] }
  const m = t.match(MARK_WITH_SUFFIX_RE)
  return m ? { mark: m[1], markers: m[2].split(',') } : undefined
}

function clusterSorted(values: number[], tolerance: number): number[][] {
  const groups: number[][] = []
  for (const v of [...values].sort((a, b) => a - b)) {
    const last = groups[groups.length - 1]
    if (last && v - last[last.length - 1] <= tolerance) last.push(v)
    else groups.push([v])
  }
  return groups
}

function groupLines(spans: readonly PositionedTextSpan[], tolerance: number): Line[] {
  const lines: Line[] = []
  for (const sp of [...spans].sort((a, b) => centerY(b) - centerY(a))) {
    const y = centerY(sp)
    const line = lines.find((l) => Math.abs(l.y - y) <= tolerance)
    if (line) line.spans.push(sp)
    else lines.push({ y, spans: [sp] })
  }
  for (const l of lines) l.spans.sort((a, b) => a.bbox[0] - b.bbox[0])
  return lines.sort((a, b) => b.y - a.y)
}

class CellText {
  readonly words: string[] = []
  readonly markers: string[] = []
  bbox: PdfBoundingBox | undefined

  add(sp: PositionedTextSpan, text = sp.text.trim()): void {
    if (text) this.words.push(text)
    this.bbox = this.bbox
      ? [
          Math.min(this.bbox[0], sp.bbox[0]),
          Math.min(this.bbox[1], sp.bbox[1]),
          Math.max(this.bbox[2], sp.bbox[2]),
          Math.max(this.bbox[3], sp.bbox[3])
        ]
      : sp.bbox
  }

  toString(): string {
    // Several marks in one cell (off-centre or overprinted) still mean one scheduled activity.
    const allMarks =
      this.words.length > 0 && this.words.every((w) => markOf(w)?.markers.length === 0)
    const body = allMarks ? (markOf(this.words[0])?.mark ?? '') : this.words.join(' ').trim()
    const markers = [...new Set(this.markers)]
    return markers.length > 0 ? `${body} [${markers.join(',')}]`.trim() : body
  }
}

/**
 * Returns the schedule grid on a page, or undefined when the page has no grid of marks
 * (at least 8 marks in 3 or more columns and 3 or more rows).
 */
export function detectMarkGridTable(
  pageSpans: readonly PositionedTextSpan[],
  previous?: PreviousGridColumns
): MarkGridTable | undefined {
  const upright = pageSpans.filter((s) => (s.angle ?? 0) === 0)
  const marks = upright.filter((s) => markOf(s.text) !== undefined)
  if (marks.length < (previous ? 4 : 8)) return undefined

  const tableFont = median(marks.map((m) => m.fontSize)) || 9
  const isSuperscript = (s: PositionedTextSpan): boolean =>
    s.fontSize < tableFont * 0.82 && FOOTNOTE_MARKER_RE.test(s.text.trim())

  const clusters = clusterSorted(marks.map(centerX), Math.max(4, tableFont * 0.6))
  const rowGroups = clusterSorted(marks.map(centerY), tableFont * 0.45)
  if (clusters.length < 3 || rowGroups.length < 3) return undefined
  const derived = columnCentersFrom(clusters, rowGroups.length)
  if (derived.length < 3) return undefined
  const first = buildGrid(upright, marks, derived, tableFont, isSuperscript)
  if (!first) return undefined
  const hasHeaders = first.headers.slice(1).some((h) => h.trim().length > 0)
  if (!hasHeaders && previous && previous.columnCenters.length >= 3) {
    // A continuation page that did not repeat the header row: use the previous page's columns.
    const continued = buildGrid(
      upright,
      marks,
      [...previous.columnCenters],
      tableFont,
      isSuperscript
    )
    if (continued) return { ...continued, headers: [...previous.headers] }
  }
  return first
}

/**
 * Columns are clusters of marks. Well-populated clusters are anchors; a sparse cluster becomes its
 * own column only when it lies well away from every anchor (a visit with few activities), otherwise
 * it is an off-centre mark (for example next to a footnote marker) of the nearest anchor.
 */
function columnCentersFrom(clusters: number[][], rowCount: number): number[] {
  const mean = (g: number[]): number => g.reduce((a, b) => a + b, 0) / g.length
  const anchorMin = rowCount >= 8 ? 3 : 2
  let anchors = clusters.filter((g) => g.length >= anchorMin).map(mean)
  if (anchors.length < 3) anchors = clusters.map(mean)
  const gaps = anchors.slice(1).map((c, i) => c - anchors[i])
  const spacing = median(gaps) || 20
  const extra = clusters
    .filter((g) => g.length < anchorMin)
    .map(mean)
    .filter((c) => anchors.every((a) => Math.abs(a - c) >= spacing * 0.6))
  return [...anchors, ...extra].sort((a, b) => a - b)
}

function buildGrid(
  upright: readonly PositionedTextSpan[],
  marks: readonly PositionedTextSpan[],
  centers: number[],
  tableFont: number,
  isSuperscript: (s: PositionedTextSpan) => boolean
): MarkGridTable | undefined {
  const bounds = centers.map((c, i) => {
    const prevGap = i > 0 ? c - centers[i - 1] : centers[1] - c
    const nextGap = i < centers.length - 1 ? centers[i + 1] - c : c - centers[i - 1]
    return [c - prevGap / 2, c + nextGap / 2] as const
  })
  const labelRight = bounds[0][0]
  /** -1 = activity label, -2 = outside the table, otherwise the visit column. */
  const columnOf = (x: number): number => {
    if (x < labelRight) return -1
    for (let i = 0; i < bounds.length; i += 1) if (x < bounds[i][1]) return i
    return -2
  }
  const markTop = Math.max(...marks.map(centerY))
  const markBottom = Math.min(...marks.map(centerY))
  const lineHeight = tableFont * 1.25
  const regular = upright.filter((s) => !isSuperscript(s))
  const superscripts = upright.filter(isSuperscript)
  const lines = groupLines(regular, tableFont * 0.45)
  const consumed = new Set<PositionedTextSpan>()

  // Header: lines stacked directly above the first mark row, up to a blank gap or a heading.
  const headerLines: Line[] = []
  let lastY = markTop
  for (const line of [...lines].reverse()) {
    if (line.y <= markTop + tableFont * 0.45) continue
    if (line.y - lastY > lineHeight * 2.2) break
    // A larger font marks a heading above the table. OCR font sizes are estimates from line
    // heights, so a scanned header row needs more slack before it counts as a heading.
    const headingRatio = line.spans.some((s) => s.fromOcr) ? 1.45 : 1.2
    if (line.spans.some((s) => s.fontSize > tableFont * headingRatio)) break
    headerLines.push(line)
    lastY = line.y
  }
  const headerTop = lastY

  // Body: every line between the first and last mark rows, then label-only continuation lines.
  const bodyLines: Line[] = []
  let bodyBottom = markBottom
  for (const line of lines) {
    if (line.y > markTop + tableFont * 0.45) continue
    if (line.y >= markBottom - tableFont * 0.45) {
      bodyLines.push(line)
      continue
    }
    const labelOnly = line.spans.every((s) => columnOf(s.bbox[0]) === -1)
    if (labelOnly && bodyBottom - line.y <= lineHeight * 1.6 && !looksLikeFootnote(line)) {
      bodyLines.push(line)
      bodyBottom = line.y
    } else {
      break
    }
  }

  const columnCount = centers.length
  const headerCells = Array.from({ length: columnCount + 1 }, () => new CellText())
  for (const line of [...headerLines].reverse()) {
    for (const sp of line.spans) {
      const col = columnOf(centerX(sp))
      if (col === -2) continue
      headerCells[col + 1].add(sp)
      consumed.add(sp)
    }
  }

  interface RowBuild {
    label: CellText
    cells: CellText[]
    y: number
    hasCells: boolean
  }
  const rows: RowBuild[] = []
  for (const line of bodyLines) {
    const label = new CellText()
    const cells = Array.from({ length: columnCount }, () => new CellText())
    let hasCells = false
    for (const sp of line.spans) {
      const col = columnOf(centerX(sp))
      if (col === -2) continue
      consumed.add(sp)
      if (col === -1) {
        label.add(sp)
        continue
      }
      const mark = markOf(sp.text)
      if (mark) {
        cells[col].add(sp, mark.mark)
        cells[col].markers.push(...mark.markers)
      } else {
        cells[col].add(sp)
      }
      hasCells = true
    }
    const prev = rows[rows.length - 1]
    const hasMark = (c: CellText): boolean => c.words.some((w) => markOf(w) !== undefined)
    const collides = prev ? cells.some((c, i) => hasMark(c) && hasMark(prev.cells[i])) : false
    const wrapsCellsOnly = label.words.length === 0 && !collides
    if (
      prev &&
      hasCells &&
      prev.hasCells &&
      (wrapsCellsOnly || continuesLabel(prev.label.words, label.words))
    ) {
      // A label or cell text wraps onto this line ("Blood chemistry (including LFTs and" /
      // "creatinine) X X"). Same row when the two lines never mark the same column.
      if (collides) {
        // "...(7-point ordinal" / "scale) NEWS2 Score X": the words that close the bracket end
        // the previous label; the rest starts the next row.
        const close = closingWordIndex(prev.label.words, label.words)
        if (close >= 0 && close < label.words.length - 1) {
          prev.label.words.push(...label.words.splice(0, close + 1))
        }
      } else {
        prev.label.words.push(...label.words)
        if (label.bbox) prev.label.add({ ...line.spans[0], bbox: label.bbox }, '')
        cells.forEach((c, i) => {
          prev.cells[i].words.push(...c.words)
          if (c.bbox) prev.cells[i].add({ ...line.spans[0], bbox: c.bbox }, '')
          prev.cells[i].markers.push(...c.markers)
        })
        continue
      }
    }
    // A label-only line after a complete row either finishes that label or begins a new row
    // whose marks follow on the next line.
    const startsPendingRow =
      !hasCells && prev?.hasCells === true && !continuesLabel(prev.label.words, label.words)
    if (prev && !startsPendingRow && (!hasCells || !prev.hasCells)) {
      // A label wrapped over several lines: merge into the row it belongs to.
      prev.label.words.push(...label.words)
      if (label.bbox) prev.label.add({ ...line.spans[0], bbox: label.bbox }, '')
      cells.forEach((c, i) => {
        prev.cells[i].words.push(...c.words)
        if (c.bbox) prev.cells[i].add({ ...line.spans[0], bbox: c.bbox }, '')
        prev.cells[i].markers.push(...c.markers)
      })
      prev.hasCells = prev.hasCells || hasCells
      continue
    }
    rows.push({ label, cells, y: line.y, hasCells })
  }
  if (rows.filter((r) => r.hasCells).length < 3) return undefined

  // Superscript footnote markers attach to the header, label or cell they follow.
  const tableBottom = bodyLines[bodyLines.length - 1]?.y ?? markBottom
  for (const sp of superscripts) {
    const y = centerY(sp)
    if (y > headerTop + tableFont || y < tableBottom - tableFont) continue
    const col = columnOf(sp.bbox[0] - 1)
    if (col === -2) continue
    const markers = sp.text.trim().split(',')
    consumed.add(sp)
    if (y > markTop + tableFont * 0.45) {
      headerCells[col + 1].markers.push(...markers)
      continue
    }
    const row = rows.reduce<RowBuild | undefined>(
      (best, r) => (!best || Math.abs(r.y - y) < Math.abs(best.y - y) ? r : best),
      undefined
    )
    if (!row) continue
    if (col === -1) row.label.markers.push(...markers)
    else row.cells[col].markers.push(...markers)
  }

  // Footnotes: marker-led lines directly below the table.
  const block = collectFootnoteBlock(
    upright.filter((s) => centerY(s) < tableBottom - tableFont * 0.45 && !consumed.has(s)),
    tableFont,
    false
  )
  for (const sp of block.consumed) consumed.add(sp)
  const footnoteLines = block.lines
  return {
    headers: headerCells.map((c) => c.toString()),
    rows: rows.map((r) => [r.label.toString(), ...r.cells.map((c) => c.toString())]),
    cellBboxes: rows.map((r) => [r.label.bbox, ...r.cells.map((c) => c.bbox)]),
    footnoteLines,
    consumed,
    columnCenters: centers,
    footnotesReachPageEnd: block.reachesPageEnd
  }
}

const FOOTNOTE_START_RE = /^(?:[a-z]|\d{1,2})[.)]\s|^(?:\[[a-z0-9*†‡,]+\]|[*†‡]{1,3})\s/i

/**
 * Collects a block of marker-led footnote lines ("4. ...", "a) ...", superscript marker + text)
 * with their wrapped continuation lines. The block may start after a few lines: running headers
 * at the top of a page, or an abbreviations paragraph below a table.
 */
export function collectFootnoteBlock(
  spans: readonly PositionedTextSpan[],
  tableFont: number,
  atPageTop: boolean
): { lines: string[]; consumed: Set<PositionedTextSpan>; reachesPageEnd: boolean } {
  const consumed = new Set<PositionedTextSpan>()
  const out: string[] = []
  const regular = spans.filter((s) => (s.angle ?? 0) === 0)
  const lines = groupLines(regular, tableFont * 0.7)
  const isMarker = (s: PositionedTextSpan, next?: PositionedTextSpan): boolean =>
    next !== undefined &&
    s.fontSize < next.fontSize * 0.82 &&
    FOOTNOTE_MARKER_RE.test(s.text.trim())
  const maxLeadLines = atPageTop ? 4 : 12
  let start = 0
  const startsFootnote = (line: Line): boolean => {
    const text = line.spans.map((s) => s.text.trim()).join(' ')
    return FOOTNOTE_START_RE.test(text) || isMarker(line.spans[0], line.spans[1])
  }
  while (start < Math.min(lines.length, maxLeadLines) && !startsFootnote(lines[start])) start += 1
  if (start >= lines.length || !startsFootnote(lines[start])) {
    return { lines: [], consumed, reachesPageEnd: false }
  }
  let current: string | undefined
  let currentFont = 0
  let lastY = Number.POSITIVE_INFINITY
  let i = start
  for (; i < lines.length; i += 1) {
    const line = lines[i]
    const body = line.spans.filter((s, k) => !(k === 0 && isMarker(s, line.spans[1])))
    const font = median(body.map((s) => s.fontSize)) || tableFont
    if (startsFootnote(line)) {
      if (current) out.push(current)
      const first = line.spans[0]
      current = isMarker(first, line.spans[1])
        ? `[${first.text.trim()}] ${line.spans
            .slice(1)
            .map((s) => s.text.trim())
            .join(' ')}`
        : line.spans.map((s) => s.text.trim()).join(' ')
      currentFont = font
    } else if (current && font <= currentFont * 1.1 && lastY - line.y <= font * 2.2) {
      current = `${current} ${line.spans.map((s) => s.text.trim()).join(' ')}`
    } else {
      break
    }
    lastY = line.y
    for (const s of line.spans) consumed.add(s)
  }
  if (current) out.push(current)
  return { lines: out, consumed, reachesPageEnd: out.length > 0 && i >= lines.length }
}

/** Index of the word in `next` that closes a bracket left open in `previous`, or -1. */
function closingWordIndex(previous: readonly string[], next: readonly string[]): number {
  let open =
    (previous.join(' ').match(/\(/g) ?? []).length - (previous.join(' ').match(/\)/g) ?? []).length
  if (open <= 0) return -1
  for (let i = 0; i < next.length; i += 1) {
    open += (next[i].match(/\(/g) ?? []).length - (next[i].match(/\)/g) ?? []).length
    if (open <= 0) return i
  }
  return -1
}

/** True when the next label line reads as the rest of the previous one. */
function continuesLabel(previous: readonly string[], next: readonly string[]): boolean {
  if (previous.length === 0 || next.length === 0) return false
  const prevText = previous.join(' ')
  const open = (prevText.match(/\(/g) ?? []).length - (prevText.match(/\)/g) ?? []).length
  if (open > 0) return true
  if (/(?:,|-|\b(?:and|or|of|for|with|including|to|the|in))$/i.test(prevText)) return true
  return /^[a-z(]/.test(next[0])
}

function looksLikeFootnote(line: Line): boolean {
  const text = line.spans.map((s) => s.text.trim()).join(' ')
  return /^(?:[a-z]|\d{1,2})[.)]\s/.test(text) || /^(?:note|abbreviations?|key)\b/i.test(text)
}
