import { spawnSync } from 'node:child_process'
import { globSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'

const repositoryRoot = resolve(import.meta.dirname, '../..')
const nodeSuites = [
  ...globSync('src/{main,shared}/clinarc/**/*.node.test.ts', { cwd: repositoryRoot }),
  ...globSync('cloud-control-plane/test/**/*.node.test.ts', { cwd: repositoryRoot }),
  ...globSync('test/config/clinarc-*.node.test.ts', { cwd: repositoryRoot })
].sort()

if (nodeSuites.length === 0) throw new Error('No ClinArc node:test suites were discovered')

// 复用原生入口执行真实断言；失败输出保留给 Vitest，不把空收集当作通过。
it.each(nodeSuites)(
  'runs the native Node suite %s',
  (suite) => {
    const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', suite], {
      cwd: repositoryRoot,
      encoding: 'utf8',
      timeout: 45_000,
      maxBuffer: 16 * 1024 * 1024
    })
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`
    expect(result.error, output).toBeUndefined()
    expect(result.signal, output).toBeNull()
    expect(result.status, output).toBe(0)
    expect(result.stdout, output).toMatch(/^# tests [1-9]\d*$/m)
    expect(result.stdout, output).toMatch(/^# pass [1-9]\d*$/m)
  },
  60_000
)
