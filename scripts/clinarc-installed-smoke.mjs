import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright'

const binary = process.argv[2]
if (!binary) throw new Error('Provide the packaged ClinArc executable path.')
const root = await mkdtemp(join(tmpdir(), 'clinarc-installed-'))
const profile = join(root, 'profile')
const sources = join(root, 'sources')
const output = join(root, 'reviews')
const files = [
  [
    'Protocol',
    'Protocol.md',
    'Study schedule\n\nAn electrocardiogram will be performed at 4 study visits. N = 120.'
  ],
  [
    'Schedule of activities',
    'SoA.csv',
    'Procedure,Screening,C1D1,EOT\n12-Lead ECG,X,X,X\nCore Needle Biopsy,X,-,X\n'
  ],
  [
    'Informed consent form',
    'ICF.md',
    'Study visits\n\nYou will attend 2 clinic visits during the study.'
  ]
]
const digest = async (path) =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex')
async function launch() {
  return electron.launch({
    executablePath: resolve(binary),
    args: ['--user-data-dir=' + profile, '--use-mock-keychain', '--lang=en-US'],
    env: { ...process.env, LANG: 'en_US.UTF-8' },
    timeout: 35000
  })
}
let app
async function exercise() {
  await Promise.all([profile, sources, output].map((path) => mkdir(path)))
  for (const [, filename, contents] of files) await writeFile(join(sources, filename), contents)
  const before = await Promise.all(files.map(([, name]) => digest(join(sources, name))))
  app = await launch()
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), true)
  let page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  if (process.argv.includes('--pilot')) {
    await page.waitForFunction(() => Boolean(window.clinarc?.getLicenseStatus))
    const status = await page.evaluate(() => window.clinarc.getLicenseStatus())
    assert.equal(status.readOnlyDegraded, true)
    assert.deepEqual(await page.evaluate(() => window.clinarc.listSessions()), [])
    assert.deepEqual(await page.evaluate(() => window.clinarc.sponsorDesign.list()), [])
    await assert.rejects(
      page.evaluate(() => window.clinarc.runPreCheck({ sources: [] })),
      /READ_ONLY/
    )
    await assert.rejects(
      page.evaluate(() => window.clinarc.sponsorDesign.save({})),
      /READ_ONLY/
    )
    await assert.rejects(
      page.evaluate(() => window.clinarc.sponsorDesign.searchRegistry({})),
      /READ_ONLY/
    )
    console.log(
      JSON.stringify({
        packaged: true,
        unactivatedPilotReadOnly: true,
        reviewAndDesignWritesBlocked: true,
        registryBlocked: true
      })
    )
    return
  }
  const networkRequests = []
  page.on('request', (request) => {
    if (/^https?:/.test(request.url())) networkRequests.push(new URL(request.url()).origin)
  })
  // First run asks for the reviewer name recorded on every decision.
  await page.getByRole('textbox', { name: 'Reviewer name', exact: true }).fill('Installed smoke')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  for (const [label, name] of files)
    await page.getByRole('textbox', { name: label, exact: true }).fill(join(sources, name))
  await page.getByRole('textbox', { name: 'Output folder', exact: true }).fill(output)
  await page.getByRole('button', { name: 'Run pre-check', exact: true }).click()
  await page.getByRole('radio', { name: 'Confirm issue', exact: true }).click()
  await page
    .getByRole('textbox', { name: 'Note (optional)', exact: true })
    .fill('Confirmed from the source in the installed package.')
  await page.getByRole('button', { name: 'Record decision', exact: true }).click()
  await page.getByRole('button', { name: 'Export…', exact: true }).click()
  await page
    .getByRole('textbox', { name: 'Evidence bundle passphrase (optional)', exact: true })
    .fill('Synthetic-fixture-passphrase')
  await page.getByRole('button', { name: 'Export report', exact: true }).click()
  await page.getByText(/files written/).waitFor()
  const [saved] = await page.evaluate(() => window.clinarc.listSessions())
  const snapshot = await page.evaluate(
    (path) => window.clinarc.loadSession({ stateFilePath: path }),
    saved.stateFilePath
  )
  assert.ok(snapshot.findings.length >= 1)
  assert.ok(snapshot.findings.some((f) => f.disposition === 'ACCEPT_CONFLICT'))
  assert.ok(snapshot.findings.some((f) => f.anchors?.length))
  const names = await readdir(snapshot.outputDir)
  assert.ok(names.some((n) => n.endsWith('.docx')))
  assert.ok(names.some((n) => n.endsWith('.xlsx')))
  const bundle = names.find((n) => /evidence.*\.(enc|json|bin|bundle)$/i.test(n))
  assert.ok(bundle, JSON.stringify(names))
  const verification = await page.evaluate(
    (path) =>
      window.clinarc.verifyEvidenceBundle({
        bundlePath: path,
        passphrase: 'Synthetic-fixture-passphrase'
      }),
    join(snapshot.outputDir, bundle)
  )
  assert.equal(verification.valid, true)
  await app.close()
  app = await launch()
  page = await app.firstWindow()
  await page.waitForFunction(() => Boolean(window.clinarc?.loadSession))
  const reopened = await page.evaluate(
    (path) => window.clinarc.loadSession({ stateFilePath: path }),
    saved.stateFilePath
  )
  assert.equal(reopened.latestEventHash, snapshot.latestEventHash)
  assert.deepEqual(await Promise.all(files.map(([, name]) => digest(join(sources, name)))), before)
  assert.deepEqual(networkRequests, [])
  console.log(
    JSON.stringify({
      packaged: true,
      findings: snapshot.findings.length,
      outputs: names.length,
      encryptedEvidenceVerified: true,
      reviewRestored: true,
      sourceDigestsPreserved: true,
      rendererHttpRequests: networkRequests.length
    })
  )
}
try {
  await exercise()
} finally {
  if (app) await app.close().catch(() => {})
  await rm(root, { recursive: true, force: true })
}
