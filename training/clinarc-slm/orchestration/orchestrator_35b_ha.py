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
import shutil
import subprocess
import sys
import time

SLM_ROOT = pathlib.Path(__file__).resolve().parents[1]
REPO_ROOT = SLM_ROOT.parent.parent

COLAB = shutil.which("colab") or str(pathlib.Path.home() / ".local/bin/colab")
COLAB_AUTH = os.environ.get("CLINARC_COLAB_AUTH", "oauth2")
BASE_DIR = pathlib.Path(os.environ.get("CLINARC_ORCH_DIR", "/tmp/clinarc-v2"))
ENV_LOCAL = BASE_DIR / ".dev.vars.35b"
TRAINER_LOCAL = BASE_DIR / "07_train_enterprise_qwen4_35b_a3b.py"
ORACLE_LOCAL = BASE_DIR / "clinarc_reward_oracle.py"
KEEPALIVE_LOCAL = BASE_DIR / "keepalive_35b.py"
FREEZE_GUARD_LOCAL = BASE_DIR / "freeze_guard.py"
SESS_JSON = pathlib.Path.home() / ".config/colab-cli/sessions.json"
SESS_BACKUP = BASE_DIR / "clinarc_35b_session_backup.json"
SESSION_NAME = os.environ.get("CLINARC_35B_SESSION", "clinarc-35b")
RETRY_INTERVAL_SEC = 45
RETAIN_ON_DONE = False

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


def session_exists() -> bool:
    rc, out = colab_cmd(["sessions"], timeout=45)
    if rc != 0:
        return False
    for ln in out.splitlines():
        if f"[{SESSION_NAME}]" in ln:
            if is_allowed_hardware_line(ln):
                return True
            allowed_desc = " / ".join(" ".join(s) for s in ALLOWED_SPECS)
            log(f"Rejecting undersized `{SESSION_NAME}` hardware ({ln.strip()}); stopping immediately to enforce {allowed_desc} only!")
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


def stage_remote_files() -> None:
    ensure_local_bundle()
    assert ENV_LOCAL.exists(), f"Missing {ENV_LOCAL}"
    assert TRAINER_LOCAL.exists(), f"Missing {TRAINER_LOCAL}"
    assert ORACLE_LOCAL.exists(), f"Missing {ORACLE_LOCAL}"
    assert KEEPALIVE_LOCAL.exists(), f"Missing {KEEPALIVE_LOCAL}"
    assert FREEZE_GUARD_LOCAL.exists(), f"Missing {FREEZE_GUARD_LOCAL}"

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
        (str(FREEZE_GUARD_LOCAL), "/content/clinarc-35b/freeze_guard.py"),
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
    log(f"Uploaded hardened trainer, freeze_guard, reward oracle, and boot script to `{SESSION_NAME}`.")


def stream_persistent_keepalive() -> tuple[str, float]:
    """
    Runs `colab exec --timeout 0 -s <session> -f keepalive_35b.py` continuously.
    Reconnects automatically on transient WebSocket drops without interrupting remote `boot_35b.sh`.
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
                if not RETAIN_ON_DONE:
                    stop_session_safe()
                else:
                    log(f"Retaining Colab session `{SESSION_NAME}` per --retain-on-done.")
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
    parser.add_argument("--retain-on-done", action="store_true", help="Keep Colab VM running after CLINARC_35B_ALL_DONE")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> None:
    global SESSION_NAME, ALLOWED_SPECS, COLAB_AUTH, RETRY_INTERVAL_SEC, RETAIN_ON_DONE
    args = parse_args(argv)
    SESSION_NAME = args.session
    COLAB_AUTH = args.auth
    RETRY_INTERVAL_SEC = max(5, args.retry_interval)
    RETAIN_ON_DONE = bool(args.retain_on_done)
    ALLOWED_SPECS = parse_gpu_specs(args.gpu_only or args.gpu_specs)

    ensure_local_bundle()
    if TRAINER_LOCAL.exists():
        shutil.copy2(TRAINER_LOCAL, BASE_DIR / "train_enterprise_qwen4_35b_a3b.py")

    pool_desc = ", ".join(" ".join(s) for s in ALLOWED_SPECS)
    log(f"Starting orchestrator for session `{SESSION_NAME}` (auth={COLAB_AUTH}, pools=[{pool_desc}])")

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
            if ENV_LOCAL.exists() and ENV_LOCAL.parent == BASE_DIR:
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
