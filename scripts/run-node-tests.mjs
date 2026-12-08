// Runs every node:test suite (`*.node.test.ts`, `*.node.test.mjs`) in the desktop app and the
// control plane. Fails when no suite is discovered so an empty glob never reads as a pass.
import { spawnSync } from 'node:child_process'
import { globSync } from 'node:fs'

const patterns = [
  'src/**/*.node.test.ts',
  'scripts/**/*.node.test.mjs',
  'test/**/*.node.test.ts',
  'cloud-control-plane/test/**/*.node.test.ts'
]
const suites = patterns.flatMap((pattern) => globSync(pattern)).sort()
if (suites.length === 0) {
  console.error('No node:test suites were discovered.')
  process.exit(1)
}

const result = spawnSync(process.execPath, ['--test', ...suites], { stdio: 'inherit' })
process.exit(result.status ?? 1)
