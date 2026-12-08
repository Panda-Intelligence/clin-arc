import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { stagingConfiguration } from '../scripts/prepare-staging-config.mts'

test('staging binds only the designated origin and isolated storage', () => {
  const config = stagingConfiguration('f43de3e0-5d79-46ce-9ca8-0200c8eff432')
  assert.deepEqual(config.routes, [])
  assert.deepEqual(config.triggers.crons, ['17 3 * * *'])
  assert.deepEqual(stagingConfiguration('f43de3e0-5d79-46ce-9ca8-0200c8eff432', true).routes, [{ pattern: 'app.clinarc.io', custom_domain: true }])
  assert.equal(config.vars.ADMIN_PUBLIC_ORIGIN, 'https://app.clinarc.io')
  assert.equal(config.vars.ALLOW_LOCAL_PREVIEW_NO_AUTH, '0')
  assert.equal(config.d1_databases[0].database_name, 'clinarc-staging')
  assert.equal(config.r2_buckets[0].jurisdiction, 'eu')
  assert.ok(existsSync(config.main))
  assert.ok(existsSync(config.d1_databases[0].migrations_dir))
  for (const id of [undefined, '', 'invalid', '00000000-0000-0000-0000-000000000001']) {
    assert.throws(() => stagingConfiguration(id), /CLINARC_STAGING_D1_ID/)
  }
})
