# ClinArc production at app.clinarc.io

| Resource | Name                                                          | Jurisdiction |
| -------- | ------------------------------------------------------------- | ------------ |
| Worker   | `clinarc-control-plane`, custom domain `app.clinarc.io`       | —            |
| D1       | `clinarc-control-eu` (`4623db80-6afb-4c6c-9eb6-479d30516922`) | EU           |
| R2       | `clinarc-signed-rule-packs`                                   | EU           |

These are the names in `wrangler.toml` and in the DPA and privacy-notice drafts. Staging (`clinarc-control-plane-staging`, `clinarc-staging`) is separate. The `clinarc.io` zone is active in this Cloudflare account; the website records still point at Hostinger.

## Deploy

From `cloud-control-plane/` on an up-to-date `clinarc/main`:

```bash
sh scripts/deploy-production.sh
```

The script builds the dashboard, generates `.wrangler/clinarc-production.json`, applies D1 migrations, deploys, and then lists the secrets that are still missing.

**Secrets are never overwritten.**

- The script stops if the Worker has no `ED25519_PRIVATE_KEY_PEM`. That key's public half is pinned in desktop builds (`MAIN_VITE_CLINARC_PUBLIC_KEY_PEM`). Replacing it breaks every installed licensed build, so rotate it only together with a new desktop release.
- `CHECKOUT_CODE_SEAL_KEY` is generated once if it is missing.
- You set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` yourself (Stripe test mode first). `ADMIN_PUBLIC_ORIGIN` is a secret in production, not a variable.

Until both Stripe secrets are set, `/pricing` shows the plans with "write to support@clinarc.io" instead of purchase buttons.

Production sets `REQUIRE_PINNED_ED25519=1`, so lease and activation endpoints return `SIGNING_KEY_NOT_CONFIGURED` rather than signing with a temporary key.

## After deploying

1. Check `https://app.clinarc.io/healthz` (`pinnedSigningKey: true`) and `/pricing`.
2. Register the Stripe webhook at `https://app.clinarc.io/v1/webhooks/stripe` and set `STRIPE_WEBHOOK_SECRET`.
3. Email. Activation emails go through Cloudflare Email Service via the `EMAIL` binding (sender restricted to `support@clinarc.io`); no API key is needed. `clinarc.io` must stay onboarded for Email Sending (records on `cf-bounce.clinarc.io`, `cf-bounce._domainkey`, `_dmarc`). Incoming mail to `support@clinarc.io` is handled by Email Routing. Sends and bounces appear under Email Service in the dashboard.

## Rollback

`npx wrangler rollback --config .wrangler/clinarc-production.json` restores the previous Worker version. Before applying a new migration, record a D1 time-travel bookmark with `npx wrangler d1 time-travel info clinarc-control-eu --config .wrangler/clinarc-production.json`.
