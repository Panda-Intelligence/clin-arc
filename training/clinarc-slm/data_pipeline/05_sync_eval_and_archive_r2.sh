#!/usr/bin/env bash
set -euo pipefail

# Syncs Track B eval-only sponsor PDFs, raw corpus archives, and model checkpoints
# strictly to a private EU/UK Cloudflare R2 bucket ($0 egress). NEVER uploads to Hugging Face.
#
# Required env vars:
#   R2_ACCOUNT_ID   Cloudflare Account ID
#   R2_BUCKET       Private R2 bucket name (e.g. clinarc-eval-archive-eu)
#   AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY (R2 S3 API token)
#
# Usage:
#   ./training/clinarc-slm/data_pipeline/05_sync_eval_and_archive_r2.sh ./data/clinarc-corpus/track-b-eval-only-pdfs eval-only-pdfs

LOCAL_DIR="${1:-}"
REMOTE_PREFIX="${2:-archive}"

if [[ -z "${LOCAL_DIR}" || ! -d "${LOCAL_DIR}" ]]; then
  echo "Usage: $0 <local_directory> [remote_prefix]" >&2
  exit 1
fi

: "${R2_ACCOUNT_ID:?Set R2_ACCOUNT_ID}"
: "${R2_BUCKET:?Set R2_BUCKET}"

ENDPOINT="https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com"

if command -v rclone >/dev/null 2>&1; then
  echo "[R2 Sync] Using rclone -> ${R2_BUCKET}/${REMOTE_PREFIX}"
  rclone sync "${LOCAL_DIR}" ":s3:${R2_BUCKET}/${REMOTE_PREFIX}" \
    --s3-provider Cloudflare \
    --s3-endpoint "${ENDPOINT}" \
    --s3-env-auth \
    --transfers 16 \
    --checkers 16 \
    --progress
elif command -v aws >/dev/null 2>&1; then
  echo "[R2 Sync] Using aws s3 sync -> s3://${R2_BUCKET}/${REMOTE_PREFIX}"
  aws s3 sync "${LOCAL_DIR}" "s3://${R2_BUCKET}/${REMOTE_PREFIX}" \
    --endpoint-url "${ENDPOINT}"
else
  echo "Error: install either rclone (recommended) or awscli to sync with Cloudflare R2." >&2
  exit 1
fi
