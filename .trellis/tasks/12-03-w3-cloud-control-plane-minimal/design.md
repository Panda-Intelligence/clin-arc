# Technical Design: W3 — Minimal Cloudflare Control Plane

## 1. Isolated Workspace Layout

- Place the Cloudflare control plane in an isolated directory (`cloud-control-plane/` with its own `package.json`, `tsconfig.json`, `wrangler.toml`, and `vitest.config.ts`) so `@cloudflare/workers-types` never collide with Electron/Node globals in root `tsconfig.node.json` or `tsconfig.web.json` (preserving `npm run typecheck` in `clin-arc`).
- Import only pure schema definitions from `../src/shared/clinarc/contracts.ts`.

## 2. Data & Storage Separation (`D1 + R2`)

- **Control-Plane D1 (`clinarc-control-db`, `jurisdiction = "eu"`)**:
  - `license_accounts`, `stripe_webhook_events` (idempotency key `stripe_event_id`), `license_leases` (`Ed25519` signed token metadata), `minimal_usage_events` (strictly enum `event_type`, `rule_id`, `status`, `version_id`, coarse timestamp — zero IP/path/study-title logging in event rows per §6.4 data minimization), and `rule_pack_releases`.
- **Public-Data D1 / R2 (`clinarc-public-corpus`, separate binding)**:
  - Stores only public reference artifacts linked to an active `license_ledger_id` where `canRedistribute = true` or `canProcess = true`.
  - Document operational limits explicitly: D1 Time Travel/residency requires explicit `wrangler.toml` setup, and R2 bucket lock is NOT claimed as irrevocable regulatory WORM (§9.7).
- **Desktop Client Adapter (`src/main/clinarc/control-plane-client.ts`)**:
  - Opt-in HTTPS client invoked only on explicit license activation, manual rule-pack sync, or update check; passes outbound payload through a local pre-send whitelist assertion so nothing outside `MinimalCloudEventPayload` can ever be serialized.
