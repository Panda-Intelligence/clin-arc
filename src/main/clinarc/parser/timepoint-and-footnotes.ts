import type {
  BoundFootnote,
  TimepointAnchorEvent,
  TimepointDirection,
  TimepointExpression,
  TimepointUnit
} from '../../../shared/clinarc/fact-ir.ts'

const SUPERSCRIPT_MAP: Record<string, string> = {
  '¹': '1',
  '²': '2',
  '³': '3',
  ᵃ: 'a',
  ᵇ: 'b',
  ᶜ: 'c'
}

const CONDITIONAL_RE =
  /\b(?:only\s+if|only\s+for|if\s+clinically\s+indicated|pk\s+subset|optional\s+(?:tumor\s+)?biopsy|wocbp|women\s+of\s+childbearing\s+potential|repeat\s+if\s+abnormal)\b/i

export function normalizeFootnoteMarker(raw: string): string {
  let out = ''
  for (const ch of raw.trim()) out += SUPERSCRIPT_MAP[ch] ?? ch
  return out.replace(/^[[(\s]+|[\])\s.]+$/g, '')
}

export function extractCellAndFootnotes(rawCell: string): {
  cleanValue: string
  markers: string[]
} {
  let text = rawCell.trim()
  const markers: string[] = []

  const superMatch = text.match(/([¹²³ᵃᵇᶜ]+)\s*$/u)
  if (superMatch) {
    for (const ch of superMatch[1]) markers.push(normalizeFootnoteMarker(ch))
    text = text.slice(0, superMatch.index).trim()
  }

  const bracketMatch = text.match(/\[([*†‡a-zA-Z0-9,\s]+)\]\s*$/)
  if (bracketMatch) {
    for (const part of bracketMatch[1].split(',')) {
      const m = normalizeFootnoteMarker(part)
      if (m) markers.push(m)
    }
    text = text.slice(0, bracketMatch.index).trim()
  }

  const checkParenMatch = text.match(/^(X|x|✓|Yes)\s*\(\s*([*†‡a-zA-Z0-9,\s]+)\s*\)\s*$/)
  if (checkParenMatch) {
    for (const part of checkParenMatch[2].split(',')) {
      const m = normalizeFootnoteMarker(part)
      if (m) markers.push(m)
    }
    text = checkParenMatch[1]
  }

  const symTailMatch = text.match(/^(.*?)\s*(\*{1,3}|†{1,2}|‡)\s*$/)
  if (symTailMatch && symTailMatch[1].length > 0) {
    markers.push(normalizeFootnoteMarker(symTailMatch[2]))
    text = symTailMatch[1].trim()
  }

  return { cleanValue: text, markers: Array.from(new Set(markers)) }
}

export function parseFootnoteBlock(lines: readonly string[]): Map<string, BoundFootnote> {
  const map = new Map<string, BoundFootnote>()
  const prefixRe =
    /^\s*(?:(\*{1,3}|†{1,2}|‡|[¹²³ᵃᵇᶜ])|\[([a-zA-Z0-9*†‡]+)\]|([a-zA-Z]|\d{1,2})[.):])\s*(.+)$/u
  for (const raw of lines) {
    const trimmed = raw.trim()
    const m = trimmed.match(prefixRe)
    if (!m) continue
    const marker = normalizeFootnoteMarker(m[1] ?? m[2] ?? m[3])
    const body = m[4].trim()
    map.set(marker, {
      marker,
      text: body,
      isConditional: CONDITIONAL_RE.test(body)
    })
  }
  return map
}

function parseUnit(raw: string | undefined): TimepointUnit {
  const s = (raw ?? 'days').toLowerCase()
  if (s.startsWith('min')) return 'MINUTES'
  if (s.startsWith('h')) return 'HOURS'
  if (s.startsWith('w')) return 'WEEKS'
  if (s.startsWith('mo')) return 'MONTHS'
  if (s.startsWith('c')) return 'CYCLES'
  return 'DAYS'
}

function detectAnchor(text: string): TimepointAnchorEvent {
  if (/randomi[sz]ation/i.test(text)) return 'RANDOMIZATION'
  if (/first\s+dose|initial\s+dose/i.test(text)) return 'FIRST_DOSE'
  if (/dosing|dose\s+administration|pre[-\s]?dose|post[-\s]?dose/i.test(text))
    return 'DOSE_ADMINISTRATION'
  if (/cycle\s*\d+|c\d+d\d+/i.test(text)) return 'CYCLE_START'
  if (/\beot\b|end\s+of\s+treatment/i.test(text)) return 'END_OF_TREATMENT'
  if (/follow[-\s]?up/i.test(text)) return 'FOLLOW_UP'
  if (/screening/i.test(text)) return 'SCREENING'
  if (/enrollment/i.test(text)) return 'ENROLLMENT'
  return 'UNSPECIFIED_ANCHOR'
}

export function parseTimepointExpression(
  visitLabel: string,
  rawText: string,
  boundFootnotes: readonly BoundFootnote[] = []
): TimepointExpression {
  const anchorEvent = detectAnchor(`${visitLabel} ${rawText}`)
  let direction: TimepointDirection = 'AT'
  let nominalOffset = 0
  let windowLower: number | undefined
  let windowUpper: number | undefined
  let unit: TimepointUnit = 'DAYS'

  // Pattern A: "within 48 hours before dosing" / "within 28 days prior to randomization"
  const withinBefore = rawText.match(
    /within\s+(\d+(?:\.\d+)?)\s*(minutes?|hours?|hrs?|days?|weeks?)\s+(?:before|prior\s+to)/i
  )
  if (withinBefore) {
    const span = Number.parseFloat(withinBefore[1])
    unit = parseUnit(withinBefore[2])
    direction = 'BEFORE'
    nominalOffset = -span
    windowLower = -span
    windowUpper = 0
  } else {
    // Pattern B: "Day -28 to -1"
    const negRange = rawText.match(/Days?\s*(-\d+)\s*(?:to|–)\s*(-\d+)/i)
    if (negRange) {
      direction = 'BEFORE'
      windowLower = Number.parseInt(negRange[1], 10)
      windowUpper = Number.parseInt(negRange[2], 10)
      nominalOffset = windowLower
      unit = 'DAYS'
    } else {
      // Pattern C: "Day 14 ± 2 days" or "C1D1 (±3 days)" or "Day 28 (-2/+4 days)"
      const dayMatch = rawText.match(/(?:C\d+)?D(?:ay)?\s*([+-]?\d+)/i)
      if (dayMatch) {
        nominalOffset = Number.parseInt(dayMatch[1], 10)
      }
      const symWin = rawText.match(
        /(?:±|\+\/-)\s*(\d+(?:\.\d+)?)\s*(minutes?|hours?|hrs?|days?|weeks?)?/i
      )
      const asymWin = rawText.match(
        /\(\s*([+-]\d+)\s*\/\s*([+-]\d+)\s*(minutes?|hours?|hrs?|days?|weeks?)?\s*\)/i
      )
      if (symWin) {
        const w = Number.parseFloat(symWin[1])
        unit = parseUnit(symWin[2])
        direction = 'BIDIRECTIONAL'
        windowLower = -w
        windowUpper = w
      } else if (asymWin) {
        windowLower = Number.parseInt(asymWin[1], 10)
        windowUpper = Number.parseInt(asymWin[2], 10)
        unit = parseUnit(asymWin[3])
        direction = 'BIDIRECTIONAL'
      } else if (/after|post[-\s]?dose/i.test(rawText)) {
        direction = 'AFTER'
        const afterMatch = rawText.match(
          /(\d+(?:\.\d+)?)\s*(minutes?|hours?|hrs?|days?|weeks?)\s+(?:after|post)/i
        )
        if (afterMatch) {
          nominalOffset = Number.parseFloat(afterMatch[1])
          unit = parseUnit(afterMatch[2])
        }
      }
    }
  }

  const cycleMatch = `${visitLabel} ${rawText}`.match(
    /\b(C\d+D\d+|Cycle\s*\d+\s*Day\s*\d+|Q\d+W)\b/i
  )
  const footnoteTexts = boundFootnotes.map((f) => `${f.marker}: ${f.text}`)
  const isConditional = boundFootnotes.some((f) => f.isConditional) || CONDITIONAL_RE.test(rawText)

  return {
    rawText,
    visitLabel,
    anchorEvent,
    direction,
    nominalOffset,
    windowLower,
    windowUpper,
    unit,
    cyclePattern: cycleMatch ? cycleMatch[1] : undefined,
    isConditional,
    conditionText: isConditional ? footnoteTexts.join(' | ') || rawText : undefined,
    footnoteTexts
  }
}
