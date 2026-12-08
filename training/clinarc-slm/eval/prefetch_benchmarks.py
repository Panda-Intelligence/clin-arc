#!/usr/bin/env python3
"""
Prefetches and materializes the 5 external benchmarks into compact local JSON/JSONL files
under `data/eval-cache/` and cleans temporary HuggingFace cache shards to preserve Mac SSD space.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import shutil
import ssl
import sys
import types
from typing import Any

# Shim `truststore` to return an OpenSSL + certifi SSLContext so macOS sandboxed Python
# never invokes Security.framework `SecTrust` (`OSStatus -26276`) inside `httpcore2`.
try:
    import certifi  # type: ignore

    _CA_PATH = certifi.where()
    os.environ["SSL_CERT_FILE"] = _CA_PATH
    os.environ["REQUESTS_CA_BUNDLE"] = _CA_PATH
    os.environ["CURL_CA_BUNDLE"] = _CA_PATH
    _orig_create_ctx = ssl.create_default_context

    def _certifi_ssl_context(
        purpose: Any = ssl.Purpose.SERVER_AUTH,
        *,
        cafile: Any = None,
        capath: Any = None,
        cadata: Any = None,
    ) -> ssl.SSLContext:
        return _orig_create_ctx(purpose=purpose, cafile=cafile or _CA_PATH, capath=capath, cadata=cadata)

    ssl.create_default_context = _certifi_ssl_context  # type: ignore[assignment]
    ssl._create_default_https_context = _certifi_ssl_context  # type: ignore[attr-defined]

    _shim_ts = types.ModuleType("truststore")
    _shim_ts.SSLContext = lambda *args, **kwargs: _orig_create_ctx(cafile=_CA_PATH)  # type: ignore[attr-defined]
    _shim_ts.inject_into_ssl = lambda *args, **kwargs: None  # type: ignore[attr-defined]
    _shim_ts.extract_from_ssl = lambda *args, **kwargs: None  # type: ignore[attr-defined]
    sys.modules["truststore"] = _shim_ts
except ImportError:
    pass


def prefetch_all(cache_dir: Path, tmp_hf_cache: Path) -> dict[str, Any]:
    cache_dir.mkdir(parents=True, exist_ok=True)
    summary: dict[str, Any] = {}

    from datasets import get_dataset_config_names, load_dataset  # type: ignore
    from huggingface_hub import hf_hub_download  # type: ignore

    # 1. LongHealth (`benchmark_v5.json`)
    lh_out = cache_dir / "longhealth_benchmark_v5.json"
    if not lh_out.exists() or lh_out.stat().st_size < 1000:
        for repo_id, filename in (
            ("kbressem/LongHealth", "benchmark_v5.json"),
            ("kbressem/LongHealth", "data/benchmark_v5.json"),
            ("TruhnLab/LongHealth", "benchmark_v5.json"),
        ):
            try:
                dl_path = Path(
                    hf_hub_download(repo_id=repo_id, filename=filename, repo_type="dataset")
                )
                shutil.copy2(dl_path, lh_out)
                break
            except Exception:
                continue
    if lh_out.exists() and lh_out.stat().st_size >= 1000:
        lh_obj = json.loads(lh_out.read_text(encoding="utf-8"))
        summary["longhealth_patients"] = len(lh_obj)
    else:
        summary["longhealth_patients"] = 0
    print(f"[Prefetch 1/5] LongHealth ready: {summary['longhealth_patients']} patients", flush=True)

    # 2. MedHallu (`pqa_labeled` 1,000 human-annotated pairs -> 2,000 twin prompts)
    mh_out = cache_dir / "medhallu.jsonl"
    if not mh_out.exists() or mh_out.stat().st_size < 1000:
        ds_mh = load_dataset("UTAustin-AIHealth/MedHallu", "pqa_labeled")
        split_k = "train" if "train" in ds_mh else list(ds_mh.keys())[0]
        with mh_out.open("w", encoding="utf-8") as fout:
            for r in ds_mh[split_k]:
                fout.write(json.dumps(dict(r), ensure_ascii=False) + "\n")
    summary["medhallu_rows"] = sum(1 for _ in mh_out.open("r", encoding="utf-8"))
    print(f"[Prefetch 2/5] MedHallu ready: {summary['medhallu_rows']} base QA pairs", flush=True)

    # 3. LAB-Bench pure-text clinical/protocol subsets (`LitQA2`, `ProtocolQA`, `SuppQA`, `DbQA`)
    lb_out = cache_dir / "lab_bench.jsonl"
    if not lb_out.exists() or lb_out.stat().st_size < 1000:
        written_lb = 0
        with lb_out.open("w", encoding="utf-8") as fout:
            for sub in ("LitQA2", "ProtocolQA", "SuppQA", "DbQA"):
                ds_sub = load_dataset("futurehouse/lab-bench", sub)
                split_k = "train" if "train" in ds_sub else list(ds_sub.keys())[0]
                for r in ds_sub[split_k]:
                    row_dict = dict(r)
                    clean_row = {
                        k: v
                        for k, v in row_dict.items()
                        if isinstance(v, (str, int, float, bool, list, dict)) or v is None
                    }
                    clean_row["subtask"] = sub
                    fout.write(json.dumps(clean_row, ensure_ascii=False) + "\n")
                    written_lb += 1
        summary["lab_bench_rows"] = written_lb
    else:
        summary["lab_bench_rows"] = sum(1 for _ in lb_out.open("r", encoding="utf-8"))
    print(f"[Prefetch 3/5] LAB-Bench ready: {summary['lab_bench_rows']} items", flush=True)

    # 4. IFBench / IFEval
    if_out = cache_dir / "ifbench.jsonl"
    if not if_out.exists() or if_out.stat().st_size < 1000:
        rows_if: list[dict[str, Any]] = []
        try:
            import ifbench  # type: ignore

            src_p = Path(ifbench.data_path())
            rows_if = [
                json.loads(ln) for ln in src_p.read_text(encoding="utf-8").splitlines() if ln.strip()
            ]
        except Exception:
            for repo_id in ("allenai/IFBench_test", "google/IFEval"):
                try:
                    ds_if = load_dataset(repo_id)
                    split_k = "train" if "train" in ds_if else list(ds_if.keys())[0]
                    rows_if = [dict(r) for r in ds_if[split_k]]
                    if rows_if:
                        break
                except Exception:
                    continue
        with if_out.open("w", encoding="utf-8") as fout:
            for r in rows_if:
                fout.write(json.dumps(r, ensure_ascii=False) + "\n")
    summary["ifbench_rows"] = sum(1 for _ in if_out.open("r", encoding="utf-8"))
    print(f"[Prefetch 4/5] IFBench ready: {summary['ifbench_rows']} items", flush=True)

    # 5. TrialPanorama Benchmark (all generative/classification test splits, skipping pure IR `study_search`)
    tp_out = cache_dir / "trial_panorama.jsonl"
    if not tp_out.exists() or tp_out.stat().st_size < 1000:
        written_tp = 0
        with tp_out.open("w", encoding="utf-8") as fout:
            for repo_id in (
                "TrialPanorama/TrialPanorama-benchmark",
                "zifeng-ai/TrialPanorama-benchmark",
            ):
                try:
                    configs = get_dataset_config_names(repo_id)
                except Exception:
                    continue
                target_cfgs = [c for c in (configs or ["default"]) if "search" not in c.lower()]
                for cfg in target_cfgs:
                    try:
                        ds_tp = (
                            load_dataset(repo_id, cfg, split="test")
                            if cfg != "default"
                            else load_dataset(repo_id, split="test")
                        )
                    except Exception:
                        continue
                    for r in ds_tp:
                        row_dict = dict(r)
                        if "search" in str(row_dict.get("task") or "").lower():
                            continue
                        row_dict.setdefault("task", cfg)
                        fout.write(json.dumps(row_dict, ensure_ascii=False) + "\n")
                        written_tp += 1
                if written_tp > 0:
                    break
        summary["trial_panorama_rows"] = written_tp
    else:
        summary["trial_panorama_rows"] = sum(
            1 for ln in tp_out.read_text(encoding="utf-8", errors="replace").split("\n") if ln.strip()
        )
    print(f"[Prefetch 5/5] TrialPanorama ready: {summary['trial_panorama_rows']} items", flush=True)

    if tmp_hf_cache.exists():
        shutil.rmtree(tmp_hf_cache, ignore_errors=True)

    return summary


def main() -> None:
    parser = argparse.ArgumentParser(description="Prefetch external benchmarks into data/eval-cache/")
    parser.add_argument("--cache-dir", type=Path, required=True)
    parser.add_argument("--tmp-hf-cache", type=Path, default=Path("/tmp/clinarc-hf-cache"))
    args = parser.parse_args()
    res = prefetch_all(args.cache_dir, args.tmp_hf_cache)
    print(json.dumps(res, indent=2, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
