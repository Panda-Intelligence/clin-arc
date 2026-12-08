import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { licensingModeOf, readBuildConfig } from './build-config.ts'
import { normalizeSettingsPatch, SettingsStore } from './settings-store.ts'
import { loadOrCreateDeviceStateKey } from './state-key.ts'
import { UsageCounterSender } from './usage-counters.ts'

test('build config: both values make a licensed build; https is required', () => {
  assert.equal(licensingModeOf(readBuildConfig({})), 'EVALUATION')
  assert.equal(
    licensingModeOf(
      readBuildConfig({ MAIN_VITE_CLINARC_CONTROL_PLANE_ORIGIN: 'https://x.example' })
    ),
    'EVALUATION'
  )
  const config = readBuildConfig({
    MAIN_VITE_CLINARC_CONTROL_PLANE_ORIGIN: 'https://x.example',
    MAIN_VITE_CLINARC_PUBLIC_KEY_PEM: '-----BEGIN PUBLIC KEY-----\\nAAA\\n-----END PUBLIC KEY-----'
  })
  assert.equal(licensingModeOf(config), 'LICENSED')
  assert.match(config.rulePackPublicKeyPem ?? '', /\nAAA\n/)
  assert.throws(
    () =>
      licensingModeOf(
        readBuildConfig({
          MAIN_VITE_CLINARC_CONTROL_PLANE_ORIGIN: 'http://x.example',
          MAIN_VITE_CLINARC_PUBLIC_KEY_PEM: 'k'
        })
      ),
    /https/
  )
})

test('settings are validated and persisted', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clinarc-settings-'))
  const store = new SettingsStore(join(dir, 'settings.json'))
  assert.equal(store.get().actorAlias, '')
  store.update({ actorAlias: '  Dana R. (QA)  ', defaultOutputDir: dir })
  assert.equal(new SettingsStore(join(dir, 'settings.json')).get().actorAlias, 'Dana R. (QA)')
  assert.throws(() => normalizeSettingsPatch({ defaultOutputDir: 'relative/path' }), /absolute/)
  assert.throws(() => normalizeSettingsPatch({ actorAlias: 'x'.repeat(81) }), /80/)
})

test('device state key is OS-protected when available and stable across loads', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clinarc-key-'))
  const protector = {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`enc:${s}`),
    decryptString: (b: Buffer) => b.toString().slice(4)
  }
  const first = loadOrCreateDeviceStateKey(join(dir, 'k'), protector)
  assert.equal(first.key.length, 32)
  assert.equal(first.osProtected, true)
  assert.ok(readFileSync(join(dir, 'k')).toString().startsWith('enc:'))
  assert.deepEqual(loadOrCreateDeviceStateKey(join(dir, 'k'), protector).key, first.key)

  const noStore = { ...protector, isEncryptionAvailable: () => false }
  const fallback = loadOrCreateDeviceStateKey(join(dir, 'k2'), noStore)
  assert.equal(fallback.osProtected, false)
  assert.deepEqual(loadOrCreateDeviceStateKey(join(dir, 'k2'), noStore).key, fallback.key)
})

test('usage counters accept only the strict content-free schema and respect the setting', async () => {
  const sent: string[] = []
  let enabled = true
  const sender = new UsageCounterSender({
    origin: 'https://x.example/ignored-path',
    isEnabled: () => enabled,
    fetchFn: (async (url: string, init: RequestInit) => {
      sent.push(`${url} ${String(init.body)}`)
      return new Response('{}')
    }) as unknown as typeof fetch
  })
  const ok = {
    schemaVersion: 1,
    eventType: 'RULE_STATUS_COUNTER',
    ruleId: 'CA-ICF-INVASIVE-004',
    status: 'CONFLICT',
    versionId: '1.1.0'
  }
  assert.equal(sender.enqueue(ok), true)
  assert.equal(sender.enqueue({ ...ok, summary: 'Tumor biopsy missing from ICF' }), false)
  assert.equal(sender.enqueue({ ...ok, ruleId: '/Users/alice/Protocol.pdf' }), false)
  await sender.flush()
  assert.equal(sent.length, 1)
  assert.ok(sent[0].startsWith('https://x.example/v1/events/minimal '))
  enabled = false
  assert.equal(sender.enqueue(ok), false)
})
