#!/usr/bin/env bash
# ==============================================================================
# ClinArc-SLM Enterprise 35B (`Qwen/Qwen4-35B-A3B-FP8`) Production vLLM Server
# Enables ALL 5 v9 Capabilities in Enterprise On-Prem / Private VPC Deployment:
#   1. XGrammar FSM Constrained JSON Decoding (`--guided-decoding-backend xgrammar`)
#   2. Native 128K Whole-Protocol Context + Prefix Caching (`--max-model-len 131072`)
#   3. Native Frozen Vision Encoder (`--limit-mm-per-prompt image=8` for scanned PDFs & SoA tables)
#   4. Dynamic LoRA Adapter (`PandacatAI/clinarc-slm-35b-a3b-v1`)
#   5. Optional 4B Speculative Draft Synergy (`ENABLE_4B_SPECULATIVE=1` -> ~2x throughput)
# ==============================================================================
set -euo pipefail

BASE_MODEL="${BASE_MODEL:-Qwen/Qwen4-35B-A3B-FP8}"
LORA_REPO="${LORA_REPO:-PandacatAI/clinarc-slm-35b-a3b-v1}"
DRAFT_MODEL="${DRAFT_MODEL:-PandacatAI/clinarc-slm-4b-v9}"
MAX_MODEL_LEN="${MAX_MODEL_LEN:-131072}"
PORT="${PORT:-8000}"
HOST="${HOST:-127.0.0.1}"

SPEC_ARGS=()
if [[ "${ENABLE_4B_SPECULATIVE:-0}" == "1" ]]; then
  SPEC_ARGS=(
    --speculative-config
    "{\"model\": \"${DRAFT_MODEL}\", \"num_speculative_tokens\": 5, \"draft_tensor_parallel_size\": 1}"
  )
fi

exec vllm serve "${BASE_MODEL}" \
  --host "${HOST}" \
  --port "${PORT}" \
  --trust-remote-code \
  --guided-decoding-backend xgrammar \
  --max-model-len "${MAX_MODEL_LEN}" \
  --enable-prefix-caching \
  --kv-cache-dtype fp8 \
  --limit-mm-per-prompt image=8 \
  --enable-lora \
  --max-lora-rank 64 \
  --lora-modules "clinarc-enterprise=${LORA_REPO}" \
  "${SPEC_ARGS[@]}"
