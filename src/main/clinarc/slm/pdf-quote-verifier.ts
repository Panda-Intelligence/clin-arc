// Deterministic, fail-closed verbatim quote grounding verifier for raw and PDF-extracted clinical prose.
// Handles pypdf / PDF layout extraction artifacts (' \n', NBSP \u00a0, soft hyphens \u00ad,
// cross-line hyphenated word wraps 'creati-\nnine', [PAGE k] markers, NFKC ligatures 'ﬁ'/'ﬂ',
// typographic quotes/dashes, and Unicode math comparators '≥'/'≤') without fuzzy edit distance.

export type QuoteMatchKind = 'raw' | 'pdf_ws_norm' | 'pdf_dehyphen_norm' | 'unmatched'

export interface QuoteVerificationResult {
  readonly verified: boolean
  readonly matchKind: QuoteMatchKind
}

export interface NormalizePdfQuoteOptions {
  readonly dehyphenateLinebreaks?: boolean
}

export interface VerifyPdfQuoteOptions {
  readonly minRawLength?: number
  readonly minNormalizedLength?: number
}

export function normalizePdfQuoteText(
  text: string,
  options: NormalizePdfQuoteOptions = {}
): string {
  if (!text) return ''

  let s = text
    .replace(/\u00ad/g, '')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\[PAGE\s+\d+\]/gi, ' ')

  if (options.dehyphenateLinebreaks) {
    s = s.replace(/([A-Za-z])-\s*\r?\n\s*([a-z])/g, '$1$2')
  }

  s = s
    .normalize('NFKC')
    .replace(/[\u2018\u2019\u2032]/g, "'")
    .replace(/[\u201c\u201d\u2033]/g, '"')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2212]/g, '-')
    .replace(/≥/g, '>=')
    .replace(/≤/g, '<=')
    .replace(/\s+/g, ' ')
    .trim()

  return s
}

export function verifyVerbatimPdfQuote(
  quote: string,
  source: string,
  options: VerifyPdfQuoteOptions = {}
): QuoteVerificationResult {
  if (typeof quote !== 'string' || typeof source !== 'string') {
    return { verified: false, matchKind: 'unmatched' }
  }

  const minRaw = options.minRawLength ?? 2
  const minNorm = options.minNormalizedLength ?? 4

  const qRaw = quote.trim()
  if (qRaw.length < minRaw) {
    return { verified: false, matchKind: 'unmatched' }
  }

  if (source.includes(qRaw)) {
    return { verified: true, matchKind: 'raw' }
  }

  const qNorm = normalizePdfQuoteText(qRaw, { dehyphenateLinebreaks: false })
  if (qNorm.length < minNorm) {
    return { verified: false, matchKind: 'unmatched' }
  }

  const srcNorm = normalizePdfQuoteText(source, { dehyphenateLinebreaks: false })
  if (srcNorm.includes(qNorm)) {
    return { verified: true, matchKind: 'pdf_ws_norm' }
  }

  const srcDehyp = normalizePdfQuoteText(source, { dehyphenateLinebreaks: true })
  const qDehyp = normalizePdfQuoteText(qRaw, { dehyphenateLinebreaks: true })
  if (qDehyp.length >= minNorm && srcDehyp.includes(qDehyp)) {
    return { verified: true, matchKind: 'pdf_dehyphen_norm' }
  }

  return { verified: false, matchKind: 'unmatched' }
}
