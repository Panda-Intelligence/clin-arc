import type {
  OcrPageText,
  PdfBoundingBox,
  PositionedTextSpan
} from '../parser/pdf-flate-layout-parser.ts'
import { readScannedPdfPages } from '../parser/pdf-flate-layout-parser.ts'
import {
  encodeGrayPng,
  rasterizeScannedPage,
  removeRuledLines,
  rotateRaster,
  type GrayRaster
} from './page-raster.ts'

/** One recognised word, in raster pixels (y down). */
export interface OcrWord {
  readonly text: string
  /** 0–100. */
  readonly confidence: number
  readonly bbox: { x0: number; y0: number; x1: number; y1: number }
  /** Height of the text line the word sits on, in pixels. */
  readonly lineHeight: number
}

/** An OCR engine that runs entirely on this computer. */
export interface OfflineOcrEngine {
  recognize(png: Buffer): Promise<readonly OcrWord[]>
  dispose(): Promise<void>
}

export interface ScannedPdfOcrResult {
  readonly pages: ReadonlyMap<number, OcrPageText>
  /** Scanned pages that could not be read, with the reason (e.g. an unsupported image encoding). */
  readonly unreadable: ReadonlyMap<number, string>
}

/** Below this mean confidence the page is also tried rotated (sideways scans of landscape SoAs). */
const TRY_ROTATION_BELOW = 0.6

function meanConfidence(words: readonly OcrWord[]): number {
  let weighted = 0
  let chars = 0
  for (const w of words) {
    const n = w.text.length
    weighted += (w.confidence / 100) * n
    chars += n
  }
  return chars === 0 ? 0 : weighted / chars
}

/**
 * Tesseract reads text printed sideways (a landscape table on a portrait scan) but reports each
 * word as a tall box. Such a page has to be rotated before its layout can be used.
 */
function mostlyVertical(words: readonly OcrWord[]): boolean {
  let vertical = 0
  let horizontal = 0
  for (const w of words) {
    if (w.text.trim().length < 3) continue
    const width = w.bbox.x1 - w.bbox.x0
    const height = w.bbox.y1 - w.bbox.y0
    if (height > width * 1.3) vertical += 1
    else horizontal += 1
  }
  return vertical > horizontal && vertical >= 5
}

/** Table rules and speckle read as text; they carry no meaning. */
function isNoise(w: OcrWord): boolean {
  const t = w.text.trim()
  if (!t) return true
  if (/^[|_\-—–=~.,:;'"`^°*]+$/.test(t) && !/^\*{1,3}$/.test(t)) return true
  return w.confidence < 20 && !/[A-Za-z0-9]{2,}/.test(t) && !/^[Xx✓]$/.test(t)
}

/** Converts raster words to page spans (points, y up) in the orientation they were read. */
export function ocrWordsToSpans(
  words: readonly OcrWord[],
  pageNumber: number,
  scale: number,
  rasterHeight: number
): PositionedTextSpan[] {
  const heightPt = rasterHeight / scale
  return words
    .filter((w) => !isNoise(w))
    .map((w) => {
      const bbox: PdfBoundingBox = [
        w.bbox.x0 / scale,
        heightPt - w.bbox.y1 / scale,
        w.bbox.x1 / scale,
        heightPt - w.bbox.y0 / scale
      ]
      // A text line's box spans ascenders to descenders, about 1.2 times the font size.
      const lineFont = w.lineHeight / scale / 1.2
      const ownFont = (w.bbox.y1 - w.bbox.y0) / scale / 1.05
      // Short raised words much smaller than their line are superscript footnote markers.
      const fontSize =
        w.text.length <= 4 && ownFont < lineFont * 0.7
          ? Math.max(3, ownFont)
          : Math.max(4, lineFont)
      return { pageNumber, text: w.text, bbox, fontSize, angle: 0 as const, fromOcr: true as const }
    })
}

/**
 * Finds the scanned pages of a PDF (no text layer, only images), renders them and reads them with
 * the given offline OCR engine. Pages are read in display orientation; a page that reads poorly is
 * also tried at 90 and 270 degrees and the best reading is kept.
 */
export async function recognizeScannedPdf(
  buf: Buffer,
  engine: OfflineOcrEngine,
  options?: {
    readonly maxPages?: number
    readonly signal?: AbortSignal
    /** Called before each scanned page is read, with its 1-based position among them. */
    readonly onPage?: (position: number, total: number) => void
  }
): Promise<ScannedPdfOcrResult> {
  const pages = new Map<number, OcrPageText>()
  const unreadable = new Map<number, string>()
  const scanned = readScannedPdfPages(buf).slice(0, options?.maxPages ?? 400)
  for (const [index, page] of scanned.entries()) {
    if (options?.signal?.aborted) break
    options?.onPage?.(index + 1, scanned.length)
    const { raster: rendered, unsupported } = rasterizeScannedPage(page)
    if (!rendered) {
      unreadable.set(
        page.pageNumber,
        `Unsupported image encoding (${[...new Set(unsupported)].join(', ')})`
      )
      continue
    }
    const read = async (
      r: GrayRaster
    ): Promise<{ words: readonly OcrWord[]; raster: GrayRaster }> => ({
      words: await engine.recognize(encodeGrayPng(r)),
      raster: r
    })
    const raster = { ...rendered, ...removeRuledLines(rendered) }
    let best = await read(raster)
    if (meanConfidence(best.words) < TRY_ROTATION_BELOW || mostlyVertical(best.words)) {
      for (const degrees of [90, 270] as const) {
        const candidate = await read(rotateRaster(raster, degrees))
        const better =
          (mostlyVertical(best.words) && !mostlyVertical(candidate.words)) ||
          meanConfidence(candidate.words) > meanConfidence(best.words) + 0.1
        if (better && meanConfidence(candidate.words) >= meanConfidence(best.words) - 0.05) {
          best = candidate
        }
      }
    }
    const spans = ocrWordsToSpans(best.words, page.pageNumber, raster.scale, best.raster.height)
    if (spans.length === 0) {
      unreadable.set(page.pageNumber, 'No text recognised')
      continue
    }
    pages.set(page.pageNumber, { spans, confidence: meanConfidence(best.words) })
  }
  return { pages, unreadable }
}
