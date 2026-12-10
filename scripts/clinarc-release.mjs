#!/usr/bin/env node
// Plans and assembles a GitHub Release for ClinArc. Used by .github/workflows/clinarc-release.yml.
//
//   node scripts/clinarc-release.mjs plan                        # writes outputs to $GITHUB_OUTPUT
//   node scripts/clinarc-release.mjs assemble <artifacts> <out>  # flattens the platform builds
//
// A tag vX.Y.Z (no pre-release suffix) is a customer release. It must be signed, notarized and
// licensed, which needs the same approvals as a signed pilot candidate: the readiness decision is
// GO, this commit is approved, and the signing credentials and licensing key are configured.
// A tag vX.Y.Z-suffix (e.g. v0.2.0-beta.1) is a preview. Without that approval it ships unsigned
// evaluation builds, published as a GitHub pre-release.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const TAG_RE = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z][0-9A-Za-z.-]*)?)$/
const DELIVERY_RE = /^ClinArc-[A-Za-z0-9.-]+\.(?:dmg|zip|exe)$/

/**
 * Decides what a tag publishes.
 * @returns {{ tag: string, version: string, mode: 'signed' | 'internal', prerelease: boolean, notReadyReasons: string[] }}
 */
export function planRelease({ tag, refType, sha, packageVersion, decisionText, env }) {
  assert.equal(refType, 'tag', 'Run the release workflow on a tag (git push origin vX.Y.Z).')
  const m = TAG_RE.exec(tag ?? '')
  assert.ok(m, `Release tags look like v1.2.3 or v1.2.3-beta.1; got "${tag}".`)
  const version = m[1]
  assert.equal(
    version,
    packageVersion,
    `Tag ${tag} does not match package.json version ${packageVersion}. Bump the version first (npm version ${version} --no-git-tag-version), commit, then tag.`
  )
  const isPreview = version.includes('-')

  const notReadyReasons = []
  if (!/^## Decision: GO\b/m.test(decisionText)) {
    notReadyReasons.push('docs/clinarc/pilot-readiness-decision.md is not "## Decision: GO".')
  }
  if (env.CLINARC_RELEASE_APPROVED_SHA !== sha) {
    notReadyReasons.push(
      'Repository variable CLINARC_RELEASE_APPROVED_SHA does not name this commit.'
    )
  }
  if (!env.CLINARC_PILOT_PUBLIC_KEY_PEM?.trim()) {
    notReadyReasons.push(
      'Repository variable CLINARC_PILOT_PUBLIC_KEY_PEM (licensing public key) is not set.'
    )
  }
  if (env.SIGNING_CONFIGURED !== 'true') {
    notReadyReasons.push('Apple and Windows signing secrets are not configured.')
  }
  const signedReady = notReadyReasons.length === 0

  if (!isPreview && !signedReady) {
    throw new Error(
      [
        `${tag} is a customer release and must be signed and licensed, but:`,
        ...notReadyReasons.map((r) => `  - ${r}`),
        'Tag a preview instead (for example v' +
          version +
          '-beta.1) to publish unsigned evaluation builds.'
      ].join('\n')
    )
  }
  return {
    tag,
    version,
    mode: signedReady ? 'signed' : 'internal',
    prerelease: isPreview,
    notReadyReasons
  }
}

/** Release notes header; GitHub's generated change list is appended below it. */
export function releaseNotes({ plan, files }) {
  const signed = plan.mode === 'signed'
  const lines = [
    signed
      ? '**Signed and notarized licensed build.** Activate it with the code from your purchase email.'
      : '> **Preview: unsigned evaluation build.** For trying ClinArc only, not for licensed use.\n' +
        '> macOS: the app is not notarized. After moving it to Applications, right-click it and choose **Open** the first time.\n' +
        '> Windows: the installer is not signed. SmartScreen asks you to confirm (**More info → Run anyway**).',
    '',
    'ClinArc catches Protocol, SoA & ICF contradictions locally. Documents never leave your computer.',
    '',
    '## Downloads',
    '',
    '| Platform | File | SHA-256 |',
    '| --- | --- | --- |',
    ...files
      .filter((f) => DELIVERY_RE.test(f.filename))
      .map((f) => `| ${platformLabel(f.filename)} | \`${f.filename}\` | \`${f.sha256}\` |`),
    '',
    'Verify a download with `shasum -a 256 <file>` (macOS) or `Get-FileHash <file>` (Windows), or check it against `SHA256SUMS.txt`.',
    ''
  ]
  return lines.join('\n')
}

function platformLabel(filename) {
  if (/-mac-arm64-/.test(filename))
    return `macOS (Apple silicon)${filename.endsWith('.zip') ? ', zip' : ''}`
  if (/-mac-x64-/.test(filename)) return `macOS (Intel)${filename.endsWith('.zip') ? ', zip' : ''}`
  if (/-win-/.test(filename)) return 'Windows (x64)'
  return 'Other'
}

/**
 * Collects the per-platform candidate artifacts into one flat folder for upload: the installers,
 * one combined SHA256SUMS.txt (re-hashed here, then cross-checked against each platform's list),
 * and the build receipts renamed by platform.
 */
export function assembleRelease(artifactsDir, outDir, plan) {
  mkdirSync(outDir, { recursive: true })
  const files = []
  const platforms = readdirSync(artifactsDir).filter((d) =>
    statSync(join(artifactsDir, d)).isDirectory()
  )
  assert.ok(platforms.length > 0, `No platform artifacts in ${artifactsDir}.`)
  for (const dir of platforms.sort()) {
    const root = join(artifactsDir, dir)
    const listed = new Map(
      readFileSync(join(root, 'SHA256SUMS.txt'), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [hash, name] = line.split(/\s+/)
          return [name, hash]
        })
    )
    const receipt = JSON.parse(readFileSync(join(root, 'candidate-receipt.json'), 'utf8'))
    assert.equal(receipt.version, plan.version, `${dir} was built from version ${receipt.version}.`)
    assert.equal(
      receipt.mode,
      plan.mode,
      `${dir} was built in ${receipt.mode} mode, expected ${plan.mode}.`
    )
    for (const name of readdirSync(root).filter((n) => DELIVERY_RE.test(n))) {
      const bytes = readFileSync(join(root, name))
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      assert.equal(listed.get(name), sha256, `${name} does not match its platform checksum list.`)
      assert.ok(!files.some((f) => f.filename === name), `Duplicate release file name: ${name}`)
      copyFileSync(join(root, name), join(outDir, name))
      files.push({ filename: name, sha256, sizeBytes: bytes.length })
    }
    copyFileSync(
      join(root, 'candidate-receipt.json'),
      join(outDir, `build-receipt-${receipt.platform}.json`)
    )
  }
  assert.ok(files.length > 0, 'No installers to publish.')
  files.sort((a, b) => a.filename.localeCompare(b.filename))
  writeFileSync(
    join(outDir, 'SHA256SUMS.txt'),
    files.map((f) => `${f.sha256}  ${f.filename}\n`).join('')
  )
  writeFileSync(join(outDir, '..', 'release-notes.md'), releaseNotes({ plan, files }))
  return files
}

async function main() {
  const [command, a, b] = process.argv.slice(2)
  const root = resolve(import.meta.dirname, '..')
  const read = () =>
    planRelease({
      tag: process.env.GITHUB_REF_NAME,
      refType: process.env.GITHUB_REF_TYPE,
      sha: process.env.GITHUB_SHA,
      packageVersion: JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version,
      decisionText: readFileSync(join(root, 'docs/clinarc/pilot-readiness-decision.md'), 'utf8'),
      env: process.env
    })
  if (command === 'plan') {
    const plan = read()
    console.log(JSON.stringify(plan, null, 2))
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(
        process.env.GITHUB_OUTPUT,
        `tag=${plan.tag}\nversion=${plan.version}\nmode=${plan.mode}\nprerelease=${plan.prerelease}\n`
      )
    }
  } else if (command === 'assemble') {
    assert.ok(a && b, 'Usage: clinarc-release.mjs assemble <artifactsDir> <outDir>')
    const files = assembleRelease(resolve(a), resolve(b), read())
    console.log(files.map((f) => basename(f.filename)).join('\n'))
  } else {
    throw new Error('Usage: clinarc-release.mjs plan | assemble <artifactsDir> <outDir>')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
