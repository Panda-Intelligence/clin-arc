#!/usr/bin/env python3
"""
Remote Colab persistent streaming keepalive (`colab --auth oauth2 exec --timeout 0 -s clinarc-35b -f keepalive_35b.py`).
Keeps `sessions.json["clinarc-35b"]["running"]` permanently non-null (preventing `kg drive` orphan reclamation)
and keeps Google Colab's Jupyter kernel actively streaming stdout every 30s without concurrent WebSocket collisions.
"""
import json
import os
import pathlib
import subprocess
import time
import sys as _freeze_sys, pathlib as _freeze_pl
_freeze_root = (
    _freeze_pl.Path(__file__).resolve().parents[1]
    if "__file__" in globals()
    else _freeze_pl.Path("/content/clinarc-35b")
)
_freeze_sys.path.insert(0, str(_freeze_root))
try:
    from freeze_guard import exit_if_frozen as _exit_if_frozen
except ImportError:
    _freeze_sys.exit("[SLM FREEZE] freeze_guard.py not found next to this bundle; refusing to start. See training/clinarc-slm/FROZEN.")
_exit_if_frozen("keepalive_35b.py")

work = pathlib.Path("/content/clinarc-35b")
work.mkdir(parents=True, exist_ok=True)
pid_file = work / "trainer.pid"
exit_file = work / "exit_code.txt"
log_file = work / "train_35b.log"


def is_alive(pid_s: str) -> bool:
    if not pid_s.isdigit():
        return False
    st = pathlib.Path(f"/proc/{pid_s}/status")
    return st.exists() and ("State:\tZ" not in st.read_text(errors="ignore"))


cur_pid = pid_file.read_text().strip() if pid_file.exists() else ""
if not is_alive(cur_pid) and not exit_file.exists():
    if (work / ".dev.vars").exists():
        os.chmod(work / ".dev.vars", 0o600)
    os.chmod(work / "boot_35b.sh", 0o700)
    lf = open(log_file, "a", encoding="utf-8")
    p = subprocess.Popen(
        ["bash", str(work / "boot_35b.sh")],
        stdout=lf,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    cur_pid = str(p.pid)
    pid_file.write_text(cur_pid, encoding="utf-8")
    print(f"[KEEPALIVE_35B] Launched boot_35b.sh PID={cur_pid}", flush=True)
else:
    print(f"[KEEPALIVE_35B] Attached to existing PID={cur_pid} (alive={is_alive(cur_pid)})", flush=True)

seen_lines = 0
last_hb = 0.0
while True:
    lines = log_file.read_text(errors="replace").splitlines() if log_file.exists() else []
    if len(lines) > seen_lines:
        for ln in lines[seen_lines:]:
            clean = ln.strip()
            if clean:
                print(f"[TRAIN_LOG] {clean[:220]}", flush=True)
        seen_lines = len(lines)

    alive = is_alive(pid_file.read_text().strip() if pid_file.exists() else "")
    done = any("CLINARC_35B_ALL_DONE" in ln for ln in lines)
    now = time.monotonic()
    if now - last_hb >= 30.0 or not alive or done:
        last_hb = now
        gpu = subprocess.getoutput(
            "nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total --format=csv,noheader"
        ).strip()
        mem_kb = {
            ln.split(":")[0]: int(ln.split()[1])
            for ln in pathlib.Path("/proc/meminfo").read_text().splitlines()
            if ":" in ln and ln.split()[1].isdigit()
        }
        ram_tot = mem_kb.get("MemTotal", 0) / (1024 * 1024)
        ram_avail = mem_kb.get("MemAvailable", 0) / (1024 * 1024)
        ram = f"{ram_tot - ram_avail:.1f}Gi/{ram_tot:.1f}Gi"
        last_ln = lines[-1][:140] if lines else "starting..."
        print(f"[HB_35B] alive={alive} | GPU={gpu} | RAM={ram} | lines={len(lines)} | last={last_ln}", flush=True)

    if done or not alive:
        exit_rc = exit_file.read_text().strip() if exit_file.exists() else None
        eval_candidates = [
            p for p in (work / "run_v2/enterprise_35b_eval.json", work / "run/enterprise_35b_eval.json") if p.exists()
        ]
        eval_p = max(eval_candidates, key=lambda p: p.stat().st_mtime) if eval_candidates else None
        eval_obj = json.loads(eval_p.read_text()) if eval_p is not None else None
        print(
            "HB_FINAL_JSON:"
            + json.dumps(
                {
                    "done": done,
                    "alive": alive,
                    "exit_rc": exit_rc,
                    "eval": eval_obj,
                    "crash_tail": lines[-45:] if not done else [],
                }
            ),
            flush=True,
        )
        break

    time.sleep(10)
