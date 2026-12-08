#!/usr/bin/env python3
"""
Persistent Colab streaming keepalive for ClinArc-SLM 4B v8 (`clinarc-4b-v8`).
Detects Linux zombie (`State: Z`) child processes and `exit_code.txt` immediately so
in-place restarts never block on a reaped/unreaped bash child.
"""
import pathlib
import subprocess
import time
import sys as _freeze_sys, pathlib as _freeze_pl
_freeze_sys.path.insert(0, str(_freeze_pl.Path(__file__).resolve().parents[1]))
try:
    from freeze_guard import exit_if_frozen as _exit_if_frozen
except ImportError:
    _freeze_sys.exit("[SLM FREEZE] freeze_guard.py not found next to this bundle; refusing to start. See training/clinarc-slm/FROZEN.")
_exit_if_frozen("keepalive_4b_v8.py")

log_p = pathlib.Path("/content/clinarc-4b-v8/train_v8.log")
pid_p = pathlib.Path("/content/clinarc-4b-v8/trainer.pid")
rc_p = pathlib.Path("/content/clinarc-4b-v8/exit_code.txt")


def is_alive(pid_s: str) -> bool:
    if not pid_s.isdigit():
        return False
    stat_p = pathlib.Path(f"/proc/{pid_s}/status")
    if not stat_p.exists():
        return False
    txt = stat_p.read_text(errors="ignore")
    return "State:\tZ" not in txt


cur_pid = pid_p.read_text().strip() if pid_p.exists() else ""
if not is_alive(cur_pid) and not rc_p.exists():
    f = log_p.open("a", encoding="utf-8")
    proc = subprocess.Popen(
        ["bash", "/content/clinarc-4b-v8/boot_4b_v8.sh"],
        stdin=subprocess.DEVNULL,
        stdout=f,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    pid_p.write_text(str(proc.pid))
    print(f"LAUNCHED_4B_V8_PID={proc.pid}", flush=True)
else:
    print(f"ATTACHED_4B_V8_PID={cur_pid} (alive={is_alive(cur_pid)})", flush=True)

seen = log_p.read_text(errors="ignore").splitlines().__len__() if log_p.exists() else 0
# Rewind up to last 5 lines on attach for context
seen = max(0, seen - 5)

while True:
    if log_p.exists():
        lines = log_p.read_text(errors="ignore").splitlines()
        for ln in lines[seen:]:
            print(f"[V8] {ln}", flush=True)
        seen = len(lines)
    pid = pid_p.read_text().strip() if pid_p.exists() else ""
    alive = is_alive(pid)
    if rc_p.exists() or not alive:
        rc_val = rc_p.read_text().strip() if rc_p.exists() else "unknown"
        print(f"V8_FINISHED_RC={rc_val}", flush=True)
        break
    time.sleep(15)
