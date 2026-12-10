import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const workerRoot = fileURLToPath(new URL('../', import.meta.url))
interface StagingConfiguration {
  name: string
  main: string
  compatibility_date: string
  compatibility_flags: string[]
  workers_dev: boolean
  preview_urls: boolean
  triggers: { crons: string[] }
  routes: { pattern: string; custom_domain: boolean }[]
  vars: {
    ADMIN_PUBLIC_ORIGIN?: string
    ALLOW_LOCAL_PREVIEW_NO_AUTH: string
    REQUIRE_PINNED_ED25519?: '1'
  }
  assets: { directory: string; binding: string; run_worker_first: string[] }
  d1_databases: {
    binding: string
    database_name: string
    database_id: string
    migrations_dir: string
  }[]
  r2_buckets: { binding: string; bucket_name: string; jurisdiction: string }[]
  send_email?: { name: string; allowed_sender_addresses: string[] }[]
}

export function stagingConfiguration(
  databaseId: string | undefined,
  bindDomain = false
): StagingConfiguration {
  if (
    !databaseId ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(databaseId ?? '') ||
    /^00000000-0000-0000-0000-/.test(databaseId)
  ) {
    throw new Error('Set CLINARC_STAGING_D1_ID to the UUID of the dedicated staging D1 database.')
  }
  return {
    name: 'clinarc-control-plane-staging',
    main: resolve(workerRoot, 'src/worker.ts'),
    compatibility_date: '2026-12-01',
    compatibility_flags: ['nodejs_compat', 'fetch_redirect_error'],
    workers_dev: false,
    preview_urls: false,
    triggers: { crons: ['17 3 * * *'] },
    routes: bindDomain ? [{ pattern: 'app.clinarc.io', custom_domain: true }] : [],
    vars: { ADMIN_PUBLIC_ORIGIN: 'https://app.clinarc.io', ALLOW_LOCAL_PREVIEW_NO_AUTH: '0' },
    assets: {
      directory: resolve(workerRoot, 'dist/client'),
      binding: 'ASSETS',
      run_worker_first: ['/v1/*', '/healthz', '/pricing']
    },
    d1_databases: [
      {
        binding: 'CONTROL_PLANE_DB',
        database_name: 'clinarc-staging',
        database_id: databaseId,
        migrations_dir: resolve(workerRoot, 'migrations')
      }
    ],
    r2_buckets: [
      {
        binding: 'RULE_PACK_BUCKET',
        bucket_name: 'clinarc-signed-rules-staging',
        jurisdiction: 'eu'
      }
    ]
  }
}

/** The live production D1 database (`clinarc-control-eu`, EU). */
export const PRODUCTION_D1_ID = '4623db80-6afb-4c6c-9eb6-479d30516922'

/**
 * Production uses the resources named in wrangler.toml and in the DPA and privacy notice
 * (`clinarc-control-eu`, `clinarc-signed-rule-packs`) and serves only app.clinarc.io.
 * ADMIN_PUBLIC_ORIGIN is a Worker secret in production, so it is not repeated as a variable
 * (Wrangler refuses a variable and a secret with the same name).
 */
export function productionConfiguration(
  databaseId: string = PRODUCTION_D1_ID
): StagingConfiguration {
  const base = stagingConfiguration(databaseId, true)
  return {
    ...base,
    name: 'clinarc-control-plane',
    workers_dev: false,
    // Leases must be signed with the key the desktop build pins, never an ephemeral one.
    vars: { ALLOW_LOCAL_PREVIEW_NO_AUTH: '0', REQUIRE_PINNED_ED25519: '1' },
    d1_databases: [{ ...base.d1_databases[0], database_name: 'clinarc-control-eu' }],
    r2_buckets: [{ ...base.r2_buckets[0], bucket_name: 'clinarc-signed-rule-packs' }],
    // Cloudflare Email Service sends activation emails; the binding can only use this sender.
    send_email: [{ name: 'EMAIL', allowed_sender_addresses: ['support@clinarc.io'] }]
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const production = process.argv.includes('--production')
  const bindDomain = process.argv.includes('--bind-domain')
  const configuration = production
    ? productionConfiguration(process.env.CLINARC_PRODUCTION_D1_ID || undefined)
    : stagingConfiguration(process.env.CLINARC_STAGING_D1_ID, bindDomain)
  const dir = resolve(workerRoot, '.wrangler')
  mkdirSync(dir, { recursive: true })
  const target = resolve(dir, production ? 'clinarc-production.json' : 'clinarc-staging.json')
  writeFileSync(target, JSON.stringify(configuration, null, 2) + '\n', { mode: 0o600 })
  console.log(target)
}
