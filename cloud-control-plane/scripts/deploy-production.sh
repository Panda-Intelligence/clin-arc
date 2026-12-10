#!/bin/sh
# Deploys the ClinArc control plane to production: Worker clinarc-control-plane on
# app.clinarc.io, D1 clinarc-control-eu, R2 clinarc-signed-rule-packs (EU). Run from
# cloud-control-plane/ on an up-to-date clinarc/main:
#
#   sh scripts/deploy-production.sh
#
# Existing Worker secrets are never replaced. In particular ED25519_PRIVATE_KEY_PEM must stay
# the key whose public half is pinned in shipped desktop builds; the script refuses to run
# without it. CHECKOUT_CODE_SEAL_KEY is generated once if missing.
set -eu
WRANGLER="npx --yes wrangler@4"
CONFIG=.wrangler/clinarc-production.json

branch=$(git rev-parse --abbrev-ref HEAD)
if [ "$branch" != "clinarc/main" ] && [ "${CLINARC_ALLOW_BRANCH_DEPLOY:-0}" != "1" ]; then
  echo "Deploy from clinarc/main (current: $branch), or set CLINARC_ALLOW_BRANCH_DEPLOY=1." >&2
  exit 1
fi

npm ci --silent
npm run build
node scripts/prepare-staging-config.mts --production

secrets=$($WRANGLER secret list --config "$CONFIG" 2>/dev/null || echo '[]')
has_secret() { printf '%s' "$secrets" | grep -q "\"$1\""; }

if ! has_secret ED25519_PRIVATE_KEY_PEM; then
  echo "The Worker has no ED25519_PRIVATE_KEY_PEM. Set the key whose public half the desktop" >&2
  echo "build pins (npx wrangler secret put ED25519_PRIVATE_KEY_PEM --config $CONFIG), then rerun." >&2
  exit 1
fi

$WRANGLER d1 migrations apply clinarc-control-eu --remote --config "$CONFIG"
$WRANGLER deploy --config "$CONFIG"

if ! has_secret CHECKOUT_CODE_SEAL_KEY; then
  openssl rand -base64 32 | tr -d '\n' | $WRANGLER secret put CHECKOUT_CODE_SEAL_KEY --config "$CONFIG"
fi

missing=""
# Activation emails go through the EMAIL binding (Cloudflare Email Service); no key needed.
for name in STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET; do
  has_secret "$name" || missing="$missing $name"
done
if [ -n "$missing" ]; then
  echo
  echo "Still to set (each prompts for the value):"
  for name in $missing; do echo "  npx wrangler secret put $name --config $CONFIG"; done
fi
