#!/usr/bin/env node
// Builds the offline OCR runtime into out/ocr: a self-contained worker bundle, the tesseract.js
// WASM core (LSTM builds only) and the English language data. electron-builder ships out/ocr as
// the `ocr` extra resource; nothing is downloaded at run time.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'

const root = resolve(import.meta.dirname, '..')
const out = join(root, 'out/ocr')
rmSync(out, { recursive: true, force: true })
mkdirSync(join(out, 'core'), { recursive: true })
mkdirSync(join(out, 'lang'), { recursive: true })

await build({
  entryPoints: [join(root, 'src/main/clinarc/ocr/tesseract-worker.ts')],
  outfile: join(out, 'ocr-worker.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  logLevel: 'warning',
  legalComments: 'external'
})

const core = join(root, 'node_modules/tesseract.js-core')
for (const variant of [
  'tesseract-core-lstm',
  'tesseract-core-simd-lstm',
  'tesseract-core-relaxedsimd-lstm'
]) {
  for (const ext of ['.js', '.wasm'])
    copyFileSync(join(core, variant + ext), join(out, 'core', variant + ext))
}
copyFileSync(join(core, 'LICENSE'), join(out, 'core', 'LICENSE'))
copyFileSync(
  join(root, 'node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'),
  join(out, 'lang', 'eng.traineddata.gz')
)
// Licence texts for everything the OCR feature ships (worker bundle, WASM core, language data,
// and the JPEG decoder bundled into the main process).
const notices = [
  ['tesseract.js', 'LICENSE.md'],
  ['tesseract.js-core', 'LICENSE'],
  ['wasm-feature-detect', 'LICENSE'],
  ['regenerator-runtime', 'LICENSE'],
  ['is-url', 'LICENSE-MIT'],
  ['bmp-js', 'LICENSE'],
  ['zlibjs', 'LICENSE'],
  ['jpeg-js', 'LICENSE']
].map(([name, file]) => {
  const pkg = JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8'))
  const path = join(root, 'node_modules', name, file)
  if (!existsSync(path)) throw new Error(`Licence file missing for ${name}: ${file}`)
  return `## ${name} ${pkg.version} (${pkg.license})\n\n${readFileSync(path, 'utf8').trim()}\n`
})
notices.push(
  '## English language data (eng.traineddata, tessdata_best integer model via @tesseract.js-data/eng)\n\n' +
    'Tesseract OCR language data, Copyright Google LLC and the Tesseract authors, licensed under the ' +
    'Apache License 2.0 (text above, under tesseract.js-core).\n'
)
writeFileSync(
  join(out, 'THIRD_PARTY_NOTICES.md'),
  `# Offline OCR: third-party notices\n\n${notices.join('\n')}`
)
console.log(out)
