#!/usr/bin/env bash
set -euo pipefail
cd /content/clinarc-35b
rm -f /content/clinarc-35b/exit_code.txt

if [[ -f /content/clinarc-35b/.dev.vars ]]; then
  set -a
  source /content/clinarc-35b/.dev.vars
  set +a
  rm -f /content/clinarc-35b/.dev.vars
fi

if [[ -n "${R2_ACCOUNT_ID:-}" && -z "${R2_ENDPOINT:-}" ]]; then
  export R2_ENDPOINT="https://${R2_ACCOUNT_ID}.eu.r2.cloudflarestorage.com"
fi

if ! python3 -c "import xgrammar, zstandard, fla, trl, peft, transformers.models.qwen4_moe" >/dev/null 2>&1; then
  echo "[boot_35b] Installing Qwen4 + flash-linear-attention + fast-boot dependencies..."
  python3 -m pip -q install -U flash-linear-attention xgrammar zstandard hf_transfer peft trl datasets accelerate bitsandbytes huggingface_hub
else
  echo "[boot_35b] Fast-boot: all Qwen4 + flash-linear-attention packages already installed!"
fi

python3 - <<'PY'
import os, subprocess, sys
try:
    from transformers import AutoConfig
    AutoConfig.from_pretrained("Qwen/Qwen4-35B-A3B", token=os.environ.get("HF_TOKEN"), trust_remote_code=True)
    print("[boot_35b] Stock transformers recognizes Qwen4 config.", flush=True)
except Exception as exc:
    print(f"[boot_35b] Upgrading transformers from main for Qwen4 ({exc})...", flush=True)
    subprocess.run([sys.executable, "-m", "pip", "-q", "install", "-U", "git+https://github.com/huggingface/transformers.git"], check=True)
PY

MODEL_ARGS=$(python3 - <<'PY'
import torch
major, minor = torch.cuda.get_device_capability(0)
vram_gb = torch.cuda.get_device_properties(0).total_memory / (1024 ** 3)
if (major >= 9 or (major == 8 and minor >= 9)) and vram_gb >= 72.0:
    print("--base-model Qwen/Qwen4-35B-A3B-FP8 --no-4bit")
elif vram_gb >= 72.0:
    print("--base-model Qwen/Qwen4-35B-A3B --no-4bit")
else:
    print("--base-model Qwen/Qwen4-35B-A3B --load-in-4bit")
PY
)
echo "[boot_35b] Selected model args: ${MODEL_ARGS}"

set +e
python3 -u /content/clinarc-35b/data_pipeline/07_train_enterprise_qwen4_35b_a3b.py \
  --work-dir /content/clinarc-35b/run \
  ${MODEL_ARGS} \
  --resume \
  --max-sft-steps 2000 \
  --sft-budget-hours 6.5 \
  --total-budget-hours 8.0 \
  --save-steps 100 \
  --milestone-steps 500 \
  --backup-interval-minutes 20
RC=$?
echo "${RC}" > /content/clinarc-35b/exit_code.txt
echo "[boot_35b] Trainer exited with code ${RC}"
exit "${RC}"
