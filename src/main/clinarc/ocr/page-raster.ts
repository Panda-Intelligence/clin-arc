import { crc32, deflateSync } from 'node:zlib'
import jpeg from 'jpeg-js'
import type {
  PdfFilledPath,
  PdfPageImages,
  PdfPlacedImage
} from '../parser/pdf-flate-layout-parser.ts'

// Composites the images drawn on a scanned PDF page into one grayscale raster for OCR. Colour is
// reduced to its darkest channel so coloured text, marks and cell shading keep their contrast.
// Supported encodings: JPEG (DCTDecode) and unfiltered or Flate-compressed samples in
// DeviceGray, DeviceRGB, DeviceCMYK, ICCBased, Indexed, Separation/DeviceN and image masks.
// JPEG 2000, CCITT fax and JBIG2 images are reported as unsupported.

export interface GrayRaster {
  readonly width: number
  readonly height: number
  /** One byte per pixel, 0 = black, 255 = white, rows top to bottom. */
  readonly pixels: Uint8Array
}

export interface PageRaster extends GrayRaster {
  /** Raster pixels per PDF point. */
  readonly scale: number
  /** Page size in points after /Rotate, i.e. as displayed. */
  readonly displayWidth: number
  readonly displayHeight: number
}

export interface PageRasterResult {
  readonly raster?: PageRaster
  /** Images that could not be decoded, by filter name. */
  readonly unsupported: readonly string[]
}

const TARGET_DPI = 300
const MAX_SIDE_PX = 4200

/** Decoded image as grayscale, plus an optional stencil (true = painted) for image masks. */
interface DecodedImage extends GrayRaster {
  readonly stencil?: Uint8Array
}

function dictNumber(dict: string, key: string): number | undefined {
  const m = dict.match(new RegExp(`/${key}\\s+(-?\\d+(?:\\.\\d+)?)(?!\\s+\\d+\\s+R)`))
  return m ? Number.parseFloat(m[1]) : undefined
}

function filterNames(dict: string): string[] {
  const m = dict.match(/\/Filter\s*(\[[^\]]*\]|\/\w+)/)
  return m ? [...m[1].matchAll(/\/(\w+)/g)].map((x) => x[1]) : []
}

interface ColorSpace {
  readonly components: number
  /** Indexed colour: samples are palette indexes, passed to toGray unnormalised. */
  readonly indexed?: boolean
  /** Converts one pixel's normalised components (0–1) to gray 0–255. */
  readonly toGray: (c: readonly number[]) => number
}

const clamp = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v))

function resolveValue(text: string, image: PdfPlacedImage): string {
  const ref = text.trim().match(/^(\d+)\s+\d+\s+R$/)
  return ref ? (image.resolve(Number.parseInt(ref[1], 10))?.dictText ?? '').trim() : text.trim()
}

/** Reads the value after `/ColorSpace`: a name, an array, or a reference to either. */
function colorSpaceText(dict: string, image: PdfPlacedImage): string {
  const m = dict.match(/\/ColorSpace\s*(\/\w+|\d+\s+\d+\s+R|\[)/)
  if (!m) return '/DeviceGray'
  if (m[1] !== '[') return resolveValue(m[1], image)
  const start = (m.index ?? 0) + m[0].length - 1
  let depth = 0
  for (let i = start; i < dict.length; i += 1) {
    if (dict[i] === '[') depth += 1
    else if (dict[i] === ']' && --depth === 0) return dict.slice(start, i + 1)
  }
  return '/DeviceGray'
}

function parseColorSpace(text: string, image: PdfPlacedImage, depth = 0): ColorSpace {
  const gray: ColorSpace = { components: 1, toGray: (c) => c[0] * 255 }
  if (depth > 3) return gray
  const t = text.trim()
  if (/^\/(?:DeviceRGB|CalRGB|RGB)\b/.test(t) || /^\[\s*\/CalRGB\b/.test(t)) {
    return { components: 3, toGray: (c) => Math.min(c[0], c[1], c[2]) * 255 }
  }
  if (/^\/(?:DeviceCMYK|CMYK)\b/.test(t)) {
    return {
      components: 4,
      toGray: (c) => 255 * (1 - Math.min(1, Math.max(c[0], c[1], c[2]) + c[3]))
    }
  }
  if (/^\/(?:DeviceGray|CalGray|G)\b/.test(t) || /^\[\s*\/CalGray\b/.test(t)) return gray
  const icc = t.match(/^\[\s*\/ICCBased\s+(\d+)\s+\d+\s+R/)
  if (icc) {
    const n = dictNumber(image.resolve(Number.parseInt(icc[1], 10))?.dictText ?? '', 'N') ?? 3
    return parseColorSpace(n === 1 ? '/DeviceGray' : n === 4 ? '/DeviceCMYK' : '/DeviceRGB', image)
  }
  if (/^\[\s*\/(?:Separation|DeviceN)\b/.test(t)) {
    const names = t.match(/^\[\s*\/DeviceN\s*\[([^\]]*)\]/)
    const n = names ? Math.max(1, [...names[1].matchAll(/\//g)].length) : 1
    // Tints are ink coverage: more ink is darker.
    return { components: n, toGray: (c) => 255 * (1 - Math.min(1, Math.max(...c))) }
  }
  const indexed = t.match(
    /^\[\s*\/(?:Indexed|I)\s+(\/\w+|\[[^\]]*\]|\d+\s+\d+\s+R)\s+(\d+)\s+([\s\S]*)\]$/
  )
  if (indexed) {
    const base = parseColorSpace(resolveValue(indexed[1], image), image, depth + 1)
    const hival = Number.parseInt(indexed[2], 10)
    const lookup = readLookup(indexed[3].trim(), image)
    const palette = new Uint8Array(hival + 1)
    for (let i = 0; i <= hival; i += 1) {
      const comps = Array.from(
        { length: base.components },
        (_, k) => (lookup[i * base.components + k] ?? 0) / 255
      )
      palette[i] = clamp(base.toGray(comps))
    }
    return { components: 1, indexed: true, toGray: (c) => palette[Math.round(c[0])] ?? 255 }
  }
  return gray
}

function readLookup(text: string, image: PdfPlacedImage): Uint8Array {
  const ref = text.match(/^(\d+)\s+\d+\s+R$/)
  if (ref) return new Uint8Array(image.resolve(Number.parseInt(ref[1], 10))?.data ?? [])
  const hex = text.match(/^<([0-9A-Fa-f\s]*)>$/)
  if (hex) return new Uint8Array(Buffer.from(hex[1].replace(/\s+/g, ''), 'hex'))
  const lit = text.match(/^\(([\s\S]*)\)$/)
  if (lit) {
    const bytes: number[] = []
    const s = lit[1]
    for (let i = 0; i < s.length; i += 1) {
      if (s[i] !== '\\') {
        bytes.push(s.charCodeAt(i) & 0xff)
        continue
      }
      const next = s[++i]
      const oct = s.slice(i).match(/^[0-7]{1,3}/)
      if (oct) {
        bytes.push(Number.parseInt(oct[0], 8) & 0xff)
        i += oct[0].length - 1
      } else {
        const esc: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12 }
        bytes.push(esc[next] ?? next.charCodeAt(0))
      }
    }
    return new Uint8Array(bytes)
  }
  return new Uint8Array()
}

function decodeImage(image: PdfPlacedImage): DecodedImage | string {
  const dict = image.dictText
  const filters = filterNames(dict)
  for (const f of filters) {
    if (/^(?:JPXDecode|CCITTFaxDecode|CCF|JBIG2Decode|LZWDecode|LZW|RunLengthDecode|RL)$/.test(f)) {
      return f
    }
  }
  if (filters.includes('DCTDecode') || filters.includes('DCT')) {
    try {
      const jpg = jpeg.decode(image.data, {
        useTArray: true,
        formatAsRGBA: true,
        maxMemoryUsageInMB: 1024
      })
      const n = jpg.width * jpg.height
      let sum = 0
      for (let i = 0; i < n; i += 1) sum += jpg.data[i * 4 + 1]
      // CMYK JPEGs are stored either plain or inverted (Adobe convention), and the marker that
      // says which is often missing in PDFs. A scanned page is mostly paper, so a CMYK image that
      // decodes mostly dark was read with the wrong convention.
      const cmyk = parseColorSpace(colorSpaceText(dict, image), image).components === 4
      const inverted = cmyk && sum / Math.max(1, n) < 110
      const pixels = new Uint8Array(n)
      for (let i = 0; i < n; i += 1) {
        const o = i * 4
        const r = jpg.data[o]
        const g = jpg.data[o + 1]
        const bl = jpg.data[o + 2]
        // Darkest channel, not luminance: coloured marks and shading must stay visible to OCR.
        pixels[i] = inverted ? 255 - Math.max(r, g, bl) : Math.min(r, g, bl)
      }
      return { width: jpg.width, height: jpg.height, pixels }
    } catch {
      return 'DCTDecode'
    }
  }

  const width = dictNumber(dict, 'Width') ?? 0
  const height = dictNumber(dict, 'Height') ?? 0
  if (width <= 0 || height <= 0) return 'MissingSize'
  const isMask = /\/ImageMask\s+true\b/.test(dict)
  const bpc = isMask ? 1 : (dictNumber(dict, 'BitsPerComponent') ?? 8)
  const cs = isMask
    ? { components: 1, toGray: (c: readonly number[]) => c[0] * 255 }
    : parseColorSpace(colorSpaceText(dict, image), image)
  const decodeArr = dict.match(/\/Decode\s*\[([^\]]*)\]/)?.[1]
  const decode = decodeArr ? decodeArr.trim().split(/\s+/).map(Number) : undefined
  const max = (1 << bpc) - 1
  const rowBytes = Math.ceil((width * cs.components * bpc) / 8)
  const data = image.data
  if (data.length < rowBytes * height) return 'TruncatedImage'

  const pixels = new Uint8Array(width * height)
  const stencil = isMask ? new Uint8Array(width * height) : undefined
  const comps = new Array<number>(cs.components).fill(0)
  for (let y = 0; y < height; y += 1) {
    const row = y * rowBytes
    for (let x = 0; x < width; x += 1) {
      for (let k = 0; k < cs.components; k += 1) {
        const index = x * cs.components + k
        let v: number
        if (bpc === 8) v = data[row + index]
        else if (bpc === 16) v = data[row + index * 2] / 257
        else {
          const bit = index * bpc
          v = (data[row + (bit >> 3)] >> (8 - bpc - (bit & 7))) & max
        }
        let n = cs.indexed ? v : bpc === 16 ? v / 255 : v / max
        if (!cs.indexed && decode && decode.length >= 2 * (k + 1)) {
          n = decode[2 * k] + n * (decode[2 * k + 1] - decode[2 * k])
        }
        comps[k] = n
      }
      const i = y * width + x
      if (stencil) {
        // Stencil masks paint where the (decoded) sample is 0.
        stencil[i] = comps[0] < 0.5 ? 1 : 0
        pixels[i] = 0
      } else {
        pixels[i] = clamp(cs.toGray(comps))
      }
    }
  }
  return { width, height, pixels, stencil }
}

function invert(m: readonly number[]): number[] | undefined {
  const det = m[0] * m[3] - m[1] * m[2]
  if (Math.abs(det) < 1e-12) return undefined
  return [
    m[3] / det,
    -m[1] / det,
    -m[2] / det,
    m[0] / det,
    (m[2] * m[5] - m[3] * m[4]) / det,
    (m[1] * m[4] - m[0] * m[5]) / det
  ]
}

/** Renders the page's images in display orientation (after /Rotate) at about 300 dpi. */
export function rasterizeScannedPage(page: PdfPageImages): PageRasterResult {
  const [x0, y0, x1, y1] = page.mediaBox
  const pageW = x1 - x0
  const pageH = y1 - y0
  const swap = page.rotate === 90 || page.rotate === 270
  const displayWidth = swap ? pageH : pageW
  const displayHeight = swap ? pageW : pageH
  const scale = Math.min(TARGET_DPI / 72, MAX_SIDE_PX / Math.max(displayWidth, displayHeight))
  const width = Math.max(1, Math.round(displayWidth * scale))
  const height = Math.max(1, Math.round(displayHeight * scale))
  const pixels = new Uint8Array(width * height).fill(255)
  const unsupported: string[] = []

  // Display pixel (dx, dy) -> PDF user space point, accounting for /Rotate (clockwise).
  const toUser = (dx: number, dy: number): [number, number] => {
    const u = dx / scale
    const v = dy / scale
    switch (page.rotate) {
      case 90:
        return [x0 + v, y0 + u]
      case 180:
        return [x1 - u, y0 + v]
      case 270:
        return [x1 - v, y1 - u]
      default:
        return [x0 + u, y1 - v]
    }
  }
  const toDisplay = (ux: number, uy: number): [number, number] => {
    switch (page.rotate) {
      case 90:
        return [(uy - y0) * scale, (ux - x0) * scale]
      case 180:
        return [(x1 - ux) * scale, (uy - y0) * scale]
      case 270:
        return [(y1 - uy) * scale, (x1 - ux) * scale]
      default:
        return [(ux - x0) * scale, (y1 - uy) * scale]
    }
  }

  let drawn = 0
  const drawImage = (placed: PdfPlacedImage): void => {
    const decoded = decodeImage(placed)
    if (typeof decoded === 'string') {
      unsupported.push(decoded)
      return
    }
    const inv = invert(placed.ctm)
    if (!inv) return
    const m = placed.ctm
    const corners = [
      [m[4], m[5]],
      [m[0] + m[4], m[1] + m[5]],
      [m[2] + m[4], m[3] + m[5]],
      [m[0] + m[2] + m[4], m[1] + m[3] + m[5]]
    ].map(([ux, uy]) => toDisplay(ux, uy))
    const minX = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[0]))))
    const maxX = Math.min(width - 1, Math.ceil(Math.max(...corners.map((c) => c[0]))))
    const minY = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[1]))))
    const maxY = Math.min(height - 1, Math.ceil(Math.max(...corners.map((c) => c[1]))))
    for (let dy = minY; dy <= maxY; dy += 1) {
      for (let dx = minX; dx <= maxX; dx += 1) {
        const [ux, uy] = toUser(dx + 0.5, dy + 0.5)
        const s = inv[0] * ux + inv[2] * uy + inv[4]
        const t = inv[1] * ux + inv[3] * uy + inv[5]
        if (s < 0 || s >= 1 || t < 0 || t >= 1) continue
        // Image row 0 is the top of the unit square (t = 1).
        const ix = Math.min(decoded.width - 1, Math.floor(s * decoded.width))
        const iy = Math.min(decoded.height - 1, Math.floor((1 - t) * decoded.height))
        const si = iy * decoded.width + ix
        if (decoded.stencil && !decoded.stencil[si]) continue
        pixels[dy * width + dx] = decoded.pixels[si]
      }
    }
    drawn += 1
  }
  const drawFill = (fill: PdfFilledPath): void => {
    fillPolygons(
      pixels,
      width,
      height,
      fill.polygons.map((poly) => poly.map(([ux, uy]) => toDisplay(ux, uy))),
      fill.evenOdd,
      fill.gray
    )
    drawn += 1
  }
  const order = page.order ?? page.images.map((_, index) => ({ kind: 'image' as const, index }))
  for (const step of order) {
    if (step.kind === 'image') drawImage(page.images[step.index])
    else drawFill(page.fills[step.index])
  }
  if (drawn === 0) return { unsupported }
  return {
    raster: { width, height, pixels, scale, displayWidth, displayHeight },
    unsupported
  }
}

/** Scanline polygon fill in raster pixels, sampling each pixel at its centre. */
function fillPolygons(
  pixels: Uint8Array,
  width: number,
  height: number,
  polygons: ReadonlyArray<ReadonlyArray<readonly [number, number]>>,
  evenOdd: boolean,
  gray: number
): void {
  let minY = Infinity
  let maxY = -Infinity
  const edges: Array<{ x0: number; y0: number; x1: number; y1: number; dir: number }> = []
  for (const poly of polygons) {
    for (let i = 0; i < poly.length; i += 1) {
      const [ax, ay] = poly[i]
      const [bx, by] = poly[(i + 1) % poly.length]
      if (ay === by) continue
      edges.push(
        ay < by
          ? { x0: ax, y0: ay, x1: bx, y1: by, dir: 1 }
          : { x0: bx, y0: by, x1: ax, y1: ay, dir: -1 }
      )
      minY = Math.min(minY, ay, by)
      maxY = Math.max(maxY, ay, by)
    }
  }
  const yStart = Math.max(0, Math.floor(minY))
  const yEnd = Math.min(height - 1, Math.ceil(maxY))
  const hits: Array<{ x: number; dir: number }> = []
  for (let y = yStart; y <= yEnd; y += 1) {
    const sy = y + 0.5
    hits.length = 0
    for (const e of edges) {
      if (sy < e.y0 || sy >= e.y1) continue
      hits.push({ x: e.x0 + ((sy - e.y0) * (e.x1 - e.x0)) / (e.y1 - e.y0), dir: e.dir })
    }
    hits.sort((p, q) => p.x - q.x)
    let winding = 0
    for (let i = 0; i < hits.length - 1; i += 1) {
      winding += evenOdd ? 1 : hits[i].dir
      const inside = evenOdd ? winding % 2 === 1 : winding !== 0
      if (!inside) continue
      const from = Math.max(0, Math.ceil(hits[i].x - 0.5))
      const to = Math.min(width - 1, Math.floor(hits[i + 1].x - 0.5))
      if (to >= from) pixels.fill(gray, y * width + from, y * width + to + 1)
    }
  }
}

/** Rotates a raster clockwise by 90, 180 or 270 degrees. */
export function rotateRaster(r: GrayRaster, degrees: 90 | 180 | 270): GrayRaster {
  const swap = degrees !== 180
  const width = swap ? r.height : r.width
  const height = swap ? r.width : r.height
  const pixels = new Uint8Array(width * height)
  for (let y = 0; y < r.height; y += 1) {
    for (let x = 0; x < r.width; x += 1) {
      let nx: number
      let ny: number
      if (degrees === 90) {
        nx = r.height - 1 - y
        ny = x
      } else if (degrees === 180) {
        nx = r.width - 1 - x
        ny = r.height - 1 - y
      } else {
        nx = y
        ny = r.width - 1 - x
      }
      pixels[ny * width + nx] = r.pixels[y * r.width + x]
    }
  }
  return { width, height, pixels }
}

/** Encodes an 8-bit grayscale PNG. */
export function encodeGrayPng(r: GrayRaster): Buffer {
  const raw = Buffer.alloc((r.width + 1) * r.height)
  for (let y = 0; y < r.height; y += 1) {
    raw[y * (r.width + 1)] = 0
    raw.set(r.pixels.subarray(y * r.width, (y + 1) * r.width), y * (r.width + 1) + 1)
  }
  const chunk = (type: string, body: Buffer): Buffer => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(body.length)
    const typed = Buffer.concat([Buffer.from(type, 'latin1'), body])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(typed) >>> 0)
    return Buffer.concat([len, typed, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(r.width, 0)
  ihdr.writeUInt32BE(r.height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 0 // grayscale
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

/**
 * Erases table ruling: horizontal and vertical runs of dark pixels much longer than any glyph
 * stroke. On scanned tables OCR otherwise reads the rules as "|", "[" or "rr" and fuses them with
 * the marks in the cells. Returns a new raster; coordinates are unchanged.
 */
export function removeRuledLines(r: GrayRaster, minRunPx?: number): GrayRaster {
  const { width, height } = r
  const src = r.pixels
  const out = Uint8Array.from(src)
  const dark = (v: number): boolean => v < 160
  const minRun = minRunPx ?? Math.max(60, Math.round(Math.min(width, height) * 0.035))
  for (let y = 0; y < height; y += 1) {
    let start = -1
    for (let x = 0; x <= width; x += 1) {
      const isDark = x < width && dark(src[y * width + x])
      if (isDark && start < 0) start = x
      if (!isDark && start >= 0) {
        if (x - start >= minRun) out.fill(255, y * width + start, y * width + x)
        start = -1
      }
    }
  }
  for (let x = 0; x < width; x += 1) {
    let start = -1
    for (let y = 0; y <= height; y += 1) {
      const isDark = y < height && dark(src[y * width + x])
      if (isDark && start < 0) start = y
      if (!isDark && start >= 0) {
        if (y - start >= minRun) for (let k = start; k < y; k += 1) out[k * width + x] = 255
        start = -1
      }
    }
  }
  return { width, height, pixels: out }
}
