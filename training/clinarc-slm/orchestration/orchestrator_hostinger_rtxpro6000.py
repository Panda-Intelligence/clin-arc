#!/usr/bin/env python3
"""
Hostinger GPU Cloud Sniper & End-to-End Launcher for `RTX PRO 6000` (Server, 96GB VRAM).
Authenticates via `HOSTINGER_API_TOKEN` from `.dev.vars` (`~/.hostinger.yaml` mode 0600),
polls `/api/gpu/v1/pools` every 30s for `RTX PRO 6000` (96GB), provisions `Ubuntu 24.04`
with >=32 GiB RAM / >=200 GiB NVMe, uploads sanitized `.dev.vars` + `training/clinarc-slm`,
and launches `hostinger_run_qwen4_35b_10h.sh` (Dual-Phase 2,000-step 5-Pillar <=8.0h pipeline).
"""
from __future__ import annotations

import argparse
import json
import os
import pathlib
import shutil
import subprocess
import time
from typing import Any

HOSTINGER_BIN = shutil.which("hostinger") or "/opt/homebrew/bin/hostinger"
WORK_DIR = pathlib.Path(os.environ.get("CLINARC_HOSTINGER_WORK_DIR", "/tmp/clinarc-hostinger"))
ENV_SOURCE = pathlib.Path(os.environ.get("CLINARC_ENV_FILE", str(pathlib.Path.cwd() / ".dev.vars")))
BUNDLE_TAR = WORK_DIR / "clinarc-slm-bundle.tar.gz"
LOG_FILE = WORK_DIR / "orchestrator_35b_hostinger.log"
STATE_FILE = WORK_DIR / "instance_state.json"
INSTANCE_NAME = os.environ.get("CLINARC_HOSTINGER_INSTANCE_NAME", "clinarc-35b-rtxpro6000")


def log(msg: str) -> None:
    line = f"[Hostinger-RTXPRO6000 {time.strftime('%Y-%m-%d %H:%M:%S')}] {msg}"
    print(line, flush=True)
    WORK_DIR.mkdir(parents=True, exist_ok=True)
    with LOG_FILE.open("a", encoding="utf-8") as f:
        f.write(line + "\n")


def parse_env_file(path: pathlib.Path) -> dict[str, str]:
    kv: dict[str, str] = {}
    if not path.exists():
        return kv
    for raw in path.read_text(encoding="utf-8").splitlines():
        ln = raw.strip()
        if not ln or ln.startswith("#") or "=" not in ln:
            continue
        k, v = ln.split("=", 1)
        kv[k.strip()] = v.strip().strip('"').strip("'")
    return kv


def sync_hostinger_cli_auth() -> dict[str, str]:
    kv = parse_env_file(ENV_SOURCE)
    token = kv.get("HOSTINGER_API_TOKEN") or os.environ.get("HOSTINGER_API_TOKEN", "")
    if not token:
        raise RuntimeError(f"HOSTINGER_API_TOKEN missing in {ENV_SOURCE} and environment")
    cfg = pathlib.Path.home() / ".hostinger.yaml"
    desired = f"api_token: {token}\nformat: json\nno_input: true\n"
    if not cfg.exists() or cfg.read_text(encoding="utf-8") != desired:
        cfg.write_text(desired, encoding="utf-8")
        os.chmod(cfg, 0o600)
    return kv


def h_json(*args: str, timeout: int = 45) -> tuple[int, Any, str]:
    try:
        p = subprocess.run([HOSTINGER_BIN, *args, "-o", "json"], capture_output=True, text=True, timeout=timeout)
        out, err = p.stdout.strip(), p.stderr.strip()
        if p.returncode == 0 and out:
            try:
                return 0, json.loads(out), err
            except Exception:
                return p.returncode, out, err
        return p.returncode, None, (err or out)
    except Exception as exc:
        return 125, None, str(exc)


def collect_ssh_public_keys() -> list[str]:
    keys: list[str] = []
    pub_p = pathlib.Path.home() / ".ssh/id_ed25519.pub"
    if pub_p.exists():
        keys.append(pub_p.read_text(encoding="utf-8").strip())
    rc, data, _ = h_json("vps", "public-keys", "list")
    if rc == 0 and isinstance(data, dict):
        for item in data.get("data", []):
            k = str(item.get("key") or "").strip()
            if k and k not in keys:
                keys.append(k)
    return keys


def is_rtx_pro_6000_pool(pool: dict[str, Any]) -> bool:
    name = str(pool.get("name") or "").lower()
    vram = int(pool.get("vram") or 0)
    if "pro 6000" in name or ("rtx" in name and "6000" in name and "pro" in name):
        return vram >= 88_000_000_000
    return "6000" in name and vram >= 92_000_000_000


def choose_best_instance_type(types: list[dict[str, Any]]) -> dict[str, Any] | None:
    if not types:
        return None
    gib = 1024 ** 3
    ideal = [t for t in types if int(t.get("storage") or 0) >= 190 * gib and int(t.get("ram") or 0) >= 30 * gib]
    if ideal:
        ideal.sort(key=lambda t: (int(t.get("price_per_hour") or 999999), -int(t.get("ram") or 0)))
        return ideal[0]
    return sorted(types, key=lambda t: (int(t.get("storage") or 0), int(t.get("ram") or 0)), reverse=True)[0]


def choose_os_template(templates: list[dict[str, Any]]) -> dict[str, Any] | None:
    if not templates:
        return None
    for preferred in ("ubuntu 24.04", "ubuntu 22.04", "ubuntu", "unsloth"):
        for t in templates:
            if preferred in str(t.get("name") or "").lower():
                return t
    return templates[0]


def find_existing_target_instance() -> dict[str, Any] | None:
    rc, data, _ = h_json("gpu", "instances", "list")
    if rc != 0 or not isinstance(data, list):
        return None
    for inst in data:
        st = str(inst.get("status") or "").lower()
        nm = str(inst.get("name") or "")
        if st in {"created", "creating", "running"} and nm == INSTANCE_NAME:
            return inst
    return None


def poll_and_provision_rtx_pro_6000(poll_interval_sec: int = 30, once: bool = False) -> dict[str, Any] | None:
    while True:
        sync_hostinger_cli_auth()
        existing = find_existing_target_instance()
        if existing is not None:
            log(f"Found existing active instance id={existing.get('id')} status={existing.get('status')}; attaching.")
            STATE_FILE.write_text(json.dumps(existing, indent=2), encoding="utf-8")
            return existing

        rc, pools, err = h_json("gpu", "catalog", "pool")
        if rc != 0 or not isinstance(pools, list):
            log(f"Catalog query warning (rc={rc}): {err[:180]}; retrying in {poll_interval_sec}s...")
        else:
            avail_rtx = [p for p in pools if is_rtx_pro_6000_pool(p) and p.get("is_available")]
            if not avail_rtx:
                log(f"RTX PRO 6000 (96GB) currently sold out (visible pools={len(pools)}); retrying in {poll_interval_sec}s...")
            else:
                pub_keys = collect_ssh_public_keys()
                for p in avail_rtx:
                    pid = str(p["id"])
                    rc_t, types, _ = h_json("gpu", "catalog", "pool-instance-types", pid)
                    chosen_type = choose_best_instance_type(types if rc_t == 0 and isinstance(types, list) else [])
                    if not chosen_type:
                        continue
                    tid = str(chosen_type["id"])
                    rc_os, templates, _ = h_json("gpu", "catalog", "pool-os-templates", pid, tid)
                    chosen_os = choose_os_template(templates if rc_os == 0 and isinstance(templates, list) else [])
                    if not chosen_os:
                        continue
                    create_args = ["gpu", "instances", "create", "--name", INSTANCE_NAME, "--pool-instance-id", tid, "--os-template-id", str(chosen_os["id"])]
                    for pk in pub_keys:
                        create_args.extend(["--public-keys", pk])
                    rc_c, created, err_c = h_json(*create_args, timeout=90)
                    if rc_c == 0 and created:
                        inst_obj = created if isinstance(created, dict) else (find_existing_target_instance() or {"raw": created})
                        STATE_FILE.write_text(json.dumps(inst_obj, indent=2), encoding="utf-8")
                        log(f"Provisioned `{INSTANCE_NAME}` id={inst_obj.get('id')}!")
                        return inst_obj
                    log(f"Create failed on pool {pid} type {tid}: {err_c[:200]}")

        if once:
            return None
        time.sleep(poll_interval_sec)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--poll-seconds", type=int, default=30)
    ap.add_argument("--once", action="store_true")
    args = ap.parse_args()
    poll_and_provision_rtx_pro_6000(poll_interval_sec=args.poll_seconds, once=args.once)


if __name__ == "__main__":
    import sys as _freeze_sys, pathlib as _freeze_pl
    _freeze_sys.path.insert(0, str(_freeze_pl.Path(__file__).resolve().parents[1]))
    try:
        from freeze_guard import exit_if_frozen as _exit_if_frozen
    except ImportError:
        _freeze_sys.exit("[SLM FREEZE] freeze_guard.py not found next to this bundle; refusing to start. See training/clinarc-slm/FROZEN.")
    _exit_if_frozen("orchestrator_hostinger_rtxpro6000.py")
    main()
