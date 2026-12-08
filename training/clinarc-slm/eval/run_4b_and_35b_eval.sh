#!/usr/bin/env bash
# ==============================================================================
# ClinArc 4B (`llama-server` q8_0 GGUF) + 35B (`vLLM` FP8) Objective Eval Runner
#
# Modes:
#   ./training/clinarc-slm/eval/run_4b_and_35b_eval.sh smoke
#   ./training/clinarc-slm/eval/run_4b_and_35b_eval.sh decon-only
#   ./training/clinarc-slm/eval/run_4b_and_35b_eval.sh 4b
#   ./training/clinarc-slm/eval/run_4b_and_35b_eval.sh 35b
#   ./training/clinarc-slm/eval/run_4b_and_35b_eval.sh both
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
MODE="${1:-smoke}"
STAMP="$(date -u +%Y%m%d_%H%M%S)"
OUT_DIR="${OUT_DIR:-${REPO_ROOT}/data/clinarc-eval-reports/run_${MODE}_${STAMP}}"
BENCHMARKS="${BENCHMARKS:-clinarc_blind_gate,longhealth,medhallu,lab_bench,ifbench,trial_panorama}"

LLAMA_HOST="${LLAMA_HOST:-localhost}"
LLAMA_PORT="${LLAMA_PORT:-8080}"
LLAMA_MODEL="${LLAMA_MODEL:-auto}"
LLAMA_CTX="${LLAMA_CTX:-16384}"
LLAMA_CONCURRENCY="${LLAMA_CONCURRENCY:-2}"

VLLM_HOST="${VLLM_HOST:-localhost}"
VLLM_PORT="${VLLM_PORT:-8000}"
VLLM_MODEL="${VLLM_MODEL:-auto}"
VLLM_CTX="${VLLM_CTX:-32768}"
VLLM_CONCURRENCY="${VLLM_CONCURRENCY:-16}"

EXTRA_ARGS=()
if [[ -n "${LIMIT:-}" ]]; then
  EXTRA_ARGS+=(--limit "${LIMIT}")
fi
if [[ -n "${COMPARE_REPORT:-}" ]]; then
  EXTRA_ARGS+=(--compare-report "${COMPARE_REPORT}")
fi
if [[ -n "${MIN_TRIAL_YEAR:-}" ]]; then
  EXTRA_ARGS+=(--min-trial-year "${MIN_TRIAL_YEAR}")
fi

case "${MODE}" in
  smoke)
    python3 "${SCRIPT_DIR}/run_eval_suite.py" \
      --repo-root "${REPO_ROOT}" \
      --out-dir "${OUT_DIR}" \
      --tier both \
      --offline-smoke
    ;;
  decon-only)
    python3 "${SCRIPT_DIR}/decontaminate.py" \
      --repo-root "${REPO_ROOT}" \
      --out-manifest "${OUT_DIR}/decontamination_manifest.json"
    ;;
  4b|35b|both)
    python3 "${SCRIPT_DIR}/run_eval_suite.py" \
      --repo-root "${REPO_ROOT}" \
      --out-dir "${OUT_DIR}" \
      --tier "${MODE}" \
      --benchmarks "${BENCHMARKS}" \
      --llama-host "${LLAMA_HOST}" \
      --llama-port "${LLAMA_PORT}" \
      --llama-model "${LLAMA_MODEL}" \
      --llama-ctx-tokens "${LLAMA_CTX}" \
      --llama-concurrency "${LLAMA_CONCURRENCY}" \
      --vllm-host "${VLLM_HOST}" \
      --vllm-port "${VLLM_PORT}" \
      --vllm-model "${VLLM_MODEL}" \
      --vllm-ctx-tokens "${VLLM_CTX}" \
      --vllm-concurrency "${VLLM_CONCURRENCY}" \
      "${EXTRA_ARGS[@]+"${EXTRA_ARGS[@]}"}"
    ;;
  *)
    echo "Usage: $0 {smoke|decon-only|4b|35b|both}" >&2
    exit 1
    ;;
esac
