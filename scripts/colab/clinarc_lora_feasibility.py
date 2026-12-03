#!/usr/bin/env python3
"""
ClinArc Conditional Qwen3-8B LoRA Feasibility Probe (Colab T4/L4 Only).
Master Plan v004 §4.1(2), §9.2, §9.8:
- Enforces License Ledger `canTrain == 'PERMITTED'` before loading any training pair.
- Exports adapter strictly for local `llama.cpp` (GGUF) or self-hosted `vLLM` —
  NEVER Cloudflare Workers AI BYO LoRA (which only supports unquantized mistral/gemma/llama).
"""

import json
from pathlib import Path


def verify_license_ledger_clearance(ledger_path: Path) -> list[str]:
    data = json.loads(ledger_path.read_text(encoding="utf-8"))
    cleared = [
        entry["source"]
        for entry in data.get("entries", [])
        if entry.get("canDownload") == "PERMITTED"
        and entry.get("canProcess") == "PERMITTED"
        and entry.get("canTrain") == "PERMITTED"
    ]
    if not cleared:
        raise RuntimeError("Zero License-Ledger-cleared training sources available; aborting LoRA probe.")
    return cleared


if __name__ == "__main__":
    repo_root = Path(__file__).resolve().parents[2]
    sources = verify_license_ledger_clearance(repo_root / "docs/clinarc/license-ledger.json")
    print(json.dumps({
        "base_model": "Qwen/Qwen3-8B",
        "allowed_serving_targets": ["local-llama-cpp", "self-hosted-vllm"],
        "forbidden_serving_targets": ["cloudflare-workers-ai-lora"],
        "cleared_sources": sources,
        "status": "DRY_RUN_GATE_VERIFIED",
    }, indent=2))
