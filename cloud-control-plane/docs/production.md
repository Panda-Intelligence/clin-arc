# ClinArc production at app.clinarc.io

| Resource | Name                                                          | Jurisdiction |
| -------- | ------------------------------------------------------------- | ------------ |
| Worker   | `clinarc-control-plane`                                       | —            |
| D1       | `clinarc-production` (`66bb634e-9bc5-4b4b-9a22-208a854bf3a2`) | EU           |
| R2       | `clinarc-signed-rules`                                        | EU           |

Staging (`clinarc-control-plane-staging`, `clinarc-staging`) is separate and unchanged.

## 1. Deploy on workers.dev

From `cloud-control-plane/`:

```bash
CLINARC_PRODUCTION_D1_ID=66bb634e-9bc5-4b4b-9a22-208a854bf3a2 sh scripts/deploy-production.sh
```

The script builds the dashboard, applies the D1 migrations, generates the Ed25519 signing key and the checkout seal key into `~/.clinarc-secrets` (once, never printed), deploys, and sets those two secrets. It then lists the secrets you still need to set yourself:

- `RESEND_API_KEY`
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (test mode first)

Until the Stripe secrets are set, `/pricing` shows the plans with "write to support@clinarc.io" instead of purchase buttons.

Production sets `REQUIRE_PINNED_ED25519=1`, so lease and activation endpoints return `SIGNING_KEY_NOT_CONFIGURED` rather than signing with a temporary key.

Copy `~/.clinarc-secrets` into a password manager. The public key `ed25519-public.pem` becomes `MAIN_VITE_CLINARC_PUBLIC_KEY_PEM` in the licensed desktop build. Losing the private key means shipping a new desktop build to every customer.

Smoke test: `https://clinarc-control-plane.<account subdomain>.workers.dev/healthz` and `/pricing`.

## 2. Point app.clinarc.io at the Worker

A Worker custom domain needs the `clinarc.io` zone to be active in this Cloudflare account. Moving it means changing the nameservers at Hostinger, so the whole domain's DNS moves to Cloudflare:

1. In Cloudflare, add the site `clinarc.io` (Free plan). Cloudflare scans the existing records.
2. **Before switching nameservers, compare the imported records with Hostinger's DNS zone.** In particular, the website records for `clinarc.io` / `www`, the MX records, and the Resend SPF, DKIM (`resend._domainkey`) and DMARC TXT records. A missing record takes the website or email down.
3. At Hostinger, replace the nameservers with the two Cloudflare gives you. Wait until the zone shows **Active**.
4. Bind the domain:

   ```bash
   CLINARC_PRODUCTION_D1_ID=66bb634e-9bc5-4b4b-9a22-208a854bf3a2 sh scripts/deploy-production.sh --bind-domain
   ```

   This also turns the workers.dev URL off.

5. Check `https://app.clinarc.io/healthz` and `/pricing`, then register the Stripe webhook at `https://app.clinarc.io/v1/webhooks/stripe` and set `STRIPE_WEBHOOK_SECRET`.

## Rollback

`npx wrangler rollback --config .wrangler/clinarc-production.json` restores the previous Worker version. Take a D1 time-travel bookmark (`npx wrangler d1 time-travel info clinarc-production`) before applying a new migration.
