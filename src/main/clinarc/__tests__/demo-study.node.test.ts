import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// @ts-expect-error -- plain ESM script without type declarations
import { runDemoPreCheck } from '../../../../scripts/prospecting/demo-report.mjs'

// The fictional ARC-DEMO-01 study is shown to prospects. Each seeded inconsistency must be a
// CONFLICT and nothing else may be raised, so the demo never shows noise.
test('Demo study: every seeded inconsistency is a CONFLICT and nothing else is raised', async () => {
  const out = mkdtempSync(join(tmpdir(), 'clinarc-demo-test-'))
  const { coordinator, snapshot } = runDemoPreCheck(out)
  try {
    const conflicts = snapshot.findings
      .filter((f: { state: string }) => f.state === 'CONFLICT')
      .map((f: { ruleId: string }) => f.ruleId)
      .sort()
    assert.deepEqual(conflicts, [
      'CA-ICF-BURDEN-007',
      'CA-ICF-BURDEN-007',
      'CA-ICF-INVASIVE-004',
      'CA-SAMPLE-SIZE-ARMS-008',
      'CA-SOA-BODY-FREQ-006',
      'CA-VISIT-WINDOW-002'
    ])
    assert.equal(snapshot.findings.length, conflicts.length)
    assert.equal(snapshot.parseBlindSpots.length, 0)
  } finally {
    await coordinator.dispose()
    rmSync(out, { recursive: true, force: true })
  }
})
