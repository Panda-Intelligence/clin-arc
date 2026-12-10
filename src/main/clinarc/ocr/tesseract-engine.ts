import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createWorker, OEM, type Worker } from 'tesseract.js'
import type { OcrWord, OfflineOcrEngine } from './scanned-pdf-ocr.ts'

/** Local files the OCR engine needs. Nothing is downloaded. */
export interface TesseractRuntimePaths {
  /** The worker script (built from tesseract-worker.ts). */
  readonly workerPath: string
  /** Directory with tesseract-core-*-lstm.js and their .wasm files. */
  readonly coreDir: string
  /** Directory with eng.traineddata.gz. */
  readonly langDir: string
}

export function missingOcrRuntimeFiles(paths: TesseractRuntimePaths): string[] {
  return [
    paths.workerPath,
    join(paths.coreDir, 'tesseract-core-lstm.js'),
    join(paths.coreDir, 'tesseract-core-lstm.wasm'),
    join(paths.langDir, 'eng.traineddata.gz')
  ].filter((p) => !existsSync(p))
}

interface TesseractBox {
  x0: number
  y0: number
  x1: number
  y1: number
}
interface TesseractWord {
  text: string
  confidence: number
  bbox: TesseractBox
}
interface TesseractBlocks {
  blocks?: Array<{
    paragraphs?: Array<{ lines?: Array<{ bbox: TesseractBox; words?: TesseractWord[] }> }>
  }> | null
}

/** English OCR with tesseract.js (Apache-2.0) in a worker thread, from bundled local files. */
export class TesseractOcrEngine implements OfflineOcrEngine {
  readonly #paths: TesseractRuntimePaths
  #worker: Promise<Worker> | undefined

  constructor(paths: TesseractRuntimePaths) {
    this.#paths = {
      workerPath: resolve(paths.workerPath),
      coreDir: resolve(paths.coreDir),
      langDir: resolve(paths.langDir)
    }
  }

  #ensureWorker(): Promise<Worker> {
    if (!this.#worker) {
      const missing = missingOcrRuntimeFiles(this.#paths)
      if (missing.length > 0) {
        return Promise.reject(
          new Error(`OCR_RUNTIME_MISSING: offline OCR files are missing (${missing.join(', ')}).`)
        )
      }
      this.#worker = createWorker('eng', OEM.LSTM_ONLY, {
        workerPath: this.#paths.workerPath,
        corePath: this.#paths.coreDir,
        langPath: this.#paths.langDir,
        cacheMethod: 'none',
        gzip: true,
        workerBlobURL: false
      }).then(async (worker) => {
        // Keep runs of spaces so table columns stay separate words.
        await worker.setParameters({ preserve_interword_spaces: '1' })
        return worker
      })
      this.#worker.catch(() => {
        this.#worker = undefined
      })
    }
    return this.#worker
  }

  async recognize(png: Buffer): Promise<readonly OcrWord[]> {
    const worker = await this.#ensureWorker()
    const { data } = (await worker.recognize(png, {}, { blocks: true, text: false })) as {
      data: TesseractBlocks
    }
    const words: OcrWord[] = []
    for (const block of data.blocks ?? []) {
      for (const para of block.paragraphs ?? []) {
        for (const line of para.lines ?? []) {
          const lineHeight = line.bbox.y1 - line.bbox.y0
          for (const w of line.words ?? []) {
            words.push({ text: w.text, confidence: w.confidence, bbox: w.bbox, lineHeight })
          }
        }
      }
    }
    return words
  }

  async dispose(): Promise<void> {
    const worker = this.#worker
    this.#worker = undefined
    if (worker) await (await worker.catch(() => undefined))?.terminate()
  }
}
