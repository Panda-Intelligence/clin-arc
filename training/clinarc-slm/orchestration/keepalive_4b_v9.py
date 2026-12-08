#!/usr/bin/env python3
"""
Persistent Colab streaming keepalive for ClinArc-SLM 4B v9 (`clinarc-4b-v8` retained session).
Detects Linux zombie (`State: Z`) child processes and streams stdout continuously without releasing the GPU.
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
_exit_if_frozen("keepalive_4b_v9.py")

log_p = pathlib.Path("/content/clinarc-4b-v9/train_v9.log")
pid_p = pathlib.Path("/content/clinarc-4b-v9/trainer.pid")
rc_p = pathlib.Path("/content/clinarc-4b-v9/exit_code.txt")


def is_alive(pid_s: str) -> bool:
    if not pid_s.isdigit():
        return False
    st = pathlib.Path(f"/proc/{pid_s}/status")
    return st.exists() and ("State:\tZ" not in st.read_text(errors="ignore"))


cur_pid = pid_p.read_text().strip() if pid_p.exists() else ""
if not is_alive(cur_pid):
    rc_p.unlink(missing_ok=True)
    f = log_p.open("a", encoding="utf-8")
    proc = subprocess.Popen(
        ["bash", "/content/clinarc-4b-v9/boot_4b_v9.sh"],
        stdin=subprocess.DEVNULL,
        stdout=f,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    cur_pid = str(proc.pid)
    pid_p.write_text(cur_pid)
    print(f"LAUNCHED_4B_V9_PID={cur_pid}", flush=True)
else:
    print(f"ATTACHED_4B_V9_PID={cur_pid}", flush=True)

seen = max(0, len(log_p.read_text(errors="ignore").splitlines()) - 3) if log_p.exists() else 0
while True:
    if log_p.exists():
        lines = log_p.read_text(errors="ignore").splitlines()
        for ln in lines[seen:]:
            print(f"[V9] {ln}", flush=True)
        seen = len(lines)
    pid = pid_p.read_text().strip() if pid_p.exists() else ""
    if rc_p.exists() or not is_alive(pid):
        print(f"V9_FINISHED_RC={rc_p.read_text().strip() if rc_p.exists() else 'unknown'}", flush=True)
        break
    time.sleep(15)
