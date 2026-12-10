#!/usr/bin/env python3
"""
High-Availability Colab Orchestrator v2 for ClinArc Enterprise `Qwen4-35B-A3B`:
  1. Provisions high-VRAM GPUs (`--gpu G4`, `--gpu H100`, or `--gpu A100 --high-mem`; NEVER 40GB standard A100).
     Pass `--gpu-only G4` (or `CLINARC_35B_GPU_SPECS=G4`) to restrict allocation strictly to G4 (RTX PRO 6000 96GB).
  2. Uses persistent `colab --auth <oauth2|adc> exec --timeout 0 -s <session> -f keepalive_35b.py` so:
       - `~/.config/colab-cli/sessions.json[<session>]["running"]` stays permanently non-null,
       - Google Colab's Jupyter kernel streams active stdout + 30s GPU/RAM heartbeats continuously, and
       - all remote logs stream locally without concurrent `colab exec` WebSocket collisions.
  3. Snapshots `sessions.json[<session>]` immediately upon allocation and atomically restores it if a transient network
     drop ever triggers `colab-cli`'s `state.prune_session` while the remote VM is still alive on Google's servers.
  4. Stages `.dev.vars`, trainer, reward oracle, `freeze_guard.py`, and `boot_35b.sh` cleanly from either `CLINARC_ORCH_DIR`
     or the repository tree, auto-resumes SFT from `PandacatAI/clinarc-slm-35b-a3b-v1/latest-checkpoint`, and auto-stops
     the Colab session immediately upon `CLINARC_35B_ALL_DONE` unless `--retain-on-done` is passed.
"""
from __future__ import annotations

import argparse
import json
import os
import pathlib
import queue
import shutil
import subprocess
import sys
import threading
import time

SLM_ROOT = pathlib.Path(__file__).resolve().parents[1]
REPO_ROOT = SLM_ROOT.parent.parent

COLAB = shutil.which("colab") or str(pathlib.Path.home() / ".local/bin/colab")
COLAB_AUTH = os.environ.get("CLINARC_COLAB_AUTH", "oauth2")
BASE_DIR = pathlib.Path(os.environ.get("CLINARC_ORCH_DIR", "/tmp/clinarc-v2"))
ENV_LOCAL = BASE_DIR / ".dev.vars.35b"
TRAINER_LOCAL = BASE_DIR / "07_train_enterprise_qwen4_35b_a3b.py"
NEXTGEN_MODULE_LOCAL = BASE_DIR / "clinarc_nextgen_data_and_rewards.py"
V3_MODULE_LOCAL = BASE_DIR / "clinarc_v3_pharma_supply_data.py"
GGUF_EXPORT_LOCAL = BASE_DIR / "10_export_qwen4_35b_gguf.py"
LEDGER_LOCAL = BASE_DIR / "license-ledger.json"
INVARIANTS_LOCAL = BASE_DIR / "biomedical-invariants-v1.json"
ORACLE_LOCAL = BASE_DIR / "clinarc_reward_oracle.py"
KEEPALIVE_LOCAL = BASE_DIR / "keepalive_35b.py"
FREEZE_GUARD_LOCAL = BASE_DIR / "freeze_guard.py"
SESS_JSON = pathlib.Path.home() / ".config/colab-cli/sessions.json"
SESS_BACKUP = BASE_DIR / "clinarc_35b_session_backup.json"
SESSION_NAME = os.environ.get("CLINARC_35B_SESSION", "clinarc-35b")
RETRY_INTERVAL_SEC = 45
RETAIN_ON_DONE = False
SILENCE_WATCHDOG_SEC = 90.0

NAMED_GPU_SPECS: dict[str, list[str]] = {
    "G4": ["--gpu", "G4"],
    "H100": ["--gpu", "H100"],
    "A100": ["--gpu", "A100", "--high-mem"],
    "A100-HIGH-MEM": ["--gpu", "A100", "--high-mem"],
}

ALLOWED_SPECS: list[list[str]] = [
    ["--gpu", "G4"],
    ["--gpu", "H100"],
    ["--gpu", "A100", "--high-mem"],
]

REMOTE_BOOT_SH = r"""#!/usr/bin/env bash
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
"""

REMOTE_BOOT_V2_SH = r"""#!/usr/bin/env bash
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
  echo "[boot_35b_v2] Installing Qwen4 + flash-linear-attention + fast-boot dependencies..."
  python3 -m pip -q install -U flash-linear-attention xgrammar zstandard hf_transfer peft trl datasets accelerate bitsandbytes huggingface_hub
else
  echo "[boot_35b_v2] Fast-boot: all Qwen4 + flash-linear-attention packages already installed!"
fi

python3 - <<'PY'
import os, subprocess, sys
try:
    from transformers import AutoConfig
    AutoConfig.from_pretrained("Qwen/Qwen4-35B-A3B", token=os.environ.get("HF_TOKEN"), trust_remote_code=True)
    print("[boot_35b_v2] Stock transformers recognizes Qwen4 config.", flush=True)
except Exception as exc:
    print(f"[boot_35b_v2] Upgrading transformers from main for Qwen4 ({exc})...", flush=True)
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
echo "[boot_35b_v2] Selected model args: ${MODEL_ARGS}"

set +e
python3 -u /content/clinarc-35b/data_pipeline/07_train_enterprise_qwen4_35b_a3b.py \
  --work-dir /content/clinarc-35b/run_v2 \
  ${MODEL_ARGS} \
  --nextgen-v2 \
  --strict-license-ledger \
  --run-tag v2-cleared \
  --max-seq-length 8192 \
  --resume \
  --max-sft-steps 2000 \
  --sft-budget-hours 6.5 \
  --total-budget-hours 8.5 \
  --save-steps 100 \
  --eval-steps 150 \
  --milestone-steps 500 \
  --backup-interval-minutes 20
RC=$?
echo "${RC}" > /content/clinarc-35b/exit_code.txt
echo "[boot_35b_v2] Next-Gen v2 trainer exited with code ${RC}"
exit "${RC}"
"""

REMOTE_BOOT_V3_SH = r"""#!/usr/bin/env bash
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
  echo "[boot_35b_v3] Installing Qwen4 + flash-linear-attention + fast-boot dependencies..."
  python3 -m pip -q install -U flash-linear-attention xgrammar zstandard hf_transfer peft trl datasets accelerate bitsandbytes huggingface_hub
else
  echo "[boot_35b_v3] Fast-boot: all Qwen4 + flash-linear-attention packages already installed!"
fi

python3 - <<'PY'
import os, subprocess, sys
try:
    from transformers import AutoConfig
    AutoConfig.from_pretrained("Qwen/Qwen4-35B-A3B", token=os.environ.get("HF_TOKEN"), trust_remote_code=True)
    print("[boot_35b_v3] Stock transformers recognizes Qwen4 config.", flush=True)
except Exception as exc:
    print(f"[boot_35b_v3] Upgrading transformers from main for Qwen4 ({exc})...", flush=True)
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
echo "[boot_35b_v3] Selected model args: ${MODEL_ARGS}"

set +e
python3 -u /content/clinarc-35b/data_pipeline/07_train_enterprise_qwen4_35b_a3b.py \
  --work-dir /content/clinarc-35b/run_v3 \
  ${MODEL_ARGS} \
  --nextgen-v3 \
  --strict-license-ledger \
  --run-tag v3-pharma-trial-supply \
  --max-seq-length 8192 \
  --resume \
  --max-sft-steps 1600 \
  --v9-sft-steps 400 \
  --sft-epochs 1.35 \
  --sft-budget-hours 5.5 \
  --total-budget-hours 8.5 \
  --save-steps 100 \
  --eval-steps 150 \
  --milestone-steps 500 \
  --backup-interval-minutes 20
RC=$?
echo "${RC}" > /content/clinarc-35b/exit_code.txt
echo "[boot_35b_v3] Next-Gen v3 trainer exited with code ${RC}"
exit "${RC}"
"""


def log(msg: str) -> None:
    ts = time.strftime("%Y-%m-%d %H:%M:%S")
    print(f"[35B-HA {ts}] {msg}", flush=True)


def parse_gpu_specs(raw_specs: str | None) -> list[list[str]]:
    if not raw_specs:
        return [list(spec) for spec in ALLOWED_SPECS]
    parsed: list[list[str]] = []
    for item in raw_specs.split(","):
        key = item.strip().upper().replace("_", "-")
        if not key:
            continue
        if key not in NAMED_GPU_SPECS:
            raise ValueError(f"Unsupported GPU spec {item!r}; choose from {', '.join(NAMED_GPU_SPECS)}")
        spec = list(NAMED_GPU_SPECS[key])
        if spec not in parsed:
            parsed.append(spec)
    if not parsed:
        raise ValueError("At least one GPU spec must be provided")
    return parsed


def build_colab_argv(args: list[str]) -> list[str]:
    argv = [COLAB]
    if COLAB_AUTH:
        argv.extend(["--auth", COLAB_AUTH])
    argv.extend(args)
    return argv


def colab_cmd(args: list[str], input_text: str | None = None, timeout: int = 120) -> tuple[int, str]:
    env = {**os.environ, "COLAB_CLI_ASSIGN_RETRIES": "0"}
    try:
        p = subprocess.run(
            build_colab_argv(args),
            env=env,
            input=input_text,
            text=True,
            capture_output=True,
            timeout=timeout,
        )
        return p.returncode, (p.stdout + "\n" + p.stderr).strip()
    except subprocess.TimeoutExpired:
        return 124, f"timeout_after_{timeout}s"
    except Exception as exc:
        return 125, f"err: {exc}"


def ensure_local_bundle() -> None:
    """Populate BASE_DIR from repository files when local staged copies do not yet exist."""
    BASE_DIR.mkdir(parents=True, exist_ok=True)
    repo_copies = [
        (SLM_ROOT / "data_pipeline" / "07_train_enterprise_qwen4_35b_a3b.py", TRAINER_LOCAL),
        (SLM_ROOT / "data_pipeline" / "clinarc_nextgen_data_and_rewards.py", NEXTGEN_MODULE_LOCAL),
        (SLM_ROOT / "data_pipeline" / "clinarc_v3_pharma_supply_data.py", V3_MODULE_LOCAL),
        (SLM_ROOT / "data_pipeline" / "10_export_qwen4_35b_gguf.py", GGUF_EXPORT_LOCAL),
        (REPO_ROOT / "docs" / "clinarc" / "license-ledger.json", LEDGER_LOCAL),
        (REPO_ROOT / "resources" / "clinarc-rules" / "biomedical-invariants-v1.json", INVARIANTS_LOCAL),
        (SLM_ROOT / "verifiers" / "clinarc_reward_oracle.py", ORACLE_LOCAL),
        (SLM_ROOT / "orchestration" / "keepalive_35b.py", KEEPALIVE_LOCAL),
        (SLM_ROOT / "freeze_guard.py", FREEZE_GUARD_LOCAL),
    ]
    for src, dst in repo_copies:
        if src.exists():
            shutil.copy2(src, dst)

    if not ENV_LOCAL.exists():
        for candidate in (SLM_ROOT / ".dev.vars", REPO_ROOT / ".dev.vars"):
            if candidate.exists():
                shutil.copy2(candidate, ENV_LOCAL)
                ENV_LOCAL.chmod(0o600)
                log(f"Staged credentials from {candidate} -> {ENV_LOCAL}")
                break


def snapshot_session_entry() -> None:
    try:
        BASE_DIR.mkdir(parents=True, exist_ok=True)
        if SESS_JSON.exists():
            data = json.loads(SESS_JSON.read_text(encoding="utf-8"))
            if SESSION_NAME in data:
                SESS_BACKUP.write_text(json.dumps(data[SESSION_NAME], indent=2), encoding="utf-8")
    except Exception as exc:
        log(f"Warning snapshotting session entry: {exc}")


def restore_session_if_pruned() -> bool:
    """If colab-cli pruned the session on a transient WS error, restore it immediately so orphan sweeps skip it."""
    try:
        if not SESS_BACKUP.exists() or not SESS_JSON.exists():
            return False
        data = json.loads(SESS_JSON.read_text(encoding="utf-8"))
        if SESSION_NAME in data:
            return True
        backup = json.loads(SESS_BACKUP.read_text(encoding="utf-8"))
        backup["running"] = f"exec({KEEPALIVE_LOCAL})"
        data[SESSION_NAME] = backup
        tmp = SESS_JSON.with_suffix(".json.tmp35b")
        tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
        tmp.replace(SESS_JSON)
        log(f"Restored pruned `{SESSION_NAME}` entry into sessions.json to prevent orphan sweep!")
        return True
    except Exception as exc:
        log(f"Warning restoring session entry: {exc}")
        return False


def is_allowed_hardware_line(ln: str) -> bool:
    allowed_names = {spec[1].upper() for spec in ALLOWED_SPECS if len(spec) >= 2 and spec[0] == "--gpu"}
    if "G4" in allowed_names and "Hardware: G4" in ln:
        return True
    if "H100" in allowed_names and "Hardware: H100" in ln:
        return True
    if "A100" in allowed_names and "Hardware: A100" in ln and "Shape: High-RAM" in ln:
        return True
    return False


def probe_session_state() -> str:
    """
    Queries Colab server for SESSION_NAME and distinguishes:
      - "ALIVE": session exists on server with allowed hardware
      - "GONE": server explicitly responded (rc==0) without this session (or undersized hardware stopped)
      - "UNKNOWN": transient network/proxy/CLI failure (rc!=0); do NOT declare preempted
    """
    rc, out = colab_cmd(["sessions"], timeout=45)
    if rc != 0:
        return "UNKNOWN"
    for ln in out.splitlines():
        if f"[{SESSION_NAME}]" in ln:
            if is_allowed_hardware_line(ln):
                return "ALIVE"
            allowed_desc = " / ".join(" ".join(s) for s in ALLOWED_SPECS)
            log(f"Rejecting undersized `{SESSION_NAME}` hardware ({ln.strip()}); stopping immediately to enforce {allowed_desc} only!")
            colab_cmd(["stop", "-s", SESSION_NAME], timeout=90)
            return "GONE"
    return "GONE"


def session_exists() -> bool:
    return probe_session_state() == "ALIVE"


def stop_session_safe() -> None:
    log(f"Stopping Colab session `{SESSION_NAME}` to prevent idle CU burn...")
    SESS_BACKUP.unlink(missing_ok=True)
    colab_cmd(["stop", "-s", SESSION_NAME], timeout=90)


def restart_remote_kernel_safe(reason: str) -> bool:
    """
    Restarts ONLY the remote Jupyter ipykernel (never stops the VM and never touches
    detached `start_new_session=True` `boot_35b.sh` training processes) to clear a busy
    orphaned `keepalive_35b.py` cell blocking subsequent `colab exec` calls.
    """
    log(f"Restarting remote Jupyter kernel on `{SESSION_NAME}` ({reason}; VM & detached trainer untouched)...")
    rc, out = colab_cmd(["restart-kernel", "-s", SESSION_NAME], timeout=60)
    if rc == 0:
        log(f"Remote Jupyter kernel restarted cleanly on `{SESSION_NAME}`.")
        time.sleep(2)
        return True
    log(f"Warning: restart-kernel returned rc={rc}: {out}")
    return False


def provision_high_mem_gpu() -> str:
    if session_exists():
        snapshot_session_entry()
        log(f"Found existing `{SESSION_NAME}` session; attaching.")
        return "existing"

    pool_desc = ", ".join(" ".join(spec) for spec in ALLOWED_SPECS)
    while True:
        for spec in ALLOWED_SPECS:
            spec_str = " ".join(spec)
            log(f"Requesting `{SESSION_NAME}` ({spec_str})...")
            rc, out = colab_cmd(["new", "-s", SESSION_NAME, *spec], timeout=120)
            if rc == 0:
                snapshot_session_entry()
                log(f"Allocated `{SESSION_NAME}` ({spec_str})!")
                return spec_str
            lines = [
                ln.strip()
                for ln in out.splitlines()
                if ln.strip()
                and not ln.startswith("[colab] A new")
                and not ln.startswith("[colab] Run")
                and not ln.startswith("[colab] To silence")
            ]
            tail = lines[-1] if lines else f"rc={rc}"
            log(f"  -> unavailable: {tail}")
        log(f"Pools [{pool_desc}] currently unavailable; retrying in {RETRY_INTERVAL_SEC}s...")
        time.sleep(RETRY_INTERVAL_SEC)


def _upload_list_with_retry(uploads: list[tuple[str, str]]) -> None:
    for src, dst in uploads:
        for attempt in range(3):
            urc, uout = colab_cmd(["upload", "-s", SESSION_NAME, src, dst], timeout=120)
            if urc == 0:
                break
            if attempt == 2:
                raise RuntimeError(f"Upload failed for {dst}: {uout}")
            time.sleep(5)


def stage_remote_files(mode: str = "v1") -> None:
    ensure_local_bundle()
    assert ENV_LOCAL.exists(), f"Missing {ENV_LOCAL}"
    assert TRAINER_LOCAL.exists(), f"Missing {TRAINER_LOCAL}"
    assert ORACLE_LOCAL.exists(), f"Missing {ORACLE_LOCAL}"
    assert KEEPALIVE_LOCAL.exists(), f"Missing {KEEPALIVE_LOCAL}"
    assert FREEZE_GUARD_LOCAL.exists(), f"Missing {FREEZE_GUARD_LOCAL}"

    boot_local = BASE_DIR / "boot_35b.sh"
    boot_script = (
        REMOTE_BOOT_V3_SH
        if mode == "nextgen-v3"
        else (REMOTE_BOOT_V2_SH if mode == "nextgen-v2" else REMOTE_BOOT_SH)
    )
    boot_local.write_text(boot_script, encoding="utf-8")
    boot_local.chmod(0o700)

    boot_v2_local = BASE_DIR / "boot_35b_v2.sh"
    boot_v2_local.write_text(REMOTE_BOOT_V2_SH, encoding="utf-8")
    boot_v2_local.chmod(0o700)

    boot_v3_local = BASE_DIR / "boot_35b_v3.sh"
    boot_v3_local.write_text(REMOTE_BOOT_V3_SH, encoding="utf-8")
    boot_v3_local.chmod(0o700)

    rc, out = colab_cmd(
        ["exec", "--timeout", "45", "-s", SESSION_NAME],
        input_text=(
            "import os\n"
            "os.makedirs('/content/clinarc-35b/data_pipeline', exist_ok=True)\n"
            "os.makedirs('/content/clinarc-35b/verifiers', exist_ok=True)\n"
            "print('DIRS_READY')\n"
        ),
        timeout=60,
    )
    if rc != 0:
        raise RuntimeError(f"Failed creating remote dirs: {out}")

    uploads = [
        (str(ENV_LOCAL), "/content/clinarc-35b/.dev.vars"),
        (str(FREEZE_GUARD_LOCAL), "/content/clinarc-35b/freeze_guard.py"),
        (str(TRAINER_LOCAL), "/content/clinarc-35b/data_pipeline/07_train_enterprise_qwen4_35b_a3b.py"),
        (str(ORACLE_LOCAL), "/content/clinarc-35b/verifiers/clinarc_reward_oracle.py"),
        (str(boot_local), "/content/clinarc-35b/boot_35b.sh"),
        (str(boot_v2_local), "/content/clinarc-35b/boot_35b_v2.sh"),
        (str(boot_v3_local), "/content/clinarc-35b/boot_35b_v3.sh"),
    ]
    if NEXTGEN_MODULE_LOCAL.exists():
        uploads.append((str(NEXTGEN_MODULE_LOCAL), "/content/clinarc-35b/data_pipeline/clinarc_nextgen_data_and_rewards.py"))
    if V3_MODULE_LOCAL.exists():
        uploads.append((str(V3_MODULE_LOCAL), "/content/clinarc-35b/data_pipeline/clinarc_v3_pharma_supply_data.py"))
    if GGUF_EXPORT_LOCAL.exists():
        uploads.append((str(GGUF_EXPORT_LOCAL), "/content/clinarc-35b/data_pipeline/10_export_qwen4_35b_gguf.py"))
    if LEDGER_LOCAL.exists():
        uploads.append((str(LEDGER_LOCAL), "/content/clinarc-35b/license-ledger.json"))
    if INVARIANTS_LOCAL.exists():
        uploads.append((str(INVARIANTS_LOCAL), "/content/clinarc-35b/biomedical-invariants-v1.json"))

    _upload_list_with_retry(uploads)
    snapshot_session_entry()
    log(f"Uploaded hardened trainer (mode={mode}), Next-Gen v2/v3 modules, GGUF exporter, ledger, invariants, and boot script to `{SESSION_NAME}`.")


def prestage_nextgen_v2_safely() -> None:
    """
    Non-disruptively pre-stages Next-Gen v2 artifacts onto a LIVE Colab VM that is currently running v1,
    WITHOUT touching in-flight `boot_35b.sh`, `train_35b.log`, `trainer.pid`, or the active trainer script.
    """
    ensure_local_bundle()
    boot_v2_local = BASE_DIR / "boot_35b_v2.sh"
    boot_v2_local.write_text(REMOTE_BOOT_V2_SH, encoding="utf-8")
    boot_v2_local.chmod(0o700)

    uploads: list[tuple[str, str]] = [
        (str(TRAINER_LOCAL), "/content/clinarc-35b/data_pipeline/07_train_enterprise_qwen4_35b_a3b.py.nextgen"),
        (str(boot_v2_local), "/content/clinarc-35b/boot_35b_v2.sh"),
    ]
    if NEXTGEN_MODULE_LOCAL.exists():
        uploads.append((str(NEXTGEN_MODULE_LOCAL), "/content/clinarc-35b/data_pipeline/clinarc_nextgen_data_and_rewards.py"))
    if LEDGER_LOCAL.exists():
        uploads.append((str(LEDGER_LOCAL), "/content/clinarc-35b/license-ledger.json"))
    if INVARIANTS_LOCAL.exists():
        uploads.append((str(INVARIANTS_LOCAL), "/content/clinarc-35b/biomedical-invariants-v1.json"))
    if ENV_LOCAL.exists():
        uploads.append((str(ENV_LOCAL), "/content/clinarc-35b/.dev.vars.nextgen"))

    _upload_list_with_retry(uploads)
    log(f"Pre-staged Next-Gen v2 artifacts onto live `{SESSION_NAME}` (zero interruption to active v1 run).")


def handoff_v1_to_nextgen_v2_in_place() -> None:
    """
    Atomically promotes pre-staged Next-Gen v2 files on the SAME live Colab VM after v1 completes,
    reusing cached Qwen4 weights and installed packages without ever stopping the VM.
    """
    handoff_py = (
        "import os, pathlib, shutil\n"
        "w = pathlib.Path('/content/clinarc-35b')\n"
        "log_f = w / 'train_35b.log'\n"
        "if log_f.exists():\n"
        "    shutil.move(str(log_f), str(w / 'train_35b_v1.log'))\n"
        "ng_trainer = w / 'data_pipeline/07_train_enterprise_qwen4_35b_a3b.py.nextgen'\n"
        "if ng_trainer.exists():\n"
        "    shutil.move(str(ng_trainer), str(w / 'data_pipeline/07_train_enterprise_qwen4_35b_a3b.py'))\n"
        "boot_v2 = w / 'boot_35b_v2.sh'\n"
        "if boot_v2.exists():\n"
        "    shutil.copy2(str(boot_v2), str(w / 'boot_35b.sh'))\n"
        "    os.chmod(w / 'boot_35b.sh', 0o700)\n"
        "env_ng = w / '.dev.vars.nextgen'\n"
        "if env_ng.exists():\n"
        "    shutil.move(str(env_ng), str(w / '.dev.vars'))\n"
        "    os.chmod(w / '.dev.vars', 0o600)\n"
        "(w / 'exit_code.txt').unlink(missing_ok=True)\n"
        "(w / 'trainer.pid').unlink(missing_ok=True)\n"
        "print('HANDOFF_V2_READY')\n"
    )
    rc, out = colab_cmd(["exec", "--timeout", "45", "-s", SESSION_NAME], input_text=handoff_py, timeout=60)
    if rc != 0 or "HANDOFF_V2_READY" not in out:
        raise RuntimeError(f"In-place v2 handoff script failed (rc={rc}): {out}")
    log(f"SEAMLESS HANDOFF READY on live `{SESSION_NAME}`: archived v1 log and promoted Next-Gen v2 in-place!")


def stream_persistent_keepalive(stop_on_done: bool = True) -> tuple[str, float]:
    """
    Runs `colab exec --timeout 0 -s <session> -f keepalive_35b.py` continuously with a silence watchdog.
    Reconnects automatically on transient WebSocket drops or silent hangs (>SILENCE_WATCHDOG_SEC)
    without ever interrupting remote `boot_35b.sh` or stopping the Colab VM.
    """
    t0 = time.monotonic()
    consecutive_ws_drops = 0
    while True:
        elapsed_min = (time.monotonic() - t0) / 60.0
        proc = subprocess.Popen(
            build_colab_argv(["exec", "--timeout", "0", "-s", SESSION_NAME, "-f", str(KEEPALIVE_LOCAL)]),
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
        )
        final_payload = None
        watchdog_tripped = False
        saw_not_found = False
        assert proc.stdout is not None
        line_q: queue.Queue[str | None] = queue.Queue()

        def _reader(stream=proc.stdout, q=line_q) -> None:
            try:
                for raw in stream:
                    q.put(raw)
            finally:
                q.put(None)

        t_reader = threading.Thread(target=_reader, daemon=True)
        t_reader.start()
        last_output_mono = time.monotonic()

        while True:
            try:
                raw_ln = line_q.get(timeout=15.0)
            except queue.Empty:
                silent_for = time.monotonic() - last_output_mono
                if silent_for >= SILENCE_WATCHDOG_SEC:
                    watchdog_tripped = True
                    log(
                        f"[WATCHDOG] No keepalive stdout for {silent_for:.0f}s (>= {SILENCE_WATCHDOG_SEC:.0f}s); "
                        f"terminating wedged local colab exec PID={proc.pid} and re-attaching (remote VM untouched)..."
                    )
                    try:
                        proc.terminate()
                        proc.wait(timeout=5)
                    except Exception:
                        try:
                            proc.kill()
                        except Exception:
                            pass
                    break
                continue

            if raw_ln is None:
                break
            last_output_mono = time.monotonic()
            ln = raw_ln.rstrip("\r\n")
            if not ln or ln.startswith("[colab] A new version") or ln.startswith("[colab] Run 'colab") or ln.startswith("[colab] To silence"):
                continue
            if ln.startswith("HB_FINAL_JSON:"):
                try:
                    final_payload = json.loads(ln.split("HB_FINAL_JSON:", 1)[1])
                except Exception:
                    pass
                continue
            if f"Session '{SESSION_NAME}' not found" in ln:
                saw_not_found = True
            if ln.startswith("[HB_35B]"):
                consecutive_ws_drops = 0
            log(ln)

        rc = proc.wait()
        elapsed_min = (time.monotonic() - t0) / 60.0

        if final_payload is not None and not watchdog_tripped:
            if final_payload.get("done"):
                log(f"DETECTED CLINARC_35B_ALL_DONE! Eval={json.dumps(final_payload.get('eval'))}")
                if stop_on_done and not RETAIN_ON_DONE:
                    stop_session_safe()
                else:
                    reason = "seamless handoff queued" if not stop_on_done else "--retain-on-done"
                    log(f"Retaining live Colab session `{SESSION_NAME}` ({reason}).")
                return "DONE", elapsed_min
            log(f"Remote trainer exited prematurely (exit_rc={final_payload.get('exit_rc')}) after {elapsed_min:.1f}m! Preserving GPU session for in-place recovery. Last 45 lines:")
            for cln in final_payload.get("crash_tail", []):
                print(f"  [REMOTE_CRASH] {cln}", flush=True)
            colab_cmd(
                ["exec", "--timeout", "30", "-s", SESSION_NAME],
                input_text="import pathlib; pathlib.Path('/content/clinarc-35b/exit_code.txt').unlink(missing_ok=True); print('IN_PLACE_CLEANED')",
                timeout=45,
            )
            return "CRASHED", elapsed_min

        if watchdog_tripped:
            restore_session_if_pruned()
            restart_remote_kernel_safe("silence watchdog cleared wedged keepalive cell")
        elif not saw_not_found:
            restore_session_if_pruned()

        consecutive_ws_drops += 1
        log(f"Keepalive stream disconnected (rc={rc}, drop={consecutive_ws_drops}/5, not_found={saw_not_found}); verifying session...")
        if saw_not_found or consecutive_ws_drops >= 5:
            state = probe_session_state()
            if state == "GONE":
                SESS_BACKUP.unlink(missing_ok=True)
                log("Session confirmed preempted/gone on Colab; returning to GPU provisioning loop to auto-resume from HF.")
                return "PREEMPTED", elapsed_min
            if state == "ALIVE":
                restore_session_if_pruned()
                consecutive_ws_drops = 0
                log("Session confirmed ALIVE on Colab server; re-attaching keepalive in 4s...")
            else:
                log("Colab session probe inconclusive (transient network/proxy error); preserving backup and retrying in 12s...")
                time.sleep(12)
                continue
        time.sleep(4)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="High-Availability Colab Orchestrator for ClinArc Qwen4-35B-A3B")
    parser.add_argument("--session", "-s", default=SESSION_NAME, help="Colab session name (default: clinarc-35b)")
    parser.add_argument(
        "--gpu-specs",
        default=os.environ.get("CLINARC_35B_GPU_SPECS", "G4,H100,A100"),
        help="Comma-separated GPU priority order: G4, H100, A100 (default: G4,H100,A100)",
    )
    parser.add_argument("--gpu-only", default=None, help="Restrict provisioning strictly to one GPU (e.g. G4)")
    parser.add_argument("--auth", default=COLAB_AUTH, choices=["oauth2", "adc"], help="Colab CLI auth mode (default: oauth2)")
    parser.add_argument("--retry-interval", type=int, default=RETRY_INTERVAL_SEC, help="Seconds between pool retries (default: 45)")
    parser.add_argument("--silence-timeout", type=float, default=SILENCE_WATCHDOG_SEC, help="Watchdog silence threshold in seconds before local colab exec reconnect (default: 90)")
    parser.add_argument("--mode", default="v1", choices=["v1", "nextgen-v2", "nextgen-v3"], help="Active training boot profile (default: v1)")
    parser.add_argument(
        "--queue-nextgen-v2",
        action="store_true",
        help="Wait for active v1 run to finish on the SAME live VM, then seamlessly hand off to Next-Gen v2 without stopping the VM",
    )
    parser.add_argument("--retain-on-done", action="store_true", help="Keep Colab VM running after final CLINARC_35B_ALL_DONE")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> None:
    global SESSION_NAME, ALLOWED_SPECS, COLAB_AUTH, RETRY_INTERVAL_SEC, RETAIN_ON_DONE, SILENCE_WATCHDOG_SEC
    args = parse_args(argv)
    SESSION_NAME = args.session
    COLAB_AUTH = args.auth
    RETRY_INTERVAL_SEC = max(5, args.retry_interval)
    SILENCE_WATCHDOG_SEC = max(30.0, float(args.silence_timeout))
    RETAIN_ON_DONE = bool(args.retain_on_done)
    ALLOWED_SPECS = parse_gpu_specs(args.gpu_only or args.gpu_specs)
    active_mode = args.mode
    queue_nextgen_v2 = bool(args.queue_nextgen_v2) and active_mode == "v1"

    ensure_local_bundle()
    if TRAINER_LOCAL.exists():
        shutil.copy2(TRAINER_LOCAL, BASE_DIR / "train_enterprise_qwen4_35b_a3b.py")

    pool_desc = ", ".join(" ".join(s) for s in ALLOWED_SPECS)
    log(
        f"Starting orchestrator for session `{SESSION_NAME}` "
        f"(auth={COLAB_AUTH}, pools=[{pool_desc}], mode={active_mode}, "
        f"queue_nextgen_v2={queue_nextgen_v2}, watchdog={SILENCE_WATCHDOG_SEC:.0f}s, retain={RETAIN_ON_DONE})"
    )

    early_crashes = 0
    v2_prestaged = False
    while True:
        spec_used = provision_high_mem_gpu()
        already_running = False
        if spec_used == "existing":
            pid_probe = (
                "import pathlib; p=pathlib.Path('/content/clinarc-35b/trainer.pid'); "
                "pid=p.read_text().strip() if p.exists() else ''; "
                "print('ALIVE_PID:' + pid if (pid.isdigit() and pathlib.Path(f'/proc/{pid}').exists()) else 'NOT_RUNNING')"
            )
            rc_chk, out_chk = colab_cmd(
                ["exec", "--timeout", "20", "-s", SESSION_NAME],
                input_text=pid_probe,
                timeout=30,
            )
            if "ALIVE_PID:" not in out_chk and "NOT_RUNNING" not in out_chk:
                restart_remote_kernel_safe(f"existing session kernel busy during PID probe (rc={rc_chk})")
                rc_chk, out_chk = colab_cmd(
                    ["exec", "--timeout", "25", "-s", SESSION_NAME],
                    input_text=pid_probe,
                    timeout=35,
                )
            if "ALIVE_PID:" in out_chk:
                alive_line = next((ln.strip() for ln in reversed(out_chk.splitlines()) if "ALIVE_PID:" in ln), "ALIVE_PID:?")
                log(f"Existing session already has active trainer ({alive_line}); attaching persistent stream.")
                already_running = True
                if queue_nextgen_v2 and not v2_prestaged:
                    try:
                        prestage_nextgen_v2_safely()
                        v2_prestaged = True
                    except Exception as pre_exc:
                        log(f"Non-fatal Next-Gen v2 pre-stage warning ({pre_exc}); will retry at handoff.")
            elif "NOT_RUNNING" not in out_chk:
                log(f"PID probe inconclusive on existing session (rc={rc_chk}); preserving VM and retrying in 10s...")
                time.sleep(10)
                continue

        if not already_running:
            try:
                stage_remote_files(mode=active_mode)
            except Exception as deploy_exc:
                log(f"Deploy/stage error on `{spec_used}` ({deploy_exc}); preserving GPU session and retrying stage in-place in 15s...")
                time.sleep(15)
                continue

        outcome, elapsed_min = stream_persistent_keepalive(stop_on_done=not queue_nextgen_v2)
        if outcome == "DONE":
            if queue_nextgen_v2:
                log("v1 reached CLINARC_35B_ALL_DONE! Initiating zero-downtime in-place handoff to Next-Gen v2 on live VM...")
                try:
                    handoff_v1_to_nextgen_v2_in_place()
                except Exception as ho_exc:
                    log(f"In-place handoff helper reported ({ho_exc}); forcing full stage_remote_files(mode='nextgen-v2')...")
                active_mode = "nextgen-v2"
                queue_nextgen_v2 = False
                early_crashes = 0
                time.sleep(3)
                continue

            if ENV_LOCAL.exists() and ENV_LOCAL.parent == BASE_DIR and not RETAIN_ON_DONE:
                ENV_LOCAL.unlink(missing_ok=True)
            log(f"CLINARC_35B_HA_ORCHESTRATOR_COMPLETE (final_mode={active_mode})")
            return

        if outcome == "CRASHED" and elapsed_min < 15.0:
            early_crashes += 1
            log(f"Early crash count: {early_crashes}/2")
            if early_crashes >= 2:
                log("CIRCUIT BREAKER TRIPPED: 2 consecutive early crashes (<15 min). Halting orchestrator to protect Colab CUs.")
                sys.exit(2)
        else:
            early_crashes = 0

        log(f"Re-entering [{pool_desc}] provisioning loop in 20s (will auto-resume from HF latest-checkpoint)...")
        time.sleep(20)


if __name__ == "__main__":
    import sys as _freeze_sys, pathlib as _freeze_pl
    _freeze_sys.path.insert(0, str(_freeze_pl.Path(__file__).resolve().parents[1]))
    try:
        from freeze_guard import exit_if_frozen as _exit_if_frozen
    except ImportError:
        _freeze_sys.exit("[SLM FREEZE] freeze_guard.py not found next to this bundle; refusing to start. See training/clinarc-slm/FROZEN.")
    _exit_if_frozen("orchestrator_35b_ha.py")
    main()
