import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, copyFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { resolveClinArcBundledRulePackPath } from '../product-profile.ts'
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
    existsSync(
      join(repoRoot, 'docs/clinarc/legal/uk-privacy-and-data-minimization-notice-draft.md')
    ),
    true
  )
  assert.equal(
    existsSync(join(repoRoot, 'docs/clinarc/legal/uk-dpa-and-security-annex-draft.md')),
    true
  )
})

test('bundled rules load from installed resources or the app directory when launched outside the repository', () => {
  const repoRoot = process.cwd()
  const root = mkdtempSync(join(tmpdir(), 'clinarc-installed-rules-'))
  const unrelatedCwd = join(root, 'unrelated-working-directory')
  mkdirSync(unrelatedCwd)
  const expectedPack = JSON.parse(
    readFileSync(join(repoRoot, 'resources/clinarc-rules/core-consistency-v1.json'), 'utf8')
  ) as { rulePackVersion: string; rules: unknown[] }

  try {
    for (const isPackaged of [true, false]) {
      const appPath = join(root, isPackaged ? 'installed-app' : 'development-app')
      const resourcesPath = join(root, isPackaged ? 'installed-resources' : 'electron-resources')
      const bundledRulePath = resolveClinArcBundledRulePackPath({
        isPackaged,
        appPath,
        resourcesPath
      })
      mkdirSync(dirname(bundledRulePath), { recursive: true })
      copyFileSync(
        join(repoRoot, 'resources/clinarc-rules/core-consistency-v1.json'),
        bundledRulePath
      )
      const program = [
        'import { ClinArcMainCoordinator } from ' +
          JSON.stringify(pathToFileURL(join(repoRoot, 'src/main/clinarc/ipc-handlers.ts')).href),
        'import { resolveClinArcBundledRulePackPath } from ' +
          JSON.stringify(pathToFileURL(join(repoRoot, 'src/main/clinarc/product-profile.ts')).href),
        'const rulePackPath = resolveClinArcBundledRulePackPath(' +
          JSON.stringify({ isPackaged, appPath, resourcesPath }) +
          ')',
        'const coordinator = new ClinArcMainCoordinator({ rulePackPath, sessionIndexDir: ' +
          JSON.stringify(join(root, isPackaged ? 'installed-sessions' : 'development-sessions')) +
          ' })',
        'console.log(JSON.stringify(coordinator.getLicenseStatus()))'
      ].join(';\n')
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', program], {
        cwd: unrelatedCwd,
        encoding: 'utf8',
        timeout: 30_000
      })
      assert.equal(result.error, undefined)
      assert.equal(result.status, 0, result.stderr)
      const status = JSON.parse(result.stdout) as {
        activeRulePackVersion: string
        rulePackRuleCount: number
        rulePackSource: string
      }
      assert.equal(status.activeRulePackVersion, expectedPack.rulePackVersion)
      assert.equal(status.rulePackRuleCount, expectedPack.rules.length)
      assert.equal(status.rulePackSource, 'bundled')
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
