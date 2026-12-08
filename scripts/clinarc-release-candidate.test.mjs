import { afterEach, describe, expect, it } from 'vitest'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createPackage } from '@electron/asar'
import { auditClinArcArchive, prepareCandidate } from './clinarc-release-candidate.mjs'

const scratch = []
afterEach(() => {
  for (const root of scratch.splice(0)) rmSync(root, { recursive: true, force: true })
})
function rootDir() {
  const root = mkdtempSync(join(tmpdir(), 'clinarc-candidate-'))
  scratch.push(root)
  mkdirSync(join(root, 'docs/clinarc'), { recursive: true })
  writeFileSync(join(root, 'docs/clinarc/pilot-readiness-decision.md'), '## Decision: HOLD\n')
  return root
}
function signedEnv() {
  const publicKey = generateKeyPairSync('ed25519')
    .publicKey.export({ type: 'spki', format: 'pem' })
    .toString()
  return {
    GITHUB_SHA: 'a'.repeat(40),
    CLINARC_RELEASE_APPROVED_SHA: 'a'.repeat(40),
    MAIN_VITE_CLINARC_PUBLIC_KEY_PEM: publicKey,
    CSC_LINK: 'fixture-cert',
    CSC_KEY_PASSWORD: 'fixture-password',
    APPLE_ID: 'fixture@example.test',
    APPLE_APP_SPECIFIC_PASSWORD: 'fixture-app-password',
    APPLE_TEAM_ID: 'TEAMFIXTURE',
    WIN_CSC_LINK: 'fixture-win-cert',
    WIN_CSC_KEY_PASSWORD: 'fixture-password',
    CLINARC_WINDOWS_CERT_THUMBPRINT: 'b'.repeat(40)
  }
}
async function archiveFixture(change = () => {}) {
  const root = rootDir()
  const input = join(root, 'app')
  const metadata = {
    name: 'clinarc',
    productName: 'ClinArc',
    version: '1.4.1',
    main: './out/main/index.js',
    homepage: 'https://clinarc.io'
  }
  const files = {
    'package.json': JSON.stringify(metadata),
    'out/main/index.js': 'const productName = "ClinArc";',
    'out/preload/index.js': 'const bridge = {};',
    'out/renderer/index.html': '<title>ClinArc</title>'
  }
  change(files, metadata)
  for (const [path, text] of Object.entries(files)) {
    const target = join(input, path)
    mkdirSync(join(target, '..'), { recursive: true })
    writeFileSync(target, text)
  }
  const archive = join(root, 'app.asar')
  await createPackage(input, archive)
  return archive
}

describe('ClinArc candidate authorization and byte inspection', () => {
  it('creates internal packages without signing credentials and refuses an implicit pilot build', () => {
    const root = rootDir()
    for (const platform of ['macos-arm64', 'macos-x64', 'windows-x64']) {
      const config = prepareCandidate('internal', platform, {}, root)
      expect(config.publish).toBeNull()
      expect(config.forceCodeSigning).toBe(false)
      expect(config.mac.notarize).toBe(false)
      expect(config.win.signExecutable).toBe(false)
    }
    expect(() =>
      prepareCandidate(
        'internal',
        'macos-arm64',
        { MAIN_VITE_CLINARC_PUBLIC_KEY_PEM: signedEnv().MAIN_VITE_CLINARC_PUBLIC_KEY_PEM },
        root
      )
    ).toThrow(/evaluation/)
    expect(() => prepareCandidate('internal', '../escape', {}, root)).toThrow(/Unsupported/)
  })

  it('requires readiness, exact-source authorization and complete signing material', () => {
    const root = rootDir()
    const env = signedEnv()
    expect(() => prepareCandidate('signed', 'macos-arm64', env, root)).toThrow(/HOLD/)
    writeFileSync(
      join(root, 'docs/clinarc/pilot-readiness-decision.md'),
      '## Decision: GO for fixture\n'
    )
    expect(() =>
      prepareCandidate(
        'signed',
        'macos-arm64',
        { ...env, CLINARC_RELEASE_APPROVED_SHA: 'c'.repeat(40) },
        root
      )
    ).toThrow(/approval/)
    expect(() =>
      prepareCandidate('signed', 'macos-arm64', { ...env, APPLE_TEAM_ID: '' }, root)
    ).toThrow(/APPLE_TEAM_ID/)
    expect(() =>
      prepareCandidate('signed', 'windows-x64', { ...env, WIN_CSC_LINK: '' }, root)
    ).toThrow(/WIN_CSC_LINK/)
    expect(() =>
      prepareCandidate(
        'signed',
        'macos-arm64',
        { ...env, MAIN_VITE_CLINARC_PUBLIC_KEY_PEM: '' },
        root
      )
    ).toThrow(/licensed/)
    const config = prepareCandidate('signed', 'macos-arm64', env, root)
    expect(config.forceCodeSigning).toBe(true)
    expect(config.mac.notarize).toBe(true)
    expect(config.dmg.sign).toBe(true)
    expect(config.publish).toBeNull()
  })

  it('inspects the bytes in the actual archive and returns a bounded evidence receipt', async () => {
    const archive = await archiveFixture()
    const receipt = await auditClinArcArchive(archive)
    expect(receipt.applicationFileCount).toBe(4)
    expect(receipt.archiveSha256).toMatch(/^[a-f0-9]{64}$/)
    expect(receipt.scope).toContain('not a complete network audit')
    expect(readFileSync(archive).length).toBeGreaterThan(0)
  })

  it('refuses an included research runtime or an endpoint embedded in compiled code', async () => {
    const extra = await archiveFixture((files) => {
      files['packages/research/runtime.js'] = 'payload'
    })
    await expect(auditClinArcArchive(extra)).rejects.toThrow(/Unexpected packaged entry/)
    const endpoint = await archiveFixture((files) => {
      files['out/main/index.js'] = 'fetch("https://statics.aipoch.com/open-science/runtime")'
    })
    await expect(auditClinArcArchive(endpoint)).rejects.toThrow(/Upstream runtime endpoint/)
  })

  it('rejects stale upstream package metadata and references to excluded executables', async () => {
    const archive = await archiveFixture((files, metadata) => {
      files['package.json'] = JSON.stringify({
        ...metadata,
        name: 'open-science',
        bin: { 'open-science': 'cli/index.mjs' }
      })
    })
    await expect(auditClinArcArchive(archive)).rejects.toThrow()
  })
})
