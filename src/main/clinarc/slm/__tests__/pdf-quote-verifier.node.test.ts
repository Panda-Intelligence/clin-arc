import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizePdfQuoteText, verifyVerbatimPdfQuote } from '../pdf-quote-verifier.ts'

test('verifyVerbatimPdfQuote matches raw substrings as tier raw', () => {
  const src = 'Inclusion Criteria: Male or female patients aged >= 18 years.'
  const res = verifyVerbatimPdfQuote('patients aged >= 18 years', src)
  assert.deepEqual(res, { verified: true, matchKind: 'raw' })
})

test('verifyVerbatimPdfQuote normalizes pypdf line wraps, NBSP, soft hyphens, ligatures, page markers, and Unicode comparators', () => {
  const noisyPdf =
    '[PAGE 19]\n5.1\u00a0 Inclusion Criteria \n' +
    '1. Histologically con\ufb01rmed disease in patients \n' +
    '[PAGE 20]\naged\u00a0\n≥ 18 years and ECOG perfor\u00admance status 0\u20131.'

  const r1 = verifyVerbatimPdfQuote(
    'Histologically confirmed disease in patients aged >= 18 years',
    noisyPdf
  )
  assert.deepEqual(r1, { verified: true, matchKind: 'pdf_ws_norm' })

  const r2 = verifyVerbatimPdfQuote('ECOG performance status 0-1', noisyPdf)
  assert.deepEqual(r2, { verified: true, matchKind: 'pdf_ws_norm' })
})

test('verifyVerbatimPdfQuote joins cross-line hyphenated PDF word splits while preserving real compound hyphens', () => {
  const splitPdf =
    '3. Adequate renal function defined as serum creati-\n' +
    'nine ≤ 1.5 mg/dL or post-prostatectomy PSA < 0.2 ng/mL.'

  const rSplit = verifyVerbatimPdfQuote('serum creatinine <= 1.5 mg/dL', splitPdf)
  assert.deepEqual(rSplit, { verified: true, matchKind: 'pdf_dehyphen_norm' })

  const rCompound = verifyVerbatimPdfQuote('post-prostatectomy PSA < 0.2 ng/mL', splitPdf)
  assert.deepEqual(rCompound, { verified: true, matchKind: 'raw' })
})

test('verifyVerbatimPdfQuote fails closed on numeric, comparator, lexical, and short-noise hallucinations', () => {
  const src = '1. Male or female patients aged \n≥ 18 years with serum creati-\nnine <= 1.5 mg/dL.'

  // Numeric mutation (1.5 -> 2.5)
  assert.deepEqual(verifyVerbatimPdfQuote('serum creatinine <= 2.5 mg/dL', src), {
    verified: false,
    matchKind: 'unmatched'
  })

  // Comparator mutation (>= -> <=)
  assert.deepEqual(verifyVerbatimPdfQuote('patients aged <= 18 years', src), {
    verified: false,
    matchKind: 'unmatched'
  })

  // Lexical substitution (serum -> plasma)
  assert.deepEqual(verifyVerbatimPdfQuote('plasma creatinine <= 1.5 mg/dL', src), {
    verified: false,
    matchKind: 'unmatched'
  })

  // Empty / ultra-short strings
  assert.deepEqual(verifyVerbatimPdfQuote('', src), {
    verified: false,
    matchKind: 'unmatched'
  })
  assert.deepEqual(verifyVerbatimPdfQuote('>=', 'patients \n≥ 18'), {
    verified: false,
    matchKind: 'unmatched'
  })
})

test('normalizePdfQuoteText strips zero-width characters and collapses arbitrary whitespace', () => {
  assert.equal(
    normalizePdfQuoteText('  ANC\u200b \r\n  ≥   1.5\u00a0x\n10^9/L  '),
    'ANC >= 1.5 x 10^9/L'
  )
})
