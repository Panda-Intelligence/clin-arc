import { join } from 'node:path'
import type { TesseractRuntimePaths } from './tesseract-engine.ts'

/**
 * OCR runtime built by scripts/build-ocr-runtime.mjs into `<root>/ocr`: the bundled worker, the
 * WASM core and the English language data. Packaged apps ship it as an extra resource.
 */
export function builtOcrRuntimePaths(ocrDir: string): TesseractRuntimePaths {
  return {
    workerPath: join(ocrDir, 'ocr-worker.cjs'),
    coreDir: join(ocrDir, 'core'),
    langDir: join(ocrDir, 'lang')
  }
}

/** The same runtime straight from the source tree and node_modules (tests and scripts). */
export function sourceOcrRuntimePaths(repoRoot: string): TesseractRuntimePaths {
  return {
    workerPath: join(repoRoot, 'src/main/clinarc/ocr/tesseract-worker.ts'),
    coreDir: join(repoRoot, 'node_modules/tesseract.js-core'),
    langDir: join(repoRoot, 'node_modules/@tesseract.js-data/eng/4.0.0_best_int')
  }
}
