#!/usr/bin/env python3
"""
High-Availability Colab Orchestrator v2 for ClinArc Enterprise `Qwen4-35B-A3B` on Chun's MacBook Pro (2):
  1. Strictly provisions ONLY 80GB+ / High-Mem GPUs (`--gpu H100` or `--gpu A100 --high-mem`; NEVER 40GB standard A100).
  2. Uses persistent `colab --auth adc exec --timeout 0 -s clinarc-35b -f keepalive_35b.py` so:
       - `~/.config/colab-cli/sessions.json["clinarc-35b"]["running"]` stays permanently non-null (protecting against `kg drive` orphan sweeps),
       - Google Colab's Jupyter kernel streams active stdout + 30s GPU/RAM heartbeats continuously, and
       - all remote logs stream locally into `/tmp/clinarc-v2/orchestrator_35b.log` (zero concurrent `colab exec` WebSocket collisions!).
  3. Snapshots `sessions.json["clinarc-35b"]` immediately upon allocation and atomically restores it if a transient network
     drop ever triggers `colab-cli`'s `state.prune_session` while the remote VM is still alive on Google's servers.
  4. Preserves `.dev.vars.35b` across preemptions for automatic `--resume` from `PandacatAI/clinarc-slm-35b-a3b-v1/latest-checkpoint`,
     and auto-stops `clinarc-35b` immediately upon `CLINARC_35B_ALL_DONE`.
"""
from __future__ import annotations

import json
import os
import pathlib
import shutil
import subprocess
import sys
import time

COLAB = shutil.which("colab") or str(pathlib.Path.home() / ".local/bin/colab")
BASE_DIR = pathlib.Path(os.environ.get("CLINARC_ORCH_DIR", "/tmp/clinarc-v2"))
ENV_LOCAL = BASE_DIR / ".dev.vars.35b"
TRAINER_LOCAL = BASE_DIR / "07_train_enterprise_qwen4_35b_a3b.py"
ORACLE_LOCAL = BASE_DIR / "clinarc_reward_oracle.py"
KEEPALIVE_LOCAL = BASE_DIR / "keepalive_35b.py"
SESS_JSON = pathlib.Path.home() / ".config/colab-cli/sessions.json"
SESS_BACKUP = BASE_DIR / "clinarc_35b_session_backup.json"
SESSION_NAME = "clinarc-35b"

ALLOWED_SPECS = [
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


def log(msg: str) -> None:
    ts = time.strftime("%Y-%m-%d %H:%M:%S")
    print(f"[35B-HA {ts}] {msg}", flush=True)


def colab_cmd(args: list[str], input_text: str | None = None, timeout: int = 120) -> tuple[int, str]:
    env = {**os.environ, "COLAB_CLI_ASSIGN_RETRIES": "0"}
    try:
        p = subprocess.run(
            [COLAB, "--auth", "adc", *args],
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


def snapshot_session_entry() -> None:
    try:
        if SESS_JSON.exists():
            data = json.loads(SESS_JSON.read_text(encoding="utf-8"))
            if SESSION_NAME in data:
                SESS_BACKUP.write_text(json.dumps(data[SESSION_NAME], indent=2), encoding="utf-8")
    except Exception as exc:
        log(f"Warning snapshotting session entry: {exc}")


def restore_session_if_pruned() -> bool:
    """If colab-cli pruned `clinarc-35b` on a transient WS error, restore it immediately so `kg drive` never treats it as an orphan."""
    try:
        if not SESS_BACKUP.exists() or not SESS_JSON.exists():
            return False
        data = json.loads(SESS_JSON.read_text(encoding="utf-8"))
        if SESSION_NAME in data:
            return True
        backup = json.loads(SESS_BACKUP.read_text(encoding="utf-8"))
        # Mark running immediately so concurrent watchers skip it
        backup["running"] = f"exec({KEEPALIVE_LOCAL})"
        data[SESSION_NAME] = backup
        tmp = SESS_JSON.with_suffix(".json.tmp35b")
        tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
        tmp.replace(SESS_JSON)
        log("Restored pruned `clinarc-35b` entry into sessions.json to prevent orphan sweep!")
        return True
    except Exception as exc:
        log(f"Warning restoring session entry: {exc}")
        return False


def session_exists() -> bool:
    rc, out = colab_cmd(["sessions"], timeout=45)
    if rc != 0:
        return False
    for ln in out.splitlines():
        if f"[{SESSION_NAME}]" in ln:
            if "Hardware: H100" in ln or ("Hardware: A100" in ln and "Shape: High-RAM" in ln):
                return True
            log(f"Rejecting undersized `{SESSION_NAME}` hardware ({ln.strip()}); stopping immediately to enforce H100 / A100 High-RAM only!")
            colab_cmd(["stop", "-s", SESSION_NAME], timeout=90)
            return False
    return False


def stop_session_safe() -> None:
    log(f"Stopping Colab session `{SESSION_NAME}` to prevent idle CU burn...")
    SESS_BACKUP.unlink(missing_ok=True)
    colab_cmd(["stop", "-s", SESSION_NAME], timeout=90)


def provision_high_mem_gpu() -> str:
    if session_exists():
        snapshot_session_entry()
        log(f"Found existing `{SESSION_NAME}` session; attaching.")
        return "existing"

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
        log("H100 and A100 --high-mem pools currently full; retrying in 45s...")
        time.sleep(45)


def stage_remote_files() -> None:
    assert ENV_LOCAL.exists(), f"Missing {ENV_LOCAL}"
    assert TRAINER_LOCAL.exists(), f"Missing {TRAINER_LOCAL}"
    assert ORACLE_LOCAL.exists(), f"Missing {ORACLE_LOCAL}"
    assert KEEPALIVE_LOCAL.exists(), f"Missing {KEEPALIVE_LOCAL}"

    boot_local = BASE_DIR / "boot_35b.sh"
    boot_local.write_text(REMOTE_BOOT_SH, encoding="utf-8")
    boot_local.chmod(0o700)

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
        (str(TRAINER_LOCAL), "/content/clinarc-35b/data_pipeline/07_train_enterprise_qwen4_35b_a3b.py"),
        (str(ORACLE_LOCAL), "/content/clinarc-35b/verifiers/clinarc_reward_oracle.py"),
        (str(boot_local), "/content/clinarc-35b/boot_35b.sh"),
    ]
    for src, dst in uploads:
        for attempt in range(3):
            urc, uout = colab_cmd(["upload", "-s", SESSION_NAME, src, dst], timeout=120)
            if urc == 0:
                break
            if attempt == 2:
                raise RuntimeError(f"Upload failed for {dst}: {uout}")
            time.sleep(5)
    snapshot_session_entry()
    log("Uploaded hardened trainer, reward oracle, and boot script to `clinarc-35b`.")


def stream_persistent_keepalive() -> tuple[str, float]:
    """
    Runs `colab --auth adc exec --timeout 0 -s clinarc-35b -f keepalive_35b.py` continuously.
    Reconnects automatically on transient WebSocket drops without interrupting remote `boot_35b.sh`.
    """
    t0 = time.monotonic()
    consecutive_ws_drops = 0
    while True:
        elapsed_min = (time.monotonic() - t0) / 60.0
        proc = subprocess.Popen(
            [COLAB, "--auth", "adc", "exec", "--timeout", "0", "-s", SESSION_NAME, "-f", str(KEEPALIVE_LOCAL)],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
        )
        final_payload = None
        assert proc.stdout is not None
        for raw_ln in proc.stdout:
            ln = raw_ln.rstrip("\r\n")
            if not ln or ln.startswith("[colab] A new version") or ln.startswith("[colab] Run 'colab") or ln.startswith("[colab] To silence"):
                continue
            if ln.startswith("HB_FINAL_JSON:"):
                try:
                    final_payload = json.loads(ln.split("HB_FINAL_JSON:", 1)[1])
                except Exception:
                    pass
                continue
            consecutive_ws_drops = 0
            log(ln)

        rc = proc.wait()
        elapsed_min = (time.monotonic() - t0) / 60.0

        if final_payload is not None:
            if final_payload.get("done"):
                log(f"DETECTED CLINARC_35B_ALL_DONE! Eval={json.dumps(final_payload.get('eval'))}")
                if "--retain-on-done" not in sys.argv:
                    stop_session_safe()
                else:
                    log("Retaining Colab session `clinarc-35b` per --retain-on-done.")
                return "DONE", elapsed_min
            log(f"Remote trainer exited prematurely (exit_rc={final_payload.get('exit_rc')}) after {elapsed_min:.1f}m! Preserving GPU session for in-place recovery. Last 45 lines:")
            for cln in final_payload.get("crash_tail", []):
                print(f"  [REMOTE_CRASH] {cln}", flush=True)
            colab_cmd(
                ["exec", "--timeout", "30", "-s", SESSION_NAME],
                input_text="import os, pathlib, signal, subprocess; pathlib.Path('/content/clinarc-35b/exit_code.txt').unlink(missing_ok=True); print('IN_PLACE_CLEANED')",
                timeout=45,
            )
            return "CRASHED", elapsed_min

        # Transient WebSocket drop: restore session entry immediately before any external orphan sweep!
        restore_session_if_pruned()
        consecutive_ws_drops += 1
        log(f"Keepalive stream disconnected (rc={rc}, drop={consecutive_ws_drops}/5); verifying session & re-attaching in 4s...")
        if consecutive_ws_drops >= 5:
            if not session_exists():
                SESS_BACKUP.unlink(missing_ok=True)
                log("Session confirmed preempted/gone on Colab.")
                return "PREEMPTED", elapsed_min
            consecutive_ws_drops = 0
        time.sleep(4)


def main() -> None:
    if TRAINER_LOCAL.exists():
        shutil.copy2(TRAINER_LOCAL, BASE_DIR / "train_enterprise_qwen4_35b_a3b.py")

    early_crashes = 0
    while True:
        spec_used = provision_high_mem_gpu()
        already_running = False
        if spec_used == "existing":
            rc_chk, out_chk = colab_cmd(
                ["exec", "--timeout", "30", "-s", SESSION_NAME],
                input_text="import pathlib; p=pathlib.Path('/content/clinarc-35b/trainer.pid'); pid=p.read_text().strip() if p.exists() else ''; print('ALIVE_PID:' + pid if (pid.isdigit() and pathlib.Path(f'/proc/{pid}').exists()) else 'NOT_RUNNING')",
                timeout=45,
            )
            if "ALIVE_PID:" in out_chk:
                log(f"Existing session already has active trainer ({out_chk.splitlines()[-1]}); attaching persistent stream.")
                already_running = True

        if not already_running:
            try:
                stage_remote_files()
            except Exception as deploy_exc:
                log(f"Deploy/stage error on `{spec_used}` ({deploy_exc}); preserving GPU session and retrying stage in-place in 15s...")
                time.sleep(15)
                continue

        outcome, elapsed_min = stream_persistent_keepalive()
        if outcome == "DONE":
            ENV_LOCAL.unlink(missing_ok=True)
            log("CLINARC_35B_HA_ORCHESTRATOR_COMPLETE")
            return

        if outcome == "CRASHED" and elapsed_min < 15.0:
            early_crashes += 1
            log(f"Early crash count: {early_crashes}/2")
            if early_crashes >= 2:
                log("CIRCUIT BREAKER TRIPPED: 2 consecutive early crashes (<15 min). Halting orchestrator to protect Colab CUs.")
                sys.exit(2)
        else:
            early_crashes = 0

        log("Re-entering H100 / A100 --high-mem provisioning loop in 20s (will auto-resume from HF latest-checkpoint)...")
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
