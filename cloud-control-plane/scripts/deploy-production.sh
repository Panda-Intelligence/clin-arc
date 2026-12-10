#!/bin/sh
# Deploys the ClinArc control plane to production (Worker clinarc-control-plane, D1
# clinarc-production, R2 clinarc-signed-rules, all EU). Run from cloud-control-plane/:
#
#   CLINARC_PRODUCTION_D1_ID=<uuid> sh scripts/deploy-production.sh            # workers.dev only
#   CLINARC_PRODUCTION_D1_ID=<uuid> sh scripts/deploy-production.sh --bind-domain
#
# The signing and seal keys are generated once into $CLINARC_SECRETS_DIR (default
# ~/.clinarc-secrets, outside the repository) and are never printed. Move them to a password
# manager afterwards: losing the signing key means re-issuing every desktop build.
set -eu
: "${CLINARC_PRODUCTION_D1_ID:?Set CLINARC_PRODUCTION_D1_ID}"
SECRETS="${CLINARC_SECRETS_DIR:-$HOME/.clinarc-secrets}"
WRANGLER="npx --yes wrangler@4"
CONFIG=.wrangler/clinarc-production.json

npm ci --silent
npm run build
node scripts/prepare-staging-config.mts --production "$@"

$WRANGLER d1 migrations apply clinarc-production --remote --config "$CONFIG"

umask 077
mkdir -p "$SECRETS"
if [ ! -f "$SECRETS/ed25519-private.pem" ]; then
  openssl genpkey -algorithm ed25519 -out "$SECRETS/ed25519-private.pem"
  openssl pkey -in "$SECRETS/ed25519-private.pem" -pubout -out "$SECRETS/ed25519-public.pem"
fi
if [ ! -f "$SECRETS/checkout-code-seal.key" ]; then
  openssl rand -base64 32 > "$SECRETS/checkout-code-seal.key"
fi

# Deploy first so the Worker exists, then attach secrets (each creates a new version).
$WRANGLER deploy --config "$CONFIG"
$WRANGLER secret put ED25519_PRIVATE_KEY_PEM --config "$CONFIG" < "$SECRETS/ed25519-private.pem"
tr -d '\n' < "$SECRETS/checkout-code-seal.key" | $WRANGLER secret put CHECKOUT_CODE_SEAL_KEY --config "$CONFIG"

echo
echo "Secrets still to set yourself (each prompts for the value):"
for name in RESEND_API_KEY STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET; do
  if ! $WRANGLER secret list --config "$CONFIG" 2>/dev/null | grep -q "\"$name\""; then
    echo "  npx wrangler secret put $name --config $CONFIG"
  fi
done
echo
echo "Desktop build public key (MAIN_VITE_CLINARC_PUBLIC_KEY_PEM): $SECRETS/ed25519-public.pem"
