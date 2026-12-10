import { inflateRawSync, inflateSync } from 'node:zlib'
import type { RawSectionInput, RawTablePageSlice } from './document-parser.ts'
import { collectFootnoteBlock, detectMarkGridTable } from './soa-mark-grid.ts'

// Real multi-page PDF /FlateDecode + Predictor + /ToUnicode CMap + Form XObject + spatial SoA table parser (MVP-1).
// Pure TypeScript + Node built-in zlib (zero AGPL / PyMuPDF dependencies).

export type PdfBoundingBox = readonly [number, number, number, number]

export interface OfflineOcrRecognizedLine {
  readonly text: string
  readonly bbox?: PdfBoundingBox
}

export interface OfflineOcrPageProvider {
  recognizePage(input: {
    readonly pageNumber: number
    readonly pageImageStreams: readonly Buffer[]
  }): {
    readonly lines: readonly OfflineOcrRecognizedLine[]
    readonly confidence: number
  }
}

export interface PositionedTextSpan {
  readonly pageNumber: number
  readonly text: string
  readonly bbox: PdfBoundingBox
  readonly fontSize: number
  /** Baseline direction in degrees, rounded to a quarter turn (0 = left to right). */
  readonly angle?: 0 | 90 | 180 | 270
  /** Recognised by OCR from a scanned page; its font size is an estimate from the line height. */
  readonly fromOcr?: true
}

interface PdfObjectEntry {
  readonly objNum: number
  readonly dictText: string
  readonly rawStream?: Buffer
  readonly decodedStream?: Buffer
}

interface FontToUnicodeCMap {
  readonly prefersTwoByteCodes: boolean
  readonly map: ReadonlyMap<number, string>
  /** Glyph advance widths in 1/1000 em by character code, from /Widths or a CIDFont /W array. */
  readonly widths?: ReadonlyMap<number, number>
  readonly defaultWidth?: number
  /** Type0 fonts take two-byte codes even without a ToUnicode map. */
  readonly twoByteCodes?: boolean
}

interface FormXObjectEntry {
  readonly matrix: Matrix2D
  readonly dictText: string
  readonly contentLatin: string
  readonly fonts: ReadonlyMap<string, FontToUnicodeCMap>
}

type Matrix2D = [number, number, number, number, number, number]

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function multiplyMatrix(m1: Matrix2D, m2: Matrix2D): Matrix2D {
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5]
  ]
}

function decodeAsciiHex(buf: Buffer): Buffer {
  const hex = buf.toString('latin1').replace(/\s+/g, '').replace(/>.*$/, '')
  const padded = hex.length % 2 === 1 ? `${hex}0` : hex
  return Buffer.from(padded, 'hex')
}

function inflatePdfBuffer(raw: Buffer): Buffer | undefined {
  try {
    return inflateSync(raw)
  } catch {
    try {
      return inflateRawSync(raw)
    } catch {
      return undefined
    }
  }
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

function applyPngPredictor(data: Buffer, dictText: string): Buffer {
  const predMatch = dictText.match(/\/Predictor\s+(\d+)/)
  if (!predMatch) return data
  const predictor = Number.parseInt(predMatch[1], 10)
  if (predictor < 10 || predictor > 15) return data

  const columns = Math.max(1, Number.parseInt(dictText.match(/\/Columns\s+(\d+)/)?.[1] ?? '1', 10))
  const colors = Math.max(1, Number.parseInt(dictText.match(/\/Colors\s+(\d+)/)?.[1] ?? '1', 10))
  const bpc = Math.max(
    1,
    Number.parseInt(dictText.match(/\/BitsPerComponent\s+(\d+)/)?.[1] ?? '8', 10)
  )
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8))
  const rowBytes = Math.ceil((columns * colors * bpc) / 8)
  const stride = rowBytes + 1
  if (stride <= 1 || data.length < stride) return data

  const rowCount = Math.floor(data.length / stride)
  const out = Buffer.alloc(rowCount * rowBytes)
  let prevRow: Buffer = Buffer.alloc(rowBytes, 0)

  for (let r = 0; r < rowCount; r += 1) {
    const filterType = data[r * stride]
    const curRow = Buffer.alloc(rowBytes)
    const srcBase = r * stride + 1
    for (let x = 0; x < rowBytes; x += 1) {
      const rawByte = data[srcBase + x]
      const left = x >= bpp ? curRow[x - bpp] : 0
      const up = prevRow[x]
      const upLeft = x >= bpp ? prevRow[x - bpp] : 0
      if (filterType === 1) {
        curRow[x] = (rawByte + left) & 0xff
      } else if (filterType === 2) {
        curRow[x] = (rawByte + up) & 0xff
      } else if (filterType === 3) {
        curRow[x] = (rawByte + Math.floor((left + up) / 2)) & 0xff
      } else if (filterType === 4) {
        curRow[x] = (rawByte + paethPredictor(left, up, upLeft)) & 0xff
      } else {
        curRow[x] = rawByte
      }
    }
    curRow.copy(out, r * rowBytes)
    prevRow = curRow
  }
  return out
}

function decodePdfStream(dictText: string, rawStream: Buffer): Buffer {
  const hasAsciiHex = /\/ASCIIHexDecode\b|\/AHx\b/.test(dictText)
  const hasFlate = /\/FlateDecode\b|\/Fl\b/.test(dictText)
  let current = rawStream
  if (hasAsciiHex) {
    current = decodeAsciiHex(current)
  }
  if (hasFlate) {
    const inflated = inflatePdfBuffer(current)
    if (inflated) {
      return applyPngPredictor(inflated, dictText)
    }
  }
  return current
}

function parsePdfObjects(buf: Buffer): Map<number, PdfObjectEntry> {
  const latin = buf.toString('latin1')
  const map = new Map<number, PdfObjectEntry>()
  const objHeaderRe = /(?:^|[\r\n\s])(\d+)\s+(\d+)\s+obj\b/g
  let m: RegExpExecArray | null

  while ((m = objHeaderRe.exec(latin)) !== null) {
    const objNum = Number.parseInt(m[1], 10)
    const bodyStart = m.index + m[0].length
    const endObjIdx = latin.indexOf('endobj', bodyStart)
    if (endObjIdx === -1) continue

    const sliceLatin = latin.slice(bodyStart, endObjIdx)
    const streamMatch = /\bstream(?:\r\n|\n|\r)/.exec(sliceLatin)
    if (!streamMatch) {
      map.set(objNum, { objNum, dictText: sliceLatin })
      continue
    }

    const dictText = sliceLatin.slice(0, streamMatch.index)
    const streamDataStart = bodyStart + streamMatch.index + streamMatch[0].length

    let streamDataEnd = -1
    const directLenMatch = dictText.match(/\/Length\s+(\d+)(?!\s+\d+\s+R)\b/)
    if (directLenMatch) {
      const explicitLen = Number.parseInt(directLenMatch[1], 10)
      const candidateEnd = streamDataStart + explicitLen
      if (
        candidateEnd <= endObjIdx &&
        latin.slice(candidateEnd, candidateEnd + 16).includes('endstream')
      ) {
        streamDataEnd = candidateEnd
      }
    }
    if (streamDataEnd === -1) {
      const relEndStream = sliceLatin.lastIndexOf('endstream')
      if (relEndStream > streamMatch.index) {
        streamDataEnd = bodyStart + relEndStream
        if (buf[streamDataEnd - 1] === 0x0a) {
          streamDataEnd -= 1
          if (buf[streamDataEnd - 1] === 0x0d) streamDataEnd -= 1
        } else if (buf[streamDataEnd - 1] === 0x0d) {
          streamDataEnd -= 1
        }
      }
    }

    if (streamDataEnd > streamDataStart) {
      const rawStream = buf.subarray(streamDataStart, streamDataEnd)
      const decodedStream = decodePdfStream(dictText, rawStream)
      map.set(objNum, { objNum, dictText, rawStream, decodedStream })
    } else {
      map.set(objNum, { objNum, dictText: sliceLatin })
    }
  }

  // Unpack PDF 1.5+ compressed Object Streams (/Type /ObjStm)
  for (const entry of Array.from(map.values())) {
    if (!/\/Type\s*\/ObjStm\b/.test(entry.dictText) || !entry.decodedStream) continue
    const nMatch = entry.dictText.match(/\/N\s+(\d+)/)
    const firstMatch = entry.dictText.match(/\/First\s+(\d+)/)
    if (!nMatch || !firstMatch) continue
    const count = Number.parseInt(nMatch[1], 10)
    const firstOffset = Number.parseInt(firstMatch[1], 10)
    const unpacked = entry.decodedStream.toString('latin1')
    const headerTokens = unpacked
      .slice(0, firstOffset)
      .trim()
      .split(/\s+/)
      .map((t) => Number.parseInt(t, 10))
    const pairs: Array<{ id: number; offset: number }> = []
    for (let i = 0; i + 1 < headerTokens.length && pairs.length < count; i += 2) {
      if (Number.isFinite(headerTokens[i]) && Number.isFinite(headerTokens[i + 1])) {
        pairs.push({ id: headerTokens[i], offset: firstOffset + headerTokens[i + 1] })
      }
    }
    for (let i = 0; i < pairs.length; i += 1) {
      const start = pairs[i].offset
      const end = i + 1 < pairs.length ? pairs[i + 1].offset : unpacked.length
      if (!map.has(pairs[i].id) && end > start) {
        map.set(pairs[i].id, {
          objNum: pairs[i].id,
          dictText: unpacked.slice(start, end)
        })
      }
    }
  }

  return map
}

function decodeUtf16BeHex(hex: string): string {
  const clean = hex.replace(/\s+/g, '')
  if (!clean) return ''
  if (clean.length <= 2) {
    return String.fromCharCode(Number.parseInt(clean, 16))
  }
  const padded =
    clean.length % 4 === 0 ? clean : clean.padStart(Math.ceil(clean.length / 4) * 4, '0')
  let out = ''
  for (let i = 0; i + 3 < padded.length; i += 4) {
    out += String.fromCharCode(Number.parseInt(padded.slice(i, i + 4), 16))
  }
  return out
}

function parseToUnicodeCMap(cmapLatin: string): FontToUnicodeCMap {
  const map = new Map<number, string>()
  let twoByteCount = 0
  let oneByteCount = 0

  for (const block of cmapLatin.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of block[1].matchAll(/<([0-9A-Fa-f\s]+)>\s*<([0-9A-Fa-f\s]+)>/g)) {
      const srcClean = pair[1].replace(/\s+/g, '')
      const code = Number.parseInt(srcClean, 16)
      if (!Number.isFinite(code)) continue
      if (srcClean.length >= 4) twoByteCount += 1
      else oneByteCount += 1
      map.set(code, decodeUtf16BeHex(pair[2]))
    }
  }

  for (const block of cmapLatin.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    const body = block[1]
    // Array form: <start> <end> [<dst1> <dst2> ...]
    for (const arrRange of body.matchAll(
      /<([0-9A-Fa-f\s]+)>\s*<([0-9A-Fa-f\s]+)>\s*\[([\s\S]*?)\]/g
    )) {
      const startClean = arrRange[1].replace(/\s+/g, '')
      const start = Number.parseInt(startClean, 16)
      const end = Number.parseInt(arrRange[2].replace(/\s+/g, ''), 16)
      const targets = Array.from(arrRange[3].matchAll(/<([0-9A-Fa-f\s]+)>/g)).map((m) =>
        decodeUtf16BeHex(m[1])
      )
      if (startClean.length >= 4) twoByteCount += 1
      else oneByteCount += 1
      for (let c = start; c <= end && c - start < targets.length; c += 1) {
        map.set(c, targets[c - start])
      }
    }

    // Scalar offset form: <start> <end> <dstStart>
    const withoutArrays = body.replace(
      /<([0-9A-Fa-f\s]+)>\s*<([0-9A-Fa-f\s]+)>\s*\[[\s\S]*?\]/g,
      ''
    )
    for (const seqRange of withoutArrays.matchAll(
      /<([0-9A-Fa-f\s]+)>\s*<([0-9A-Fa-f\s]+)>\s*<([0-9A-Fa-f\s]+)>/g
    )) {
      const startClean = seqRange[1].replace(/\s+/g, '')
      const start = Number.parseInt(startClean, 16)
      const end = Number.parseInt(seqRange[2].replace(/\s+/g, ''), 16)
      const dstBase = decodeUtf16BeHex(seqRange[3])
      if (!dstBase || !Number.isFinite(start) || !Number.isFinite(end)) continue
      if (startClean.length >= 4) twoByteCount += 1
      else oneByteCount += 1
      const baseCp = dstBase.charCodeAt(dstBase.length - 1)
      const prefix = dstBase.slice(0, -1)
      for (let c = start; c <= end && c - start <= 1024; c += 1) {
        map.set(c, `${prefix}${String.fromCharCode(baseCp + (c - start))}`)
      }
    }
  }

  return {
    prefersTwoByteCodes: twoByteCount >= oneByteCount && twoByteCount > 0,
    map
  }
}

function resolveRefBody(
  fragment: string,
  key: string,
  objects: Map<number, PdfObjectEntry>
): string | undefined {
  const keyAt = fragment.search(new RegExp(`/${key}(?![A-Za-z0-9])`))
  if (keyAt === -1) return undefined
  const rest = fragment.slice(keyAt + key.length + 1)
  const open = rest.match(/^\s*\[/)
  if (open) {
    // Arrays nest (a CIDFont /W holds sub-arrays), so match brackets rather than the first "]".
    let depth = 0
    for (let i = open[0].length - 1; i < rest.length; i += 1) {
      if (rest[i] === '[') depth += 1
      else if (rest[i] === ']') {
        depth -= 1
        if (depth === 0) return rest.slice(open[0].length - 1, i + 1)
      }
    }
    return undefined
  }
  const ref = rest.match(/^\s*(\d+)\s+\d+\s+R\b/)
  return ref ? objects.get(Number.parseInt(ref[1], 10))?.dictText : undefined
}

function numbersIn(text: string): number[] {
  return [...text.matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => Number.parseFloat(m[0]))
}

/** Parses a CIDFont /W array: `c [w1 w2 ...]` and `cFirst cLast w` entries. */
export function parseCidWidths(wText: string): Map<number, number> {
  const widths = new Map<number, number>()
  const tokens = [...wText.matchAll(/\[|\]|-?\d+(?:\.\d+)?/g)].map((m) => m[0])
  let i = tokens[0] === '[' ? 1 : 0
  while (i < tokens.length && tokens[i] !== ']') {
    const first = Number.parseFloat(tokens[i])
    if (tokens[i + 1] === '[') {
      let code = first
      i += 2
      while (i < tokens.length && tokens[i] !== ']') {
        widths.set(code, Number.parseFloat(tokens[i]))
        code += 1
        i += 1
      }
      i += 1
    } else {
      const last = Number.parseFloat(tokens[i + 1])
      const w = Number.parseFloat(tokens[i + 2])
      if (!Number.isFinite(last) || !Number.isFinite(w) || last - first > 65535) break
      for (let c = first; c <= last; c += 1) widths.set(c, w)
      i += 3
    }
  }
  return widths
}

function readFontMetrics(
  fontDict: string,
  objects: Map<number, PdfObjectEntry>
): { widths: Map<number, number>; defaultWidth?: number; twoByteCodes: boolean } {
  if (/\/Subtype\s*\/Type0\b/.test(fontDict)) {
    const descendants = resolveRefBody(fontDict, 'DescendantFonts', objects) ?? ''
    const cidRef = descendants.match(/(\d+)\s+\d+\s+R\b/)
    const cidDict = cidRef
      ? (objects.get(Number.parseInt(cidRef[1], 10))?.dictText ?? '')
      : descendants
    const w = resolveRefBody(cidDict, 'W', objects)
    const dw = cidDict.match(/\/DW\s+(-?\d+(?:\.\d+)?)/)
    return {
      widths: w ? parseCidWidths(w) : new Map(),
      defaultWidth: dw ? Number.parseFloat(dw[1]) : 1000,
      twoByteCodes: true
    }
  }
  const widths = new Map<number, number>()
  const firstChar = fontDict.match(/\/FirstChar\s+(\d+)/)
  const list = resolveRefBody(fontDict, 'Widths', objects)
  if (firstChar && list) {
    numbersIn(list).forEach((w, k) => widths.set(Number.parseInt(firstChar[1], 10) + k, w))
  }
  const descriptorRef = fontDict.match(/\/FontDescriptor\s+(\d+)\s+\d+\s+R\b/)
  const descriptor = descriptorRef
    ? objects.get(Number.parseInt(descriptorRef[1], 10))?.dictText
    : ''
  const missing = descriptor?.match(/\/MissingWidth\s+(\d+(?:\.\d+)?)/)
  return {
    widths,
    defaultWidth: missing ? Number.parseFloat(missing[1]) : undefined,
    twoByteCodes: false
  }
}

function resolveFontsFromScope(
  scopeText: string,
  objects: Map<number, PdfObjectEntry>
): Map<string, FontToUnicodeCMap> {
  const fonts = new Map<string, FontToUnicodeCMap>()
  let expandedFontScope = scopeText

  for (const fontDictRef of scopeText.matchAll(/\/Font\s+(\d+)\s+\d+\s+R\b/g)) {
    const fObj = objects.get(Number.parseInt(fontDictRef[1], 10))
    if (fObj) expandedFontScope += `\n${fObj.dictText}`
  }

  for (const fm of expandedFontScope.matchAll(/\/([A-Za-z0-9_.+-]+)\s+(\d+)\s+\d+\s+R\b/g)) {
    const fontName = fm[1]
    const fontObj = objects.get(Number.parseInt(fm[2], 10))
    if (!fontObj || !/\/Type\s*\/Font\b|\/ToUnicode\b/.test(fontObj.dictText)) continue
    let parsedCMap: FontToUnicodeCMap = { prefersTwoByteCodes: false, map: new Map() }
    const toUniMatch = fontObj.dictText.match(/\/ToUnicode\s+(\d+)\s+\d+\s+R\b/)
    const cmapObj = toUniMatch ? objects.get(Number.parseInt(toUniMatch[1], 10)) : undefined
    if (cmapObj?.decodedStream) {
      parsedCMap = parseToUnicodeCMap(cmapObj.decodedStream.toString('latin1'))
    }
    const metrics = readFontMetrics(fontObj.dictText, objects)
    if (parsedCMap.map.size > 0 || metrics.widths.size > 0) {
      fonts.set(fontName, { ...parsedCMap, ...metrics })
    }
  }

  return fonts
}

function resolveFormXObjectsFromScope(
  scopeText: string,
  objects: Map<number, PdfObjectEntry>
): Map<string, FormXObjectEntry> {
  const forms = new Map<string, FormXObjectEntry>()
  let expandedScope = scopeText
  for (const xRef of scopeText.matchAll(/\/XObject\s+(\d+)\s+\d+\s+R\b/g)) {
    const xObj = objects.get(Number.parseInt(xRef[1], 10))
    if (xObj) expandedScope += `\n${xObj.dictText}`
  }

  for (const xm of expandedScope.matchAll(/\/([A-Za-z0-9_.+-]+)\s+(\d+)\s+\d+\s+R\b/g)) {
    const name = xm[1]
    const obj = objects.get(Number.parseInt(xm[2], 10))
    if (!obj || !/\/Subtype\s*\/Form\b/.test(obj.dictText) || !obj.decodedStream) continue
    let matrix: Matrix2D = [1, 0, 0, 1, 0, 0]
    const matMatch = obj.dictText.match(
      /\/Matrix\s*\[\s*([+-]?\d*\.?\d+)\s+([+-]?\d*\.?\d+)\s+([+-]?\d*\.?\d+)\s+([+-]?\d*\.?\d+)\s+([+-]?\d*\.?\d+)\s+([+-]?\d*\.?\d+)\s*\]/
    )
    if (matMatch) {
      matrix = [
        Number.parseFloat(matMatch[1]),
        Number.parseFloat(matMatch[2]),
        Number.parseFloat(matMatch[3]),
        Number.parseFloat(matMatch[4]),
        Number.parseFloat(matMatch[5]),
        Number.parseFloat(matMatch[6])
      ]
    }
    forms.set(name, {
      matrix,
      dictText: obj.dictText,
      contentLatin: obj.decodedStream.toString('latin1'),
      fonts: resolveFontsFromScope(`${scopeText}\n${obj.dictText}`, objects)
    })
  }
  return forms
}

interface ResolvedPdfPage {
  readonly pageNumber: number
  /** [x0, y0, x1, y1] in PDF user space; inherited from the page tree. */
  readonly mediaBox: PdfBoundingBox
  /** Clockwise display rotation (/Rotate), normalised to 0, 90, 180 or 270. */
  readonly rotate: 0 | 90 | 180 | 270
  readonly resourceScope: string
  /** The content stream embeds images itself (BI … ID … EI). */
  readonly hasInlineImages: boolean
  readonly objNum: number
  readonly dictText: string
  readonly inheritedResources: string
  readonly contentStreamBuffers: readonly Buffer[]
  readonly imageStreams: readonly Buffer[]
  readonly fonts: ReadonlyMap<string, FontToUnicodeCMap>
  readonly formXObjects: ReadonlyMap<string, FormXObjectEntry>
}

function extractIndirectRefs(fragment: string): number[] {
  return Array.from(fragment.matchAll(/(\d+)\s+\d+\s+R\b/g)).map((m) => Number.parseInt(m[1], 10))
}

function resolvePdfPagesInOrder(objects: Map<number, PdfObjectEntry>): ResolvedPdfPage[] {
  let rootPagesObjNum: number | undefined
  for (const entry of objects.values()) {
    if (/\/Type\s*\/Catalog\b/.test(entry.dictText)) {
      const pm = entry.dictText.match(/\/Pages\s+(\d+)\s+\d+\s+R\b/)
      if (pm) {
        rootPagesObjNum = Number.parseInt(pm[1], 10)
        break
      }
    }
  }

  const orderedPageEntries: Array<{
    objNum: number
    dictText: string
    resources: string
    mediaBox?: string
    rotate?: string
  }> = []
  const boxOf = (dict: string): string | undefined => dict.match(/\/MediaBox\s*\[([^\]]*)\]/)?.[1]
  const rotateOf = (dict: string): string | undefined => dict.match(/\/Rotate\s+(-?\d+)/)?.[1]
  const visited = new Set<number>()

  const walkPagesNode = (
    objNum: number,
    inheritedResources: string,
    inheritedBox?: string,
    inheritedRotate?: string
  ): void => {
    if (visited.has(objNum)) return
    visited.add(objNum)
    const node = objects.get(objNum)
    if (!node) return

    let effectiveResources = inheritedResources
    const resRefMatch = node.dictText.match(/\/Resources\s+(\d+)\s+\d+\s+R\b/)
    if (resRefMatch) {
      const resObj = objects.get(Number.parseInt(resRefMatch[1], 10))
      if (resObj) effectiveResources = `${inheritedResources}\n${resObj.dictText}`
    } else if (/\/Resources\b/.test(node.dictText)) {
      effectiveResources = `${inheritedResources}\n${node.dictText}`
    }

    if (/\/Type\s*\/Pages\b/.test(node.dictText)) {
      let kidsText = ''
      const inlineKids = node.dictText.match(/\/Kids\s*\[([\s\S]*?)\]/)
      if (inlineKids) {
        kidsText = inlineKids[1]
      } else {
        const refKids = node.dictText.match(/\/Kids\s+(\d+)\s+\d+\s+R\b/)
        if (refKids) {
          kidsText = objects.get(Number.parseInt(refKids[1], 10))?.dictText ?? ''
        }
      }
      for (const childId of extractIndirectRefs(kidsText)) {
        walkPagesNode(
          childId,
          effectiveResources,
          boxOf(node.dictText) ?? inheritedBox,
          rotateOf(node.dictText) ?? inheritedRotate
        )
      }
      return
    }

    if (/\/Type\s*\/Page\b(?!s)/.test(node.dictText)) {
      orderedPageEntries.push({
        objNum,
        dictText: node.dictText,
        resources: effectiveResources,
        mediaBox: boxOf(node.dictText) ?? inheritedBox,
        rotate: rotateOf(node.dictText) ?? inheritedRotate
      })
    }
  }

  if (rootPagesObjNum !== undefined) {
    walkPagesNode(rootPagesObjNum, '')
  }

  if (orderedPageEntries.length === 0) {
    const fallbackPages = Array.from(objects.values())
      .filter((e) => /\/Type\s*\/Page\b(?!s)/.test(e.dictText))
      .sort((a, b) => a.objNum - b.objNum)
    for (const p of fallbackPages) {
      orderedPageEntries.push({ objNum: p.objNum, dictText: p.dictText, resources: p.dictText })
    }
  }

  return orderedPageEntries.map((pe, idx) => {
    const contentBuffers: Buffer[] = []
    const pageEntry = objects.get(pe.objNum)

    const arrayContents = pe.dictText.match(/\/Contents\s*\[([\s\S]*?)\]/)
    if (arrayContents) {
      for (const refId of extractIndirectRefs(arrayContents[1])) {
        const streamObj = objects.get(refId)
        if (streamObj?.decodedStream) contentBuffers.push(streamObj.decodedStream)
      }
    } else {
      const singleContent = pe.dictText.match(/\/Contents\s+(\d+)\s+\d+\s+R\b/)
      if (singleContent) {
        const refId = Number.parseInt(singleContent[1], 10)
        const streamObj = objects.get(refId)
        if (streamObj) {
          if (streamObj.decodedStream) {
            contentBuffers.push(streamObj.decodedStream)
          } else if (streamObj.dictText.includes('[')) {
            for (const subId of extractIndirectRefs(streamObj.dictText)) {
              const subStream = objects.get(subId)
              if (subStream?.decodedStream) contentBuffers.push(subStream.decodedStream)
            }
          }
        }
      } else if (pageEntry?.decodedStream) {
        contentBuffers.push(pageEntry.decodedStream)
      }
    }

    const imageStreams: Buffer[] = []
    const combinedResourceScope = `${pe.dictText}\n${pe.resources}`
    for (const refId of extractIndirectRefs(combinedResourceScope)) {
      const candidate = objects.get(refId)
      if (!candidate) continue
      if (/\/Subtype\s*\/Image\b/.test(candidate.dictText)) {
        imageStreams.push(candidate.decodedStream ?? candidate.rawStream ?? Buffer.alloc(0))
      } else if (/\/XObject\b/.test(candidate.dictText)) {
        for (const subId of extractIndirectRefs(candidate.dictText)) {
          const subObj = objects.get(subId)
          if (subObj && /\/Subtype\s*\/Image\b/.test(subObj.dictText)) {
            imageStreams.push(subObj.decodedStream ?? subObj.rawStream ?? Buffer.alloc(0))
          }
        }
      }
    }
    if (/\/Subtype\s*\/Image\b/.test(combinedResourceScope) && imageStreams.length === 0) {
      imageStreams.push(Buffer.alloc(0))
    }

    const boxNumbers = numbersIn(pe.mediaBox ?? '')
    const mediaBox: PdfBoundingBox =
      boxNumbers.length === 4
        ? [
            Math.min(boxNumbers[0], boxNumbers[2]),
            Math.min(boxNumbers[1], boxNumbers[3]),
            Math.max(boxNumbers[0], boxNumbers[2]),
            Math.max(boxNumbers[1], boxNumbers[3])
          ]
        : [0, 0, 612, 792]
    const rotateDeg = ((((Number.parseInt(pe.rotate ?? '0', 10) || 0) % 360) + 360) % 360) as number
    return {
      pageNumber: idx + 1,
      mediaBox,
      rotate: (rotateDeg === 90 || rotateDeg === 180 || rotateDeg === 270 ? rotateDeg : 0) as
        0 | 90 | 180 | 270,
      resourceScope: combinedResourceScope,
      hasInlineImages: contentBuffers.some((b) => /(?:^|\s)BI\s/.test(b.toString('latin1'))),
      objNum: pe.objNum,
      dictText: pe.dictText,
      inheritedResources: pe.resources,
      contentStreamBuffers: contentBuffers,
      imageStreams,
      fonts: resolveFontsFromScope(combinedResourceScope, objects),
      formXObjects: resolveFormXObjectsFromScope(combinedResourceScope, objects)
    }
  })
}

type PdfContentToken =
  | { readonly kind: 'num'; readonly val: number }
  | { readonly kind: 'str'; readonly val: string; readonly rawBytes: Buffer }
  | { readonly kind: 'name'; readonly val: string }
  | { readonly kind: 'arr'; readonly items: readonly PdfContentToken[] }
  | { readonly kind: 'op'; readonly val: string }

const WIN_ANSI_EXTRAS: Readonly<Record<number, string>> = {
  0x80: '€',
  0x85: '…',
  0x86: '†',
  0x87: '‡',
  0x91: "'",
  0x92: "'",
  0x93: '"',
  0x94: '"',
  0x95: '•',
  0x96: '–',
  0x97: '—',
  0xb1: '±',
  0xb9: '¹',
  0xb2: '²',
  0xb3: '³'
}

function decodeFallbackWinAnsiBytes(bytes: Buffer): string {
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = ''
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1])
    }
    return out
  }
  let out = ''
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i]
    out += WIN_ANSI_EXTRAS[b] ?? String.fromCharCode(b)
  }
  return out
}

interface DecodedGlyph {
  readonly text: string
  readonly code: number
  /** Single-byte code 32, which receives word spacing (Tw). */
  readonly isWordSpace: boolean
}

function decodeGlyphs(rawBytes: Buffer, font?: FontToUnicodeCMap): DecodedGlyph[] {
  const map = font?.map
  const twoByte =
    rawBytes.length >= 2 &&
    rawBytes.length % 2 === 0 &&
    (font?.twoByteCodes === true ||
      (font?.prefersTwoByteCodes === true &&
        Array.from(
          { length: rawBytes.length / 2 },
          (_, k) => (rawBytes[2 * k] << 8) | rawBytes[2 * k + 1]
        ).some((cid) => map?.has(cid))))
  const glyphs: DecodedGlyph[] = []
  if (twoByte) {
    for (let i = 0; i + 1 < rawBytes.length; i += 2) {
      const cid = (rawBytes[i] << 8) | rawBytes[i + 1]
      glyphs.push({
        text: map?.get(cid) ?? String.fromCharCode(cid),
        code: cid,
        isWordSpace: false
      })
    }
    return glyphs
  }
  for (const b of rawBytes) {
    glyphs.push({
      text: map?.get(b) ?? WIN_ANSI_EXTRAS[b] ?? String.fromCharCode(b),
      code: b,
      isWordSpace: b === 32
    })
  }
  return glyphs
}

function decodePdfHexToken(hexRaw: string): { val: string; rawBytes: Buffer } {
  const clean = hexRaw.replace(/\s+/g, '')
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean
  const rawBytes = Buffer.from(padded, 'hex')
  return { val: decodeFallbackWinAnsiBytes(rawBytes), rawBytes }
}

function tokenizeContentStream(src: string): PdfContentToken[] {
  const tokens: PdfContentToken[] = []
  let i = 0
  const n = src.length

  const readToken = (): PdfContentToken | null => {
    while (i < n) {
      const ch = src[i]
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\0') {
        i += 1
        continue
      }
      if (ch === '%') {
        while (i < n && src[i] !== '\n' && src[i] !== '\r') i += 1
        continue
      }
      break
    }
    if (i >= n) return null

    const ch = src[i]

    // Literal string (...)
    if (ch === '(') {
      i += 1
      let depth = 1
      const byteList: number[] = []
      while (i < n && depth > 0) {
        const c = src[i]
        if (c === '\\') {
          i += 1
          if (i >= n) break
          const esc = src[i]
          if (esc === 'n') {
            byteList.push(0x0a)
            i += 1
          } else if (esc === 'r') {
            byteList.push(0x0d)
            i += 1
          } else if (esc === 't') {
            byteList.push(0x09)
            i += 1
          } else if (esc === 'b') {
            byteList.push(0x08)
            i += 1
          } else if (esc === 'f') {
            byteList.push(0x0c)
            i += 1
          } else if (esc === '\r') {
            i += 1
            if (i < n && src[i] === '\n') i += 1
          } else if (esc === '\n') {
            i += 1
          } else if (esc >= '0' && esc <= '7') {
            let oct = esc
            i += 1
            if (i < n && src[i] >= '0' && src[i] <= '7') {
              oct += src[i]
              i += 1
              if (i < n && src[i] >= '0' && src[i] <= '7') {
                oct += src[i]
                i += 1
              }
            }
            byteList.push(Number.parseInt(oct, 8) & 0xff)
          } else {
            byteList.push(esc.charCodeAt(0) & 0xff)
            i += 1
          }
        } else if (c === '(') {
          depth += 1
          byteList.push(0x28)
          i += 1
        } else if (c === ')') {
          depth -= 1
          if (depth > 0) byteList.push(0x29)
          i += 1
        } else {
          byteList.push(c.charCodeAt(0) & 0xff)
          i += 1
        }
      }
      const rawBytes = Buffer.from(byteList)
      return { kind: 'str', val: decodeFallbackWinAnsiBytes(rawBytes), rawBytes }
    }

    // Dictionary << ... >> or Hex string <...>
    if (ch === '<') {
      if (src[i + 1] === '<') {
        i += 2
        let dictDepth = 1
        while (i < n && dictDepth > 0) {
          if (src[i] === '<' && src[i + 1] === '<') {
            dictDepth += 1
            i += 2
          } else if (src[i] === '>' && src[i + 1] === '>') {
            dictDepth -= 1
            i += 2
          } else {
            i += 1
          }
        }
        return readToken()
      }
      i += 1
      const endHex = src.indexOf('>', i)
      if (endHex === -1) {
        const rest = src.slice(i)
        i = n
        const decoded = decodePdfHexToken(rest)
        return { kind: 'str', val: decoded.val, rawBytes: decoded.rawBytes }
      }
      const hexContent = src.slice(i, endHex)
      i = endHex + 1
      const decoded = decodePdfHexToken(hexContent)
      return { kind: 'str', val: decoded.val, rawBytes: decoded.rawBytes }
    }

    if (ch === '>') {
      i += src[i + 1] === '>' ? 2 : 1
      return readToken()
    }

    // Array [ ... ]
    if (ch === '[') {
      i += 1
      const items: PdfContentToken[] = []
      while (i < n) {
        while (i < n && /\s/.test(src[i])) i += 1
        if (i >= n || src[i] === ']') {
          i += 1
          break
        }
        const sub = readToken()
        if (!sub) break
        items.push(sub)
      }
      return { kind: 'arr', items }
    }

    if (ch === ']') {
      i += 1
      return readToken()
    }

    // Name /Foo
    if (ch === '/') {
      i += 1
      let name = ''
      while (i < n && !/[\s()<>[\]{}/%]/.test(src[i])) {
        name += src[i]
        i += 1
      }
      return { kind: 'name', val: name }
    }

    // Number or Operator
    let word = ''
    if (ch === "'" || ch === '"') {
      i += 1
      return { kind: 'op', val: ch }
    }
    while (i < n && !/[\s()<>[\]{}/%'"]/.test(src[i])) {
      word += src[i]
      i += 1
    }
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
      return { kind: 'num', val: Number.parseFloat(word) }
    }
    return { kind: 'op', val: word }
  }

  while (i < n) {
    const tok = readToken()
    if (!tok) break
    if (tok.kind === 'op' && tok.val === 'BI') {
      const eiIdx = src.indexOf('EI', i)
      if (eiIdx !== -1) i = eiIdx + 2
      continue
    }
    tokens.push(tok)
  }
  return tokens
}

/** Advance used when a font carries no width table (1/1000 em); matches the old average estimate. */
const FALLBACK_GLYPH_WIDTH = 520

function extractPositionedSpansFromStream(
  pageNumber: number,
  contentLatin: string,
  options?: {
    readonly fonts?: ReadonlyMap<string, FontToUnicodeCMap>
    readonly formXObjects?: ReadonlyMap<string, FormXObjectEntry>
    readonly initialCtm?: Matrix2D
    readonly depth?: number
  }
): PositionedTextSpan[] {
  const tokens = tokenizeContentStream(contentLatin)
  const spans: PositionedTextSpan[] = []
  const operands: PdfContentToken[] = []

  let ctm: Matrix2D = options?.initialCtm ? [...options.initialCtm] : [1, 0, 0, 1, 0, 0]
  const ctmStack: Matrix2D[] = []

  let tm: Matrix2D = [1, 0, 0, 1, 72, 720]
  let tlm: Matrix2D = [1, 0, 0, 1, 72, 720]
  let activeFontName = ''
  let fontSize = 11
  let leading = 14
  let charSpace = 0
  let wordSpace = 0
  let horizScale = 1

  // Text is emitted as one span per word, positioned from the font's glyph widths. Table cells
  // laid out with spaces, Tw or TJ offsets therefore keep their real x positions.
  interface WordRun {
    text: string
    dirX: number
    dirY: number
    endX: number
    endY: number
    h: number
    minX: number
    minY: number
    maxX: number
    maxY: number
  }
  let word: WordRun | null = null
  const flushWord = (): void => {
    if (word && word.text.trim().length > 0) {
      const quarter = Math.round(Math.atan2(word.dirY, word.dirX) / (Math.PI / 2))
      spans.push({
        pageNumber,
        text: word.text,
        bbox: [round2(word.minX), round2(word.minY), round2(word.maxX), round2(word.maxY)],
        fontSize: round2(word.h),
        angle: ((((quarter % 4) + 4) % 4) * 90) as 0 | 90 | 180 | 270
      })
    }
    word = null
  }

  const showString = (tok: Extract<PdfContentToken, { kind: 'str' }>): void => {
    const font = options?.fonts?.get(activeFontName)
    const size = Math.abs(fontSize) || 1
    for (const glyph of decodeGlyphs(tok.rawBytes, font)) {
      const widthEm =
        (font?.widths?.get(glyph.code) ?? font?.defaultWidth ?? FALLBACK_GLYPH_WIDTH) / 1000
      const advUser =
        (widthEm * size + charSpace + (glyph.isWordSpace ? wordSpace : 0)) * horizScale
      const effective = multiplyMatrix(tm, ctm)
      const scaleX = Math.hypot(effective[0], effective[1]) || 1
      const scaleY = Math.hypot(effective[2], effective[3]) || 1
      const h = Math.max(5, Math.abs(fontSize * scaleY) || scaleY)
      const dirX = effective[0] / scaleX
      const dirY = effective[1] / scaleX
      const x = effective[4]
      const y = effective[5]
      const advPage = advUser * scaleX
      const text = glyph.text.replace(/[\r\n\t]+/g, ' ')
      // Without a width table glyph positions are estimates, so a string is kept as one span (as
      // before) rather than split into words that could be ordered wrongly.
      const measured = font?.widths !== undefined && font.widths.size > 1
      if (text.trim().length === 0 && measured) {
        flushWord()
      } else if (text.trim().length === 0 && word === null) {
        // Leading padding of an unmeasured string: skip.
      } else {
        const em = size * scaleX
        let continues = false
        if (word !== null && word.dirX * dirX + word.dirY * dirY > 0.99) {
          const along = (x - word.endX) * dirX + (y - word.endY) * dirY
          const across = -(x - word.endX) * dirY + (y - word.endY) * dirX
          // A size change (superscript footnote marker) always starts a new span.
          continues =
            along <= em * (measured ? 0.15 : 0.6) &&
            along >= -em * 0.5 &&
            Math.abs(across) <= h * 0.3 &&
            Math.abs(h - word.h) <= word.h * 0.15
        }
        if (!continues) {
          flushWord()
          word = {
            text: '',
            dirX,
            dirY,
            endX: x,
            endY: y,
            h,
            minX: Infinity,
            minY: Infinity,
            maxX: -Infinity,
            maxY: -Infinity
          }
        }
        const w = word!
        w.text += text
        // Glyph box: along the baseline by its advance, across from 0.2 h below to 0.85 h above.
        const nX = -dirY
        const nY = dirX
        const endX = x + dirX * advPage
        const endY = y + dirY * advPage
        for (const [px, py] of [
          [x - nX * h * 0.2, y - nY * h * 0.2],
          [x + nX * h * 0.85, y + nY * h * 0.85],
          [endX - nX * h * 0.2, endY - nY * h * 0.2],
          [endX + nX * h * 0.85, endY + nY * h * 0.85]
        ]) {
          w.minX = Math.min(w.minX, px)
          w.minY = Math.min(w.minY, py)
          w.maxX = Math.max(w.maxX, px)
          w.maxY = Math.max(w.maxY, py)
        }
        w.endX = endX
        w.endY = endY
      }
      tm = multiplyMatrix([1, 0, 0, 1, advUser, 0], tm)
    }
  }

  const moveNextLine = (): void => {
    const step = leading !== 0 ? -leading : -(Math.abs(fontSize) || 12) * 1.2
    tlm = multiplyMatrix([1, 0, 0, 1, 0, step], tlm)
    tm = [...tlm]
  }

  const popNums = (count: number): number[] => {
    const out: number[] = []
    for (let k = operands.length - count; k < operands.length; k += 1) {
      const item = operands[k]
      out.push(item?.kind === 'num' ? item.val : 0)
    }
    return out
  }

  for (const tok of tokens) {
    if (tok.kind !== 'op') {
      operands.push(tok)
      continue
    }

    switch (tok.val) {
      case 'q':
        ctmStack.push([...ctm])
        break
      case 'Q':
        if (ctmStack.length > 0) ctm = ctmStack.pop()!
        break
      case 'cm':
        if (operands.length >= 6) {
          const [a, b, c, d, e, f] = popNums(6)
          ctm = multiplyMatrix([a, b, c, d, e, f], ctm)
        }
        break
      case 'Do': {
        const nameTok = operands[operands.length - 1]
        const curDepth = options?.depth ?? 0
        if (nameTok?.kind === 'name' && curDepth < 4) {
          const form = options?.formXObjects?.get(nameTok.val)
          if (form) {
            const formCtm = multiplyMatrix(form.matrix, ctm)
            spans.push(
              ...extractPositionedSpansFromStream(pageNumber, form.contentLatin, {
                fonts: form.fonts.size > 0 ? form.fonts : options?.fonts,
                formXObjects: options?.formXObjects,
                initialCtm: formCtm,
                depth: curDepth + 1
              })
            )
          }
        }
        break
      }
      case 'BT':
        tm = [1, 0, 0, 1, 0, 0]
        tlm = [1, 0, 0, 1, 0, 0]
        break
      case 'ET':
        break
      case 'Tf':
        if (operands.length >= 1) {
          const fontNameOperand = operands[operands.length - 2]
          if (fontNameOperand?.kind === 'name') {
            activeFontName = fontNameOperand.val
          }
          const last = operands[operands.length - 1]
          if (last.kind === 'num' && last.val !== 0) fontSize = last.val
        }
        break
      case 'TL':
        if (operands.length >= 1) {
          const [tl] = popNums(1)
          leading = tl
        }
        break
      case 'Tc':
        if (operands.length >= 1) charSpace = popNums(1)[0]
        break
      case 'Tw':
        if (operands.length >= 1) wordSpace = popNums(1)[0]
        break
      case 'Tz':
        if (operands.length >= 1) horizScale = (popNums(1)[0] || 100) / 100
        break
      case 'Tm':
        if (operands.length >= 6) {
          const [a, b, c, d, e, f] = popNums(6)
          tm = [a, b, c, d, e, f]
          tlm = [a, b, c, d, e, f]
        }
        break
      case 'Td':
        if (operands.length >= 2) {
          const [tx, ty] = popNums(2)
          tlm = multiplyMatrix([1, 0, 0, 1, tx, ty], tlm)
          tm = [...tlm]
        }
        break
      case 'TD':
        if (operands.length >= 2) {
          const [tx, ty] = popNums(2)
          leading = -ty
          tlm = multiplyMatrix([1, 0, 0, 1, tx, ty], tlm)
          tm = [...tlm]
        }
        break
      case 'T*':
        moveNextLine()
        break
      case 'Tj': {
        const arg = operands[operands.length - 1]
        if (arg?.kind === 'str') showString(arg)
        break
      }
      case "'": {
        moveNextLine()
        const arg = operands[operands.length - 1]
        if (arg?.kind === 'str') showString(arg)
        break
      }
      case '"': {
        if (operands.length >= 3) {
          const awTok = operands[operands.length - 3]
          const acTok = operands[operands.length - 2]
          const strTok = operands[operands.length - 1]
          if (awTok.kind === 'num') wordSpace = awTok.val
          if (acTok.kind === 'num') charSpace = acTok.val
          moveNextLine()
          if (strTok.kind === 'str') showString(strTok)
        }
        break
      }
      case 'TJ': {
        const arrTok = operands[operands.length - 1]
        if (arrTok?.kind === 'arr') {
          for (const item of arrTok.items) {
            if (item.kind === 'str') {
              showString(item)
            } else if (item.kind === 'num') {
              const shiftUser = (-item.val / 1000) * (Math.abs(fontSize) || 1) * horizScale
              tm = multiplyMatrix([1, 0, 0, 1, shiftUser, 0], tm)
            }
          }
        }
        break
      }
      default:
        break
    }

    operands.length = 0
  }

  flushWord()
  return spans
}

interface VisualLine {
  readonly yCenter: number
  readonly maxFontSize: number
  readonly cells: PositionedTextSpan[]
}

function unionBbox(a: PdfBoundingBox, b: PdfBoundingBox): PdfBoundingBox {
  return [
    round2(Math.min(a[0], b[0])),
    round2(Math.min(a[1], b[1])),
    round2(Math.max(a[2], b[2])),
    round2(Math.max(a[3], b[3]))
  ]
}

function groupSpansIntoVisualLines(spans: readonly PositionedTextSpan[]): VisualLine[] {
  if (spans.length === 0) return []
  const sortedByY = [...spans].sort((a, b) => b.bbox[1] - a.bbox[1] || a.bbox[0] - b.bbox[0])
  const rawLines: PositionedTextSpan[][] = []

  for (const sp of sortedByY) {
    const yMid = (sp.bbox[1] + sp.bbox[3]) / 2
    const existing = rawLines.find((line) => {
      const lineMid = (line[0].bbox[1] + line[0].bbox[3]) / 2
      return Math.abs(lineMid - yMid) <= 4.0
    })
    if (existing) {
      existing.push(sp)
    } else {
      rawLines.push([sp])
    }
  }

  return rawLines.map((lineSpans) => {
    const byX = [...lineSpans].sort((a, b) => a.bbox[0] - b.bbox[0])
    const mergedCells: PositionedTextSpan[] = []
    for (const sp of byX) {
      const prev = mergedCells[mergedCells.length - 1]
      if (!prev) {
        mergedCells.push({ ...sp, text: sp.text.trim() })
        continue
      }
      const gap = sp.bbox[0] - prev.bbox[2]
      const mergeGapThreshold = Math.max(14, Math.max(prev.fontSize, sp.fontSize) * 1.35)
      if (gap < mergeGapThreshold) {
        const needsSpace =
          gap > 1.5 &&
          !prev.text.endsWith(' ') &&
          !prev.text.endsWith('-') &&
          !sp.text.startsWith(' ')
        mergedCells[mergedCells.length - 1] = {
          pageNumber: prev.pageNumber,
          text: `${prev.text}${needsSpace ? ' ' : ''}${sp.text.trim()}`.trim(),
          bbox: unionBbox(prev.bbox, sp.bbox),
          fontSize: Math.max(prev.fontSize, sp.fontSize)
        }
      } else {
        mergedCells.push({ ...sp, text: sp.text.trim() })
      }
    }
    const yCenter =
      mergedCells.reduce((acc, c) => acc + (c.bbox[1] + c.bbox[3]) / 2, 0) / mergedCells.length
    const maxFontSize = Math.max(...mergedCells.map((c) => c.fontSize))
    return { yCenter, maxFontSize, cells: mergedCells }
  })
}

function isFootnoteVisualLine(line: VisualLine): boolean {
  if (line.cells.length === 0) return false
  const joined = line.cells
    .map((c) => c.text)
    .join(' ')
    .trim()
  return /^(\*+|†|‡|\[\w+\]|[a-z0-9][.)])\s+\S/i.test(joined)
}

function mapLineToColumnBuckets(
  line: VisualLine,
  colAnchors: readonly number[]
): { cells: string[]; bboxes: Array<PdfBoundingBox | undefined>; fitsGrid: boolean } {
  const k = colAnchors.length
  const cells = Array.from({ length: k }, () => '')
  const bboxes: Array<PdfBoundingBox | undefined> = Array.from({ length: k }, () => undefined)

  if (line.cells.length === 1 && k >= 2) {
    return { cells, bboxes, fitsGrid: false }
  }

  for (const sp of line.cells) {
    const anchorX = sp.bbox[0]
    let bestIdx = 0
    let bestDist = Math.abs(anchorX - colAnchors[0])
    for (let c = 1; c < k; c += 1) {
      const dist = Math.abs(anchorX - colAnchors[c])
      if (dist < bestDist) {
        bestDist = dist
        bestIdx = c
      }
    }
    if (bestDist > 95) {
      return { cells, bboxes, fitsGrid: false }
    }
    cells[bestIdx] = cells[bestIdx] ? `${cells[bestIdx]} ${sp.text}` : sp.text
    bboxes[bestIdx] = bboxes[bestIdx] ? unionBbox(bboxes[bestIdx]!, sp.bbox) : sp.bbox
  }

  return { cells, bboxes, fitsGrid: true }
}

interface PreviousPageTableContext {
  readonly tableId: string
  readonly headers: readonly string[]
  readonly colAnchors: readonly number[]
}

function looksLikeHeaderRow(cells: readonly string[]): boolean {
  const joined = cells.join(' ').toLowerCase()
  return /\b(procedure|assessment|activity|visit|screening|baseline|day\s*-?\d+|week\s*\d+|cycle|c\d+d\d+|eot|end\s+of\s+treatment|follow[- ]?up)\b/i.test(
    joined
  )
}

function headersNormalizedEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].trim().toLowerCase() !== b[i].trim().toLowerCase()) return false
  }
  return true
}

/** Positioned text spans per page, before line grouping; used by table detection and diagnostics. */
export function readPdfPageSpans(buf: Buffer): Map<number, PositionedTextSpan[]> {
  const pages = new Map<number, PositionedTextSpan[]>()
  for (const page of resolvePdfPagesInOrder(parsePdfObjects(buf))) {
    pages.set(page.pageNumber, pageSpansOf(page))
  }
  return pages
}

/** Counter-rotations that turn text running at 90 / 180 / 270 degrees into left-to-right text. */
const UNROTATE: Record<90 | 180 | 270, Matrix2D> = {
  90: [0, -1, 1, 0, 0, 0],
  180: [-1, 0, 0, -1, 0, 0],
  270: [0, 1, -1, 0, 0, 0]
}

function pageSpansOf(page: ResolvedPdfPage): PositionedTextSpan[] {
  const extract = (initialCtm?: Matrix2D): PositionedTextSpan[] => {
    const spans: PositionedTextSpan[] = []
    for (const streamBuf of page.contentStreamBuffers) {
      spans.push(
        ...extractPositionedSpansFromStream(
          page.pageNumber,
          extractInlineImages(streamBuf.toString('latin1')).content,
          { fonts: page.fonts, formXObjects: page.formXObjects, initialCtm }
        )
      )
    }
    return spans
  }
  const spans = extract()
  // Landscape pages (often a schedule of activities) are commonly drawn as rotated text on a
  // portrait page. When most text is rotated, read the page in the text's own frame.
  const weight = new Map<number, number>()
  for (const sp of spans)
    weight.set(sp.angle ?? 0, (weight.get(sp.angle ?? 0) ?? 0) + sp.text.length)
  let dominant = 0
  for (const [angle, w] of weight) if (w > (weight.get(dominant) ?? 0)) dominant = angle
  return dominant === 0 ? spans : extract(UNROTATE[dominant as 90 | 180 | 270])
}

/**
 * Text decoded through a font without a usable character map comes out as control characters
 * and private-use code points. Such a page reads as empty prose, which would look like "no
 * issues"; it has to be reported as unreadable instead.
 */
export function hasUnreadableText(spans: readonly PositionedTextSpan[]): boolean {
  const text = spans.map((s) => s.text).join('')
  const visible = text.replace(/\s+/g, '')
  if (visible.length < 40) return false
  const readable = visible.match(/[\p{L}\p{N}\p{P}\p{S}]/gu)?.length ?? 0
  const control = visible.match(/[\p{Cc}\p{Co}\ufffd]/gu)?.length ?? 0
  return control / visible.length > 0.3 || readable / visible.length < 0.5
}

/** Word spans recognised on one scanned page, in the page's display coordinates. */
export interface OcrPageText {
  readonly spans: readonly PositionedTextSpan[]
  /** Mean word confidence, 0–1. */
  readonly confidence: number
}

/** One image drawn on a page: the image dictionary, its decoded stream and where it is drawn. */
export interface PdfPlacedImage {
  readonly dictText: string
  /** Stream after Flate/ASCIIHex decoding; still JPEG/JPX/CCITT data when those filters apply. */
  readonly data: Buffer
  /** Maps the image unit square to PDF user space. */
  readonly ctm: readonly [number, number, number, number, number, number]
  /** Resolves an indirect object's dictionary or stream (colour spaces, palettes). */
  readonly resolve: (objNum: number) => { dictText: string; data?: Buffer } | undefined
}

/** A filled vector path (e.g. text converted to outlines), flattened to polygons in user space. */
export interface PdfFilledPath {
  readonly polygons: ReadonlyArray<ReadonlyArray<readonly [number, number]>>
  readonly evenOdd: boolean
  /** Fill colour as gray, 0 (black) to 255 (white). */
  readonly gray: number
}

export interface PdfPageImages {
  readonly pageNumber: number
  readonly mediaBox: PdfBoundingBox
  readonly rotate: 0 | 90 | 180 | 270
  readonly images: readonly PdfPlacedImage[]
  readonly fills: readonly PdfFilledPath[]
  /** Paint order: `image` / `fill` and the index into the matching array. */
  readonly order: ReadonlyArray<{ readonly kind: 'image' | 'fill'; readonly index: number }>
}

/** Pages without a text layer with at least this many filled paths are read as outlined text. */
const OUTLINED_TEXT_MIN_FILLS = 150

/**
 * Pages that have no text layer but draw images (scans), with each image's placement. These are
 * the pages offline OCR has to read.
 */
export function readScannedPdfPages(buf: Buffer): PdfPageImages[] {
  const objects = parsePdfObjects(buf)
  const resolve = (objNum: number): { dictText: string; data?: Buffer } | undefined => {
    const o = objects.get(objNum)
    return o ? { dictText: o.dictText, data: o.decodedStream ?? o.rawStream } : undefined
  }
  const out: PdfPageImages[] = []
  for (const page of resolvePdfPagesInOrder(objects)) {
    if (pageSpansOf(page).length > 0) continue
    const images: PdfPlacedImage[] = []
    const fills: PdfFilledPath[] = []
    const order: Array<{ kind: 'image' | 'fill'; index: number }> = []
    for (const streamBuf of page.contentStreamBuffers) {
      collectPageDrawing(
        streamBuf.toString('latin1'),
        imageXObjectsInScope(page.resourceScope, objects),
        page.formXObjects,
        objects,
        [1, 0, 0, 1, 0, 0],
        0,
        {
          onImage: (entry, ctm) => {
            order.push({ kind: 'image', index: images.length })
            images.push({
              dictText: entry.dictText,
              data: entry.decodedStream ?? entry.rawStream ?? Buffer.alloc(0),
              ctm,
              resolve
            })
          },
          onFill: (fill) => {
            order.push({ kind: 'fill', index: fills.length })
            fills.push(fill)
          }
        }
      )
    }
    if (images.length > 0 || fills.length >= OUTLINED_TEXT_MIN_FILLS) {
      out.push({
        pageNumber: page.pageNumber,
        mediaBox: page.mediaBox,
        rotate: page.rotate,
        images,
        fills: images.length > 0 || fills.length >= OUTLINED_TEXT_MIN_FILLS ? fills : [],
        order
      })
    }
  }
  return out
}

const INLINE_KEYS: Record<string, string> = {
  W: 'Width',
  H: 'Height',
  BPC: 'BitsPerComponent',
  CS: 'ColorSpace',
  F: 'Filter',
  IM: 'ImageMask',
  D: 'Decode',
  DP: 'DecodeParms',
  L: 'Length'
}
const INLINE_VALUES: Record<string, string> = {
  G: 'DeviceGray',
  RGB: 'DeviceRGB',
  CMYK: 'DeviceCMYK',
  I: 'Indexed',
  Fl: 'FlateDecode',
  DCT: 'DCTDecode',
  AHx: 'ASCIIHexDecode',
  CCF: 'CCITTFaxDecode',
  LZW: 'LZWDecode',
  RL: 'RunLengthDecode'
}

/**
 * Inline images (`BI <dict> ID <data> EI`) are scans embedded in the content stream itself. Each
 * one is replaced by `/__inlineN Do` and returned as an image entry, so the stream tokenises
 * cleanly and the image is placed like an XObject.
 */
export function extractInlineImages(contentLatin: string): {
  content: string
  images: Map<string, PdfObjectEntry>
} {
  const images = new Map<string, PdfObjectEntry>()
  if (!/(?:^|\s)BI\s/.test(contentLatin)) return { content: contentLatin, images }
  let out = ''
  let pos = 0
  const biRe = /(?:^|\s)BI\s/g
  let m: RegExpExecArray | null
  while ((m = biRe.exec(contentLatin))) {
    const dictStart = m.index + m[0].length
    const idMatch = /\sID(?:\r\n|\s)/.exec(contentLatin.slice(dictStart))
    if (!idMatch) break
    const dictRaw = contentLatin.slice(dictStart, dictStart + idMatch.index)
    const dataStart = dictStart + idMatch.index + idMatch[0].length
    const dict = dictRaw
      .replace(/\/([A-Za-z]+)/g, (_, k: string) => `/${INLINE_KEYS[k] ?? INLINE_VALUES[k] ?? k}`)
      .trim()
    const length = Number.parseInt(dict.match(/\/Length\s+(\d+)/)?.[1] ?? '', 10)
    let dataEnd: number
    if (Number.isFinite(length) && length > 0) {
      dataEnd = dataStart + length
    } else {
      // Without /L the data ends at the first "EI" that stands alone as an operator.
      const eiRe = /\sEI(?=\s|$)/g
      eiRe.lastIndex = dataStart
      const ei = eiRe.exec(contentLatin)
      if (!ei) break
      dataEnd = ei.index
    }
    const raw = Buffer.from(contentLatin.slice(dataStart, dataEnd), 'latin1')
    const endEi = /EI(?=\s|$)/.exec(contentLatin.slice(dataEnd))
    const after = dataEnd + (endEi ? endEi.index + 2 : 0)
    const name = `__inline${images.size}`
    const dictText = `<< /Subtype /Image ${dict} >>`
    images.set(name, {
      objNum: -1 - images.size,
      dictText,
      decodedStream: decodePdfStream(dictText, raw)
    })
    out += `${contentLatin.slice(pos, m.index)} /${name} Do `
    pos = after
    biRe.lastIndex = after
  }
  return { content: out + contentLatin.slice(pos), images }
}

function imageXObjectsInScope(
  scopeText: string,
  objects: Map<number, PdfObjectEntry>
): Map<string, PdfObjectEntry> {
  const images = new Map<string, PdfObjectEntry>()
  let expanded = scopeText
  for (const xRef of scopeText.matchAll(/\/XObject\s+(\d+)\s+\d+\s+R\b/g)) {
    const xObj = objects.get(Number.parseInt(xRef[1], 10))
    if (xObj) expanded += `\n${xObj.dictText}`
  }
  for (const m of expanded.matchAll(/\/([A-Za-z0-9_.+-]+)\s+(\d+)\s+\d+\s+R\b/g)) {
    const obj = objects.get(Number.parseInt(m[2], 10))
    if (obj && /\/Subtype\s*\/Image\b/.test(obj.dictText)) images.set(m[1], obj)
  }
  return images
}

interface DrawingSink {
  readonly onImage: (entry: PdfObjectEntry, ctm: Matrix2D) => void
  readonly onFill: (fill: PdfFilledPath) => void
}

const BEZIER_STEPS = 8

/** Walks a content stream for what it paints: images (XObject and inline) and filled paths. */
function collectPageDrawing(
  contentLatin: string,
  images: ReadonlyMap<string, PdfObjectEntry>,
  forms: ReadonlyMap<string, FormXObjectEntry>,
  objects: Map<number, PdfObjectEntry>,
  initialCtm: Matrix2D,
  depth: number,
  sink: DrawingSink
): void {
  let ctm: Matrix2D = [...initialCtm]
  let fillGray = 0
  const stack: Array<{ ctm: Matrix2D; fillGray: number }> = []
  const operands: PdfContentToken[] = []
  const inline = extractInlineImages(contentLatin)
  const named = inline.images.size > 0 ? new Map([...images, ...inline.images]) : images
  let polygons: Array<Array<[number, number]>> = []
  let current: Array<[number, number]> | null = null
  let cx = 0
  let cy = 0
  const nums = (n: number): number[] =>
    operands.slice(-n).map((o) => (o.kind === 'num' ? o.val : 0))
  const toUser = (x: number, y: number): [number, number] => [
    ctm[0] * x + ctm[2] * y + ctm[4],
    ctm[1] * x + ctm[3] * y + ctm[5]
  ]
  const lineTo = (x: number, y: number): void => {
    if (!current) {
      current = [toUser(cx, cy)]
      polygons.push(current)
    }
    current.push(toUser(x, y))
    cx = x
    cy = y
  }
  const curveTo = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    x3: number,
    y3: number
  ): void => {
    const x0 = cx
    const y0 = cy
    for (let i = 1; i <= BEZIER_STEPS; i += 1) {
      const t = i / BEZIER_STEPS
      const u = 1 - t
      lineTo(
        u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
        u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3
      )
    }
  }
  const endPath = (fill: boolean, evenOdd: boolean): void => {
    if (fill) {
      const closed = polygons.filter((p) => p.length >= 3)
      if (closed.length > 0) sink.onFill({ polygons: closed, evenOdd, gray: fillGray })
    }
    polygons = []
    current = null
  }
  for (const tok of tokenizeContentStream(inline.content)) {
    if (tok.kind !== 'op') {
      operands.push(tok)
      continue
    }
    switch (tok.val) {
      case 'q':
        stack.push({ ctm: [...ctm], fillGray })
        break
      case 'Q': {
        const saved = stack.pop()
        if (saved) {
          ctm = saved.ctm
          fillGray = saved.fillGray
        }
        break
      }
      case 'cm':
        if (operands.length >= 6) {
          const n = nums(6)
          ctm = multiplyMatrix([n[0], n[1], n[2], n[3], n[4], n[5]], ctm)
        }
        break
      case 'g':
        fillGray = Math.round(nums(1)[0] * 255)
        break
      case 'rg': {
        const [r, g, b] = nums(3)
        fillGray = Math.round(Math.min(r, g, b) * 255)
        break
      }
      case 'k': {
        const [c, m, y, k] = nums(4)
        fillGray = Math.round(255 * (1 - Math.min(1, Math.max(c, m, y) + k)))
        break
      }
      case 'sc':
      case 'scn': {
        const n = operands
          .filter((o) => o.kind === 'num')
          .map((o) => (o.kind === 'num' ? o.val : 0))
        if (n.length === 1) fillGray = Math.round(n[0] * 255)
        else if (n.length === 3) fillGray = Math.round(Math.min(...n) * 255)
        else if (n.length === 4)
          fillGray = Math.round(255 * (1 - Math.min(1, Math.max(n[0], n[1], n[2]) + n[3])))
        break
      }
      case 'm': {
        const [x, y] = nums(2)
        cx = x
        cy = y
        current = null
        break
      }
      case 'l': {
        const [x, y] = nums(2)
        lineTo(x, y)
        break
      }
      case 'c': {
        const n = nums(6)
        curveTo(n[0], n[1], n[2], n[3], n[4], n[5])
        break
      }
      case 'v': {
        const n = nums(4)
        curveTo(cx, cy, n[0], n[1], n[2], n[3])
        break
      }
      case 'y': {
        const n = nums(4)
        curveTo(n[0], n[1], n[2], n[3], n[2], n[3])
        break
      }
      case 'h':
        current = null
        break
      case 're': {
        const [x, y, w, h] = nums(4)
        polygons.push([toUser(x, y), toUser(x + w, y), toUser(x + w, y + h), toUser(x, y + h)])
        current = null
        break
      }
      case 'f':
      case 'F':
      case 'B':
      case 'b':
        endPath(true, false)
        break
      case 'f*':
      case 'B*':
      case 'b*':
        endPath(true, true)
        break
      case 'S':
      case 's':
      case 'n':
        endPath(false, false)
        break
      case 'Do': {
        const name = operands[operands.length - 1]
        if (name?.kind === 'name') {
          const image = named.get(name.val)
          const form = forms.get(name.val)
          if (image) sink.onImage(image, ctm)
          else if (form && depth < 4) {
            collectPageDrawing(
              form.contentLatin,
              new Map([...named, ...imageXObjectsInScope(form.dictText, objects)]),
              forms,
              objects,
              multiplyMatrix(form.matrix, ctm),
              depth + 1,
              sink
            )
          }
        }
        break
      }
      default:
        break
    }
    operands.length = 0
  }
}

export interface PdfLayoutParseResult {
  readonly sections: RawSectionInput[]
  readonly tables: RawTablePageSlice[]
}

export function parsePdfBufferWithLayout(
  buf: Buffer,
  options?: {
    readonly ocrProvider?: OfflineOcrPageProvider
    /** Word spans recognised by offline OCR for pages that have no text layer, by page number. */
    readonly ocrPages?: ReadonlyMap<number, OcrPageText>
  }
): PdfLayoutParseResult {
  const objects = parsePdfObjects(buf)
  const resolvedPages = resolvePdfPagesInOrder(objects)

  const sections: RawSectionInput[] = []
  const tables: RawTablePageSlice[] = []
  let tableCounter = 0
  let prevPageTable: PreviousPageTableContext | null = null
  let soaRunCounter = 0
  interface SoaRun {
    id: number
    lastPage: number
    sliceIndexes: number[]
    footnotes: string[]
    footnotesOpen: boolean
    columns: { columnCenters: number[]; headers: string[] } | undefined
  }
  let soaRun: SoaRun | null = null
  const soaRuns: SoaRun[] = []

  if (resolvedPages.length === 0) {
    const latin = buf.toString('latin1')
    const decodedFallback = Array.from(objects.values())
      .map((o) => o.decodedStream?.toString('latin1') ?? '')
      .filter(Boolean)
      .join('\n')
    const spans = extractPositionedSpansFromStream(1, decodedFallback || latin)
    if (spans.length === 0 && /\/Subtype\s*\/Image\b/.test(latin)) {
      if (options?.ocrProvider) {
        const ocr = options.ocrProvider.recognizePage({
          pageNumber: 1,
          pageImageStreams: [Buffer.alloc(0)]
        })
        sections.push({
          pageNumber: 1,
          heading: 'OCR Extracted Page 1',
          paragraphs: ocr.lines.map((l) => l.text).filter(Boolean),
          paragraphBboxes: ocr.lines.map((l) => l.bbox),
          ocrConfidence: ocr.confidence
        })
      } else {
        sections.push({
          pageNumber: 1,
          heading: 'Scanned PDF Page 1',
          paragraphs: [],
          isScannedWithoutText: true
        })
      }
      return { sections, tables }
    }
    if (spans.length > 0) {
      const lines = groupSpansIntoVisualLines(spans)
      sections.push({
        pageNumber: 1,
        heading: 'PDF Extracted Content',
        paragraphs: lines.map((l) => l.cells.map((c) => c.text).join(' ')),
        paragraphBboxes: lines.map((l) =>
          l.cells.reduce<PdfBoundingBox>((acc, c) => unionBbox(acc, c.bbox), l.cells[0].bbox)
        )
      })
    }
    return { sections, tables }
  }

  const ocrUsedPages = new Map<number, number>()
  for (const page of resolvedPages) {
    let pageSpans = pageSpansOf(page)
    const ocrPage = options?.ocrPages?.get(page.pageNumber)
    if (pageSpans.length === 0 && ocrPage && ocrPage.spans.length > 0) {
      // A scanned page: its OCR words run through the same table and prose reading as text.
      pageSpans = [...ocrPage.spans]
      ocrUsedPages.set(page.pageNumber, ocrPage.confidence)
    }
    const continuesRun = soaRun !== null && soaRun.lastPage === page.pageNumber - 1
    const grid =
      pageSpans.length > 0
        ? detectMarkGridTable(pageSpans, continuesRun ? soaRun!.columns : undefined)
        : undefined
    if (grid) {
      // Consecutive pages of one schedule share a run, so footnotes on its last page bind to all.
      if (!continuesRun) {
        soaRunCounter += 1
        soaRun = {
          id: soaRunCounter,
          lastPage: page.pageNumber,
          sliceIndexes: [],
          footnotes: [],
          footnotesOpen: false,
          columns: undefined
        }
        soaRuns.push(soaRun)
      }
      const run = soaRun!
      run.lastPage = page.pageNumber
      run.sliceIndexes.push(tables.length)
      run.footnotes.push(...grid.footnoteLines)
      run.footnotesOpen = grid.footnoteLines.length === 0 || grid.footnotesReachPageEnd
      run.columns = { columnCenters: grid.columnCenters, headers: grid.headers }
      tables.push({
        tableId: `PDF-SOA-${run.id}-P${page.pageNumber}`,
        pageNumber: page.pageNumber,
        headers: grid.headers,
        rows: grid.rows,
        cellBboxes: grid.cellBboxes,
        footnoteLines: []
      })
      pageSpans = pageSpans.filter((sp) => !grid.consumed.has(sp))
      prevPageTable = null
    } else if (continuesRun && soaRun!.footnotesOpen && pageSpans.length > 0) {
      // Schedule footnotes often continue at the top of the following page.
      const tableFont = Math.min(...pageSpans.map((sp) => sp.fontSize))
      const block = collectFootnoteBlock(pageSpans, Math.max(tableFont, 6), true)
      if (block.lines.length > 0) {
        soaRun!.footnotes.push(...block.lines)
        pageSpans = pageSpans.filter((sp) => !block.consumed.has(sp))
        soaRun!.lastPage = page.pageNumber
        soaRun!.footnotesOpen = block.reachesPageEnd
        soaRun!.columns = undefined
      }
    }

    if (!grid && pageSpans.length === 0 && (page.imageStreams.length > 0 || page.hasInlineImages)) {
      if (options?.ocrProvider) {
        const ocr = options.ocrProvider.recognizePage({
          pageNumber: page.pageNumber,
          pageImageStreams: page.imageStreams
        })
        sections.push({
          pageNumber: page.pageNumber,
          heading: `OCR Extracted Page ${page.pageNumber}`,
          paragraphs: ocr.lines.map((l) => l.text).filter(Boolean),
          paragraphBboxes: ocr.lines.map((l) => l.bbox),
          ocrConfidence: ocr.confidence
        })
      } else {
        sections.push({
          pageNumber: page.pageNumber,
          heading: `Scanned PDF Page ${page.pageNumber}`,
          paragraphs: [],
          isScannedWithoutText: true
        })
      }
      prevPageTable = null
      continue
    }

    if (!grid && hasUnreadableText(pageSpans)) {
      sections.push({
        pageNumber: page.pageNumber,
        heading: `Unreadable text page ${page.pageNumber}`,
        paragraphs: [],
        hasUnreadableTextEncoding: true
      })
      prevPageTable = null
      continue
    }

    const visualLines = groupSpansIntoVisualLines(pageSpans)
    if (visualLines.length === 0) {
      prevPageTable = null
      continue
    }

    const fontSizesSorted = visualLines.map((l) => l.maxFontSize).sort((a, b) => a - b)
    const medianFontSize = fontSizesSorted[Math.floor(fontSizesSorted.length / 2)] || 11

    let currentHeading = `Page ${page.pageNumber} Content`
    let currentParas: string[] = []
    let currentBboxes: Array<PdfBoundingBox | undefined> = []
    let prevProseY: number | null = null
    let sawTableAtPageBottom = false

    const flushProseSection = (): void => {
      if (currentParas.length > 0) {
        sections.push({
          pageNumber: page.pageNumber,
          heading: currentHeading,
          paragraphs: currentParas,
          paragraphBboxes: currentBboxes
        })
        currentParas = []
        currentBboxes = []
        prevProseY = null
      }
    }

    let lineIdx = 0
    while (lineIdx < visualLines.length) {
      const line = visualLines[lineIdx]

      // Continuation of previous page's table WITHOUT repeated header at top of page
      if (
        lineIdx <= 1 &&
        prevPageTable &&
        line.cells.length >= 2 &&
        !isFootnoteVisualLine(line) &&
        !looksLikeHeaderRow(line.cells.map((c) => c.text))
      ) {
        const firstTry = mapLineToColumnBuckets(line, prevPageTable.colAnchors)
        if (firstTry.fitsGrid) {
          flushProseSection()
          const contRows: string[][] = [firstTry.cells]
          const contBboxes: Array<Array<PdfBoundingBox | undefined>> = [firstTry.bboxes]
          lineIdx += 1
          while (lineIdx < visualLines.length && !isFootnoteVisualLine(visualLines[lineIdx])) {
            const mapped = mapLineToColumnBuckets(visualLines[lineIdx], prevPageTable.colAnchors)
            if (!mapped.fitsGrid) break
            contRows.push(mapped.cells)
            contBboxes.push(mapped.bboxes)
            lineIdx += 1
          }
          const footnoteLines: string[] = []
          while (lineIdx < visualLines.length && isFootnoteVisualLine(visualLines[lineIdx])) {
            footnoteLines.push(
              visualLines[lineIdx].cells
                .map((c) => c.text)
                .join(' ')
                .trim()
            )
            lineIdx += 1
          }
          tables.push({
            tableId: prevPageTable.tableId,
            pageNumber: page.pageNumber,
            headers: undefined,
            rows: contRows,
            cellBboxes: contBboxes,
            footnoteLines
          })
          sawTableAtPageBottom = lineIdx >= visualLines.length
          continue
        }
      }

      // Multi-column table block (header + >= 1 data row)
      if (
        line.cells.length >= 2 &&
        !isFootnoteVisualLine(line) &&
        lineIdx + 1 < visualLines.length &&
        visualLines[lineIdx + 1].cells.length >= 2 &&
        !isFootnoteVisualLine(visualLines[lineIdx + 1])
      ) {
        const colAnchors = line.cells.map((c) => c.bbox[0])
        const nextCheck = mapLineToColumnBuckets(visualLines[lineIdx + 1], colAnchors)
        if (nextCheck.fitsGrid) {
          flushProseSection()
          const headerCells = line.cells.map((c) => c.text)
          const rows: string[][] = []
          const cellBboxes: Array<Array<PdfBoundingBox | undefined>> = []
          lineIdx += 1
          while (lineIdx < visualLines.length && !isFootnoteVisualLine(visualLines[lineIdx])) {
            const mapped = mapLineToColumnBuckets(visualLines[lineIdx], colAnchors)
            if (!mapped.fitsGrid) break
            rows.push(mapped.cells)
            cellBboxes.push(mapped.bboxes)
            lineIdx += 1
          }
          const footnoteLines: string[] = []
          while (lineIdx < visualLines.length && isFootnoteVisualLine(visualLines[lineIdx])) {
            footnoteLines.push(
              visualLines[lineIdx].cells
                .map((c) => c.text)
                .join(' ')
                .trim()
            )
            lineIdx += 1
          }

          let assignedTableId: string
          if (
            prevPageTable &&
            (headersNormalizedEqual(prevPageTable.headers, headerCells) ||
              prevPageTable.headers.length === headerCells.length)
          ) {
            assignedTableId = prevPageTable.tableId
          } else {
            tableCounter += 1
            assignedTableId = `PDF-TBL-${tableCounter}`
          }

          tables.push({
            tableId: assignedTableId,
            pageNumber: page.pageNumber,
            headers: headerCells,
            rows,
            cellBboxes,
            footnoteLines
          })

          prevPageTable = {
            tableId: assignedTableId,
            headers: headerCells,
            colAnchors
          }
          sawTableAtPageBottom = lineIdx >= visualLines.length
          continue
        }
      }

      const lineText = line.cells
        .map((c) => c.text)
        .join(' ')
        .trim()
      const lineBbox = line.cells.reduce<PdfBoundingBox>(
        (acc, c) => unionBbox(acc, c.bbox),
        line.cells[0].bbox
      )
      const isHeading =
        lineText.length <= 90 &&
        !/[.?!]$/.test(lineText) &&
        (line.maxFontSize >= medianFontSize * 1.15 ||
          /^(?:section\s+\d+|\d+(?:\.\d+)*\s+[A-Z][A-Za-z\s/-]{2,})/i.test(lineText))

      if (isHeading) {
        flushProseSection()
        currentHeading = lineText
      } else {
        const isBulletOrNumberedItem = /^(?:[-•*]|\d+[.)]|\([a-z0-9]+\))\s+/i.test(lineText)
        if (
          currentParas.length > 0 &&
          prevProseY !== null &&
          !isBulletOrNumberedItem &&
          prevProseY - line.yCenter <= medianFontSize * 1.65
        ) {
          const lastIdx = currentParas.length - 1
          currentParas[lastIdx] = `${currentParas[lastIdx]} ${lineText}`.trim()
          currentBboxes[lastIdx] = currentBboxes[lastIdx]
            ? unionBbox(currentBboxes[lastIdx]!, lineBbox)
            : lineBbox
        } else {
          currentParas.push(lineText)
          currentBboxes.push(lineBbox)
        }
        prevProseY = line.yCenter
      }

      lineIdx += 1
    }

    flushProseSection()
    if (!sawTableAtPageBottom) {
      prevPageTable = null
    }
  }

  for (const run of soaRuns) {
    for (const i of run.sliceIndexes) tables[i] = { ...tables[i], footnoteLines: run.footnotes }
  }
  if (ocrUsedPages.size > 0) {
    // Everything read from a scanned page carries the OCR confidence, so low-confidence pages
    // are reported as degraded rather than read as clean text.
    const withConfidence = <T extends { pageNumber: number; ocrConfidence?: number }>(x: T): T => {
      const confidence = ocrUsedPages.get(x.pageNumber)
      return confidence === undefined ? x : { ...x, ocrConfidence: confidence }
    }
    sections.splice(0, sections.length, ...sections.map(withConfidence))
    tables.splice(0, tables.length, ...tables.map(withConfidence))
  }

  return { sections, tables }
}
