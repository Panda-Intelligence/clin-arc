import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { seedReviewerProfile } from './clinarc-smoke-profile.mjs'
import { _electron as electron } from 'playwright'

const binary = process.argv[2]
if (!binary) throw new Error('Provide the installed ClinArc demo executable path.')
const root = await mkdtemp(join(tmpdir(), 'clinarc-installed-references-'))
const profile = join(root, 'profile')
const catalog = join(root, 'catalog.json')
const registry = join(root, 'registry.json')
const entry = {
  id: 'PARTNER-REFERENCE',
  version: '1',
  name: 'Synthetic partner reference',
  concept: 'Reference validation',
  population: '',
  languages: [],
  recall: '',
  burden: '',
  sourceUrl: 'https://catalog.example.org/instruments?id=12&lang=en%2DGB#metadata',
  permissionUrl: 'https://rights.example.org/contact?instrument=12',
  reportedPermission: 'unknown',
  rightsReference: ''
}
const expected = [
  'https://qol.eortc.org/questionnaire/eortc-qlq-c30/',
  'https://qol.eortc.org/form/',
  'https://euroqol.org/information-and-support/euroqol-instruments/eq-5d-5l/',
  'https://registration.euroqol.org/',
  entry.sourceUrl,
  entry.permissionUrl,
  'https://clinicaltrials.gov/study/NCT06657066'
]
let app
let stage = 'launch'
try {
  await mkdir(profile)
  await seedReviewerProfile(profile)
  await writeFile(
    catalog,
    JSON.stringify({
      schemaVersion: 1,
      use: 'authorized-instrument-metadata',
      entries: [entry]
    })
  )
  await writeFile(
    registry,
    JSON.stringify({
      protocolSection: {
        identificationModule: { nctId: 'NCT06657066', briefTitle: 'Synthetic reference comparator' }
      }
    })
  )
  app = await electron.launch({
    executablePath: resolve(binary),
    args: ['--user-data-dir=' + profile, '--use-mock-keychain', '--lang=en-US'],
    env: { ...process.env, LANG: 'en_US.UTF-8' },
    timeout: 35000
  })
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), true)
  // Capture only the final operating-system call. Renderer, preload, source schema,
  // reference resolution and installed-main IPC authorization all run normally.
  await app.evaluate(({ shell }) => {
    globalThis.referenceCalls = []
    globalThis.failReferenceOpen = false
    shell.openExternal = async (url, ...options) => {
      globalThis.referenceCalls.push({ url, options })
      if (globalThis.failReferenceOpen) throw new Error('Synthetic browser failure')
    }
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  await page.waitForFunction(() => Boolean(window.clinarc?.sponsorDesign?.openStudyReference))
  await page.getByRole('button', { name: 'Study design workspace', exact: true }).click()
  await page.getByRole('button', { name: 'eCOA selection', exact: true }).click()
  stage = 'built-in instrument source and permission links'
  const sources = page.getByRole('link', { name: 'Instrument source', exact: true })
  const permissions = page.getByRole('link', { name: 'Permission contact', exact: true })
  for (let i = 0; i < 2; i++) {
    await sources.nth(i).click()
    await permissions.nth(i).click()
  }
  stage = 'imported catalog with exact query strings'
  await page
    .getByLabel('Import authorized instrument metadata', { exact: true })
    .setInputFiles(catalog)
  await page.getByText(entry.name, { exact: true }).waitFor()
  await sources.nth(2).click()
  await permissions.nth(2).click()
  stage = 'ClinicalTrials.gov original citation'
  await page.getByRole('button', { name: 'Comparator studies', exact: true }).click()
  await page.getByLabel('Import ClinicalTrials.gov JSON', { exact: true }).setInputFiles(registry)
  await page.getByRole('link', { name: 'NCT06657066', exact: true }).click()
  const captured = await app.evaluate(() => globalThis.referenceCalls)
  assert.deepEqual(
    captured,
    expected.map((url) => ({ url, options: [] }))
  )
  stage = 'rejected destinations and popup isolation'
  const rejected = await page.evaluate(async (sample) => {
    const requests = [
      { url: 'https://evil.example/' },
      { kind: 'trial', nctId: 'NCT06657066?target=https://evil.example/' },
      { kind: 'trial', nctId: 'NCT06657066', url: 'https://evil.example/' },
      { kind: 'instrument', entry: sample, link: 'source', query: { extra: 'private' } },
      ...[
        'http://example.org/',
        'file:///private/not-a-file',
        'javascript:alert(1)',
        'mailto:owner@example.org',
        'https://user:password@example.org/',
        'https://example.org/\nprivate'
      ].map((sourceUrl) => ({
        kind: 'instrument',
        entry: { ...sample, sourceUrl },
        link: 'source'
      }))
    ]
    const outcomes = []
    for (const request of requests) {
      try {
        await window.clinarc.sponsorDesign.openStudyReference(request)
        outcomes.push(false)
      } catch {
        outcomes.push(true)
      }
    }
    return outcomes
  }, entry)
  assert.ok(rejected.every(Boolean))
  assert.equal(await app.evaluate(() => globalThis.referenceCalls.length), expected.length)
  await page.evaluate(() => window.open('https://clinicaltrials.gov/study/NCT06657066', '_blank'))
  await page.evaluate(() => window.open('https://evil.example/', '_blank'))
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1)
  assert.equal(await app.evaluate(() => globalThis.referenceCalls.length), expected.length)
  stage = 'visible failure with selectable exact URL'
  await app.evaluate(() => {
    globalThis.failReferenceOpen = true
  })
  await page.getByRole('button', { name: 'eCOA selection', exact: true }).click()
  await page.getByRole('link', { name: 'Instrument source', exact: true }).nth(2).click()
  const failedUrl = page.getByRole('textbox', { name: 'Reference URL', exact: true })
  await failedUrl.waitFor()
  assert.equal(await failedUrl.inputValue(), entry.sourceUrl)
  assert.equal(await failedUrl.getAttribute('readonly'), '')
  assert.ok(
    (await page.getByRole('alert').textContent()).includes('Could not open this reference.')
  )
  console.log(
    JSON.stringify({
      packaged: true,
      exactReferenceCalls: expected.length,
      rejectedRequests: rejected.length,
      extraWindows: 0,
      popupDoesNotOpenExternally: true,
      failureProvidesExactUrl: true,
      systemBrowserStubbed: true
    })
  )
} catch (error) {
  console.error('Installed reference smoke stage: ' + stage)
  throw error
} finally {
  if (app) await app.close().catch(() => {})
  await rm(root, { recursive: true, force: true })
}
