#!/usr/bin/env bash
set -euo pipefail
mkdir -p /content/clinarc-4b-v9
cd /content/clinarc-4b-v9
rm -f /content/clinarc-4b-v9/exit_code.txt

set +e
python3 -u /content/clinarc-4b-v9/09_train_4b_v9_all5_suite.py \
  --train \
  --max-seq-length 8192 \
  --max-steps 600 \
  --work-dir /content/clinarc-4b-v9 \
  --repo-out PandacatAI/clinarc-slm-4b-v9
RC=$?
echo "${RC}" > /content/clinarc-4b-v9/exit_code.txt
echo "[boot_4b_v9] Exited with code ${RC}"
exit "${RC}"
