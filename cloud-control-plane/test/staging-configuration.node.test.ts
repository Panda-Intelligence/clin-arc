import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import {
  PRODUCTION_D1_ID,
  productionConfiguration,
  stagingConfiguration
} from '../scripts/prepare-staging-config.mts'

test('staging binds only the designated origin and isolated storage', () => {
  const config = stagingConfiguration('f43de3e0-5d79-46ce-9ca8-0200c8eff432')
  assert.deepEqual(config.routes, [])
  assert.deepEqual(config.triggers.crons, ['17 3 * * *'])
  assert.deepEqual(stagingConfiguration('f43de3e0-5d79-46ce-9ca8-0200c8eff432', true).routes, [
    { pattern: 'app.clinarc.io', custom_domain: true }
  ])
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

test('Production configuration targets the live resources and app.clinarc.io only', () => {
  const config = productionConfiguration()
  assert.equal(config.name, 'clinarc-control-plane')
  assert.ok(config.compatibility_flags.includes('nodejs_compat'))
  assert.ok(config.compatibility_flags.includes('fetch_redirect_error'))
  assert.equal(config.d1_databases[0].database_name, 'clinarc-control-eu')
  assert.equal(config.d1_databases[0].database_id, PRODUCTION_D1_ID)
  assert.equal(config.r2_buckets[0].bucket_name, 'clinarc-signed-rule-packs')
  assert.equal(config.r2_buckets[0].jurisdiction, 'eu')
  assert.equal(config.workers_dev, false)
  assert.deepEqual(config.routes, [{ pattern: 'app.clinarc.io', custom_domain: true }])
  assert.equal(config.vars.REQUIRE_PINNED_ED25519, '1')
  assert.deepEqual(config.send_email, [
    { name: 'EMAIL', allowed_sender_addresses: ['support@clinarc.io'] }
  ])
  assert.equal('ADMIN_PUBLIC_ORIGIN' in config.vars, false)
  assert.ok(config.assets.run_worker_first.includes('/pricing'))
})
