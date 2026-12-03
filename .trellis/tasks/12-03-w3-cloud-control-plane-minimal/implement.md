# Implementation Plan: W3 — Minimal Cloudflare Control Plane

## Ordered Checklist

1. [ ] Scaffold `cloud-control-plane/` (`wrangler.toml` with explicit EU/UK D1 jurisdiction config, isolated `tsconfig.json`, D1 SQL migrations separating control tables from public-corpus tables).
2. [ ] Implement `Ed25519` license lease signing, verification endpoint, and idempotent Stripe billing webhook handler (`checkout.session.completed`, `invoice.paid`, `customer.subscription.*`).
3. [ ] Implement strict whitelist event intake (`POST /v1/events/minimal`) and signed rule-pack manifest/download routes backed by R2.
4. [ ] Implement desktop `src/main/clinarc/control-plane-client.ts` with pre-send schema guard and offline fallback when disconnected.
5. [ ] Add negative-leakage unit tests and Miniflare/Worker route tests verifying zero non-whitelisted fields can enter D1/R2 and root `npm run typecheck` remains unaffected.

## Validation Commands

```bash
npx vitest run src/main/clinarc/control-plane-client.test.ts
npm --prefix cloud-control-plane test
npm run typecheck
npm run lint
```
