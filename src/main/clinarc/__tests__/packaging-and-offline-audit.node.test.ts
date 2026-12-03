import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { runClinArcOfflineAndPackageAudit } from '../../../../scripts/clinarc-offline-and-package-audit.mjs'

test('ClinArc offline zero-egress socket/DNS interceptor, electron-builder.clinarc.yml hygiene, zero-AGPL check, and UK legal redlines pass', async () => {
  const repoRoot = process.cwd()
  const res = await runClinArcOfflineAndPackageAudit(repoRoot)

  assert.equal(res.interceptedNetworkAttempts.length, 0)
  assert.equal(res.verifiedRuleCount, 8)
  assert.ok(res.exportedArtifactCount >= 8)

  assert.equal(existsSync(join(repoRoot, '.github/workflows/clinarc-ci.yml')), true)
  assert.equal(existsSync(join(repoRoot, 'docs/clinarc/legal/uk-terms-of-service-draft.md')), true)
  assert.equal(
    existsSync(join(repoRoot, 'docs/clinarc/legal/uk-privacy-and-data-minimization-notice-draft.md')),
    true
  )
  assert.equal(
    existsSync(join(repoRoot, 'docs/clinarc/legal/uk-dpa-and-security-annex-draft.md')),
    true
  )
})
