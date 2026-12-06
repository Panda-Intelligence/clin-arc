#!/usr/bin/env bash
# ==============================================================================
# Hostinger GPU VPS (RTX PRO 6000 Blackwell Server, 96GB VRAM) Parallel Launcher
# Recommended Plan: 16 Cores • 32 GB RAM • 300 GB Storage (78 credits/hr -> 12.8h)
#
# Parallel Boot Architecture (saves ~8-12 min of GPU idle billing):
#   Track 1 (NVMe) : Instant `fallocate` 48 GiB swapfile (<1s)
#   Track 2 (NIC)  : Background `hf_transfer` saturating NIC to prefetch 60GB Qwen4-FP8 + pretokenized pack
#   Track 3 (CPU)  : Concurrent `uv` CUDA 12.8 + Unsloth + TRL wheel installation
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
WORK_DIR="${WORK_DIR:-/root/clinarc-35b-run}"
VENV_DIR="${VENV_DIR:-/root/.venv-clinarc-35b}"
if [[ -z "${ENV_FILE:-}" ]]; then
  if [[ -f "${SCRIPT_DIR}/.dev.vars" ]]; then
    ENV_FILE="${SCRIPT_DIR}/.dev.vars"
  else
    ENV_FILE="${REPO_ROOT}/.dev.vars"
  fi
fi

# Load HF_TOKEN & optional Cloudflare R2 backup credentials from .dev.vars without echoing secrets
if [[ -f "${ENV_FILE}" ]]; then
  for KEY in HF_TOKEN R2_ACCOUNT_ID R2_ENDPOINT R2_BUCKET R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY; do
    if [[ -z "${!KEY:-}" ]]; then
      VAL="$(grep -E "^${KEY}=" "${ENV_FILE}" | head -n1 | cut -d'=' -f2- | tr -d '"' | tr -d "'" | tr -d '\r' || true)"
      if [[ -n "${VAL}" ]]; then
        export "${KEY}=${VAL}"
      fi
    fi
  done
fi

if [[ -n "${R2_ACCOUNT_ID:-}" && -z "${R2_ENDPOINT:-}" ]]; then
  export R2_ENDPOINT="https://${R2_ACCOUNT_ID}.eu.r2.cloudflarestorage.com"
fi

if [[ -z "${HF_TOKEN:-}" ]]; then
  echo "[ERROR] HF_TOKEN is not set. Export HF_TOKEN or place it in .dev.vars before launching." >&2
  exit 1
fi

mkdir -p "${WORK_DIR}"
export PYTORCH_CUDA_ALLOC_CONF="expandable_segments:True"
export HF_HUB_ENABLE_HF_TRANSFER=1

echo "[1/5] Checking NVIDIA GPU, Host RAM & NVMe Disk..."
nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader
TOTAL_RAM_GB="$(awk '/MemTotal/ {printf "%d", $2/1024/1024}' /proc/meminfo)"
TOTAL_SWAP_GB="$(awk '/SwapTotal/ {printf "%d", $2/1024/1024}' /proc/meminfo)"
FREE_DISK_GB="$(df -BG "${WORK_DIR}" | awk 'NR==2 {gsub("G","",$4); print $4}')"
echo "      Host RAM: ${TOTAL_RAM_GB} GiB | Swap: ${TOTAL_SWAP_GB} GiB | Free Disk: ${FREE_DISK_GB} GiB"

if (( TOTAL_RAM_GB < 64 )); then
  export NGRAM_EMBEDDING_CPU_OFFLOAD="${NGRAM_EMBEDDING_CPU_OFFLOAD:-0}"
  DEFAULT_BASE_MODEL="Qwen/Qwen4-35B-A3B-FP8"
  echo "      [32GB RAM Mode] NGRAM_EMBEDDING_CPU_OFFLOAD=0 + Qwen/Qwen4-35B-A3B-FP8 (~60 GB) enabled."
else
  export NGRAM_EMBEDDING_CPU_OFFLOAD="${NGRAM_EMBEDDING_CPU_OFFLOAD:-1}"
  DEFAULT_BASE_MODEL="Qwen/Qwen4-35B-A3B"
fi
TARGET_BASE="${BASE_MODEL:-${DEFAULT_BASE_MODEL}}"
TARGET_OUT_REPO="${MODEL_OUT_REPO:-PandacatAI/clinarc-slm-35b-a3b-v1}"

# Track 1: Instant NVMe Swap Guard (<1s with fallocate)
if (( TOTAL_RAM_GB < 64 && TOTAL_SWAP_GB < 32 )) && [[ "$(id -u)" -eq 0 ]] && [[ ! -f /swapfile_clinarc ]]; then
  if (( FREE_DISK_GB >= 210 )); then
    echo "[2/5] Instant-allocating 48 GiB /swapfile_clinarc via fallocate..."
    if fallocate -l 48G /swapfile_clinarc; then
      chmod 600 /swapfile_clinarc
      mkswap /swapfile_clinarc >/dev/null
      swapon /swapfile_clinarc
    fi
  fi
fi

if ! command -v uv >/dev/null 2>&1; then
  curl -LsSf https://astral.sh/uv/install.sh | sh
  export PATH="${HOME}/.local/bin:${PATH}"
fi

# Track 2 (NIC Parallel Prefetch): Saturate NIC downloading model shards WHILE Track 3 installs CUDA/Unsloth wheels!
PREFETCH_LOG="${WORK_DIR}/prefetch_weights.log"
echo "[3/5] Starting parallel background hf_transfer prefetch of ${TARGET_BASE} (log: ${PREFETCH_LOG})..."
(
  uvx --from "huggingface_hub" hf download "${TARGET_BASE}" > "${PREFETCH_LOG}" 2>&1 || true
  uvx --from "huggingface_hub" hf download "${TARGET_OUT_REPO}" --include "pretokenized/*" >> "${PREFETCH_LOG}" 2>&1 || true
) &
PREFETCH_PID=$!

# Track 3 (CPU Wheel Install): Runs concurrently with Track 2 network download
echo "      Concurrently installing PyTorch cu128 + Unsloth + Qwen4 stack into ${VENV_DIR}..."
if [[ ! -d "${VENV_DIR}" ]]; then
  uv venv "${VENV_DIR}" --python 3.11
fi
# shellcheck disable=SC1091
source "${VENV_DIR}/bin/activate"

uv pip install --upgrade \
  torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu128 || \
  uv pip install --upgrade torch

uv pip install --upgrade \
  "transformers>=5.26.0" \
  "trl>=0.16.0" \
  "peft>=0.15.0" \
  "accelerate>=1.4.0" \
  "bitsandbytes>=0.45.3" \
  "datasets>=3.3.0" \
  "huggingface_hub>=0.29.0" \
  "qwen_vl_utils>=0.0.14" \
  tiktoken xgrammar pyarrow zstandard hf_transfer flash-linear-attention unsloth

# Install awscli in isolated uv tool env so awscli's PyYAML<6.1 pin never conflicts with ML packages
uv tool install awscli >/dev/null 2>&1 || uv pip install awscli >/dev/null 2>&1 || true
export PATH="${HOME}/.local/bin:${PATH}"

echo "[4/5] Running ClinArc reward oracle self-check & waiting for weight prefetch (PID ${PREFETCH_PID})..."
python3 "${SCRIPT_DIR}/verifiers/clinarc_reward_oracle.py"
wait "${PREFETCH_PID}" || true

LOG_FILE="${WORK_DIR}/train_qwen4_35b_$(date -u +%Y%m%d_%H%M%S).log"
echo "[5/5] Launching Qwen4-35B-A3B pipeline (async HF/R2 backups every 100 steps or 20 min)..."
nohup python3 -u "${SCRIPT_DIR}/data_pipeline/07_train_enterprise_qwen4_35b_a3b.py" \
  --work-dir "${WORK_DIR}" \
  --dataset-repo "${DATASET_REPO:-PandacatAI/clinarc-training-full}" \
  --fallback-dataset-repo "PandacatAI/clinarc-training-cleared" \
  --model-out-repo "${TARGET_OUT_REPO}" \
  --base-model "${TARGET_BASE}" \
  --allow-27b-fallback \
  --max-train-rows "${MAX_TRAIN_ROWS:-30000}" \
  --max-seq-length "${MAX_SEQ_LENGTH:-4096}" \
  --sft-epochs "${SFT_EPOCHS:-1.2}" \
  --max-sft-steps "${MAX_SFT_STEPS:-2000}" \
  --per-device-batch-size 1 \
  --grad-accum 8 \
  --lora-rank 32 \
  --lora-alpha 64 \
  --grpo-rows 240 \
  --save-steps 100 \
  --milestone-steps 500 \
  --backup-interval-minutes 20 \
  --sft-budget-hours "${SFT_BUDGET_HOURS:-6.5}" \
  --total-budget-hours "${TOTAL_BUDGET_HOURS:-8.0}" \
  --resume \
  > "${LOG_FILE}" 2>&1 < /dev/null &

TRAIN_PID=$!
echo "${TRAIN_PID}" > "${WORK_DIR}/train_35b.pid"
echo "=============================================================================="
echo "Launched PID : ${TRAIN_PID}"
echo "Log File     : ${LOG_FILE}"
echo "Monitor Live : tail -f ${LOG_FILE}"
echo "Async Backup : latest-checkpoint + best-loss-checkpoint + milestones/step-XXXXX"
echo "=============================================================================="
