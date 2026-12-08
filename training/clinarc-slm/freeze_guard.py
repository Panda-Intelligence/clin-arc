"""Refuses to start SLM training or GPU provisioning while training/clinarc-slm/FROZEN exists.

Lifting the freeze is a recorded decision: delete FROZEN in a reviewed commit once the
real blind evaluation meets the SLM trigger in docs/clinarc/eval-protocol.md §3.
"""
from __future__ import annotations

import pathlib
import sys

FREEZE_MARKER = pathlib.Path(__file__).resolve().parent / "FROZEN"


def exit_if_frozen(entrypoint: str) -> None:
    if FREEZE_MARKER.exists():
        reason = FREEZE_MARKER.read_text(encoding="utf-8").strip()
        sys.stderr.write(f"[SLM FREEZE] {entrypoint} refused to start.\n{reason}\n")
        sys.exit(3)
