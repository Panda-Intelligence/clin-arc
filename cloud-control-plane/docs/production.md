# ClinArc production at app.clinarc.io

| Resource | Name                                                          | Jurisdiction |
| -------- | ------------------------------------------------------------- | ------------ |
| Worker   | `clinarc-control-plane`, custom domain `app.clinarc.io`       | —            |
| D1       | `clinarc-control-uk` (`76743f3e-b00c-4ab4-998d-4b0851635a85`) | EU           |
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
- You set `RESEND_API_KEY`, `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` yourself (Stripe test mode first). `ADMIN_PUBLIC_ORIGIN` is a secret in production, not a variable.

Until both Stripe secrets are set, `/pricing` shows the plans with "write to support@clinarc.io" instead of purchase buttons.

Production sets `REQUIRE_PINNED_ED25519=1`, so lease and activation endpoints return `SIGNING_KEY_NOT_CONFIGURED` rather than signing with a temporary key.

## After deploying

1. Check `https://app.clinarc.io/healthz` (`pinnedSigningKey: true`) and `/pricing`.
2. Register the Stripe webhook at `https://app.clinarc.io/v1/webhooks/stripe` and set `STRIPE_WEBHOOK_SECRET`.
3. Email DNS for Resend. The zone must hold Resend's DKIM (`resend._domainkey`), the `send` subdomain MX and SPF TXT records that Resend shows for the domain, and a DMARC record. Check the domain's status in the Resend dashboard after any DNS change.

## Rollback

`npx wrangler rollback --config .wrangler/clinarc-production.json` restores the previous Worker version. Before applying a new migration, record a D1 time-travel bookmark with `npx wrangler d1 time-travel info clinarc-control-uk --config .wrangler/clinarc-production.json`.
