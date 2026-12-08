#!/usr/bin/env python3
"""
Zero-Collision Local Auto-Chainer (`clinarc-4b-v8` -> `clinarc-4b-v9`) on Retained Colab T4 Session.

Safety & Non-Interference Guarantees:
  1. Passively tails `/tmp/clinarc-v2/orchestrator_4b_v8.log` with ZERO WebSocket/exec calls to `clinarc-4b-v8`
     while v8 is running, guaranteeing zero ZMQ collision with active `keepalive_4b_v8.py`.
  2. Never calls `colab stop` under any circumstance (strictly honors resource_retention_gate).
  3. As soon as `CLINARC_4B_V8_ALL_DONE` + `keepalive_4b_v8.py` exit is observed:
       - Restores `sessions.json["clinarc-4b-v8"]` if pruned by any transient WS close,
       - Stages `/content/clinarc-4b-v9/{.dev.vars, 09_train_4b_v9_all5_suite.py, boot_4b_v9.sh, *.gbnf}` onto
         the SAME `clinarc-4b-v8` T4 instance via `colab upload`,
       - Launches persistent `colab --auth adc exec --timeout 0 -s clinarc-4b-v8 -f keepalive_4b_v9.py`
         with reconnect-on-WS-drop resilience, teeing logs to both `/tmp/clinarc-v2/orchestrator_4b_v9.log`
         and `/tmp/clinarc-v2/orchestrator_4b_v8.log` for hourly status broadcasts!
"""
from __future__ import annotations

import json
import os
import pathlib
import shutil
import subprocess
import time

COLAB = shutil.which("colab") or str(pathlib.Path.home() / ".local/bin/colab")
BASE_DIR = pathlib.Path(os.environ.get("CLINARC_ORCH_DIR", "/tmp/clinarc-v2"))
SESSION_NAME = "clinarc-4b-v8"
SESS_JSON = pathlib.Path.home() / ".config/colab-cli/sessions.json"
SESS_BAK = BASE_DIR / "sessions_4b_bak.json"

V8_LOG = BASE_DIR / "orchestrator_4b_v8.log"
V8_PID_FILE = BASE_DIR / "orchestrator_4b_v8.pid"
V9_LOG = BASE_DIR / "orchestrator_4b_v9.log"
CHAIN_LOG = BASE_DIR / "autochain_v8_to_v9.log"


def clog(msg: str, also_v8_v9: bool = False) -> None:
    line = f"[CHAIN-v8->v9 {time.strftime('%Y-%m-%d %H:%M:%S')}] {msg}"
    print(line, flush=True)
    with CHAIN_LOG.open("a", encoding="utf-8") as f:
        f.write(line + "\n")
    if also_v8_v9:
        for lp in (V9_LOG, V8_LOG):
            with lp.open("a", encoding="utf-8") as f:
                f.write(line + "\n")


def pid_alive(pid_s: str) -> bool:
    if not pid_s.isdigit():
        return False
    return subprocess.run(["kill", "-0", pid_s], capture_output=True).returncode == 0


def ensure_session_entry_intact() -> None:
    if not SESS_BAK.exists() or not SESS_JSON.exists():
        return
    try:
        s = json.loads(SESS_JSON.read_text(encoding="utf-8"))
        b = json.loads(SESS_BAK.read_text(encoding="utf-8"))
        if SESSION_NAME not in s and SESSION_NAME in b:
            entry = dict(b[SESSION_NAME])
            entry["running"] = None
            s[SESSION_NAME] = entry
            tmp = SESS_JSON.with_suffix(".json.tmp4b")
            tmp.write_text(json.dumps(s, indent=2), encoding="utf-8")
            tmp.replace(SESS_JSON)
            clog(f"Restored pruned `{SESSION_NAME}` in sessions.json from backup.")
    except Exception as exc:
        clog(f"Warning checking sessions.json: {exc}")


def colab_cmd(args: list[str], input_text: str | None = None, timeout: int = 120) -> tuple[int, str]:
    p = subprocess.run(
        [COLAB, "--auth", "adc", *args],
        input=input_text,
        text=True,
        capture_output=True,
        timeout=timeout,
    )
    return p.returncode, (p.stdout + "\n" + p.stderr).strip()


def wait_for_v8_completion() -> None:
    clog("Passive watcher active: waiting for `CLINARC_4B_V8_ALL_DONE` in orchestrator_4b_v8.log (zero WebSocket interference)...")
    while True:
        txt = V8_LOG.read_text(errors="ignore") if V8_LOG.exists() else ""
        if "CLINARC_4B_V8_ALL_DONE" in txt:
            clog("Detected `CLINARC_4B_V8_ALL_DONE`! Waiting for keepalive_4b_v8 client to close cleanly...", also_v8_v9=True)
            for _ in range(20):
                v8_pid = V8_PID_FILE.read_text().strip() if V8_PID_FILE.exists() else ""
                if not pid_alive(v8_pid):
                    break
                time.sleep(2)
            time.sleep(3)
            return

        # Check if v8 crashed unexpectedly so we surface it in chain log without touching the GPU
        if "V8_FINISHED_RC=" in txt and "V8_FINISHED_RC=0" not in txt.splitlines()[-5:]:
            tail_lns = [ln for ln in txt.splitlines()[-6:] if "V8_FINISHED_RC=" in ln]
            if tail_lns and "V8_FINISHED_RC=0" not in tail_lns[-1]:
                v8_pid = V8_PID_FILE.read_text().strip() if V8_PID_FILE.exists() else ""
                if not pid_alive(v8_pid):
                    clog(f"Observed non-zero v8 exit ({tail_lns[-1]}); holding standby (GPU retained) until v8 completes.", also_v8_v9=False)
        time.sleep(20)


def stage_and_run_v9() -> None:
    ensure_session_entry_intact()
    clog(f"Staging 4B v9 5-pillar trainer & GBNF grammars onto retained `{SESSION_NAME}` T4 session...", also_v8_v9=True)

    rc, out = colab_cmd(
        ["exec", "--timeout", "45", "-s", SESSION_NAME],
        input_text="import os; os.makedirs('/content/clinarc-4b-v9', exist_ok=True); print('V9_DIR_READY')",
        timeout=60,
    )
    if rc != 0:
        raise RuntimeError(f"Failed creating /content/clinarc-4b-v9: {out}")

    uploads = [
        (BASE_DIR / ".dev.vars.35b", "/content/clinarc-4b-v9/.dev.vars"),
        (BASE_DIR / "09_train_4b_v9_all5_suite.py", "/content/clinarc-4b-v9/09_train_4b_v9_all5_suite.py"),
        (BASE_DIR / "boot_4b_v9.sh", "/content/clinarc-4b-v9/boot_4b_v9.sh"),
    ]
    for g_file in (BASE_DIR / "grammars").glob("*.gbnf"):
        uploads.append((g_file, f"/content/clinarc-4b-v9/{g_file.name}"))

    for src, dst in uploads:
        assert src.exists(), f"Missing local file {src}"
        for attempt in range(3):
            urc, uout = colab_cmd(["upload", "-s", SESSION_NAME, str(src), dst], timeout=120)
            if urc == 0:
                break
            if attempt == 2:
                raise RuntimeError(f"Failed uploading {src} -> {dst}: {uout}")
            time.sleep(4)

    clog("All v9 files uploaded! Starting persistent keepalive_4b_v9 stream...", also_v8_v9=True)
    keepalive_v9 = BASE_DIR / "keepalive_4b_v9.py"

    while True:
        ensure_session_entry_intact()
        proc = subprocess.Popen(
            [COLAB, "--auth", "adc", "exec", "--timeout", "0", "-s", SESSION_NAME, "-f", str(keepalive_v9)],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
        )
        finished_rc = None
        assert proc.stdout is not None
        for raw_ln in proc.stdout:
            ln = raw_ln.rstrip("\r\n")
            if not ln or ln.startswith("[colab] A new") or ln.startswith("[colab] Run") or ln.startswith("[colab] To silence"):
                continue
            with V9_LOG.open("a", encoding="utf-8") as f9, V8_LOG.open("a", encoding="utf-8") as f8:
                f9.write(ln + "\n")
                f8.write(ln + "\n")
            if "V9_FINISHED_RC=" in ln:
                finished_rc = ln.split("V9_FINISHED_RC=", 1)[1].strip()
        proc.wait()

        if finished_rc is not None:
            clog(f"ClinArc 4B v9 pipeline finished with exit code {finished_rc}! Retaining T4 session per user directive.", also_v8_v9=True)
            return

        clog("Transient WS disconnect on keepalive_4b_v9; restoring session entry & re-attaching in 5s...", also_v8_v9=False)
        time.sleep(5)


def main() -> None:
    wait_for_v8_completion()
    stage_and_run_v9()


if __name__ == "__main__":
    import sys as _freeze_sys, pathlib as _freeze_pl
    _freeze_sys.path.insert(0, str(_freeze_pl.Path(__file__).resolve().parents[1]))
    try:
        from freeze_guard import exit_if_frozen as _exit_if_frozen
    except ImportError:
        _freeze_sys.exit("[SLM FREEZE] freeze_guard.py not found next to this bundle; refusing to start. See training/clinarc-slm/FROZEN.")
    _exit_if_frozen("autochain_4b_v8_to_v9.py")
    main()
