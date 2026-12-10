import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assembleRelease, planRelease, releaseNotes } from './clinarc-release.mjs'

const SHA = 'a'.repeat(40)
const HOLD = '## Decision: HOLD pending validation\n'
const GO = '## Decision: GO\n'
const READY_ENV = {
  CLINARC_RELEASE_APPROVED_SHA: SHA,
  CLINARC_PILOT_PUBLIC_KEY_PEM: '-----BEGIN PUBLIC KEY-----\nx\n-----END PUBLIC KEY-----',
  SIGNING_CONFIGURED: 'true'
}
const base = { refType: 'tag', sha: SHA }

test('A preview tag without approvals publishes unsigned evaluation builds as a pre-release', () => {
  const plan = planRelease({
    ...base,
    tag: 'v0.2.0-beta.1',
    packageVersion: '0.2.0-beta.1',
    decisionText: HOLD,
    env: {}
  })
  assert.equal(plan.mode, 'internal')
  assert.equal(plan.prerelease, true)
  assert.equal(plan.notReadyReasons.length, 4)
})

test('A customer release tag is refused until it can be signed and licensed', () => {
  assert.throws(
    () =>
      planRelease({
        ...base,
        tag: 'v1.0.0',
        packageVersion: '1.0.0',
        decisionText: HOLD,
        env: READY_ENV
      }),
    /must be signed and licensed[\s\S]*Decision: GO[\s\S]*v1\.0\.0-beta\.1/
  )
  const plan = planRelease({
    ...base,
    tag: 'v1.0.0',
    packageVersion: '1.0.0',
    decisionText: GO,
    env: READY_ENV
  })
  assert.deepEqual([plan.mode, plan.prerelease], ['signed', false])
})

test('Tags must be well formed, match package.json and come from a tag ref', () => {
  const args = { ...base, packageVersion: '0.2.0', decisionText: GO, env: READY_ENV }
  assert.throws(() => planRelease({ ...args, tag: 'release-0.2.0' }), /look like v1\.2\.3/)
  assert.throws(() => planRelease({ ...args, tag: 'v0.3.0' }), /does not match package\.json/)
  assert.throws(() => planRelease({ ...args, tag: 'v0.2.0', refType: 'branch' }), /on a tag/)
})

test('Assembly flattens platform builds, verifies checksums and writes notes', () => {
  const root = mkdtempSync(join(tmpdir(), 'clinarc-release-'))
  try {
    const plan = {
      tag: 'v0.2.0-beta.1',
      version: '0.2.0-beta.1',
      mode: 'internal',
      prerelease: true
    }
    const platform = (dir, platformName, names) => {
      const d = join(root, 'artifacts', dir)
      mkdirSync(d, { recursive: true })
      const sums = names.map((n) => {
        writeFileSync(join(d, n), n)
        return `${createHash('sha256').update(n).digest('hex')}  ${n}\n`
      })
      writeFileSync(join(d, 'SHA256SUMS.txt'), sums.join(''))
      writeFileSync(
        join(d, 'candidate-receipt.json'),
        JSON.stringify({ version: plan.version, mode: plan.mode, platform: platformName })
      )
    }
    platform('ClinArc-macos-arm64-internal-abc', 'macos-arm64', [
      'ClinArc-0.2.0-beta.1-mac-arm64-internal.dmg',
      'ClinArc-0.2.0-beta.1-mac-arm64-internal.zip'
    ])
    platform('ClinArc-windows-x64-internal-abc', 'windows-x64', [
      'ClinArc-0.2.0-beta.1-win-x64-internal-setup.exe'
    ])
    const out = join(root, 'upload')
    const files = assembleRelease(join(root, 'artifacts'), out, plan)
    assert.equal(files.length, 3)
    assert.equal(readFileSync(join(out, 'SHA256SUMS.txt'), 'utf8').trim().split('\n').length, 3)
    readFileSync(join(out, 'build-receipt-windows-x64.json'))
    const notes = readFileSync(join(root, 'release-notes.md'), 'utf8')
    assert.match(notes, /Preview: unsigned evaluation build/)
    assert.match(
      notes,
      /macOS \(Apple silicon\) \| `ClinArc-0\.2\.0-beta\.1-mac-arm64-internal\.dmg`/
    )

    // A file that does not match its platform's checksum list is never uploaded.
    writeFileSync(
      join(
        root,
        'artifacts/ClinArc-windows-x64-internal-abc/ClinArc-0.2.0-beta.1-win-x64-internal-setup.exe'
      ),
      'tampered'
    )
    assert.throws(
      () => assembleRelease(join(root, 'artifacts'), join(root, 'upload2'), plan),
      /does not match/
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('Signed release notes do not carry the unsigned warning', () => {
  const notes = releaseNotes({ plan: { mode: 'signed' }, files: [] })
  assert.doesNotMatch(notes, /unsigned/i)
  assert.match(notes, /Signed and notarized/)
})
