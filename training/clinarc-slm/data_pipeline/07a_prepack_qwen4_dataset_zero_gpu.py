#!/usr/bin/env python3
"""
ClinArc-SLM Stage 7A: Zero-GPU Offline Dataset Pre-Tokenizer & Uploader for Qwen/Qwen4-35B-A3B

Run this on a local MacBook or free CPU BEFORE booting the paid Hostinger RTX PRO 6000 instance:
  - Downloads ONLY the lightweight Qwen4 reference tokenizer (~15 MB, zero 60GB+ model weights needed).
  - Pulls `PandacatAI/clinarc-training-full` (or fallback `clinarc-training-cleared`).
  - Performs 8-rule stratified sampling (<=12% EXTRACT_EMPTY cap) and parallel multi-core tokenization
    with exact `-100` prompt-loss masking and `enable_thinking=False`.
  - Uploads `pretokenized/` (`sft_tokenized_train.jsonl.zst`, `grpo_pool.json`, `blind_rows.json`) directly
    to `PandacatAI/clinarc-slm-35b-a3b-v1` so the paid GPU starts training in <5 seconds with zero CPU prep delay.
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import json
import os
import pathlib
import random
import time
from datetime import datetime, timezone
from typing import Any

# Reuse exact stratification & chat encoding rules from 07_train_enterprise_qwen4_35b_a3b
import sys

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from importlib.util import module_from_spec, spec_from_file_location  # noqa: E402

_spec = spec_from_file_location("train35b", SCRIPT_DIR / "07_train_enterprise_qwen4_35b_a3b.py")
assert _spec and _spec.loader
_m = module_from_spec(_spec)
_spec.loader.exec_module(_m)

_WORKER_TOK: Any = None
_WORKER_MAX_LEN: int = 4096


def _init_tok_worker(base_model: str, hf_token: str, max_seq_len: int) -> None:
    global _WORKER_TOK, _WORKER_MAX_LEN
    from transformers import AutoTokenizer

    _WORKER_TOK = AutoTokenizer.from_pretrained(base_model, trust_remote_code=True, token=hf_token)
    _WORKER_MAX_LEN = max_seq_len


def _encode_batch(batch: list[dict[str, Any]]) -> tuple[list[str], int]:
    out_lines: list[str] = []
    skipped = 0
    for ex in batch:
        msgs = ex.get("messages", [])
        if len(msgs) < 3 or msgs[-1].get("role") != "assistant":
            skipped += 1
            continue
        prompt_ids = _m.encode_chat_ids(_WORKER_TOK, msgs[:-1], add_generation_prompt=True)
        full_ids = _m.encode_chat_ids(_WORKER_TOK, msgs, add_generation_prompt=False)
        if len(full_ids) > _WORKER_MAX_LEN or len(full_ids) <= len(prompt_ids):
            skipped += 1
            continue
        labels = ([-100] * len(prompt_ids)) + full_ids[len(prompt_ids) :]
        out_lines.append(
            json.dumps(
                {
                    "input_ids": full_ids,
                    "attention_mask": [1] * len(full_ids),
                    "labels": labels,
                }
            )
        )
    return out_lines, skipped


def main() -> None:
    parser = argparse.ArgumentParser(description="Zero-GPU Offline Pre-Tokenizer for Qwen4-35B-A3B")
    parser.add_argument("--out-dir", type=pathlib.Path, default=pathlib.Path("./runs/pretokenized-35b"))
    parser.add_argument("--dataset-repo", type=str, default="PandacatAI/clinarc-training-full")
    parser.add_argument("--fallback-dataset-repo", type=str, default="PandacatAI/clinarc-training-cleared")
    parser.add_argument("--target-model-repo", type=str, default="PandacatAI/clinarc-slm-35b-a3b-v1")
    parser.add_argument("--base-model", type=str, default="Qwen/Qwen4-35B-A3B-FP8")
    parser.add_argument("--max-train-rows", type=int, default=30000)
    parser.add_argument("--max-seq-length", type=int, default=4096)
    parser.add_argument("--grpo-rows", type=int, default=240)
    parser.add_argument("--workers", type=int, default=max(2, (os.cpu_count() or 4) - 1))
    parser.add_argument("--push", action="store_true", default=True)
    parser.add_argument("--no-push", dest="push", action="store_false")
    args = parser.parse_args()

    t0 = time.monotonic()
    hf_token = os.environ.get("HF_TOKEN", "").strip()
    if not hf_token:
        raise RuntimeError("HF_TOKEN environment variable is required.")

    from datasets import load_dataset
    from huggingface_hub import HfApi
    from transformers import AutoTokenizer
    import zstandard as zstd

    args.out_dir.mkdir(parents=True, exist_ok=True)
    api = HfApi(token=hf_token)
    active_ds = _m.resolve_dataset_repo(api, args.dataset_repo, args.fallback_dataset_repo)

    _m.log(f"[Prepack] Downloading dataset {active_ds} + lightweight tokenizer {args.base_model}...")
    tok = AutoTokenizer.from_pretrained(args.base_model, trust_remote_code=True, token=hf_token)
    raw_ds = load_dataset(active_ds, token=hf_token)

    raw_train = [
        {
            "task": ex["task"],
            "studyId": ex.get("studyId", ""),
            "messages": json.loads(ex["messages_json"]),
        }
        for ex in raw_ds["train"]
    ]
    sampled = _m.stratified_sample_sft(raw_train, max_total_rows=args.max_train_rows)

    chunk_size = 500
    chunks = [sampled[i : i + chunk_size] for i in range(0, len(sampled), chunk_size)]
    _m.log(f"[Prepack] Parallel tokenizing {len(sampled)} rows across {args.workers} CPU workers...")

    kept = 0
    skipped = 0
    zst_path = args.out_dir / "sft_tokenized_train.jsonl.zst"
    cctx = zstd.ZstdCompressor(level=5, threads=-1)
    with zst_path.open("wb") as raw_fout, cctx.stream_writer(raw_fout) as zout:
        with cf.ProcessPoolExecutor(
            max_workers=args.workers,
            initializer=_init_tok_worker,
            initargs=(args.base_model, hf_token, args.max_seq_length),
        ) as pool:
            for lines, sk in pool.map(_encode_batch, chunks):
                skipped += sk
                kept += len(lines)
                if lines:
                    zout.write(("\n".join(lines) + "\n").encode("utf-8"))

    # Build GRPO pool + blind_rows
    rng = random.Random(2026)
    shuffled = list(raw_train)
    rng.shuffle(shuffled)
    grpo_pool: list[dict[str, Any]] = []
    for ex in shuffled:
        msgs = ex["messages"]
        if len(msgs) < 3 or len(msgs[1].get("content", "")) > 3200:
            continue
        try:
            target = json.loads(msgs[2]["content"])
        except Exception:
            continue
        task = str(ex["task"])
        mode = (
            "EXTRACT_POS"
            if task.endswith("_EXTRACT")
            else "EXTRACT_EMPTY"
            if "EXTRACT_EMPTY" in task
            else "TRISTATE"
        )
        grpo_pool.append(
            {
                "prompt": _m.render_chat_text(tok, msgs[:2], add_generation_prompt=True),
                "source_text": msgs[1]["content"],
                "mode": mode,
                "expected_status": target.get("status", mode),
                "is_degraded": "PARSE_DEGRADED" in msgs[1]["content"],
            }
        )
        if len(grpo_pool) >= args.grpo_rows:
            break

    blind_split = "blind_test" if "blind_test" in raw_ds else ("test" if "test" in raw_ds else None)
    blind_rows = [
        {
            "task": ex["task"],
            "studyId": ex.get("studyId", ""),
            "messages": json.loads(ex["messages_json"]),
        }
        for ex in (raw_ds[blind_split] if blind_split else [])
    ][:200]

    (args.out_dir / "grpo_pool.json").write_text(json.dumps(grpo_pool), encoding="utf-8")
    (args.out_dir / "blind_rows.json").write_text(json.dumps(blind_rows), encoding="utf-8")
    manifest = {
        "source_dataset": active_ds,
        "tokenizer_model": args.base_model,
        "max_seq_length": args.max_seq_length,
        "kept_sft_rows": kept,
        "skipped_over_len": skipped,
        "grpo_rows": len(grpo_pool),
        "blind_rows": len(blind_rows),
        "packed_at_utc": datetime.now(timezone.utc).isoformat(),
        "elapsed_sec": round(time.monotonic() - t0, 2),
    }
    (args.out_dir / "prepack_manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    _m.log(f"[Prepack] Done in {manifest['elapsed_sec']}s: kept={kept}, size={zst_path.stat().st_size / 1e6:.2f} MB")

    if args.push:
        api.create_repo(repo_id=args.target_model_repo, repo_type="model", private=True, exist_ok=True)
        api.upload_folder(
            folder_path=str(args.out_dir),
            path_in_repo="pretokenized",
            repo_id=args.target_model_repo,
            repo_type="model",
            commit_message=f"Upload pre-tokenized Qwen4 SFT/GRPO pack ({kept} rows, max_len={args.max_seq_length})",
        )
        _m.log(f"[Prepack] Uploaded to {args.target_model_repo}/pretokenized (GPU will boot straight into training!)")


if __name__ == "__main__":
    import sys as _freeze_sys, pathlib as _freeze_pl
    _freeze_sys.path.insert(0, str(_freeze_pl.Path(__file__).resolve().parents[1]))
    try:
        from freeze_guard import exit_if_frozen as _exit_if_frozen
    except ImportError:
        _freeze_sys.exit("[SLM FREEZE] freeze_guard.py not found next to this bundle; refusing to start. See training/clinarc-slm/FROZEN.")
    _exit_if_frozen("07a_prepack_qwen4_dataset_zero_gpu.py")
    main()
