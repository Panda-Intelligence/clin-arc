/* eslint-disable @typescript-eslint/explicit-function-return-type -- standalone JavaScript acceptance runner */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright'

const binary = process.argv[2]
if (!binary) throw new Error('Provide the installed ClinArc demo executable path.')
const root = await mkdtemp(join(tmpdir(), 'clinarc-installed-sponsor-'))
const profile = join(root, 'profile')
const registry = join(root, 'registry.json')
const title = 'ClinArc Sponsor Smoke'
const reviewer = 'Synthetic Medical Writer'
const originalEndpoint = 'Original outcome'
const revisedEndpoint = 'Revised outcome'
let app
let stage = 'launch'

async function start() {
  app = await electron.launch({
    executablePath: resolve(binary),
    args: ['--user-data-dir=' + profile, '--use-mock-keychain', '--lang=en-US'],
    env: { ...process.env, LANG: 'en_US.UTF-8' },
    timeout: 35000
  })
  assert.equal(await app.evaluate(({ app: instance }) => instance.isPackaged), true)
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  await page.waitForFunction(() => Boolean(window.clinarc?.sponsorDesign))
  const entitlement = await page.evaluate(() => window.clinarc.getLicenseStatus())
  assert.equal(entitlement.readOnlyDegraded, false, 'Use a demo build with local writes enabled.')
  await page.getByRole('button', { name: 'Study design workspace', exact: true }).click()
  await page.getByRole('heading', { name: 'Study design workspace', exact: true }).waitFor()
  return page
}

const click = (page, name) => page.getByRole('button', { name, exact: true }).click()
const fill = (page, name, value) => page.getByRole('textbox', { name, exact: true }).fill(value)
const select = (page, name, value) =>
  page.getByRole('combobox', { name, exact: true }).selectOption(value)

async function exportFiles(page, suffix) {
  const outputs = { md: join(root, suffix + '.md'), csv: join(root, suffix + '.csv') }
  // Only the native destination picker is replaced. The UI, preload, main-process
  // authorization, stored version lookup, actual exporters and writes are exercised intact.
  await app.evaluate(({ dialog }, targets) => {
    dialog.showSaveDialog = async (...args) => {
      const config = args.at(-1)
      const extension = config?.defaultPath?.endsWith('.csv') ? 'csv' : 'md'
      return { canceled: false, filePath: targets[extension] }
    }
  }, outputs)
  async function waitForExport(action, file) {
    await click(page, action)
    const cutoff = Date.now() + 12000
    for (;;) {
      try {
        return await readFile(file, 'utf8')
      } catch (error) {
        if (error.code !== 'ENOENT' || Date.now() >= cutoff) throw error
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    }
  }
  const markdown = await waitForExport('Export design report', outputs.md)
  const csv = await waitForExport('Export CRF dictionary', outputs.csv)
  return [markdown, csv]
}

try {
  await mkdir(profile)
  await writeFile(
    registry,
    JSON.stringify({
      studies: [
        {
          protocolSection: {
            identificationModule: { nctId: 'NCT00000001', briefTitle: 'Synthetic comparator' },
            statusModule: { lastUpdatePostDateStruct: { date: '2026-12-01' } },
            outcomesModule: { primaryOutcomes: [{ measure: originalEndpoint }] }
          }
        }
      ]
    })
  )
  let page = await start()
  stage = 'draft synopsis and comparator'
  await fill(page, 'Study title', title)
  await fill(page, 'Study objective', 'Compare trial designs')
  await fill(page, 'Study population', 'Synthetic adults')
  await fill(page, 'Primary endpoint', originalEndpoint)
  await fill(page, 'Visit schedule', 'Baseline')
  await fill(page, 'Design rationale and evidence', 'Reviewed NCT00000001')
  await click(page, 'Comparator studies')
  await page.getByLabel('Import ClinicalTrials.gov JSON', { exact: true }).setInputFiles(registry)
  await select(page, 'Comparator decision', 'include')
  await fill(page, 'Selection rationale', 'Comparable population')
  stage = 'field dictionary and instrument selection'
  await click(page, 'CRF fields')
  await click(page, 'Add CRF field')
  for (const [name, value] of [
    ['Form name', 'Outcome form'],
    ['Visit', 'Baseline'],
    ['Field question', 'Outcome code'],
    ['Linked endpoint', originalEndpoint],
    ['Allowed codes', '0,1'],
    ['Field rationale and evidence', 'Sponsor decision']
  ]) {
    await fill(page, name, value)
  }
  await select(page, 'Field type', 'CODELIST')
  await page.getByRole('checkbox', { name: 'Repeating form', exact: true }).check()
  await page.getByRole('checkbox', { name: 'Required field', exact: true }).check()
  await click(page, 'eCOA selection')
  await click(page, 'Add instrument')
  await fill(page, 'Instrument name', 'Synthetic instrument')
  await fill(page, 'Source and licensing reference', 'Synthetic training fixture')
  await select(page, 'Recorded permission scope', 'metadata')
  await select(page, 'Instrument decision', 'selected')
  await fill(page, 'Selection rationale', 'Concept matches the study objective')
  stage = 'save, revise and approve'
  await click(page, 'Save revision')
  await page.getByText('Revision saved.', { exact: true }).waitFor()
  await click(page, 'Protocol synopsis')
  await fill(page, 'Primary endpoint', revisedEndpoint)
  await click(page, 'CRF fields')
  await fill(page, 'Linked endpoint', revisedEndpoint)
  await fill(page, 'Reviewer name', reviewer)
  await click(page, 'Approve revision')
  await page.getByRole('button', { name: 'Edit next revision', exact: true }).waitFor()
  const history = await page.evaluate(() => window.clinarc.sponsorDesign.list())
  assert.equal(history.length, 2)
  const approved = history.find((item) => item.revision === 2)
  assert.equal(approved?.approvedBy, reviewer)
  stage = 'actual revision comparison and exports'
  await click(page, 'Compare revisions')
  const table = page.getByRole('table')
  await table.getByText(originalEndpoint, { exact: true }).waitFor()
  await table.getByText(revisedEndpoint, { exact: true }).waitFor()
  const [report, dictionary] = await exportFiles(page, 'approved')
  for (const term of [
    title,
    reviewer,
    revisedEndpoint,
    'NCT00000001',
    'Outcome code',
    'Synthetic instrument'
  ])
    assert.ok(report.includes(term), term)
  assert.ok(dictionary.includes('"0,1"'))
  assert.ok(dictionary.includes('"CODELIST"'))
  assert.ok(dictionary.includes(revisedEndpoint))
  const sealedFiles = (await readdir(profile, { recursive: true })).filter((name) =>
    name.endsWith('.sealed')
  )
  assert.equal(sealedFiles.length, 2)
  for (const name of sealedFiles)
    assert.equal((await readFile(join(profile, name))).includes(title), false)
  stage = 'restart and reproduce'
  await app.close()
  app = undefined
  page = await start()
  await select(page, 'Saved revisions', approved.id + '/2')
  await page.getByRole('button', { name: 'Edit next revision', exact: true }).waitFor()
  assert.deepEqual(await exportFiles(page, 'reopened'), [report, dictionary])
  console.log(
    JSON.stringify({
      packaged: true,
      revisions: history.length,
      comparator: true,
      field: true,
      instrument: true,
      approved: true,
      revisionComparison: true,
      sealedOnDisk: sealedFiles.length,
      reproducibleMarkdownAndCsv: true
    })
  )
} catch (error) {
  console.error('Installed Sponsor smoke stage: ' + stage)
  throw error
} finally {
  if (app) await app.close().catch(() => {})
  await rm(root, { recursive: true, force: true })
}
