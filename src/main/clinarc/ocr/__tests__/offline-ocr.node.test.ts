import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { deflateSync, inflateSync } from 'node:zlib'
import jpeg from 'jpeg-js'
import {
  parsePdfBufferWithLayout,
  readScannedPdfPages
} from '../../parser/pdf-flate-layout-parser.ts'
import { encodeGrayPng, rasterizeScannedPage, rotateRaster } from '../page-raster.ts'
import { recognizeScannedPdf, type OcrWord, type OfflineOcrEngine } from '../scanned-pdf-ocr.ts'
import { TesseractOcrEngine } from '../tesseract-engine.ts'
import { sourceOcrRuntimePaths } from '../runtime-paths.ts'
import { ClinArcMainCoordinator, registerClinArcIpcHandlers } from '../../ipc-handlers.ts'
import {
  CLINARC_IPC_CHANNELS,
  CLINARC_RUN_PROGRESS_EVENT,
  type ClinArcRunProgress
} from '../../../../shared/clinarc/ipc-contract.ts'

const REPO = resolve(import.meta.dirname, '../../../../..')

interface ImageSpec {
  readonly dict: string
  readonly data: Buffer
}

/** A PDF whose pages draw only images, like a scan. `content` draws the images. */
function scannedPdf(
  pages: ReadonlyArray<{ content: string; images: ImageSpec[]; extra?: string }>
): Buffer {
  const bodies = new Map<number, Buffer>()
  let next = 3
  const pageIds: number[] = []
  for (const page of pages) {
    const pageId = next++
    const contentId = next++
    pageIds.push(pageId)
    const content = Buffer.from(page.content, 'latin1')
    bodies.set(
      contentId,
      Buffer.concat([
        Buffer.from(`<< /Length ${content.length} >>\nstream\n`),
        content,
        Buffer.from('\nendstream')
      ])
    )
    const names: string[] = []
    page.images.forEach((img, i) => {
      const id = next++
      names.push(`/Im${i} ${id} 0 R`)
      bodies.set(
        id,
        Buffer.concat([
          Buffer.from(
            `<< /Type /XObject /Subtype /Image ${img.dict} /Length ${img.data.length} >>\nstream\n`
          ),
          img.data,
          Buffer.from('\nendstream')
        ])
      )
    })
    bodies.set(
      pageId,
      Buffer.from(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] ${page.extra ?? ''} /Resources << /XObject << ${names.join(' ')} >> >> /Contents ${contentId} 0 R >>`
      )
    )
  }
  bodies.set(1, Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'))
  bodies.set(
    2,
    Buffer.from(
      `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>`
    )
  )
  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n')]
  for (const id of [...bodies.keys()].sort((a, b) => a - b)) {
    chunks.push(Buffer.from(`${id} 0 obj\n`), bodies.get(id)!, Buffer.from('\nendobj\n'))
  }
  chunks.push(Buffer.from('trailer\n<< /Root 1 0 R >>\n%%EOF\n'))
  return Buffer.concat(chunks)
}

const gray = (width: number, height: number, pixels: number[]): ImageSpec => ({
  dict: `/Width ${width} /Height ${height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`,
  data: deflateSync(Buffer.from(pixels))
})

test('Scanned pages are found and their images composited where the page draws them', () => {
  // A 2x1 image (black, mid-gray) drawn over the right half of a 200x100 pt page.
  const pdf = scannedPdf([
    { content: 'q 100 0 0 100 100 0 cm /Im0 Do Q', images: [gray(2, 1, [0, 128])] }
  ])
  const [page] = readScannedPdfPages(pdf)
  assert.equal(page.pageNumber, 1)
  const { raster, unsupported } = rasterizeScannedPage(page)
  assert.ok(raster)
  assert.deepEqual(unsupported, [])
  assert.equal(raster.width, Math.round(200 * raster.scale))
  const at = (xPt: number, yPtFromTop: number): number =>
    raster.pixels[
      Math.floor(yPtFromTop * raster.scale) * raster.width + Math.floor(xPt * raster.scale)
    ]
  assert.equal(at(50, 50), 255) // paper, left half
  assert.equal(at(125, 50), 0) // first image pixel
  assert.equal(at(175, 50), 128) // second image pixel
})

test('Page /Rotate, 1-bit stencil masks, indexed colour and JPEG images are rendered', () => {
  const mask: ImageSpec = {
    dict: '/Width 8 /Height 1 /ImageMask true',
    data: Buffer.from([0b00001111])
  }
  const indexed: ImageSpec = {
    dict: '/Width 2 /Height 1 /ColorSpace [/Indexed /DeviceRGB 1 <FFFFFF 0000FF>] /BitsPerComponent 8',
    data: Buffer.from([0, 1])
  }
  const rgba = Buffer.alloc(16 * 16 * 4, 255)
  const jpg: ImageSpec = {
    dict: '/Width 16 /Height 16 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode',
    data: Buffer.from(jpeg.encode({ data: rgba, width: 16, height: 16 }, 90).data)
  }
  const pdf = scannedPdf([
    { content: 'q 200 0 0 100 0 0 cm /Im0 Do Q', images: [mask] },
    { content: 'q 200 0 0 100 0 0 cm /Im0 Do Q', images: [indexed], extra: '/Rotate 90' },
    { content: 'q 200 0 0 100 0 0 cm /Im0 Do Q', images: [jpg] }
  ])
  const pages = readScannedPdfPages(pdf)
  assert.equal(pages.length, 3)

  const m = rasterizeScannedPage(pages[0]).raster!
  // The mask paints where the sample is 0 (the left half) and leaves the rest as paper.
  assert.equal(m.pixels[Math.floor(m.height / 2) * m.width + 10], 0)
  assert.equal(m.pixels[Math.floor(m.height / 2) * m.width + m.width - 10], 255)

  const r = rasterizeScannedPage(pages[1]).raster!
  assert.equal(r.displayWidth, 100)
  assert.equal(r.displayHeight, 200)
  // Blue (index 1) is dark in the darkest-channel conversion; after a clockwise turn the right
  // half of the page is at the bottom.
  assert.equal(r.pixels[(r.height - 10) * r.width + Math.floor(r.width / 2)], 0)
  assert.equal(r.pixels[10 * r.width + Math.floor(r.width / 2)], 255)

  const j = rasterizeScannedPage(pages[2]).raster!
  assert.ok(j.pixels[Math.floor(j.height / 2) * j.width + Math.floor(j.width / 2)] > 240)
})

test('Inline images and text drawn as vector outlines are rendered for OCR', () => {
  // Inline image: a 2x1 gray image (black, white) embedded in the content stream.
  const inline = 'q 200 0 0 100 0 0 cm BI /W 2 /H 1 /CS /G /BPC 8 ID \x00\xff EI Q'
  // 160 small filled squares (outlined "text") on an otherwise empty page.
  const squares = Array.from(
    { length: 160 },
    (_, i) => `${10 + (i % 40) * 4} ${20 + Math.floor(i / 40) * 10} 2 2 re f`
  ).join('\n')
  const pdf = scannedPdf([
    { content: inline, images: [] },
    { content: `0 0 0 rg\n${squares}`, images: [] },
    { content: '0 0 0 rg 10 10 5 5 re f', images: [] }
  ])
  const pages = readScannedPdfPages(pdf)
  assert.deepEqual(
    pages.map((p) => p.pageNumber),
    [1, 2],
    'a page with only a few shapes is not read as outlined text'
  )

  const a = rasterizeScannedPage(pages[0]).raster!
  const mid = Math.floor(a.height / 2) * a.width
  assert.equal(a.pixels[mid + 10], 0)
  assert.equal(a.pixels[mid + a.width - 10], 255)

  const b = rasterizeScannedPage(pages[1]).raster!
  const px = (xPt: number, yPtFromTop: number): number =>
    b.pixels[Math.floor(yPtFromTop * b.scale) * b.width + Math.floor(xPt * b.scale)]
  assert.equal(px(11, 100 - 21), 0) // inside the first square (x 10–12, y 20–22)
  assert.equal(px(13, 100 - 21), 255) // the gap after it

  // Inline image data is not read as text.
  const parsed = parsePdfBufferWithLayout(pdf)
  assert.ok(!parsed.sections.some((s) => s.paragraphs.some((p) => p.includes('EI'))))
})

test('Unsupported image encodings are reported instead of read as blank paper', () => {
  const pdf = scannedPdf([
    {
      content: 'q 200 0 0 100 0 0 cm /Im0 Do Q',
      images: [
        {
          dict: '/Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /JPXDecode',
          data: Buffer.alloc(10)
        }
      ]
    }
  ])
  const result = rasterizeScannedPage(readScannedPdfPages(pdf)[0])
  assert.equal(result.raster, undefined)
  assert.deepEqual(result.unsupported, ['JPXDecode'])
})

test('Grayscale PNG encoding round-trips and rotation turns clockwise', () => {
  const raster = { width: 3, height: 2, pixels: Uint8Array.from([1, 2, 3, 4, 5, 6]) }
  const png = encodeGrayPng(raster)
  assert.deepEqual([...png.subarray(1, 4)], [0x50, 0x4e, 0x47])
  assert.equal(png.readUInt32BE(16), 3)
  assert.equal(png.readUInt32BE(20), 2)
  const idatLength = png.readUInt32BE(33)
  const rows = inflateSync(png.subarray(41, 41 + idatLength))
  assert.deepEqual([...rows], [0, 1, 2, 3, 0, 4, 5, 6])
  assert.deepEqual([...rotateRaster(raster, 90).pixels], [4, 1, 5, 2, 6, 3])
})

/** Words laid out as a small schedule of activities, in raster pixels of a 200x100 pt page. */
function scheduleWords(scale: number): OcrWord[] {
  const px = (v: number): number => Math.round(v * scale)
  const word = (text: string, xPt: number, yPtFromTop: number, conf = 92): OcrWord => ({
    text,
    confidence: conf,
    bbox: {
      x0: px(xPt),
      y0: px(yPtFromTop - 4),
      x1: px(xPt + text.length * 3.5),
      y1: px(yPtFromTop + 2)
    },
    lineHeight: px(7)
  })
  const rows: Array<[string, number[]]> = [
    ['Consent', [0]],
    ['Vitals', [0, 1, 2]],
    ['ECG', [0, 2]],
    ['Labs', [1, 2]]
  ]
  const cols = [110, 140, 170]
  const words = [
    word('Activity', 10, 20),
    word('Screening', 100, 20),
    word('Day1', 136, 20),
    word('EOT', 166, 20)
  ]
  rows.forEach(([label, marks], i) => {
    const y = 35 + i * 12
    words.push(word(label, 10, y))
    for (const c of marks) words.push(word('X', cols[c], y))
  })
  return words
}

class FakeEngine implements OfflineOcrEngine {
  calls = 0
  readonly reply: (call: number, png: Buffer) => OcrWord[]
  constructor(reply: (call: number, png: Buffer) => OcrWord[]) {
    this.reply = reply
  }
  async recognize(png: Buffer): Promise<readonly OcrWord[]> {
    this.calls += 1
    return this.reply(this.calls, png)
  }
  async dispose(): Promise<void> {
    this.calls = 0
  }
}

test('OCR words of a scanned schedule run through the same table reading as text', async () => {
  const pdf = scannedPdf([
    { content: 'q 200 0 0 100 0 0 cm /Im0 Do Q', images: [gray(1, 1, [255])] }
  ])
  const scale = rasterizeScannedPage(readScannedPdfPages(pdf)[0]).raster!.scale
  const engine = new FakeEngine(() => scheduleWords(scale))
  const ocr = await recognizeScannedPdf(pdf, engine)
  assert.equal(engine.calls, 1)
  const page = ocr.pages.get(1)
  assert.ok(page)
  assert.ok(page.confidence > 0.9)

  const parsed = parsePdfBufferWithLayout(pdf, { ocrPages: ocr.pages })
  const soa = parsed.tables.find((t) => t.tableId.startsWith('PDF-SOA'))
  assert.ok(soa, 'schedule grid recognised from OCR words')
  assert.deepEqual(
    soa.rows.map((r) => r[0]),
    ['Consent', 'Vitals', 'ECG', 'Labs']
  )
  assert.deepEqual(soa.rows[1].slice(1), ['X', 'X', 'X'])
  assert.ok(soa.ocrConfidence !== undefined && soa.ocrConfidence > 0.9)
  assert.ok(!parsed.sections.some((s) => s.isScannedWithoutText))
})

test('A page read as sideways text is read again rotated and the upright reading is kept', async () => {
  const pdf = scannedPdf([
    { content: 'q 200 0 0 100 0 0 cm /Im0 Do Q', images: [gray(1, 1, [255])] }
  ])
  const tall = (text: string, i: number): OcrWord => ({
    text,
    confidence: 85,
    bbox: { x0: 10 + i * 30, y0: 10, x1: 30 + i * 30, y1: 120 },
    lineHeight: 110
  })
  const wide = (text: string, i: number): OcrWord => ({
    text,
    confidence: 90,
    bbox: { x0: 10 + i * 120, y0: 10, x1: 120 + i * 120, y1: 30 },
    lineHeight: 20
  })
  const texts = ['Schedule', 'of', 'Activities', 'Screening', 'Baseline', 'Week', 'Visit']
  const engine = new FakeEngine((call) => texts.map(call === 2 ? wide : tall))
  const ocr = await recognizeScannedPdf(pdf, engine)
  assert.equal(engine.calls, 3)
  const spans = ocr.pages.get(1)!.spans
  assert.ok(spans.every((s) => s.bbox[2] - s.bbox[0] > s.bbox[3] - s.bbox[1]))
})

test('Coordinator: prepareOcr reads a scanned SoA so the pre-check uses it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clinarc-ocr-'))
  try {
    const pdf = scannedPdf([
      { content: 'q 200 0 0 100 0 0 cm /Im0 Do Q', images: [gray(1, 1, [255])] }
    ])
    mkdirSync(join(root, 'docs'))
    const soaPath = join(root, 'docs', 'soa.pdf')
    writeFileSync(soaPath, pdf)
    const protocolPath = join(root, 'docs', 'protocol.md')
    writeFileSync(
      protocolPath,
      '# Protocol\n\nA 12-lead ECG will be performed at Screening and End of Treatment.\n'
    )
    const scale = rasterizeScannedPage(readScannedPdfPages(pdf)[0]).raster!.scale
    const engine = new FakeEngine(() => scheduleWords(scale))
    const coordinator = new ClinArcMainCoordinator({
      sessionIndexDir: join(root, 'sessions'),
      rulePackPath: join(REPO, 'resources/clinarc-rules/core-consistency-v1.json'),
      ocrEngine: engine
    })
    const req = {
      sessionId: 'OCR-1',
      outputDir: join(root, 'out'),
      actorAlias: 'Tester',
      sources: [
        { documentId: 'P', role: 'PROTOCOL' as const, filePath: protocolPath },
        { documentId: 'S', role: 'SOA' as const, filePath: soaPath }
      ]
    }
    const progress: ClinArcRunProgress[] = []
    await coordinator.prepareOcr(req, (p) => progress.push(p))
    assert.deepEqual(progress, [{ stage: 'OCR', role: 'SOA', page: 1, pages: 1 }])
    await coordinator.prepareOcr(req, (p) => progress.push(p)) // cached by file digest
    assert.equal(engine.calls, 1)
    assert.equal(progress.length, 1)
    const snapshot = coordinator.runPreCheck(req)
    const soaPreview = snapshot.documentPreviews?.find((d) => d.role === 'SOA')
    assert.ok(soaPreview?.tables.some((t) => t.rows.length === 4))
    assert.ok(
      !snapshot.parseBlindSpots.some((b) => b.role === 'SOA' && b.parseStatus === 'PARSE_FAILED')
    )
    await coordinator.dispose()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('Tesseract engine loads only local files and never touches the network', async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = (() => {
    throw new Error('network used')
  }) as typeof fetch
  const engine = new TesseractOcrEngine(sourceOcrRuntimePaths(REPO))
  try {
    const blank = encodeGrayPng({
      width: 200,
      height: 80,
      pixels: new Uint8Array(200 * 80).fill(255)
    })
    assert.deepEqual(await engine.recognize(blank), [])
  } finally {
    await engine.dispose()
    globalThis.fetch = realFetch
  }
  const missing = new TesseractOcrEngine({
    workerPath: '/nope.js',
    coreDir: '/nope',
    langDir: '/nope'
  })
  await assert.rejects(missing.recognize(Buffer.alloc(0)), /OCR_RUNTIME_MISSING/)
})

test('IPC: a running pre-check reports OCR pages and the checking step to the renderer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clinarc-ocr-ipc-'))
  try {
    const pdf = scannedPdf([
      { content: 'q 200 0 0 100 0 0 cm /Im0 Do Q', images: [gray(1, 1, [255])] },
      { content: 'q 200 0 0 100 0 0 cm /Im0 Do Q', images: [gray(1, 1, [255])] }
    ])
    mkdirSync(join(root, 'docs'))
    const soaPath = join(root, 'docs', 'soa.pdf')
    writeFileSync(soaPath, pdf)
    const scale = rasterizeScannedPage(readScannedPdfPages(pdf)[0]).raster!.scale
    const coordinator = new ClinArcMainCoordinator({
      sessionIndexDir: join(root, 'sessions'),
      rulePackPath: join(REPO, 'resources/clinarc-rules/core-consistency-v1.json'),
      ocrEngine: new FakeEngine(() => scheduleWords(scale))
    })
    const handlers = new Map<string, (ev: unknown, payload: never) => unknown>()
    registerClinArcIpcHandlers((channel, listener) => handlers.set(channel, listener), coordinator)
    const sent: Array<[string, unknown]> = []
    const ev = {
      sender: { send: (channel: string, payload: unknown) => sent.push([channel, payload]) }
    }
    await handlers.get(CLINARC_IPC_CHANNELS.runPreCheck)!(ev, {
      sessionId: 'OCR-IPC',
      outputDir: join(root, 'out'),
      actorAlias: 'Tester',
      sources: [{ documentId: 'S', role: 'SOA', filePath: soaPath }]
    } as never)
    assert.deepEqual(sent, [
      [CLINARC_RUN_PROGRESS_EVENT, { stage: 'OCR', role: 'SOA', page: 1, pages: 2 }],
      [CLINARC_RUN_PROGRESS_EVENT, { stage: 'OCR', role: 'SOA', page: 2, pages: 2 }],
      [CLINARC_RUN_PROGRESS_EVENT, { stage: 'CHECK' }]
    ])
    assert.ok(!JSON.stringify(sent).includes(root), 'progress never carries paths')
    await coordinator.dispose()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
