#!/usr/bin/env bash
# SLM freeze (task 12-08-p0-freeze-slm-spend): refuse to provision or train while FROZEN exists.
CLINARC_FREEZE_MARKER="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/FROZEN"
if [[ -f "$CLINARC_FREEZE_MARKER" ]]; then
  echo "[SLM FREEZE] hostinger_run_qwen4_35b_10h.sh refused to start." >&2
  cat "$CLINARC_FREEZE_MARKER" >&2
  exit 3
fi
# ==============================================================================
# Hostinger GPU VPS (RTX PRO 6000 Blackwell Server, 96GB VRAM) One-Click Launcher
# Recommended Plan: 16 Cores • 32/64+ GB RAM • 300 GB NVMe (<= 8.0h Dual-Phase Budget)
#
# Dual-Phase 2,000-Step Five-Pillar Curriculum (`PandacatAI/clinarc-slm-35b-a3b-v1`):
#   - Phase 1A (Steps 300 -> 1,550): Canonical 8-Rule Foundation (auto-resumes HF latest-checkpoint)
#   - Phase 1B (Steps 1,551 -> 2,000): All 5 v9 Capabilities (Span+UCUM, CTCAE v6/DailyMed,
#                                      CDISC USDM v4.0, Long-Context, E6(R3)/OMOP) + 30% Replay
#   - Phase 2  (240 GRPO Prompts)    : Unified 8-Rule + 5-Pillar Verifiable Reward Alignment
#   - Phase 3  (Dual Production Gate): 2026 Blind-Test + 5-Pillar & Case 6 Verbatim Gate
#
# Parallel Boot Architecture (saves ~8-12 min of GPU idle billing):
#   Track 1 (NVMe) : Instant `fallocate` 48 GiB swapfile (<1s) on <64 GB RAM nodes
#   Track 2 (NIC)  : Background `hf_transfer` saturating NIC to prefetch Qwen4 + pretokenized pack
#   Track 3 (CPU)  : Concurrent `uv` CUDA 12.8 + Qwen4 + flash-linear-attention wheel install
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

echo "[1/5] Checking NVIDIA GPU, VRAM Capacity, Host RAM & NVMe Disk..."
nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader
VRAM_MB="$(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits | head -n1 | tr -d ' ')"
VRAM_GB="$(( VRAM_MB / 1024 ))"
TOTAL_RAM_GB="$(awk '/MemTotal/ {printf "%d", $2/1024/1024}' /proc/meminfo)"
TOTAL_SWAP_GB="$(awk '/SwapTotal/ {printf "%d", $2/1024/1024}' /proc/meminfo)"
FREE_DISK_GB="$(df -BG "${WORK_DIR}" | awk 'NR==2 {gsub("G","",$4); print $4}')"
echo "      GPU VRAM: ${VRAM_GB} GiB | Host RAM: ${TOTAL_RAM_GB} GiB | Swap: ${TOTAL_SWAP_GB} GiB | Free Disk: ${FREE_DISK_GB} GiB"

if (( TOTAL_RAM_GB < 64 )); then
  export NGRAM_EMBEDDING_CPU_OFFLOAD="${NGRAM_EMBEDDING_CPU_OFFLOAD:-0}"
  DEFAULT_BASE_MODEL="Qwen/Qwen4-35B-A3B-FP8"
  echo "      [32GB RAM + 96GB Blackwell Mode] NGRAM_EMBEDDING_CPU_OFFLOAD=0 + Qwen/Qwen4-35B-A3B-FP8 enabled."
else
  export NGRAM_EMBEDDING_CPU_OFFLOAD="${NGRAM_EMBEDDING_CPU_OFFLOAD:-1}"
  DEFAULT_BASE_MODEL="Qwen/Qwen4-35B-A3B-FP8"
fi

if (( VRAM_GB >= 72 )); then
  MODEL_QUANT_FLAG="${MODEL_QUANT_FLAG:---no-4bit}"
else
  MODEL_QUANT_FLAG="${MODEL_QUANT_FLAG:---load-in-4bit}"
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

# Track 2 (NIC Parallel Prefetch): Saturate NIC downloading model shards + latest-checkpoint WHILE Track 3 installs CUDA wheels!
PREFETCH_LOG="${WORK_DIR}/prefetch_weights.log"
echo "[3/5] Starting parallel background hf_transfer prefetch of ${TARGET_BASE} + pretokenized/checkpoint (log: ${PREFETCH_LOG})..."
(
  uvx --from "huggingface_hub" hf download "${TARGET_BASE}" > "${PREFETCH_LOG}" 2>&1 || true
  uvx --from "huggingface_hub" hf download "${TARGET_OUT_REPO}" --include "pretokenized/*" "latest-checkpoint/*" >> "${PREFETCH_LOG}" 2>&1 || true
) &
PREFETCH_PID=$!

# Track 3 (CPU Wheel Install): Runs concurrently with Track 2 network download
echo "      Concurrently installing PyTorch cu128 + Qwen4 + flash-linear-attention stack into ${VENV_DIR}..."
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

# Ensure Qwen4-MoE config support is present in installed transformers
python3 - <<'PY'
import os, subprocess
try:
    from transformers import AutoConfig
    AutoConfig.from_pretrained(os.environ.get("TARGET_BASE", "Qwen/Qwen4-35B-A3B-FP8"), token=os.environ.get("HF_TOKEN"), trust_remote_code=True)
    print("      [Transformers Check] Qwen4 config verified.")
except Exception as exc:
    print(f"      [Transformers Check] Installing latest main transformers for Qwen4 ({exc})...")
    subprocess.run(["uv", "pip", "install", "--upgrade", "git+https://github.com/huggingface/transformers.git"], check=True)
PY

# Install awscli in isolated uv tool env so awscli's PyYAML<6.1 pin never conflicts with ML packages
uv tool install awscli >/dev/null 2>&1 || uv pip install awscli >/dev/null 2>&1 || true
export PATH="${HOME}/.local/bin:${PATH}"

echo "[4/5] Running reward oracle + 35B 5-Pillar self-tests & waiting for prefetch (PID ${PREFETCH_PID})..."
python3 "${SCRIPT_DIR}/verifiers/clinarc_reward_oracle.py"
python3 "${SCRIPT_DIR}/data_pipeline/07_train_enterprise_qwen4_35b_a3b.py" --self-test
PYTHONPATH="${SCRIPT_DIR}" python3 -m v9_enhancements.enterprise_35b_gateway
wait "${PREFETCH_PID}" || true

LOG_FILE="${WORK_DIR}/train_qwen4_35b_$(date -u +%Y%m%d_%H%M%S).log"
echo "[5/5] Launching Qwen4-35B-A3B Dual-Phase 2,000-Step 5-Pillar Pipeline (${MODEL_QUANT_FLAG}, <=8.0h budget)..."
nohup python3 -u "${SCRIPT_DIR}/data_pipeline/07_train_enterprise_qwen4_35b_a3b.py" \
  --work-dir "${WORK_DIR}" \
  --dataset-repo "${DATASET_REPO:-PandacatAI/clinarc-training-full}" \
  --fallback-dataset-repo "PandacatAI/clinarc-training-cleared" \
  --model-out-repo "${TARGET_OUT_REPO}" \
  --base-model "${TARGET_BASE}" \
  ${MODEL_QUANT_FLAG} \
  --allow-27b-fallback \
  --max-train-rows "${MAX_TRAIN_ROWS:-30000}" \
  --max-seq-length "${MAX_SEQ_LENGTH:-4096}" \
  --sft-epochs "${SFT_EPOCHS:-1.2}" \
  --max-sft-steps "${MAX_SFT_STEPS:-2000}" \
  --enable-v9-5pillar \
  --v9-sft-steps "${V9_SFT_STEPS:-450}" \
  --per-device-batch-size 1 \
  --grad-accum 8 \
  --lora-rank 32 \
  --lora-alpha 64 \
  --grpo-rows "${GRPO_ROWS:-240}" \
  --save-steps "${SAVE_STEPS:-100}" \
  --milestone-steps "${MILESTONE_STEPS:-500}" \
  --backup-interval-minutes "${BACKUP_INTERVAL_MINUTES:-20}" \
  --sft-budget-hours "${SFT_BUDGET_HOURS:-6.5}" \
  --total-budget-hours "${TOTAL_BUDGET_HOURS:-8.0}" \
  --resume \
  > "${LOG_FILE}" 2>&1 < /dev/null &

TRAIN_PID=$!
echo "${TRAIN_PID}" > "${WORK_DIR}/train_35b.pid"
echo "=============================================================================="
echo "Launched PID  : ${TRAIN_PID}"
echo "Mode          : Dual-Phase 2,000 Steps (300->1,550 Base + 450 5-Pillar) + 240 GRPO"
echo "Quantization  : ${TARGET_BASE} (${MODEL_QUANT_FLAG})"
echo "Wall Budget   : SFT <= ${SFT_BUDGET_HOURS:-6.5}h | Total <= ${TOTAL_BUDGET_HOURS:-8.0}h"
echo "Log File      : ${LOG_FILE}"
echo "Monitor Live  : tail -f ${LOG_FILE}"
echo "Async Backup  : ${TARGET_OUT_REPO} (latest-checkpoint + best-loss + milestones)"
echo "=============================================================================="
