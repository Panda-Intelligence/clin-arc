#!/usr/bin/env bash
# ==============================================================================
# ClinArc 4B (`clinarc-slm-4b-v9-q8_0.gguf`) Self-Healing Full M4 Pro Runner
# ==============================================================================
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:${PATH}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
MODEL_GGUF="${MODEL_GGUF:-/Users/isaac/huggingface/models/clinarc-slm-4b-v9-q8_0.gguf}"
OUT_DIR="${OUT_DIR:-${REPO_ROOT}/data/clinarc-eval-reports/clinarc_4b_v9_full}"
CACHE_DIR="${REPO_ROOT}/data/eval-cache"
VENV_DIR="/tmp/clinarc-eval-venv"
PORT="${LLAMA_PORT:-18080}"
METAL_PORT="${METAL_LLAMA_PORT:-18081}"
SLOTS="${LLAMA_SLOTS:-1}"
LLAMA_LOG="${OUT_DIR}/llama_server_${PORT}.log"

mkdir -p "${OUT_DIR}" "${CACHE_DIR}"

echo "[Stage 1/3] Verifying local benchmark cache (${CACHE_DIR})..."
for F in "longhealth_benchmark_v5.json" "medhallu.jsonl" "lab_bench.jsonl" "ifbench.jsonl" "trial_panorama.jsonl"; do
  if [[ ! -s "${CACHE_DIR}/${F}" ]]; then
    CERT_PATH="$("${VENV_DIR}/bin/python" -c 'import certifi; print(certifi.where())')"
    export SSL_CERT_FILE="${CERT_PATH}"
    export REQUESTS_CA_BUNDLE="${CERT_PATH}"
    export CURL_CA_BUNDLE="${CERT_PATH}"
    export HF_HUB_DISABLE_TELEMETRY=1
    export HF_HUB_DISABLE_XET=1
    export HF_HOME="/tmp/clinarc-hf-cache"
    "${VENV_DIR}/bin/python" -u "${SCRIPT_DIR}/prefetch_benchmarks.py" \
      --cache-dir "${CACHE_DIR}" \
      --tmp-hf-cache "/tmp/clinarc-hf-cache"
    break
  fi
done
echo "[Cache Hit] All 5 external benchmark files verified offline in ${CACHE_DIR}."

LLAMA_PID=""
ACTIVE_PORT="${PORT}"
ACTIVE_CONCURRENCY="${SLOTS}"

cleanup() {
  if [[ -n "${LLAMA_PID}" ]] && kill -0 "${LLAMA_PID}" 2>/dev/null; then
    echo "[Cleanup] Stopping managed llama-server (PID=${LLAMA_PID})..."
    kill -TERM "${LLAMA_PID}" 2>/dev/null || true
    wait "${LLAMA_PID}" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

probe_port() {
  local p="$1"
  "${VENV_DIR}/bin/python" -c "
import sys
sys.path.insert(0, '${REPO_ROOT}/training/clinarc-slm')
from eval.endpoint_client import EndpointConfig, OpenAICompatClient, build_local_v1_url
c = OpenAICompatClient(EndpointConfig(name='p', base_url=build_local_v1_url(${p}), model='auto'))
ok, _ = c.probe_ready(timeout_seconds=1.5)
sys.exit(0 if ok else 1)
" >/dev/null 2>&1
}

ensure_server() {
  # Prefer an external host-launched Metal llama-server on METAL_PORT (18081) if present
  if probe_port "${METAL_PORT}"; then
    ACTIVE_PORT="${METAL_PORT}"
    ACTIVE_CONCURRENCY=4
    echo "[Server] Attached to external Metal GPU llama-server on port ${METAL_PORT} (concurrency=${ACTIVE_CONCURRENCY})."
    return 0
  fi

  ACTIVE_PORT="${PORT}"
  ACTIVE_CONCURRENCY="${SLOTS}"
  if [[ -n "${LLAMA_PID}" ]] && kill -0 "${LLAMA_PID}" 2>/dev/null && probe_port "${PORT}"; then
    return 0
  fi

  if [[ -n "${LLAMA_PID}" ]] && kill -0 "${LLAMA_PID}" 2>/dev/null; then
    kill -TERM "${LLAMA_PID}" 2>/dev/null || true
    wait "${LLAMA_PID}" 2>/dev/null || true
  fi

  echo "[Stage 2/3] Launching memory-bounded M4 Pro BLAS+SME llama-server on port ${PORT} (${SLOTS}x16k slot, --cache-ram 1024 MiB, q8_0 KV, FlashAttn)..."
  if [[ "${USE_METAL:-0}" == "1" ]]; then
    BACKEND_FLAGS=(-ngl 99)
  else
    BACKEND_FLAGS=(--fit off -dev BLAS -ngl 0 -t 10 -tb 12 -b 2048 -ub 2048)
  fi

  llama-server \
    -m "${MODEL_GGUF}" \
    --port "${PORT}" \
    "${BACKEND_FLAGS[@]}" \
    -fa on \
    -ctk q8_0 -ctv q8_0 \
    -np "${SLOTS}" --kv-unified --kv-unified-per-slot 16384 \
    --cache-ram 1024 --cache-reuse 64 -sps 0.1 \
    --reasoning off --reasoning-budget 0 \
    --no-ui >> "${LLAMA_LOG}" 2>&1 &
  LLAMA_PID=$!
  echo "${LLAMA_PID}" > "${OUT_DIR}/llama_server.pid"

  for _ in $(seq 1 45); do
    if ! kill -0 "${LLAMA_PID}" 2>/dev/null; then
      echo "[Error] Managed llama-server exited during startup; check ${LLAMA_LOG}" >&2
      return 1
    fi
    if probe_port "${PORT}"; then
      echo "[Ready] Managed llama-server healthy on port ${PORT} (PID=${LLAMA_PID})."
      return 0
    fi
    sleep 1
  done
  return 1
}

is_benchmark_done() {
  local b="$1"
  "${VENV_DIR}/bin/python" -c "
import json, sys
from pathlib import Path
p = Path('${OUT_DIR}/summary.json')
if not p.exists():
    sys.exit(1)
d = json.loads(p.read_text())
b_map = ((d.get('tiers') or {}).get('4b_llama_server') or {}).get('benchmarks') or {}
if '${b}' in b_map and int((b_map['${b}'].get('performance') or {}).get('error_count', 1)) == 0:
    sys.exit(0)
sys.exit(1)
" >/dev/null 2>&1
}

ORDERED_BENCHMARKS=(
  "ifbench"
  "lab_bench"
  "clinarc_blind_gate"
  "longhealth"
  "medhallu"
  "trial_panorama"
)

echo "[Stage 3/3] Executing remaining benchmarks sequentially with self-healing supervisor..."
for BENCH in "${ORDERED_BENCHMARKS[@]}"; do
  if is_benchmark_done "${BENCH}"; then
    echo "[SKIP COMPLETED] ${BENCH} already 100% recorded in summary.json & ledger."
    continue
  fi

  ATTEMPT=0
  while true; do
    ATTEMPT=$((ATTEMPT + 1))
    ensure_server
    echo "======================================================================"
    echo "[RUN BENCHMARK] ${BENCH} (attempt ${ATTEMPT}, port=${ACTIVE_PORT}) at $(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "======================================================================"
    if "${VENV_DIR}/bin/python" -u "${SCRIPT_DIR}/run_eval_suite.py" \
      --repo-root "${REPO_ROOT}" \
      --out-dir "${OUT_DIR}" \
      --tier 4b \
      --benchmarks "${BENCH}" \
      --llama-host localhost \
      --llama-port "${ACTIVE_PORT}" \
      --llama-model "clinarc-slm-4b-v9-q8_0" \
      --llama-ctx-tokens 16384 \
      --llama-concurrency "${ACTIVE_CONCURRENCY}"; then
      echo "[DONE & RECORDED] ${BENCH} -> ${OUT_DIR}/benchmark_progress_ledger.md"
      break
    fi
    echo "[WARN] ${BENCH} interrupted on attempt ${ATTEMPT}; restarting server & resuming from checkpoint in 3s..."
    if [[ "${ATTEMPT}" -ge 12 ]]; then
      echo "[FATAL] Exceeded 12 supervisor retries on ${BENCH}" >&2
      exit 1
    fi
    sleep 3
  done
done

echo "======================================================================"
echo "[ALL 6 FULL BENCHMARKS COMPLETE]"
cat "${OUT_DIR}/summary.md"
