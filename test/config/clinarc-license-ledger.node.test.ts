import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  isTrainingClearedByLedger,
  validateLicenseLedgerEntry
} from '../../src/shared/clinarc/runtime-validators.ts'

test('License Ledger enforces all 9 required fields, blocks non-permitted training, and keeps dev/blindEval disjoint', () => {
  const ledgerRaw = JSON.parse(
    readFileSync(join(process.cwd(), 'docs/clinarc/license-ledger.json'), 'utf8')
  )
  assert.ok(Array.isArray(ledgerRaw.entries))
  assert.ok(ledgerRaw.entries.length >= 6)

  for (const entry of ledgerRaw.entries) {
    const res = validateLicenseLedgerEntry(entry)
    assert.equal(res.ok, true, `Invalid ledger entry ${entry.source}: ${res.errors.join('; ')}`)
  }

  const ctis = ledgerRaw.entries.find((e: { source: string }) => e.source.includes('CTIS'))
  assert.equal(isTrainingClearedByLedger(ctis), false)

  const pmc = ledgerRaw.entries.find((e: { source: string }) => e.source.includes('PubMed Central'))
  assert.equal(isTrainingClearedByLedger(pmc), true)

  const devFamilies = new Set(
    ledgerRaw.fixturePartitions.dev.map((d: { studyFamily: string }) => d.studyFamily)
  )
  const blindFamilies = new Set(
    ledgerRaw.fixturePartitions.blindEval.map((b: { studyFamily: string }) => b.studyFamily)
  )
  for (const fam of blindFamilies) {
    assert.equal(devFamilies.has(fam), false, `Overlapping studyFamily detected: ${String(fam)}`)
  }

  const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
  const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) }
  for (const depName of Object.keys(allDeps)) {
    assert.equal(/agpl/i.test(depName), false, `AGPL package detected: ${depName}`)
  }
})
