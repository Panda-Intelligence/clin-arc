#!/usr/bin/env bash
set -euo pipefail
mkdir -p /content/clinarc-4b-v8
cd /content/clinarc-4b-v8
rm -f /content/clinarc-4b-v8/exit_code.txt

if ! python3 -c "import unsloth, trl, peft, datasets, huggingface_hub, gguf" >/dev/null 2>&1; then
  echo "[boot_4b_v8] Installing Unsloth + TRL + GGUF dependencies..."
  python3 -m pip -q install --upgrade --no-cache-dir unsloth trl peft datasets huggingface_hub gguf sentencepiece protobuf
fi

set +e
python3 -u /content/clinarc-4b-v8/08_train_4b_v8_full600k.py
RC=$?
echo "${RC}" > /content/clinarc-4b-v8/exit_code.txt
echo "[boot_4b_v8] Exited with code ${RC}"
exit "${RC}"
