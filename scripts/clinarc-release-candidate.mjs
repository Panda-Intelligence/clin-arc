import assert from 'node:assert/strict'
import { createHash, createPublicKey } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const targets = new Set(['macos-arm64', 'macos-x64', 'windows-x64'])
const modes = new Set(['internal', 'signed'])
const shaPattern = /^[a-f0-9]{40}$/

export function prepareCandidate(mode, platform, env, root = process.cwd()) {
  assert.ok(modes.has(mode), 'Mode must be internal or signed.')
  assert.ok(targets.has(platform), 'Unsupported ClinArc release platform.')
  const signed = mode === 'signed'
  const mac = platform.startsWith('macos-')
  if (signed) {
    assert.match(
      env.GITHUB_SHA ?? '',
      shaPattern,
      'A signed candidate requires an exact source SHA.'
    )
    assert.equal(
      env.CLINARC_RELEASE_APPROVED_SHA,
      env.GITHUB_SHA,
      'This source SHA has no release approval.'
    )
    assert.match(
      readFileSync(join(root, 'docs/clinarc/pilot-readiness-decision.md'), 'utf8'),
      /^## Decision: GO\b/m,
      'The clinical/delivery readiness decision remains HOLD.'
    )
    // Signed candidates are licensed builds: electron-vite compiles this key into the main process.
    const pem = env.MAIN_VITE_CLINARC_PUBLIC_KEY_PEM?.trim().replace(/\\n/g, '\n') ?? ''
    assert.ok(
      pem.startsWith('-----BEGIN PUBLIC KEY-----'),
      'Signed candidates must be licensed builds.'
    )
    assert.equal(
      createPublicKey(pem).asymmetricKeyType,
      'ed25519',
      'An Ed25519 public verification key is required.'
    )
    const required = mac
      ? ['CSC_LINK', 'CSC_KEY_PASSWORD', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID']
      : ['WIN_CSC_LINK', 'WIN_CSC_KEY_PASSWORD', 'CLINARC_WINDOWS_CERT_THUMBPRINT']
    for (const key of required)
      assert.ok(env[key]?.trim(), `Missing required signing configuration: ${key}`)
    if (!mac) assert.match(env.CLINARC_WINDOWS_CERT_THUMBPRINT, /^[a-fA-F0-9]{40}$/)
  } else {
    assert.ok(
      !env.MAIN_VITE_CLINARC_PUBLIC_KEY_PEM?.trim(),
      'Internal candidates are evaluation builds without a licensing key.'
    )
  }
  const suffix = signed ? 'candidate' : 'internal'
  return {
    extends: resolve(root, 'electron-builder.yml'),
    publish: null,
    forceCodeSigning: signed,
    directories: { output: `dist-clinarc-candidate/${platform}` },
    mac: {
      target: ['dmg', 'zip'],
      hardenedRuntime: signed,
      notarize: signed,
      ...(signed ? {} : { identity: '-' }),
      artifactName: `ClinArc-\${version}-mac-\${arch}-${suffix}.\${ext}`
    },
    dmg: {
      sign: signed,
      artifactName: `ClinArc-\${version}-mac-\${arch}-${suffix}.\${ext}`
    },
    win: {
      target: ['nsis'],
      signExecutable: signed,
      artifactName: `ClinArc-\${version}-win-\${arch}-${suffix}-setup.\${ext}`
    },
    nsis: { artifactName: `ClinArc-\${version}-win-\${arch}-${suffix}-setup.\${ext}` }
  }
}

export async function auditClinArcArchive(archivePath) {
  const { listPackage, statFile, extractFile } = await import('@electron/asar')
  // listPackage returns native separators ("out\\main\\index.js" on Windows) and the lookups
  // below need the same form, so the normalised name is used only for checks and reporting.
  const rawByEntry = new Map(
    listPackage(archivePath).map((raw) => [
      raw.replace(/^[/\\]+/, '').replaceAll('\\', '/'),
      raw.replace(/^[/\\]+/, '')
    ])
  )
  const entries = [...rawByEntry.keys()]
  const native = (entry) => rawByEntry.get(entry) ?? entry
  const executableFiles = []
  for (const entry of entries) {
    assert.ok(
      entry === 'package.json' ||
        entry === 'out' ||
        /^out\/(main|preload|renderer)(\/|$)/.test(entry),
      `Unexpected packaged entry: ${entry}`
    )
    const stat = statFile(archivePath, native(entry), false)
    assert.ok(!('link' in stat), `Archive links are not permitted: ${entry}`)
    if ('files' in stat) continue
    assert.ok(!stat.unpacked, `Unexpected unpacked application payload: ${entry}`)
    if (entry === 'package.json') continue
    const bytes = extractFile(archivePath, native(entry))
    assert.ok(bytes.length < 32 * 1024 * 1024, `Unbounded compiled asset: ${entry}`)
    assert.doesNotMatch(
      bytes.toString('utf8'),
      /statics\.aipoch\.com|@aipoch\/open-science|OPEN_SCIENCE_RUNTIME_ARTIFACT_BASE_URL/,
      `Upstream runtime endpoint or CLI leaked into compiled asset: ${entry}`
    )
    executableFiles.push(entry)
  }
  for (const required of ['out/main/index.js', 'out/preload/index.js', 'out/renderer/index.html']) {
    assert.ok(executableFiles.includes(required), `Missing ClinArc entrypoint: ${required}`)
  }
  const metadata = JSON.parse(extractFile(archivePath, native('package.json')).toString('utf8'))
  assert.equal(metadata.name, 'clinarc')
  assert.equal(metadata.productName, 'ClinArc')
  assert.equal(metadata.homepage, 'https://clinarc.io')
  assert.equal(metadata.main, './out/main/index.js')
  assert.ok(!metadata.bin, 'The dedicated desktop must not advertise an excluded CLI.')
  assert.equal(
    Object.keys(metadata.dependencies ?? {}).length,
    0,
    'Unused upstream runtime dependencies must not be advertised.'
  )
  return {
    scope: 'ASAR inventory and compiled endpoint inspection; not a complete network audit',
    archiveSha256: createHash('sha256').update(readFileSync(archivePath)).digest('hex'),
    applicationFileCount: executableFiles.length + 1,
    upstreamRuntimePayloadAbsent: true,
    version: metadata.version
  }
}

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { env, encoding: 'utf8' })
  if (result.error || result.status !== 0)
    throw new Error(
      `Candidate verification failed: ${command}; ${result.stderr || result.error?.message || result.status}`
    )
  return (result.stdout ?? '') + (result.stderr ?? '')
}

export async function verifyCandidate(mode, platform, env, root = process.cwd()) {
  prepareCandidate(mode, platform, env, root)
  const mac = platform.startsWith('macos-')
  const output = join(root, 'dist-clinarc-candidate', platform)
  const app = join(output, platform === 'macos-arm64' ? 'mac-arm64' : 'mac', 'ClinArc.app')
  const archive = mac
    ? join(app, 'Contents/Resources/app.asar')
    : join(output, 'win-unpacked/resources/app.asar')
  const audit = await auditClinArcArchive(archive)
  const artifacts = readdirSync(output)
    .filter((name) => /^ClinArc-[A-Za-z0-9.-]+\.(?:dmg|zip|exe)$/.test(name))
    .sort()
  assert.ok(artifacts.length > 0, 'No candidate delivery files were produced.')
  assert.ok(
    mac
      ? artifacts.some((name) => name.endsWith('.zip')) &&
          artifacts.some((name) => name.endsWith('.dmg'))
      : artifacts.some((name) => name.endsWith('.exe')),
    'Expected platform delivery formats are missing.'
  )
  let signing = 'internal-unsigned'
  if (mac) {
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
    if (mode === 'signed') {
      const identity = run('/usr/bin/codesign', ['--display', '--verbose=2', app])
      assert.match(identity, /Authority=Developer ID Application:/)
      assert.ok(
        identity.includes(`TeamIdentifier=${env.APPLE_TEAM_ID}\n`),
        'Unexpected Apple signing team.'
      )
      run('/usr/bin/xcrun', ['stapler', 'validate', app])
      run('/usr/sbin/spctl', ['--assess', '--verbose', '--type', 'execute', app])
      for (const artifact of artifacts.filter((name) => name.endsWith('.dmg'))) {
        run('/usr/bin/codesign', ['--verify', '--strict', join(output, artifact)])
      }
      signing = 'developer-id-notarized'
    }
  } else if (mode === 'signed') {
    const paths = [
      join(output, 'win-unpacked/ClinArc.exe'),
      ...artifacts.map((name) => join(output, name))
    ]
    const script =
      '$ErrorActionPreference = "Stop"; $paths = ConvertFrom-Json $env:CLINARC_SIGNATURE_PATHS_JSON; foreach ($path in $paths) { $sig = Get-AuthenticodeSignature -LiteralPath $path; if ($sig.Status -ne "Valid" -or $sig.SignerCertificate.Thumbprint -ne $env:CLINARC_WINDOWS_CERT_THUMBPRINT) { throw "Authenticode verification failed" } }'
    run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      ...env,
      CLINARC_SIGNATURE_PATHS_JSON: JSON.stringify(paths)
    })
    signing = 'authenticode'
  }
  const files = artifacts.map((name) => ({
    filename: name,
    sizeBytes: statSync(join(output, name)).size,
    sha256: createHash('sha256')
      .update(readFileSync(join(output, name)))
      .digest('hex')
  }))
  const receipt = {
    schemaVersion: 1,
    version: audit.version,
    sourceSha: env.GITHUB_SHA ?? null,
    platform,
    mode,
    licenseProfile: mode === 'signed' ? 'licensed' : 'evaluation',
    signing,
    publicRelease: false,
    packageAudit: audit,
    files
  }
  writeFileSync(
    join(output, 'SHA256SUMS.txt'),
    files.map((file) => `${file.sha256}  ${file.filename}\n`).join('')
  )
  writeFileSync(join(output, 'candidate-receipt.json'), JSON.stringify(receipt, null, 2) + '\n')
  return receipt
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, mode, platform] = process.argv.slice(2)
  if (command === 'prepare') {
    const config = prepareCandidate(mode, platform, process.env)
    mkdirSync('out/clinarc-release', { recursive: true })
    writeFileSync('out/clinarc-release/config.json', JSON.stringify(config, null, 2) + '\n')
    console.log(JSON.stringify({ prepared: true, mode, platform }))
  } else if (command === 'verify') {
    console.log(JSON.stringify(await verifyCandidate(mode, platform, process.env), null, 2))
  } else if (command === 'audit-asar') {
    assert.ok(mode && existsSync(mode), 'Provide an existing ClinArc ASAR path.')
    console.log(JSON.stringify(await auditClinArcArchive(mode), null, 2))
  } else {
    throw new Error(
      'Usage: clinarc-release-candidate.mjs prepare|verify internal|signed platform; or audit-asar archive'
    )
  }
}
