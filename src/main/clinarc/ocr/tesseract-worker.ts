// Tesseract worker thread for offline OCR. It replaces tesseract.js's Node worker script so that
// (1) the WASM core is loaded from a local directory passed as `corePath`, and (2) any attempt to
// fetch over the network fails: language data must come from the bundled local directory.
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { access, readFile, unlink, writeFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import { parentPort } from 'node:worker_threads'
import { relaxedSimd, simd } from 'wasm-feature-detect'
// @ts-expect-error -- CommonJS internals of tesseract.js without type declarations
import tesseractWorker from 'tesseract.js/src/worker-script/index.js'

let core: unknown = null

async function getCore(_oem: number, coreDir: string): Promise<unknown> {
  if (core === null) {
    const variant = (await relaxedSimd())
      ? 'tesseract-core-relaxedsimd-lstm.js'
      : (await simd())
        ? 'tesseract-core-simd-lstm.js'
        : 'tesseract-core-lstm.js'
    core = createRequire(join(coreDir, variant))(join(coreDir, variant))
  }
  return core
}

tesseractWorker.setAdapter({
  getCore: (oem: number, coreDir: string) => getCore(oem, coreDir),
  gunzip: gunzipSync,
  fetch: () => Promise.reject(new Error('OCR_NETWORK_DISABLED: offline OCR never downloads data.')),
  readCache: (path: string) => readFile(path),
  writeCache: (path: string, data: Uint8Array) => writeFile(path, data),
  deleteCache: (path: string) => unlink(path).catch(() => undefined),
  checkCache: (path: string) =>
    access(path)
      .then(() => true)
      .catch(() => false)
})

parentPort?.on('message', (packet: unknown) => {
  tesseractWorker.dispatchHandlers(packet, (obj: unknown) => parentPort?.postMessage(obj))
})
