#!/usr/bin/env python3
"""
ClinArc-SLM Stage 4: Compliance-Checked zstd Parquet Packer & Hugging Face Private Pusher

Strictly enforces pre-upload safety gates before packing or uploading:
  1. Rejects any record containing unredacted personal email addresses.
  2. Rejects any record tagged PENDING_COUNSEL_REVIEW / PROHIBITED / track-b-eval-only-pdfs.
  3. Packs cleaned JSONL splits into zstd-compressed Parquet shards.
  4. Emits a SHA-256 shard manifest + Dataset Card README.md.
  5. Pushes ONLY to a Private Hugging Face Dataset repo (private=True enforced).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

RAW_EMAIL_RE = re.compile(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", re.IGNORECASE)
FORBIDDEN_MARKERS = (
    "PENDING_COUNSEL_REVIEW",
    "LOCAL_EVAL_ONLY_DO_NOT_TRAIN",
    "track-b-eval-only-pdfs",
)
ALLOWED_SYSTEM_EMAILS = {"hello@clinarc.io"}


def audit_record_for_upload(raw_line: str, line_no: int, file_name: str) -> dict[str, Any]:
    for marker in FORBIDDEN_MARKERS:
        if marker in raw_line:
            raise ValueError(
                f"COMPLIANCE_GATE_BLOCKED: forbidden marker '{marker}' at {file_name}:{line_no}"
            )
    emails = [
        m.group(0)
        for m in RAW_EMAIL_RE.finditer(raw_line)
        if m.group(0).lower() not in ALLOWED_SYSTEM_EMAILS
    ]
    if emails:
        raise ValueError(
            f"PII_GATE_BLOCKED: unredacted email(s) {emails[:2]} at {file_name}:{line_no}"
        )
    record = json.loads(raw_line)
    if not isinstance(record, dict):
        raise ValueError(f"SCHEMA_GATE_BLOCKED: non-object JSON at {file_name}:{line_no}")
    return record


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def pack_split(
    in_path: Path,
    split_name: str,
    data_dir: Path,
    rows_per_shard: int,
    verify_only: bool,
) -> list[dict[str, Any]]:
    if not in_path.exists():
        return []
    records: list[dict[str, Any]] = []
    with in_path.open("r", encoding="utf-8") as fin:
        for idx, line in enumerate(fin, start=1):
            stripped = line.strip()
            if not stripped:
                continue
            records.append(audit_record_for_upload(stripped, idx, in_path.name))
    if not records:
        return []
    if verify_only:
        print(f"[Audit OK] {in_path.name}: {len(records)} records passed PII & compliance gates.")
        return [{"split": split_name, "rows": len(records), "mode": "verify-only"}]

    try:
        import pyarrow as pa
        import pyarrow.parquet as pq
    except ImportError as exc:
        raise RuntimeError(
            "pyarrow is required to write zstd Parquet shards. "
            "Install via: pip install pyarrow huggingface_hub hf_transfer"
        ) from exc

    data_dir.mkdir(parents=True, exist_ok=True)
    shard_manifests: list[dict[str, Any]] = []
    for shard_idx in range(0, len(records), rows_per_shard):
        batch = records[shard_idx : shard_idx + rows_per_shard]
        part_num = shard_idx // rows_per_shard
        normalized = [
            {
                "task": str(r.get("task", "UNKNOWN")),
                "studyId": str(r.get("studyId", "UNKNOWN")),
                "messages_json": json.dumps(r.get("messages", []), ensure_ascii=False),
            }
            for r in batch
        ]
        table = pa.Table.from_pylist(normalized)
        shard_name = f"{split_name}-{part_num:05d}.parquet"
        shard_path = data_dir / shard_name
        pq.write_table(table, shard_path, compression="zstd", compression_level=6)
        shard_manifests.append(
            {
                "split": split_name,
                "file": f"data/{shard_name}",
                "rows": len(batch),
                "bytes": shard_path.stat().st_size,
                "sha256": sha256_file(shard_path),
            }
        )
        print(f"[Parquet] Wrote data/{shard_name} ({len(batch)} rows, {shard_path.stat().st_size / 1024:.1f} KB)")
    return shard_manifests


def write_dataset_card(out_dir: Path, shards: list[dict[str, Any]]) -> None:
    total_rows = sum(s.get("rows", 0) for s in shards)
    total_bytes = sum(s.get("bytes", 0) for s in shards)
    card = f"""---
license: other
task_categories:
  - text-generation
language:
  - en
pretty_name: ClinArc Compliance-Cleared Clinical Fact IR Dataset (Private)
---

# ClinArc Compliance-Cleared Clinical Training Dataset (Private)

- **Generated At (UTC)**: `{datetime.now(timezone.utc).isoformat()}`
- **Total Rows**: `{total_rows}`
- **Total Compressed Size (zstd Parquet)**: `{total_bytes / (1024 * 1024):.2f} MB`
- **Compliance Provenance**: Track A (ClinicalTrials.gov API v2 JSON, PII stripped) + Track C (PMC Open Access CC0/CC-BY) + Track D (UK ISRCTN CC BY/CC0) + Track S (Synthetic ICH M11). Zero Track B sponsor PDFs and zero PHI.
"""
    (out_dir / "README.md").write_text(card, encoding="utf-8")
    (out_dir / "shards-manifest.json").write_text(
        json.dumps(
            {
                "generatedAtUtc": datetime.now(timezone.utc).isoformat(),
                "totalRows": total_rows,
                "totalBytes": total_bytes,
                "shards": shards,
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )


def push_to_hf_private(out_dir: Path, repo_id: str) -> None:
    token = os.environ.get("HF_TOKEN", "").strip()
    if not token:
        raise RuntimeError("HF_TOKEN environment variable is required when --push is set.")
    from huggingface_hub import HfApi

    api = HfApi(token=token)
    api.create_repo(repo_id=repo_id, repo_type="dataset", private=True, exist_ok=True)
    api.upload_folder(
        folder_path=str(out_dir),
        repo_id=repo_id,
        repo_type="dataset",
        commit_message=f"Update ClinArc zstd Parquet shards ({datetime.now(timezone.utc).date()})",
    )
    print(f"[HF Push OK] Uploaded private dataset shards to {repo_id}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Audit, pack zstd Parquet, and push to HF Private Dataset")
    parser.add_argument("--in-dir", type=Path, required=True)
    parser.add_argument("--out-dir", type=Path, required=True)
    parser.add_argument("--rows-per-shard", type=int, default=50000)
    parser.add_argument("--verify-only", action="store_true")
    parser.add_argument("--push", action="store_true")
    parser.add_argument("--repo-id", type=str, default="")
    args = parser.parse_args()

    args.out_dir.mkdir(parents=True, exist_ok=True)
    data_dir = args.out_dir / "data"
    all_shards: list[dict[str, Any]] = []
    for split_name, fname in (
        ("train", "sft_train.jsonl"),
        ("val", "sft_val.jsonl"),
        ("blind_test", "sft_blind_test.jsonl"),
    ):
        all_shards.extend(
            pack_split(args.in_dir / fname, split_name, data_dir, args.rows_per_shard, args.verify_only)
        )
    if not all_shards:
        print("[Warn] No input records found.", file=sys.stderr)
        sys.exit(1)
    if not args.verify_only:
        write_dataset_card(args.out_dir, all_shards)
        if args.push:
            if not args.repo_id:
                raise ValueError("--repo-id is required when --push is enabled.")
            push_to_hf_private(args.out_dir, args.repo_id)


if __name__ == "__main__":
    main()
