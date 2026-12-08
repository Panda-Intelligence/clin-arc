import test from 'node:test'
import assert from 'node:assert/strict'
import type { PositionedTextSpan } from '../pdf-flate-layout-parser.ts'
import { hasUnreadableText, parseCidWidths } from '../pdf-flate-layout-parser.ts'
import { collectFootnoteBlock, detectMarkGridTable } from '../soa-mark-grid.ts'
import { isRecurringVisitLabel } from '../../rules/tristate-engine.ts'

/** One word span at (x, baseline y); width from a 0.5 em per character estimate. */
function word(text: string, x: number, y: number, size = 8): PositionedTextSpan {
  return {
    pageNumber: 1,
    text,
    bbox: [x, y - size * 0.2, x + text.length * size * 0.5, y + size * 0.85],
    fontSize: size
  }
}

function words(text: string, x: number, y: number, size = 8): PositionedTextSpan[] {
  const out: PositionedTextSpan[] = []
  let cursor = x
  for (const w of text.split(' ')) {
    out.push(word(w, cursor, y, size))
    cursor += (w.length + 1) * size * 0.5
  }
  return out
}

// Columns at x = 200, 240, 280, 320 (marks are 4 pt wide, so centres are x + 2).
const COLS = [200, 240, 280, 320]

function scheduleSpans(): PositionedTextSpan[] {
  return [
    ...words('Schedule of Activities', 72, 700, 14),
    // Two-line headers with a group header spanning the treatment columns.
    ...words('Treatment Period', 245, 660),
    word('Screening', 190, 650),
    word('Day', 236, 650),
    word('Day', 276, 650),
    word('EOT', 314, 650),
    word('-28', 196, 640),
    word('1', 240, 640),
    word('15', 278, 640),
    ...words('Informed consent', 72, 620),
    word('X', COLS[0], 620),
    ...words('Vital signs', 72, 608),
    word('X', COLS[0], 608),
    word('X', COLS[1], 608),
    word('X', COLS[2], 608),
    word('X', COLS[3], 608),
    word('a', COLS[3] + 5, 611, 5),
    // A label that wraps, with its marks on the second line.
    ...words('Blood chemistry (including', 72, 596),
    ...words('LFTs)', 72, 586),
    word('X', COLS[0], 586),
    word('X', COLS[2], 586),
    ...words('Adverse events', 72, 574),
    word('X', COLS[1], 574),
    word('X', COLS[2], 574),
    word('X', COLS[3], 574),
    ...words('a. Only if clinically indicated.', 72, 550),
    ...words('Prose paragraph after the table starts here.', 72, 520, 10)
  ]
}

test('Schedule grid: columns from marks, stacked headers, wrapped labels and footnotes', () => {
  const spans = scheduleSpans()
  const grid = detectMarkGridTable(spans)
  assert.ok(grid)
  assert.equal(grid.headers.length, 5)
  assert.match(grid.headers[1], /Screening -28/)
  assert.match(grid.headers[2], /Day 1/)
  assert.match(grid.headers[3], /Day 15/)
  assert.match(grid.headers[4], /EOT/)
  assert.deepEqual(
    grid.rows.map((r) => r[0]),
    ['Informed consent', 'Vital signs', 'Blood chemistry (including LFTs)', 'Adverse events']
  )
  assert.deepEqual(grid.rows[1].slice(1), ['X', 'X', 'X', 'X [a]'])
  assert.deepEqual(grid.rows[2].slice(1), ['X', '', 'X', ''])
  assert.deepEqual(grid.footnoteLines, ['a. Only if clinically indicated.'])
  const prose = spans.filter((s) => !grid.consumed.has(s))
  assert.ok(prose.some((s) => s.text === 'Prose'))
  assert.ok(!prose.some((s) => s.text === 'Vital'))
})

test('Schedule grid: a continuation page without headers reuses the previous columns', () => {
  const first = detectMarkGridTable(scheduleSpans())
  assert.ok(first)
  const continuation = [
    ...words('Concomitant medications', 72, 700),
    word('X', COLS[0], 700),
    word('X', COLS[3], 700),
    ...words('Pregnancy test', 72, 688),
    word('X', COLS[0], 688),
    word('X', COLS[1], 688),
    ...words('Survival status', 72, 676),
    word('X', COLS[3], 676),
    ...words('ECG', 72, 664),
    word('X', COLS[0], 664),
    word('X', COLS[2], 664)
  ]
  const grid = detectMarkGridTable(continuation, first)
  assert.ok(grid)
  assert.deepEqual(grid.headers, first.headers)
  assert.deepEqual(grid.rows[2].slice(1), ['', '', '', 'X'])
})

test('Pages without a grid of marks are left to prose parsing', () => {
  const prose = [
    ...words('The 2 x 10^9/L threshold applies; X-ray at screening.', 72, 700),
    ...words('Another line of text', 72, 688)
  ]
  assert.equal(detectMarkGridTable(prose), undefined)
})

test('Footnotes continued at the top of the next page skip running headers', () => {
  const page = [
    ...words('Protocol ABC-123 Version 2', 72, 760, 10),
    ...words('12. Collected at each visit.', 72, 730, 10),
    ...words('continues here.', 90, 718, 10),
    ...words('13. Only for the PK subset.', 72, 704, 10),
    ...words('6.1 Study Design', 72, 660, 14)
  ]
  const block = collectFootnoteBlock(page, 8, true)
  assert.deepEqual(block.lines, [
    '12. Collected at each visit. continues here.',
    '13. Only for the PK subset.'
  ])
  assert.equal(block.reachesPageEnd, false)
})

test('CIDFont /W arrays with both entry forms are parsed', () => {
  const widths = parseCidWidths('[0 [778] 3 [250 333] 10 12 500]')
  assert.equal(widths.get(0), 778)
  assert.equal(widths.get(3), 250)
  assert.equal(widths.get(4), 333)
  assert.equal(widths.get(11), 500)
  assert.equal(widths.get(5), undefined)
})

test('Recurring SoA columns are recognised', () => {
  for (const label of [
    'Cycle 2-6 Day 1',
    'Cycle 7+ Day 1',
    'F/U q12 weeks',
    'Every 3 months',
    'Weekly'
  ]) {
    assert.equal(isRecurringVisitLabel(label), true, label)
  }
  for (const label of ['Screening Days -28 to -1', 'Day 15', 'EOT', 'Cycle 1 Day 8']) {
    assert.equal(isRecurringVisitLabel(label), false, label)
  }
})

test('Pages whose font has no character mapping are recognised as unreadable', () => {
  const garbled = words(Array(8).fill('\b\u0017\u0019\u0017;\b').join(' '), 72, 700)
  assert.equal(hasUnreadableText(garbled), true)
  const prose = words(
    'Participants will attend the clinic on Day 1, Day 15 and at the end of treatment visit.',
    72,
    700
  )
  assert.equal(hasUnreadableText(prose), false)
  const cjk = words(
    '受试者将在第1天、第15天及治疗结束访视时到访研究中心进行评估和采血检查。'.repeat(2),
    72,
    700
  )
  assert.equal(hasUnreadableText(cjk), false)
})
