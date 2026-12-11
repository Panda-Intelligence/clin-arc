#!/usr/bin/env python3
"""
ClinArc-SLM Stage 7: Enterprise Qwen/Qwen4-35B-A3B Single-GPU Trainer (Hostinger RTX PRO 6000 96GB / A100 / H100)

Reviewed & Hardened for Zero Wasted GPU Minutes + Multi-Tier Non-Blocking Backups:
  1. Smart Single-GPU Engram Placement (`_build_qwen4_single_gpu_device_map`):
     - Bypasses upstream `transformers/integrations/accelerate.py:867` single-GPU `next_device in gpus` bug so all
       40 Transformer/MoE layers + `lm_head` (~65.2 GiB BF16 or ~35.2 GiB FP8) reside natively on `cuda:0` with ZERO
       `meta` tensors and ZERO `AlignDevicesHook`s, while the frozen 38.2 GiB `Qwen4MoeTextNGramEmbedding` table stays
       pinned in Host RAM on >=64 GB RAM servers (or on GPU when Host RAM < 64 GB + 96 GB VRAM).
  2. Instant Boot via Pre-Tokenized Pack + 16-Core Parallel Fallback: Pulls `pretokenized/` from HF in ~3s if prepared
     offline by `07a_prepack_qwen4_dataset_zero_gpu.py`; otherwise parallel-tokenizes across all CPU cores BEFORE model load.
  3. Non-Blocking Async Multi-Slot Checkpoints (`AsyncCheckpointBackupManager`):
     - Hard-link/copy snapshots checkpoint files in <50ms so GPU training NEVER pauses during network uploads.
     - Dual cadence trigger: saves every `--save-steps 100` OR `--backup-interval-minutes 20` (whichever hits first).
     - Three isolated remote slots on HF Private (`PandacatAI/clinarc-slm-35b-a3b-v1`):
       * `latest-checkpoint/` (rolling full resumable state)
       * `best-loss-checkpoint/` (NaN-guarded lowest EMA loss adapter — immune to late MoE router spikes)
       * `milestones/step-XXXXX/` (immutable every-500-step archive)
     - Optional dual-cloud mirror to Cloudflare R2 (`s3://clinarc-eval-archive-eu/checkpoints/clinarc-35b/`) if R2 env vars exist.
  4. Cross-Machine Auto-Resume & `SIGTERM` Emergency Rescue: Pulls `latest-checkpoint/` automatically on fresh boot if
     `--resume` is set, and catches `SIGTERM`/`SIGINT` (e.g. Hostinger credit expiry) to flush weights before shutdown.
"""
from __future__ import annotations

import os
import pathlib as _early_pathlib


def _auto_configure_engram_offload() -> None:
    if "NGRAM_EMBEDDING_CPU_OFFLOAD" in os.environ:
        return
    try:
        meminfo = _early_pathlib.Path("/proc/meminfo")
        if meminfo.exists():
            for line in meminfo.read_text(encoding="utf-8").splitlines():
                if line.startswith("MemTotal:"):
                    ram_gb = int(line.split()[1]) / (1024 * 1024)
                    # On 32 GB Host RAM + 96 GB RTX PRO 6000 plans, keep frozen Engram in 96 GB VRAM (avoid CPU swap thrash)
                    os.environ["NGRAM_EMBEDDING_CPU_OFFLOAD"] = "0" if ram_gb < 64.0 else "1"
                    return
    except Exception:
        pass
    os.environ["NGRAM_EMBEDDING_CPU_OFFLOAD"] = "1"


_auto_configure_engram_offload()
os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")
os.environ.setdefault("HF_XET_HIGH_PERFORMANCE", "1")
os.environ.setdefault("HF_HUB_ENABLE_HF_TRANSFER", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

import argparse  # noqa: E402
import concurrent.futures as cf  # noqa: E402
import gc  # noqa: E402
import inspect  # noqa: E402
import json  # noqa: E402
import math  # noqa: E402
import pathlib  # noqa: E402
import random  # noqa: E402
import re  # noqa: E402
import shutil  # noqa: E402
import signal  # noqa: E402
import subprocess  # noqa: E402
import time  # noqa: E402
from collections import defaultdict  # noqa: E402
from datetime import datetime, timezone  # noqa: E402
from typing import Any  # noqa: E402

VALID_TRISTATES = {"CONFLICT", "NEEDS_HUMAN_VERIFICATION", "INSUFFICIENT_EVIDENCE", "NO_CONFLICT"}
RULE_ID_RE = re.compile(r"^CA-[A-Z0-9_-]{2,48}$")

try:
    from pathlib import Path as _Path
    import sys as _sys
    _ver_dir = str(_Path(__file__).resolve().parents[1] / "verifiers")
    if _ver_dir not in _sys.path:
        _sys.path.insert(0, _ver_dir)
    from clinarc_reward_oracle import is_verbatim_pdf_quote
except Exception:
    import unicodedata as _unicodedata

    def _norm_pdf_q(text: str, dehyp: bool = False) -> str:
        if not text:
            return ""
        s = text.replace("\u00ad", "")
        s = re.sub(r"[\u200b-\u200d\ufeff]", "", s)
        s = re.sub(r"\[PAGE\s+\d+\]", " ", s, flags=re.IGNORECASE)
        if dehyp:
            s = re.sub(r"([A-Za-z])-\s*\r?\n\s*([a-z])", r"\1\2", s)
        s = _unicodedata.normalize("NFKC", s)
        for a, b in (("\u2018", "'"), ("\u2019", "'"), ("\u2032", "'"), ("\u201c", '"'), ("\u201d", '"'),
                     ("\u2010", "-"), ("\u2011", "-"), ("\u2012", "-"), ("\u2013", "-"), ("\u2014", "-"),
                     ("\u2212", "-"), ("≥", ">="), ("≤", "<=")):
            s = s.replace(a, b)
        return re.sub(r"\s+", " ", s).strip()

    def is_verbatim_pdf_quote(quote: str, source: str):  # type: ignore[misc]
        if not isinstance(quote, str) or not isinstance(source, str):
            return False, "unmatched"
        qr = quote.strip()
        if len(qr) < 2:
            return False, "unmatched"
        if qr in source:
            return True, "raw"
        qn = _norm_pdf_q(qr, False)
        if len(qn) < 4:
            return False, "unmatched"
        if qn in _norm_pdf_q(source, False):
            return True, "pdf_ws_norm"
        qd = _norm_pdf_q(qr, True)
        if len(qd) >= 4 and qd in _norm_pdf_q(source, True):
            return True, "pdf_dehyphen_norm"
        return False, "unmatched"


QWEN4_ATTENTION_TARGETS = [
    "q_proj",
    "k_proj",
    "v_proj",
    "o_proj",
    "in_proj_qkvz",
    "in_proj_ba",
    "out_proj",
]
QWEN4_SHARED_EXPERT_TARGETS = (
    "shared_expert.gate_proj",
    "shared_expert.up_proj",
    "shared_expert.down_proj",
)
FROZEN_MODULE_KEYWORDS = ("visual", "vision", "engram", "ple_embedding", "ngram", "mtp", "experts")
LIGHTWEIGHT_ADAPTER_PATTERNS = (
    "adapter_model.safetensors",
    "adapter_model.bin",
    "adapter_config.json",
    "trainer_state.json",
    "training_heartbeat.json",
    "tokenizer.json",
    "tokenizer_config.json",
    "special_tokens_map.json",
    "chat_template.jinja",
)

_EMERGENCY_SHUTDOWN_SIGNAL: int | None = None
_PAR_TOK: Any = None
_PAR_MAX_LEN: int = 4096

import multiprocessing as mp
import sys
_DATA_PIPELINE_DIR = pathlib.Path(__file__).resolve().parent
if str(_DATA_PIPELINE_DIR) not in sys.path:
    sys.path.insert(0, str(_DATA_PIPELINE_DIR))
try:
    from clinarc_nextgen_data_and_rewards import (
        build_independent_redteam_eval_set,
        build_nextgen_biomed_and_scope_examples,
        check_promotion_gate,
        evaluate_redteam_predictions,
        filter_hard_grpo_candidates,
        filter_rows_by_license_ledger,
        load_biomedical_invariants,
        load_cleared_hf_biomed_supplements,
        load_license_ledger_policy,
        score_nextgen_enterprise_completion,
    )
    _HAS_NEXTGEN_V2 = True
except ImportError:
    _HAS_NEXTGEN_V2 = False

try:
    from clinarc_v3_pharma_supply_data import (
        V3_SUPPLY_SYSTEM_PROMPT,
        build_replay_augmented_grpo_pool,
        build_v3_independent_redteam_eval_set,
        build_v3_pharma_supply_examples,
        evaluate_v3_three_domain_redteam,
        make_v3_composite_reward_fn,
        partition_sft_grpo_zero_overlap,
        score_v3_three_domain_completion,
    )
    _HAS_NEXTGEN_V3 = True
except ImportError:
    _HAS_NEXTGEN_V3 = False


def _handle_termination_signal(signum: int, _frame: Any) -> None:
    global _EMERGENCY_SHUTDOWN_SIGNAL
    _EMERGENCY_SHUTDOWN_SIGNAL = signum
    print(f"\n[SIGNAL {signum}] Termination signal caught! Requesting immediate checkpoint flush & upload...", flush=True)


def log(msg: str) -> None:
    ts = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
    print(f"[{ts}] {msg}", flush=True)


def render_chat_text(tok: Any, messages: list[dict[str, str]], add_generation_prompt: bool) -> str:
    for kwargs in (
        {"enable_thinking": False, "reasoning_effort": "off"},
        {"enable_thinking": False},
        {},
    ):
        try:
            return tok.apply_chat_template(
                messages,
                tokenize=False,
                add_generation_prompt=add_generation_prompt,
                **kwargs,
            )
        except TypeError:
            continue
    raise RuntimeError("Tokenizer failed apply_chat_template on all fallbacks.")


def encode_chat_ids(tok: Any, messages: list[dict[str, str]], add_generation_prompt: bool) -> list[int]:
    for kwargs in (
        {"enable_thinking": False, "reasoning_effort": "off"},
        {"enable_thinking": False},
        {},
    ):
        try:
            out = tok.apply_chat_template(
                messages,
                tokenize=True,
                add_generation_prompt=add_generation_prompt,
                **kwargs,
            )
            if hasattr(out, "input_ids"):
                ids = out.input_ids
                return ids[0].tolist() if hasattr(ids[0], "tolist") else list(ids[0] if isinstance(ids[0], list) else ids)
            if isinstance(out, dict) and "input_ids" in out:
                ids = out["input_ids"]
                return list(ids[0]) if ids and isinstance(ids[0], list) else list(ids)
            return list(out)
        except TypeError:
            continue
    text = render_chat_text(tok, messages, add_generation_prompt)
    return list(tok.encode(text, add_special_tokens=False))


def resolve_dataset_repo(api: Any, preferred: str, fallback: str) -> str:
    for repo in (preferred, fallback):
        if not repo:
            continue
        try:
            info = api.dataset_info(repo)
            siblings = [s.rfilename for s in (info.siblings or [])]
            if any(name.endswith(".parquet") or name.endswith(".jsonl") for name in siblings):
                log(f"Selected verified dataset repo: {repo} ({len(siblings)} files)")
                return repo
        except Exception as exc:
            log(f"Dataset repo {repo} not ready yet ({type(exc).__name__}); checking fallback...")
    raise RuntimeError(f"Neither {preferred} nor {fallback} is accessible with valid shards.")


def stratified_sample_sft(
    rows: list[dict[str, Any]],
    max_total_rows: int,
    empty_cap_ratio: float = 0.12,
    seed: int = 2026,
) -> list[dict[str, Any]]:
    rng = random.Random(seed)
    by_task: dict[str, list[dict[str, Any]]] = defaultdict(list)
    empty_rows: list[dict[str, Any]] = []

    for r in rows:
        task = str(r.get("task", "UNKNOWN"))
        if "EXTRACT_EMPTY" in task:
            empty_rows.append(r)
        else:
            by_task[task].append(r)

    for bucket in by_task.values():
        rng.shuffle(bucket)
    rng.shuffle(empty_rows)

    max_empty = int(max_total_rows * empty_cap_ratio)
    selected_empty = empty_rows[:max_empty]
    non_empty_budget = max(1, max_total_rows - len(selected_empty))

    tasks = sorted(by_task.keys())
    per_task_quota = max(1, non_empty_budget // max(1, len(tasks)))
    selected: list[dict[str, Any]] = []
    leftovers: list[dict[str, Any]] = []

    for t in tasks:
        bucket = by_task[t]
        selected.extend(bucket[:per_task_quota])
        leftovers.extend(bucket[per_task_quota:])

    if len(selected) < non_empty_budget and leftovers:
        rng.shuffle(leftovers)
        selected.extend(leftovers[: non_empty_budget - len(selected)])

    combined = selected + selected_empty
    rng.shuffle(combined)
    log(
        f"Stratified sample ready: {len(combined)} rows across {len(tasks)} non-empty tasks "
        f"+ {len(selected_empty)} EXTRACT_EMPTY ({len(selected_empty) / max(1, len(combined)):.1%})"
    )
    return combined


def _init_par_tok(base_model: str, hf_token: str, max_seq_length: int) -> None:
    global _PAR_TOK, _PAR_MAX_LEN
    signal.signal(signal.SIGTERM, signal.SIG_DFL)
    signal.signal(signal.SIGINT, signal.SIG_DFL)
    from transformers import AutoTokenizer

    _PAR_TOK = AutoTokenizer.from_pretrained(base_model, trust_remote_code=True, token=hf_token)
    _PAR_MAX_LEN = max_seq_length


def _par_encode_chunk(chunk: list[dict[str, Any]]) -> tuple[list[str], int]:
    lines: list[str] = []
    skipped = 0
    for ex in chunk:
        msgs = ex.get("messages", [])
        if len(msgs) < 3 or msgs[-1].get("role") != "assistant":
            skipped += 1
            continue
        prompt_ids = encode_chat_ids(_PAR_TOK, msgs[:-1], add_generation_prompt=True)
        full_ids = encode_chat_ids(_PAR_TOK, msgs, add_generation_prompt=False)
        if len(full_ids) > _PAR_MAX_LEN or len(full_ids) <= len(prompt_ids):
            skipped += 1
            continue
        labels = ([-100] * len(prompt_ids)) + full_ids[len(prompt_ids) :]
        lines.append(
            json.dumps(
                {
                    "input_ids": full_ids,
                    "attention_mask": [1] * len(full_ids),
                    "labels": labels,
                }
            )
        )
    return lines, skipped


def try_fetch_pretokenized_pack(
    api: Any,
    model_out_repo: str,
    hf_token: str,
    work_dir: pathlib.Path,
    expected_max_seq: int,
) -> tuple[pathlib.Path, list[dict[str, Any]], list[dict[str, Any]]] | None:
    try:
        from huggingface_hub import snapshot_download
        import zstandard as zstd

        info = api.model_info(model_out_repo)
        siblings = {s.rfilename for s in (info.siblings or [])}
        if "pretokenized/sft_tokenized_train.jsonl.zst" not in siblings:
            return None

        local_pack = pathlib.Path(
            snapshot_download(
                repo_id=model_out_repo,
                repo_type="model",
                allow_patterns=["pretokenized/*"],
                local_dir=str(work_dir / "_remote_prepack"),
                token=hf_token,
            )
        ) / "pretokenized"
        manifest = json.loads((local_pack / "prepack_manifest.json").read_text(encoding="utf-8"))
        if int(manifest.get("max_seq_length", 0)) != expected_max_seq:
            log(f"Remote prepack max_seq_length={manifest.get('max_seq_length')} != {expected_max_seq}; re-tokenizing.")
            return None

        sft_jsonl = work_dir / "sft_tokenized_train.jsonl"
        dctx = zstd.ZstdDecompressor()
        with (local_pack / "sft_tokenized_train.jsonl.zst").open("rb") as fin, sft_jsonl.open("wb") as fout:
            dctx.copy_stream(fin, fout)

        grpo_pool = json.loads((local_pack / "grpo_pool.json").read_text(encoding="utf-8"))
        blind_rows = json.loads((local_pack / "blind_rows.json").read_text(encoding="utf-8"))
        log(
            f"Loaded zero-GPU pretokenized pack ({manifest.get('kept_sft_rows')} SFT rows, "
            f"{len(grpo_pool)} GRPO rows) in fast-boot mode!"
        )
        return sft_jsonl, grpo_pool, blind_rows
    except Exception as exc:
        log(f"No usable remote pretokenized pack ({exc}); proceeding with local parallel tokenization.")
        return None


def prepare_tokenized_splits_on_disk(
    api: Any,
    model_out_repo: str,
    dataset_repo: str,
    base_model: str,
    hf_token: str,
    work_dir: pathlib.Path,
    max_train_rows: int,
    max_seq_length: int,
    grpo_rows: int,
) -> tuple[pathlib.Path, list[dict[str, Any]], list[dict[str, Any]]]:
    cached_sft = work_dir / "sft_tokenized_train.jsonl"
    cached_grpo = work_dir / "grpo_pool.json"
    cached_blind = work_dir / "blind_rows.json"
    if cached_sft.exists() and cached_sft.stat().st_size > 1024 and cached_grpo.exists() and cached_blind.exists():
        log(f"Reusing existing local tokenized cache at {cached_sft}")
        return (
            cached_sft,
            json.loads(cached_grpo.read_text(encoding="utf-8")),
            json.loads(cached_blind.read_text(encoding="utf-8")),
        )

    prepacked = try_fetch_pretokenized_pack(api, model_out_repo, hf_token, work_dir, max_seq_length)
    if prepacked is not None:
        return prepacked

    import multiprocessing as mp
    from datasets import load_dataset
    from transformers import AutoTokenizer

    t0 = time.monotonic()
    log(f"Loading reference tokenizer from {base_model} (trust_remote_code=True)...")
    tok = AutoTokenizer.from_pretrained(base_model, trust_remote_code=True, token=hf_token)

    raw_ds = load_dataset(dataset_repo, token=hf_token)
    raw_train = [
        {
            "task": ex["task"],
            "studyId": ex.get("studyId", ""),
            "messages": json.loads(ex["messages_json"]),
        }
        for ex in raw_ds["train"]
    ]
    sampled_train = stratified_sample_sft(raw_train, max_total_rows=max_train_rows)

    workers = min(16, max(2, (os.cpu_count() or 4) - 1))
    chunks = [sampled_train[i : i + 500] for i in range(0, len(sampled_train), 500)]
    log(f"Parallel-tokenizing {len(sampled_train)} examples across {workers} CPU cores...")

    kept = 0
    skipped_len = 0
    with cached_sft.open("w", encoding="utf-8") as fout:
        with cf.ProcessPoolExecutor(
            max_workers=workers,
            initializer=_init_par_tok,
            initargs=(base_model, hf_token, max_seq_length),
        ) as pool:
            for lines, sk in pool.map(_par_encode_chunk, chunks):
                skipped_len += sk
                kept += len(lines)
                if lines:
                    fout.write("\n".join(lines) + "\n")

    if kept == 0:
        raise RuntimeError(f"Zero SFT conversations fit max_seq_length={max_seq_length}; increase --max-seq-length.")
    log(
        f"Wrote {kept} response-masked tokenized SFT examples in {time.monotonic() - t0:.1f}s "
        f"(skipped_over_len={skipped_len})."
    )

    rng = random.Random(2026)
    shuffled_for_grpo = list(raw_train)
    rng.shuffle(shuffled_for_grpo)
    grpo_pool: list[dict[str, Any]] = []
    for ex in shuffled_for_grpo:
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
                "prompt": render_chat_text(tok, msgs[:2], add_generation_prompt=True),
                "source_text": msgs[1]["content"],
                "mode": mode,
                "expected_status": target.get("status", mode),
                "is_degraded": "PARSE_DEGRADED" in msgs[1]["content"],
            }
        )
        if len(grpo_pool) >= grpo_rows:
            break

    blind_split = "blind_test" if "blind_test" in raw_ds else ("test" if "test" in raw_ds else None)
    blind_rows: list[dict[str, Any]] = [
        {
            "task": ex["task"],
            "studyId": ex.get("studyId", ""),
            "messages": json.loads(ex["messages_json"]),
        }
        for ex in (raw_ds[blind_split] if blind_split else [])
    ][:200]

    cached_grpo.write_text(json.dumps(grpo_pool), encoding="utf-8")
    cached_blind.write_text(json.dumps(blind_rows), encoding="utf-8")

    del raw_ds, raw_train, sampled_train, shuffled_for_grpo, tok
    gc.collect()
    return cached_sft, grpo_pool, blind_rows


class AsyncCheckpointBackupManager:
    def __init__(
        self,
        api: Any,
        repo_id: str,
        staging_root: pathlib.Path,
        milestone_steps: int = 500,
        run_tag: str | None = None,
    ) -> None:
        self.api = api
        self.repo_id = repo_id
        self.staging_root = staging_root
        self.milestone_steps = milestone_steps
        self.run_tag = run_tag.strip() if run_tag else None
        self.staging_root.mkdir(parents=True, exist_ok=True)
        self.executor = cf.ThreadPoolExecutor(max_workers=1, thread_name_prefix="clinarc-ckpt-sync")
        self.futures: list[cf.Future[None]] = []
        self.best_loss: float = float("inf")

        self.r2_endpoint = os.environ.get("R2_ENDPOINT", "").strip()
        self.r2_bucket = os.environ.get("R2_BUCKET", "clinarc-eval-archive-eu").strip()
        self.r2_enabled = bool(
            self.r2_endpoint
            and (os.environ.get("AWS_ACCESS_KEY_ID") or os.environ.get("R2_ACCESS_KEY_ID"))
        )

    def _stage_directory(self, src_dir: pathlib.Path, dst_dir: pathlib.Path, full_state: bool) -> None:
        if dst_dir.exists():
            shutil.rmtree(dst_dir, ignore_errors=True)
        dst_dir.mkdir(parents=True, exist_ok=True)
        for item in src_dir.iterdir():
            if not item.is_file():
                continue
            if not full_state and item.name not in LIGHTWEIGHT_ADAPTER_PATTERNS:
                continue
            target = dst_dir / item.name
            try:
                os.link(item, target)
            except OSError:
                shutil.copy2(item, target)

    def _mirror_to_r2_if_configured(self, staged_dir: pathlib.Path, tag: str) -> None:
        if not self.r2_enabled or not shutil.which("aws"):
            return
        try:
            archive_file = self.staging_root / f"{tag}.tar.zst"
            subprocess.run(
                ["tar", "--zstd", "-cf", str(archive_file), "-C", str(staged_dir), "."],
                check=True,
                timeout=180,
            )
            env = dict(os.environ)
            if "R2_ACCESS_KEY_ID" in env and "AWS_ACCESS_KEY_ID" not in env:
                env["AWS_ACCESS_KEY_ID"] = env["R2_ACCESS_KEY_ID"]
            if "R2_SECRET_ACCESS_KEY" in env and "AWS_SECRET_ACCESS_KEY" not in env:
                env["AWS_SECRET_ACCESS_KEY"] = env["R2_SECRET_ACCESS_KEY"]
            subprocess.run(
                [
                    "aws",
                    "s3",
                    "cp",
                    str(archive_file),
                    f"s3://{self.r2_bucket}/checkpoints/clinarc-35b/{tag}.tar.zst",
                    "--endpoint-url",
                    self.r2_endpoint,
                ],
                env=env,
                check=True,
                timeout=300,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            archive_file.unlink(missing_ok=True)
            log(f"[Backup R2] Mirrored {tag}.tar.zst -> s3://{self.r2_bucket}/checkpoints/clinarc-35b/")
        except Exception as r2_exc:
            log(f"[Backup R2] Non-fatal mirror warning: {r2_exc}")

    def enqueue_checkpoint(
        self,
        ckpt_dir: pathlib.Path,
        phase: str,
        step: int,
        loss: float | None,
        heartbeat: dict[str, Any],
        force_full_state: bool = False,
    ) -> None:
        if not ckpt_dir.exists():
            return
        is_milestone = force_full_state or (step > 0 and step % self.milestone_steps == 0)
        is_new_best = (
            loss is not None
            and math.isfinite(loss)
            and loss > 0.0
            and loss < self.best_loss
        )
        if is_new_best and loss is not None:
            self.best_loss = loss
            heartbeat["best_loss"] = round(loss, 5)

        (ckpt_dir / "training_heartbeat.json").write_text(json.dumps(heartbeat, indent=2), encoding="utf-8")
        stage_dir = self.staging_root / f"{phase.lower()}-step-{step:05d}-{int(time.time())}"
        self._stage_directory(ckpt_dir, stage_dir, full_state=is_milestone)

        latest_path = (
            f"checkpoints/{self.run_tag}/{phase.lower()}-latest"
            if self.run_tag
            else "latest-checkpoint"
        )
        best_path = (
            f"checkpoints/{self.run_tag}/best-loss-checkpoint"
            if self.run_tag
            else "best-loss-checkpoint"
        )
        milestone_path = (
            f"checkpoints/{self.run_tag}/milestones/{phase.lower()}-step-{step:05d}"
            if self.run_tag
            else f"milestones/{phase.lower()}-step-{step:05d}"
        )
        r2_tag = (
            f"{self.run_tag}-{phase.lower()}-step-{step:05d}"
            if self.run_tag
            else f"{phase.lower()}-step-{step:05d}"
        )

        def _bg_upload() -> None:
            try:
                self.api.upload_folder(
                    folder_path=str(stage_dir),
                    path_in_repo=latest_path,
                    repo_id=self.repo_id,
                    repo_type="model",
                    commit_message=f"[{phase}] Async sync step {step} ({heartbeat['elapsed_hours']}h, full={is_milestone})",
                )
                log(f"[Backup HF] Synced step {step} -> {self.repo_id}/{latest_path} (full_state={is_milestone})")

                if is_new_best:
                    best_stage = self.staging_root / f"best-{step:05d}"
                    self._stage_directory(stage_dir, best_stage, full_state=False)
                    self.api.upload_folder(
                        folder_path=str(best_stage),
                        path_in_repo=best_path,
                        repo_id=self.repo_id,
                        repo_type="model",
                        commit_message=f"[{phase}] New best loss {loss:.4f} at step {step}",
                    )
                    shutil.rmtree(best_stage, ignore_errors=True)
                    log(f"[Backup HF] Updated {best_path} (loss={loss:.4f} @ step {step})")

                if is_milestone:
                    self.api.upload_folder(
                        folder_path=str(stage_dir),
                        path_in_repo=milestone_path,
                        repo_id=self.repo_id,
                        repo_type="model",
                        commit_message=f"[{phase}] Milestone archive step {step}",
                    )
                    self._mirror_to_r2_if_configured(stage_dir, r2_tag)
            except Exception as exc:
                log(f"[Backup Async] Non-fatal upload warning at step {step}: {exc}")
            finally:
                shutil.rmtree(stage_dir, ignore_errors=True)

        self.futures = [f for f in self.futures if not f.done()]
        self.futures.append(self.executor.submit(_bg_upload))

    def flush(self, timeout_sec: float = 300.0) -> None:
        if self.futures:
            log(f"Waiting up to {timeout_sec:.0f}s for {len(self.futures)} pending background backup(s) to finish...")
            cf.wait(self.futures, timeout=timeout_sec)
        self.executor.shutdown(wait=False)


def try_pull_remote_checkpoint_for_resume(
    api: Any,
    model_out_repo: str,
    hf_token: str,
    sft_out: pathlib.Path,
    remote_subpath: str = "latest-checkpoint",
    expected_phase: str = "SFT",
) -> str | None:
    try:
        from huggingface_hub import snapshot_download

        sub = remote_subpath.strip("/")
        info = api.model_info(model_out_repo)
        siblings = {s.rfilename for s in (info.siblings or [])}
        if f"{sub}/trainer_state.json" not in siblings or f"{sub}/optimizer.pt" not in siblings:
            return None

        dl_root = pathlib.Path(
            snapshot_download(
                repo_id=model_out_repo,
                repo_type="model",
                allow_patterns=[f"{sub}/*"],
                local_dir=str(sft_out / "_remote_resume"),
                token=hf_token,
            )
        ) / sub
        hb_path = dl_root / "training_heartbeat.json"
        if hb_path.exists():
            try:
                hb = json.loads(hb_path.read_text(encoding="utf-8"))
                hb_phase = str(hb.get("phase", "")).upper()
                if hb_phase and hb_phase != expected_phase.upper():
                    log(f"Remote {sub} is from phase={hb_phase} (not {expected_phase}); starting fresh run instead of resuming.")
                    return None
            except Exception:
                pass
        st = json.loads((dl_root / "trainer_state.json").read_text(encoding="utf-8"))
        step = int(st.get("global_step", 0))
        if step <= 0:
            return None
        target_ckpt = sft_out / f"checkpoint-{step}"
        if target_ckpt.exists():
            shutil.rmtree(target_ckpt)
        shutil.move(str(dl_root), str(target_ckpt))
        log(f"Pulled remote resumable checkpoint-{step} from {model_out_repo}/{sub}!")
        return str(target_ckpt)
    except Exception as exc:
        log(f"No remote full-state checkpoint to pull ({exc}).")
        return None


def try_pull_remote_completed_adapter(
    api: Any,
    model_out_repo: str,
    hf_token: str,
    dest_root: pathlib.Path,
    remote_subpath: str,
    expected_phase: str,
    min_steps: int,
) -> tuple[pathlib.Path, int] | None:
    """
    Pulls a completed adapter-only checkpoint (e.g., `checkpoints/<run_tag>/grpo-latest` or `sft_v9-latest`)
    from Hugging Face when a fresh VM resumes after a completed stage so finished stages are skipped cleanly.
    """
    try:
        from huggingface_hub import snapshot_download

        sub = remote_subpath.strip("/")
        info = api.model_info(model_out_repo)
        siblings = {s.rfilename for s in (info.siblings or [])}
        if f"{sub}/adapter_model.safetensors" not in siblings or f"{sub}/trainer_state.json" not in siblings:
            return None

        dest_root.mkdir(parents=True, exist_ok=True)
        dl_root = pathlib.Path(
            snapshot_download(
                repo_id=model_out_repo,
                repo_type="model",
                allow_patterns=[f"{sub}/*"],
                local_dir=str(dest_root / "_remote_completed"),
                token=hf_token,
            )
        ) / sub
        hb_path = dl_root / "training_heartbeat.json"
        if hb_path.exists():
            try:
                hb = json.loads(hb_path.read_text(encoding="utf-8"))
                hb_phase = str(hb.get("phase", "")).upper()
                if hb_phase and hb_phase != expected_phase.upper():
                    log(f"Remote {sub} is from phase={hb_phase} (not {expected_phase}); ignoring for completed-stage resume.")
                    return None
            except Exception:
                pass
        st = json.loads((dl_root / "trainer_state.json").read_text(encoding="utf-8"))
        step = int(st.get("global_step", 0))
        max_steps = int(st.get("max_steps", 0))
        is_complete = step > 0 and ((max_steps > 0 and step >= max_steps) or (min_steps > 0 and step >= min_steps))
        if not is_complete:
            log(f"Remote {sub} is incomplete (step={step}, max_steps={max_steps}, target={min_steps}); not skipping stage.")
            return None
        target_ckpt = dest_root / f"checkpoint-{step}"
        if target_ckpt.exists():
            shutil.rmtree(target_ckpt)
        shutil.move(str(dl_root), str(target_ckpt))
        log(f"Pulled completed remote {expected_phase} adapter checkpoint-{step} from {model_out_repo}/{sub}!")
        return (target_ckpt, step)
    except Exception as exc:
        log(f"No completed remote {expected_phase} adapter at {remote_subpath} ({exc}).")
        return None


def _build_qwen4_single_gpu_device_map(
    cls: Any,
    cfg: Any,
    offload_ngram_to_cpu: bool,
) -> dict[str, int | str] | str:
    """
    Bypasses upstream `transformers/integrations/accelerate.py:867` (`next_device in gpus` is always False on 1-GPU VMs):
      - Maps all 40 decoder layers + `lm_head` to `0` (`set(dm.values()) == {0}` -> ZERO `meta` tensors & ZERO `AlignDevicesHook`s).
      - Deliberately omits `_no_placement_params` (`ple.ple_embedding.ngram_embedding.weight`, 38.2 GiB) so `expand_device_map`
        loads the frozen PLE N-gram shards directly into Host RAM (`cpu`), where `Qwen4MoeTextNGramEmbedding.forward` indexes natively.
    """
    if not offload_ngram_to_cpu:
        return {"": 0}
    try:
        import accelerate

        with accelerate.init_empty_weights():
            empty_m = cls.from_config(cfg)
        no_place = set(getattr(empty_m, "_no_placement_params", None) or [])
        if not no_place or not hasattr(empty_m, "model") or not hasattr(empty_m.model, "language_model"):
            return "auto"

        dm: dict[str, int | str] = {}
        for top_name, top_mod in empty_m.named_children():
            if top_name == "model":
                for m_child_name, m_child in top_mod.named_children():
                    if m_child_name == "language_model":
                        for lm_name, lm_child in m_child.named_children():
                            if lm_name == "layers":
                                for idx, layer in enumerate(lm_child):
                                    l_prefix = f"model.language_model.layers.{idx}"
                                    if any(pn in no_place for pn, _ in layer.named_parameters()):
                                        for c_name, c_mod in layer.named_children():
                                            if c_name == "ple":
                                                for ple_name, ple_child in c_mod.named_children():
                                                    if ple_name == "ple_embedding":
                                                        for pn, _ in ple_child.named_parameters():
                                                            if f"ple.ple_embedding.{pn}" not in no_place:
                                                                dm[f"{l_prefix}.ple.ple_embedding.{pn}"] = 0
                                                        for bn, _ in ple_child.named_buffers():
                                                            if f"ple.ple_embedding.{bn}" not in no_place:
                                                                dm[f"{l_prefix}.ple.ple_embedding.{bn}"] = 0
                                                    else:
                                                        dm[f"{l_prefix}.ple.{ple_name}"] = 0
                                            else:
                                                dm[f"{l_prefix}.{c_name}"] = 0
                                    else:
                                        for c_name, _ in layer.named_children():
                                            dm[f"{l_prefix}.{c_name}"] = 0
                                    for pn, _ in layer.named_parameters(recurse=False):
                                        dm[f"{l_prefix}.{pn}"] = 0
                                    for bn, _ in layer.named_buffers(recurse=False):
                                        dm[f"{l_prefix}.{bn}"] = 0
                            else:
                                dm[f"model.language_model.{lm_name}"] = 0
                        for pn, _ in m_child.named_parameters(recurse=False):
                            dm[f"model.language_model.{pn}"] = 0
                        for bn, _ in m_child.named_buffers(recurse=False):
                            dm[f"model.language_model.{bn}"] = 0
                    else:
                        dm[f"model.{m_child_name}"] = 0
            else:
                dm[top_name] = 0
        return dm
    except Exception as exc:
        log(f"Custom Qwen4 single-GPU device_map fallback ({exc}); using 'auto'")
        return "auto"


def _select_qwen4_lora_targets(model: Any, include_shared_expert: bool = False) -> list[str]:
    """
    Selects PEFT LoRA target module suffixes for Qwen4-35B-A3B while strictly excluding
    frozen vision/PLE-ngram/MTP blocks, MoE routers (`mlp.gate`), and FP8 routed `experts`.
    When `include_shared_expert=True` (Next-Gen v3, DES-MoE / LoRA Without Regret), adds
    native-BF16 `shared_expert.{gate_proj,up_proj,down_proj}` two-segment suffixes so PEFT
    never touches routed `mlp.experts.*`.
    """
    import torch

    present_attn: set[str] = set()
    present_shared: set[str] = set()
    for name, module in model.named_modules():
        lname = name.lower()
        if any(bad in lname for bad in FROZEN_MODULE_KEYWORDS):
            continue
        if not isinstance(module, torch.nn.Linear):
            continue
        parts = name.split(".")
        leaf = parts[-1]
        if leaf in QWEN4_ATTENTION_TARGETS:
            present_attn.add(leaf)
        elif include_shared_expert and len(parts) >= 2:
            two_seg = f"{parts[-2]}.{parts[-1]}"
            if two_seg in QWEN4_SHARED_EXPERT_TARGETS:
                present_shared.add(two_seg)

    target_list = sorted(present_attn) or ["q_proj", "k_proj", "v_proj", "o_proj"]
    if include_shared_expert:
        target_list.extend(sorted(present_shared))
    return target_list


def build_gspo_config_kwargs(
    output_dir: str,
    allowed_params: set[str],
    use_gspo: bool,
    nextgen_v2: bool,
    bf16_supported: bool,
    save_steps: int,
) -> dict[str, Any]:
    """
    Builds TRL `GRPOConfig` kwargs filtered to the installed TRL version's signature.
    When `use_gspo=True` (Next-Gen v3), enables Qwen3 GSPO sequence-level importance
    sampling (`importance_sampling_level="sequence"`), DAPO asymmetric clipping
    (`epsilon_high=0.28`), and stronger KL anchor (`beta=0.03`) to stabilize MoE RL.
    """
    num_gen = 6 if (nextgen_v2 or use_gspo) else 4
    grad_accum = num_gen
    candidate: dict[str, Any] = {
        "output_dir": output_dir,
        "num_generations": num_gen,
        "generation_batch_size": num_gen,
        "per_device_train_batch_size": 1,
        "gradient_accumulation_steps": grad_accum,
        "max_completion_length": 384,
        "temperature": 1.1 if use_gspo else (1.15 if nextgen_v2 else 1.2),
        "top_p": 0.95,
        "beta": 0.03 if use_gspo else (0.02 if nextgen_v2 else 0.01),
        "learning_rate": 4.0e-6 if use_gspo else 5.0e-6,
        "num_train_epochs": 1,
        "bf16": bf16_supported,
        "logging_steps": 10,
        "save_steps": save_steps,
        "save_total_limit": 2,
        "report_to": "none",
    }
    if use_gspo:
        candidate["importance_sampling_level"] = "sequence"
        candidate["epsilon"] = 0.2
        candidate["epsilon_high"] = 0.28
        candidate["scale_rewards"] = True
    return {k: v for k, v in candidate.items() if k in allowed_params}


def load_qwen4_lora_model(
    base_model: str,
    hf_token: str,
    max_seq_length: int,
    lora_rank: int,
    lora_alpha: int,
    load_in_4bit: bool,
    lora_dropout: float = 0.0,
    include_shared_expert_lora: bool = False,
) -> tuple[Any, Any, str]:
    import torch

    if not include_shared_expert_lora:
        try:
            from unsloth import FastModel

            log(f"Loading {base_model} via Unsloth FastModel (load_in_4bit={load_in_4bit}, max_seq={max_seq_length})...")
            model, processor = FastModel.from_pretrained(
                model_name=base_model,
                max_seq_length=max_seq_length,
                load_in_4bit=load_in_4bit,
                full_finetuning=False,
                trust_remote_code=True,
                token=hf_token,
            )
            model = FastModel.get_peft_model(
                model,
                finetune_vision_layers=False,
                finetune_language_layers=True,
                finetune_attention_modules=True,
                finetune_mlp_modules=False,
                r=lora_rank,
                lora_alpha=lora_alpha,
                lora_dropout=lora_dropout,
                bias="none",
                use_gradient_checkpointing="unsloth",
                random_state=42,
            )
            tok = getattr(processor, "tokenizer", processor)
            return model, tok, "unsloth_fastmodel"
        except Exception as unsloth_exc:
            log(f"Unsloth FastModel unavailable or incompatible ({unsloth_exc}); activating native Transformers+PEFT path...")
    else:
        log("Shared-expert MoE LoRA requested (Next-Gen v3); using native Transformers+PEFT path for exact module targeting.")

    from accelerate.hooks import remove_hook_from_module
    from peft import LoraConfig, get_peft_model
    from transformers import AutoConfig, AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig

    tok = AutoTokenizer.from_pretrained(base_model, trust_remote_code=True, token=hf_token)
    if tok.pad_token is None:
        tok.pad_token = tok.eos_token

    vram_gib = torch.cuda.get_device_properties(0).total_memory / (1024**3)
    gpu_cap_gib = max(24, int(vram_gib - 4))
    offload_ngram = os.environ.get("NGRAM_EMBEDDING_CPU_OFFLOAD", "1") == "1"

    cfg = AutoConfig.from_pretrained(base_model, trust_remote_code=True, token=hf_token)
    model = None
    last_load_err: Exception | None = None
    for cls_name in ("AutoModelForImageTextToText", "AutoModelForMultimodalLM", "AutoModelForCausalLM"):
        import transformers as tf_mod

        cls = getattr(tf_mod, cls_name, None)
        if cls is None:
            continue
        try:
            dm = (
                "auto"
                if (load_in_4bit and "FP8" not in base_model.upper())
                else _build_qwen4_single_gpu_device_map(cls, cfg, offload_ngram_to_cpu=offload_ngram)
            )
            model_kwargs: dict[str, Any] = {
                "trust_remote_code": True,
                "token": hf_token,
                "device_map": dm,
                "low_cpu_mem_usage": True,
                "dtype": torch.bfloat16,
            }
            if isinstance(dm, str):
                model_kwargs["max_memory"] = {0: f"{gpu_cap_gib}GiB", "cpu": "145GiB"}
            if load_in_4bit and "FP8" not in base_model.upper():
                model_kwargs["quantization_config"] = BitsAndBytesConfig(
                    load_in_4bit=True,
                    bnb_4bit_quant_type="nf4",
                    bnb_4bit_use_double_quant=True,
                    bnb_4bit_compute_dtype=torch.bfloat16,
                    llm_int8_enable_fp32_cpu_offload=True,
                    llm_int8_skip_modules=["lm_head", "visual", "vision_tower", "engram", "ple_embedding", "ngram_embedding", "mtp"],
                )
            model = cls.from_pretrained(base_model, config=cfg, **model_kwargs)
            log(
                f"Loaded {base_model} with {cls_name} (load_in_4bit={load_in_4bit}, "
                f"dm_entries={len(dm) if isinstance(dm, dict) else dm}, offload_ngram={offload_ngram})"
            )
            break
        except Exception as load_err:
            last_load_err = load_err
            log(f"{cls_name}.from_pretrained skipped: {load_err}")
            continue
    if model is None:
        if last_load_err is not None:
            raise last_load_err
        model = AutoModelForCausalLM.from_pretrained(base_model, trust_remote_code=True, token=hf_token, device_map="auto")

    # Free unused 0.83 GiB vision tower to CPU and lock `_apply` so Trainer/PEFT `.to('cuda')` cannot pull it back
    if hasattr(model, "model") and hasattr(model.model, "visual"):
        remove_hook_from_module(model.model.visual, recurse=True)
        model.model.visual = model.model.visual.to("cpu")
        _vis = model.model.visual
        _vis._apply = lambda fn, recurse=True, _v=_vis: _v  # type: ignore[method-assign]
        if hasattr(model, "hf_device_map") and isinstance(model.hf_device_map, dict):
            model.hf_device_map["model.visual"] = "cpu"

    # Pin frozen 38.2 GiB PLE N-gram table in Host RAM without Accelerate hooks while keeping tiny hash buffers on GPU 0
    if offload_ngram:
        for mod in model.modules():
            if mod.__class__.__name__ == "Qwen4MoeTextNGramEmbedding" and hasattr(mod, "ngram_embedding"):
                remove_hook_from_module(mod, recurse=True)
                for bname, buf in list(mod.named_buffers(recurse=False)):
                    setattr(mod, bname, buf.to("cuda:0"))
                mod.ngram_embedding = mod.ngram_embedding.to("cpu")
                _emb = mod.ngram_embedding
                _emb._apply = lambda fn, recurse=True, _e=_emb: _e  # type: ignore[method-assign]

    torch.cuda.empty_cache()
    _patch_model_device_property(model)
    meta_params = [n for n, p in model.named_parameters() if p.device.type == "meta"]
    vram_used_gib = torch.cuda.memory_allocated(0) / (1024**3)
    log(
        f"Post-dispatch verification: cuda:0 allocated={vram_used_gib:.2f} GiB | "
        f"model_device={model.device} | lm_head_device={model.lm_head.weight.device} | meta_params={len(meta_params)}"
    )
    if meta_params:
        raise RuntimeError(f"Unexpected meta tensors remained after Qwen4 dispatch: {meta_params[:5]}")

    model.config.use_cache = False
    # Never call prepare_model_for_kbit_training on Qwen4 MoE: it upcasts 60 GiB of BF16 3D expert tensors to 120 GiB FP32!
    for param in model.parameters():
        param.requires_grad = False
    if hasattr(model, "enable_input_require_grads"):
        model.enable_input_require_grads()
    try:
        model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})
    except TypeError:
        model.gradient_checkpointing_enable()

    target_list = _select_qwen4_lora_targets(model, include_shared_expert=include_shared_expert_lora)
    log(
        f"Attaching PEFT LoRA (r={lora_rank}, alpha={lora_alpha}, dropout={lora_dropout}, "
        f"shared_expert={include_shared_expert_lora}) to targets: {target_list}"
    )
    lora_cfg = LoraConfig(
        r=lora_rank,
        lora_alpha=lora_alpha,
        lora_dropout=lora_dropout,
        bias="none",
        target_modules=target_list,
        task_type="CAUSAL_LM",
    )
    model = get_peft_model(model, lora_cfg)
    model.print_trainable_parameters()
    return model, tok, "transformers_peft"



SYS_ENT_V9 = (
    "You are ClinArc-SLM Enterprise (Qwen4-35B-A3B), a deterministic clinical protocol Fact IR extractor, "
    "CTCAE v6.0 / DailyMed SPL safety auditor, CDISC USDM v4.0 compiler, and ICH E6(R3) / OMOP CDM "
    "consistency verifier. Output strictly valid JSON matching the requested schema. Every sourceQuote, "
    "leftQuote, and rightQuote MUST be an exact verbatim substring of the provided source text."
)


def synthesize_enterprise_35b_v9_examples(seed: int = 20261206, count_per_pillar: int = 480) -> list[dict[str, Any]]:
    """Synthesizes 2,400 Enterprise-grade examples across all 5 v9 public-domain capabilities for Qwen4-35B-A3B."""
    rng = random.Random(seed)
    examples: list[dict[str, Any]] = []

    # Pillar 1: Span-Pointer Line-Anchored Synonym-Immunity & Cross-Unit UCUM Harmonization
    syn_pairs = [
        ("AST/ALT", "transaminases", "x ULN", [1.5, 2.5, 3.0, 5.0], 1.0, "x ULN"),
        ("Total bilirubin", "bilirubin level", "x ULN", [1.5, 2.0, 3.0], 1.0, "x ULN"),
        ("Serum creatinine", "creatinine", "mg/dL", [1.5, 2.0, 2.5], 88.42, "umol/L"),
        ("Total bilirubin", "总胆红素", "mg/dL", [1.5, 2.0, 3.0], 17.104, "μmol/L"),
        ("Hemoglobin", "血红蛋白", "g/dL", [8.0, 9.0, 10.0], 10.0, "g/L"),
        ("Platelets", "platelet count", "x 10^9/L", [50, 75, 100], 1.0, "x 10^3/uL"),
        ("ANC", "absolute neutrophil count", "x 10^9/L", [1.0, 1.5, 2.0], 1000.0, "/uL"),
    ]
    for i in range(count_per_pillar):
        lp, rp, u1, vals, factor, u2 = rng.choice(syn_pairs)
        v1 = rng.choice(vals)
        is_conf = (i % 3 != 0)
        v2_base = rng.choice([x for x in vals if x != v1]) if is_conf else v1
        use_cross = (i % 2 == 1) and (factor != 1.0)
        v2 = round(v2_base * factor, 1) if use_cross else v2_base
        ru = u2 if use_cross else u1
        op = rng.choice([">", ">=", "<", "<="])
        lq = f"{lp} {op} {v1} {u1}"
        rq = f"{rp} {op} {v2} {ru}"
        u_msg = (
            f"Compare sections under CA-ELIGIBILITY-005 and return Span-Pointer JSON:\n\n"
            f"[L001] [PROTOCOL_SYNOPSIS]\n"
            f"[L002] Section 4.2: Subjects with {lq} are subject to this protocol criterion.\n"
            f"[L003] [ELIGIBILITY_CRITERIA]\n"
            f"[L004] ICF Section 3: Participants with {rq} follow this eligibility rule."
        )
        ans = {
            "ruleId": "CA-ELIGIBILITY-005",
            "status": "CONFLICT" if is_conf else "NO_CONFLICT",
            "severity": "CRITICAL" if is_conf else "INFO",
            "leftLine": "L002",
            "leftQuote": lq,
            "rightLine": "L004",
            "rightQuote": rq,
            "rationale": f"Threshold {'mismatch' if is_conf else 'UCUM equivalence'}: L002 '{lq}' vs L004 '{rq}'.",
        }
        examples.append({"task": "V9_SPAN_UCUM", "messages": [{"role": "system", "content": SYS_ENT_V9}, {"role": "user", "content": u_msg}, {"role": "assistant", "content": json.dumps(ans, ensure_ascii=False)}]})

    # Pillar 2: NCI CTCAE v6.0 (CA-SAFETY-009) & NIH DailyMed SPL (CA-CONMED-010)
    ctcae_cases = [
        ("AST/ALT", 5.0, 3.0, "x ULN", "Alanine/Aspartate aminotransferase increased"),
        ("Total bilirubin", 3.0, 1.5, "x ULN", "Blood bilirubin increased"),
        ("QTcF", 501, 470, "ms", "Electrocardiogram QT corrected interval prolonged"),
    ]
    spl_cases = [
        (
            "Compound is a sensitive CYP3A4 substrate (AUC increases >5-fold with strong CYP3A4 inhibition).",
            "Strong CYP3A4 inhibitors (itraconazole, ketoconazole, posaconazole, clarithromycin, ritonavir) and strong CYP3A4 inducers (rifampin, carbamazepine, phenytoin) are prohibited.",
            "Grapefruit juice should be limited during Cycle 1.",
            "Strong CYP3A4 Inhibitors/Inducers",
        ),
        (
            "Investigational agent prolongs hERG / QTcF interval in concentration-QT modeling.",
            "Concomitant medications known to prolong QTc / cause Torsades de Pointes (amiodarone, sotalol, ondansetron, moxifloxacin, haloperidol) are prohibited.",
            "Routine antiemetics are permitted per institutional standard.",
            "Known QTc-Prolonging / Torsades Agents",
        ),
        (
            "Anti-PD-1 / immunomodulatory monoclonal antibody therapy.",
            "Live attenuated vaccines (MMR, varicella, yellow fever, BCG) are prohibited within 30 days prior to Day 1 and for 90 days post-treatment.",
            "Seasonal inactivated flu shots are allowed.",
            "Live Attenuated Vaccines",
        ),
    ]
    for i in range(count_per_pillar):
        if i % 2 == 0:
            param, official_g3, bad_g3, unit, term = rng.choice(ctcae_cases)
            is_conf = (i % 4 == 0)
            stated = bad_g3 if is_conf else official_g3
            lq = f"Grade 3 {param} > {stated} {unit}"
            u_txt = (
                f"Audit DLT grading under CA-SAFETY-009 against NCI CTCAE v6.0 (MedDRA 28.0):\n\n"
                f"Section 6.1 DLT Definition: Any {lq} requires permanent treatment discontinuation."
            )
            ans = {
                "ruleId": "CA-SAFETY-009",
                "status": "CONFLICT" if is_conf else "NO_CONFLICT",
                "severity": "CRITICAL" if is_conf else "INFO",
                "leftQuote": lq,
                "rightQuote": f"CTCAE v6.0 {term}: Grade 3 > {official_g3} {unit}",
                "rationale": f"Protocol defines {lq}, which {'contradicts' if is_conf else 'aligns with'} official NCI CTCAE v6.0 Grade 3 (> {official_g3} {unit}).",
            }
        else:
            pk_txt, good_cm, bad_cm, cls_nm = rng.choice(spl_cases)
            is_conf = (i % 4 == 1)
            cm_txt = bad_cm if is_conf else good_cm
            u_txt = (
                f"Audit concomitant medications under CA-CONMED-010 (DailyMed SPL):\n\n"
                f"[IB_PK_SAFETY_PROFILE]\n{pk_txt}\n\n"
                f"[PROHIBITED_CONCOMITANT_MEDICATIONS]\n{cm_txt}"
            )
            ans = {
                "ruleId": "CA-CONMED-010",
                "status": "CONFLICT" if is_conf else "NO_CONFLICT",
                "severity": "CRITICAL" if is_conf else "INFO",
                "leftQuote": pk_txt,
                "rightQuote": cm_txt,
                "rationale": f"Concomitant Medications {'omits mandatory restriction on' if is_conf else 'properly restricts'} {cls_nm}.",
            }
        examples.append({"task": "V9_PUBLIC_SAFETY", "messages": [{"role": "system", "content": SYS_ENT_V9}, {"role": "user", "content": u_txt}, {"role": "assistant", "content": json.dumps(ans, ensure_ascii=False)}]})

    # Pillar 3: CDISC USDM v4.0 + ICH M11 Compilation
    for i in range(count_per_pillar):
        wk2_w = rng.choice([2, 3])
        wk4_w = rng.choice([3, 5])
        min_age = rng.choice([18, 20, 21])
        bili_cut = rng.choice([1.5, 2.0])
        phase = rng.choice(["PHASE_I", "PHASE_II", "PHASE_III"])
        title = f"{phase.replace('_', ' ').title()} Randomized Study CA-{300+i}"
        u_txt = (
            f"Compile this protocol excerpt to USDM v4.0 JSON:\n\n"
            f"Protocol Summary: {title}\n"
            f"Trial Design: Experimental Arm CA-{300+i} 200 mg QD vs Matching Placebo.\n"
            f"Schedule of Activities: Day 1 Baseline (0 days); Week 2 Visit (Day 14 +/- {wk2_w} days); Week 4 Visit (Day 28 +/- {wk4_w} days).\n"
            f"Trial Population: Inclusion: Age >= {min_age} years. Exclusion: Total bilirubin > {bili_cut} x ULN."
        )
        ans = {
            "usdmVersion": "4.0.0",
            "studyTitle": title,
            "studyPhase": phase,
            "arms": [
                {"name": f"CA-{300+i} 200 mg QD", "type": "EXPERIMENTAL", "description": "Oral investigational therapy"},
                {"name": "Matching Placebo", "type": "PLACEBO_COMPARATOR", "description": "Oral matching placebo"},
            ],
            "encounters": [
                {"label": "Day 1 Baseline", "isoTiming": "P0D", "windowLowerDays": 0, "windowUpperDays": 0},
                {"label": "Week 2 Visit", "isoTiming": "P14D", "windowLowerDays": wk2_w, "windowUpperDays": wk2_w},
                {"label": "Week 4 Visit", "isoTiming": "P28D", "windowLowerDays": wk4_w, "windowUpperDays": wk4_w},
            ],
            "eligibility": [
                {"category": "INCLUSION", "parameter": "Age", "operator": ">=", "value": min_age, "unit": "years"},
                {"category": "EXCLUSION", "parameter": "Total bilirubin", "operator": ">", "value": bili_cut, "unit": "x ULN"},
            ],
        }
        examples.append({"task": "V9_USDM_V4", "messages": [{"role": "system", "content": SYS_ENT_V9}, {"role": "user", "content": u_txt}, {"role": "assistant", "content": json.dumps(ans, ensure_ascii=False)}]})

    # Pillar 4: Whole-Protocol Long-Context Cross-Section Sample-Size / Endpoint Audit
    for i in range(count_per_pillar):
        n1 = rng.choice([150, 240, 360, 480, 600])
        is_conf = (i % 3 != 0)
        n2 = n1 + rng.choice([40, 60, 100]) if is_conf else n1
        lq = f"Approximately {n1} patients will be randomized"
        rq = f"requires {n2} randomized subjects"
        filler = "Section 4.3 Blinding and Stratification: Randomization is stratified by ECOG PS (0 vs 1) and geographic region. " * 12
        u_txt = (
            f"Audit whole-protocol sample size consistency under CA-STAT-007:\n\n"
            f"[SECTION_1_SYNOPSIS]\n{lq} in a 2:1 ratio.\n\n"
            f"{filler}\n\n"
            f"[SECTION_9_STATISTICAL_CONSIDERATIONS]\nPower calculation: For 90% power at two-sided alpha=0.05, the trial {rq}."
        )
        ans = {
            "ruleId": "CA-STAT-007",
            "status": "CONFLICT" if is_conf else "NO_CONFLICT",
            "severity": "CRITICAL" if is_conf else "INFO",
            "leftQuote": lq,
            "rightQuote": rq,
            "rationale": f"Synopsis specifies N={n1} whereas Section 9 Statistical Plan specifies N={n2}.",
        }
        examples.append({"task": "V9_LONGCTX_SOA", "messages": [{"role": "system", "content": SYS_ENT_V9}, {"role": "user", "content": u_txt}, {"role": "assistant", "content": json.dumps(ans, ensure_ascii=False)}]})

    # Pillar 5: ICH E6(R3) / EU CTIS Lay Summary Audit (`CA-ICF-LAY-011`) & OMOP CDM v5.4 Cohort Compilation
    for i in range(count_per_pillar):
        if i % 2 == 0:
            ml1 = rng.choice([120, 160, 200])
            vis = rng.choice([8, 12, 16])
            is_conf = (i % 4 == 0)
            ml2 = ml1 - 60 if is_conf else ml1
            promo = " This proven safe medicine guarantees clinical benefit." if is_conf else ""
            lq = f"Total blood volume drawn across {vis} clinic visits is {ml1} mL"
            rq = f"about {ml2} mL of blood.{promo}".strip()
            u_txt = (
                f"Audit Lay Summary against Protocol under CA-ICF-LAY-011 (ICH E6(R3) & EU CTIS):\n\n"
                f"[PROTOCOL]\n{lq}.\n\n"
                f"[LAY_SUMMARY]\nParticipants attend {vis} clinic visits and provide {rq}"
            )
            ans = {
                "ruleId": "CA-ICF-LAY-011",
                "status": "CONFLICT" if is_conf else "NO_CONFLICT",
                "severity": "CRITICAL" if is_conf else "INFO",
                "leftQuote": lq,
                "rightQuote": rq,
                "rationale": "Blood draw volume mismatch and prohibited promotional claim." if is_conf else "Participant burden and non-promotional plain language match protocol.",
            }
        else:
            scr = rng.choice([1.5, 2.0])
            age = rng.choice([18, 21])
            u_txt = (
                f"Compile eligibility criteria to OMOP CDM v5.4 JSON:\n\n"
                f"Inclusion: Age >= {age} years. Exclusion: Serum creatinine > {scr} mg/dL."
            )
            ans = {
                "omopCdmVersion": "5.4",
                "mappedCriteriaCount": 2,
                "structuredRules": [
                    {"category": "INCLUSION", "domain": "person", "sqlPredicate": f"(EXTRACT(YEAR FROM CURRENT_DATE) - p.year_of_birth) >= {age}"},
                    {"category": "EXCLUSION", "domain": "measurement", "measurementConceptId": 3016723, "loincCode": "2160-0", "canonicalOperator": ">", "canonicalValue": scr, "canonicalUnit": "mg/dL"},
                ],
            }
        examples.append({"task": "V9_E6R3_LAY_OMOP", "messages": [{"role": "system", "content": SYS_ENT_V9}, {"role": "user", "content": u_txt}, {"role": "assistant", "content": json.dumps(ans, ensure_ascii=False)}]})

    rng.shuffle(examples)
    return examples


def tokenize_v9_examples_in_memory(tok: Any, v9_examples: list[dict[str, Any]], max_seq_len: int = 8192) -> list[dict[str, Any]]:
    tokenized: list[dict[str, Any]] = []
    for ex in v9_examples:
        msgs = ex["messages"]
        p_ids = encode_chat_ids(tok, msgs[:-1], add_generation_prompt=True)
        f_ids = encode_chat_ids(tok, msgs, add_generation_prompt=False)
        if len(f_ids) <= max_seq_len and len(f_ids) > len(p_ids):
            tokenized.append(
                {
                    "input_ids": f_ids,
                    "attention_mask": [1] * len(f_ids),
                    "labels": ([-100] * len(p_ids)) + f_ids[len(p_ids) :],
                }
            )
    return tokenized


def enterprise_reward(completions, source_text, mode, expected_status, is_degraded, **kwargs):
    rewards: list[float] = []
    for comp, src, md, exp, deg_flag in zip(completions, source_text, mode, expected_status, is_degraded):
        text = (
            comp[0].get("content", "")
            if isinstance(comp, list) and comp and isinstance(comp[0], dict)
            else str(comp)
        ).strip()
        if "</think>" in text:
            text = text.split("</think>", 1)[-1].strip()
        try:
            obj = json.loads(text)
            if not isinstance(obj, dict):
                rewards.append(-9.0)
                continue
        except Exception:
            rewards.append(-9.0)
            continue

        if md == "EXTRACT_POS":
            ths = obj.get("thresholds")
            if not isinstance(ths, list) or len(ths) == 0:
                rewards.append(-5.0)
                continue
            ok = all(
                isinstance(t, dict)
                and is_verbatim_pdf_quote(t.get("sourceQuote", ""), src)[0]
                for t in ths
            )
            rewards.append(5.0 if ok else -4.0)
        elif md == "EXTRACT_EMPTY":
            ths = obj.get("thresholds")
            rewards.append(4.0 if isinstance(ths, list) and len(ths) == 0 else -3.5)
        elif md == "USDM_V4":
            encs = obj.get("encounters")
            arms = obj.get("arms")
            iso_ok = isinstance(encs, list) and len(encs) > 0 and all(
                isinstance(e, dict) and re.match(r"^P\d+[DWM]$", str(e.get("isoTiming", ""))) for e in encs
            )
            ok_u = obj.get("usdmVersion") == "4.0.0" and isinstance(arms, list) and len(arms) > 0 and iso_ok
            rewards.append(5.5 if ok_u else -4.5)
        elif md == "OMOP_CDM":
            rules = obj.get("structuredRules")
            ok_o = obj.get("omopCdmVersion") == "5.4" and isinstance(rules, list) and len(rules) > 0
            rewards.append(5.0 if ok_o else -4.0)
        else:
            rule_id, st = obj.get("ruleId"), obj.get("status")
            r_sc = 1.0 if (isinstance(rule_id, str) and RULE_ID_RE.match(rule_id) and st in VALID_TRISTATES) else -2.5
            quotes = [
                obj[k].strip()
                for k in ("sourceQuote", "leftQuote", "rightQuote")
                if isinstance(obj.get(k), str) and obj[k].strip()
            ]
            # Note: CTCAE v6.0 rightQuote may cite official CTCAE standard when leftQuote is in src
            if rule_id == "CA-SAFETY-009" and isinstance(obj.get("leftQuote"), str):
                lq_ok, lq_kind = is_verbatim_pdf_quote(obj["leftQuote"].strip(), src)
                r_gr = (2.5 if lq_kind == "raw" else 2.0) if lq_ok else -3.5
            elif quotes:
                q_res = [is_verbatim_pdf_quote(q, src) for q in quotes]
                if all(ok and kind == "raw" for ok, kind in q_res):
                    r_gr = 2.5
                elif all(ok for ok, _ in q_res):
                    r_gr = 1.8
                else:
                    r_gr = -3.5
            else:
                r_gr = -3.0
            if st == exp:
                r_st = 3.5
            elif deg_flag and st != "INSUFFICIENT_EVIDENCE":
                r_st = -5.5
            elif exp == "CONFLICT" and st != "CONFLICT":
                r_st = -5.0
            elif exp == "NO_CONFLICT" and st == "CONFLICT":
                r_st = -4.0
            else:
                r_st = -2.0
            rewards.append(r_sc + r_gr + r_st)
    return rewards


def _resolve_input_device(model: Any) -> Any:
    """
    Returns the device where `input_ids` must live for `model.generate()`.
    Safe when leading non-text submodules (`model.visual`) or `ngram_embedding` are offloaded to CPU
    while `embed_tokens` lives on `cuda:0`.
    """
    try:
        emb = model.get_input_embeddings()
        if emb is not None and hasattr(emb, "weight") and emb.weight.device.type != "meta":
            return emb.weight.device
    except Exception:
        pass
    cuda_dev = next((p.device for p in model.parameters() if p.device.type == "cuda"), None)
    if cuda_dev is not None:
        return cuda_dev
    return next(model.parameters()).device


def _patch_model_device_property(model: Any) -> Any:
    """
    Ensures `model.device` returns the active CUDA input-embedding device even when leading
    non-text submodules (`model.visual`) live on CPU. Prevents Transformers v5
    `GenerationMixin.prepare_inputs_for_generation` from moving `input_ids` back to CPU before
    `embed_tokens(input_ids)` runs on `cuda:0`.
    """
    target_dev = _resolve_input_device(model)
    if target_dev.type != "cuda":
        return target_dev
    candidates = [model]
    base_inner = getattr(getattr(model, "base_model", None), "model", None)
    if base_inner is not None:
        candidates.append(base_inner)
    for mod in list(candidates):
        inner = getattr(mod, "model", None)
        if inner is not None and inner not in candidates:
            candidates.append(inner)
    for mod in candidates:
        try:
            cur_dev = getattr(mod, "device", None)
        except Exception:
            cur_dev = None
        if cur_dev == target_dev:
            continue
        mod_cls = type(mod)
        if getattr(mod_cls, "_clinarc_device_patched", False):
            continue
        setattr(mod_cls, "device", property(_resolve_input_device))
        setattr(mod_cls, "_clinarc_device_patched", True)
    return target_dev


def _find_completed_checkpoint(ckpt_root: pathlib.Path, target_steps: int) -> tuple[pathlib.Path, int] | None:
    """Returns `(ckpt_dir, global_step)` if a completed adapter checkpoint (>= target_steps) exists locally."""
    if not ckpt_root.exists():
        return None
    ckpts = sorted(
        (d for d in ckpt_root.glob("checkpoint-*") if d.is_dir() and d.name.split("-")[-1].isdigit()),
        key=lambda d: int(d.name.split("-")[-1]),
        reverse=True,
    )
    for d in ckpts:
        has_adapter = (d / "adapter_model.safetensors").exists() or (d / "adapter_model.bin").exists()
        if not has_adapter:
            continue
        step = int(d.name.split("-")[-1])
        ts_path = d / "trainer_state.json"
        if ts_path.exists():
            try:
                step = max(step, int(json.loads(ts_path.read_text(encoding="utf-8")).get("global_step", 0)))
            except Exception:
                pass
        if step >= target_steps:
            return d, step
    return None


def _load_completed_peft_adapter(model: Any, ckpt_dir: pathlib.Path) -> int:
    """Loads saved PEFT LoRA adapter weights from `ckpt_dir` directly into `model` (no optimizer state needed)."""
    from peft import load_peft_weights, set_peft_model_state_dict

    weights = load_peft_weights(str(ckpt_dir))
    res = set_peft_model_state_dict(model, weights)
    unexpected = list(getattr(res, "unexpected_keys", []) or [])
    if unexpected:
        log(f"[Resume] Warning: unexpected adapter keys when loading {ckpt_dir}: {unexpected[:5]}")
    return len(weights)


def run_blind_eval(
    model: Any,
    tok: Any,
    blind_rows: list[dict[str, Any]],
    max_eval_rows: int = 80,
) -> dict[str, Any]:
    import torch

    if not blind_rows:
        return {"evaluated": 0, "note": "No blind_test split present"}

    model.eval()
    sample = blind_rows[:max_eval_rows]
    device = _resolve_input_device(model)

    schema_ok = 0
    grounded_ok = 0
    grounded_total = 0
    conflict_tp = 0
    conflict_total = 0
    clean_fp = 0
    clean_total = 0
    degraded_false_pass = 0
    latencies: list[float] = []

    for row in sample:
        if _EMERGENCY_SHUTDOWN_SIGNAL is not None:
            break
        msgs = row["messages"]
        if len(msgs) < 3:
            continue
        src = msgs[1]["content"]
        try:
            gold = json.loads(msgs[2]["content"])
        except Exception:
            continue
        gold_status = gold.get("status")
        is_deg = "PARSE_DEGRADED" in src

        prompt_ids = encode_chat_ids(tok, msgs[:2], add_generation_prompt=True)
        inp = torch.tensor([prompt_ids], dtype=torch.long, device=device)
        attn = torch.ones_like(inp)

        t0 = time.perf_counter()
        with torch.no_grad():
            gen = model.generate(
                input_ids=inp,
                attention_mask=attn,
                max_new_tokens=384,
                do_sample=False,
                pad_token_id=tok.pad_token_id or tok.eos_token_id,
            )
        latencies.append(time.perf_counter() - t0)

        out_ids = gen[0][len(prompt_ids) :].tolist()
        pred_text = tok.decode(out_ids, skip_special_tokens=True).strip()
        if "</think>" in pred_text:
            pred_text = pred_text.split("</think>", 1)[-1].strip()

        try:
            pred = json.loads(pred_text)
            if not isinstance(pred, dict):
                continue
            schema_ok += 1
        except Exception:
            continue

        quotes = [
            pred[k].strip()
            for k in ("sourceQuote", "leftQuote", "rightQuote")
            if isinstance(pred.get(k), str) and pred[k].strip()
        ]
        if isinstance(pred.get("thresholds"), list):
            quotes.extend(
                t["sourceQuote"].strip()
                for t in pred["thresholds"]
                if isinstance(t, dict) and isinstance(t.get("sourceQuote"), str) and t["sourceQuote"].strip()
            )
        if quotes:
            grounded_total += 1
            if all(is_verbatim_pdf_quote(q, src)[0] for q in quotes):
                grounded_ok += 1

        pred_status = pred.get("status")
        if gold_status == "CONFLICT":
            conflict_total += 1
            if pred_status == "CONFLICT":
                conflict_tp += 1
        elif gold_status == "NO_CONFLICT":
            clean_total += 1
            if pred_status == "CONFLICT":
                clean_fp += 1
        if is_deg and pred_status == "NO_CONFLICT":
            degraded_false_pass += 1

    lat_sorted = sorted(latencies)
    p95 = lat_sorted[int(0.95 * (len(lat_sorted) - 1))] if lat_sorted else 0.0
    n = max(1, len(latencies))
    return {
        "evaluated": len(latencies),
        "schema_valid_rate": round(schema_ok / n, 4),
        "verbatim_grounding_rate": round(grounded_ok / max(1, grounded_total), 4),
        "conflict_recall": round(conflict_tp / max(1, conflict_total), 4) if conflict_total else None,
        "clean_false_positive_rate": round(clean_fp / max(1, clean_total), 4) if clean_total else None,
        "parse_degraded_false_pass": degraded_false_pass,
        "latency_p95_sec": round(p95, 3),
        "evaluated_at_utc": datetime.now(timezone.utc).isoformat(),
    }



def run_enterprise_5pillar_eval(model: Any, tok: Any) -> dict[str, Any]:
    """Evaluates all 5 v9 capabilities + Case 6 synonym-verbatim regression on Enterprise 35B."""
    import torch
    from collections import Counter

    model.eval()
    device = _resolve_input_device(model)
    val_rows = synthesize_enterprise_35b_v9_examples(seed=20269999, count_per_pillar=12)
    tot = Counter()
    ok = Counter()
    schema_ok = 0

    def _gen_one(msgs: list[dict[str, str]]) -> str:
        p_ids = encode_chat_ids(tok, msgs, add_generation_prompt=True)
        inp = torch.tensor([p_ids], dtype=torch.long, device=device)
        with torch.no_grad():
            out = model.generate(
                input_ids=inp,
                attention_mask=torch.ones_like(inp),
                max_new_tokens=384,
                do_sample=False,
                pad_token_id=tok.pad_token_id or tok.eos_token_id,
            )
        txt_o = tok.decode(out[0][len(p_ids) :].tolist(), skip_special_tokens=True).strip()
        return txt_o.split("</think>", 1)[-1].strip() if "</think>" in txt_o else txt_o

    for item in val_rows:
        if _EMERGENCY_SHUTDOWN_SIGNAL is not None:
            break
        t = item["task"]
        tot[t] += 1
        tgt = json.loads(item["messages"][2]["content"])
        raw = _gen_one(item["messages"][:2])
        try:
            pred = json.loads(raw)
            schema_ok += 1
        except Exception:
            continue
        if "status" in tgt and pred.get("status") == tgt["status"]:
            ok[t] += 1
        elif "usdmVersion" in tgt and pred.get("usdmVersion") == "4.0.0" and isinstance(pred.get("encounters"), list):
            ok[t] += 1
        elif "omopCdmVersion" in tgt and pred.get("omopCdmVersion") == "5.4":
            ok[t] += 1

    case6_u = (
        "Compare sections under CA-ELIGIBILITY-005 and return Span-Pointer JSON:\n\n"
        "[L001] [PROTOCOL_SYNOPSIS]\n"
        "[L002] Section 4.2 Exclusion #4: Total bilirubin > 1.5 x ULN or AST/ALT > 2.5 x ULN are excluded.\n"
        "[L003] [ELIGIBILITY_CRITERIA]\n"
        "[L004] ICF Section 3: Patients with total bilirubin > 2.0 x ULN or transaminases > 3.0 x ULN cannot join."
    )
    c6_raw = _gen_one([{"role": "system", "content": SYS_ENT_V9}, {"role": "user", "content": case6_u}])
    c6_pass = False
    try:
        c6_obj = json.loads(c6_raw)
        c6_pass = (
            c6_obj.get("status") == "CONFLICT"
            and c6_obj.get("leftQuote", "") in case6_u
            and c6_obj.get("rightQuote", "") in case6_u
        )
    except Exception:
        pass

    n_all = max(1, sum(tot.values()))
    return {
        "evaluated_5pillar": sum(tot.values()),
        "schema_valid_rate_5pillar": round(schema_ok / n_all, 4),
        "overall_5pillar_accuracy": round(sum(ok.values()) / n_all, 4),
        "per_pillar_accuracy": {k: round(ok[k] / max(1, tot[k]), 4) for k in sorted(tot)},
        "case6_synonym_verbatim_pass": c6_pass,
        "case6_output": c6_raw,
    }



def prepare_nextgen_v2_splits_on_disk(
    dataset_repo: str,
    base_model: str,
    hf_token: str,
    work_dir: pathlib.Path,
    max_train_rows: int,
    max_seq_length: int,
    grpo_rows: int,
    strict_license_ledger: bool = True,
) -> tuple[pathlib.Path, pathlib.Path, list[dict[str, Any]], list[dict[str, Any]], dict[str, Any]]:
    """
    Next-Gen v2 cleared training split builder:
      1. Enforces `docs/clinarc/license-ledger.json` (`canTrain == PERMITTED`), filtering out Track A `NCT*` rows when strict.
      2. Merges cleared Track C/D/M1 core rows with Track M2 (TrialPanorama Apache-2.0) and Track M3 (MedQA/PubMedQA MIT) anti-forgetting data.
      3. Injects ontology-backed biomedical commonsense, scope disambiguation, production [LEFT_EXCERPT]/[RIGHT_EXCERPT] contracts,
         and realistic multi-section long-context examples (zero repeated filler).
      4. Emits dedicated train + real validation JSONL splits, rich GRPO pool (with expected_rule_id & expected_json), and cleared blind holdout.
    """
    if not _HAS_NEXTGEN_V2:
        raise RuntimeError("clinarc_nextgen_data_and_rewards.py is required for --nextgen-v2 mode.")

    from datasets import load_dataset
    from transformers import AutoTokenizer

    ledger_policy = load_license_ledger_policy()
    invariants = load_biomedical_invariants()
    log(
        f"[NextGen v2] Loaded license ledger ({ledger_policy.get('ledger_path')}, "
        f"strict={strict_license_ledger}) | tracks={ledger_policy.get('tracks')}"
    )

    train_jsonl = work_dir / "sft_v2_tokenized_train.jsonl"
    val_jsonl = work_dir / "sft_v2_tokenized_val.jsonl"
    grpo_json = work_dir / "grpo_v2_pool.json"
    blind_json = work_dir / "blind_v2_eval_rows.json"
    manifest_json = work_dir / "nextgen_v2_data_manifest.json"

    if train_jsonl.exists() and val_jsonl.exists() and grpo_json.exists() and blind_json.exists() and manifest_json.exists():
        log(f"[NextGen v2] Reusing cached tokenized splits in {work_dir}")
        return (
            train_jsonl,
            val_jsonl,
            json.loads(grpo_json.read_text(encoding="utf-8")),
            json.loads(blind_json.read_text(encoding="utf-8")),
            json.loads(manifest_json.read_text(encoding="utf-8")),
        )

    tok = AutoTokenizer.from_pretrained(base_model, token=hf_token, trust_remote_code=True)
    raw_ds = load_dataset(dataset_repo, token=hf_token)

    def _normalize_hf_split(split_ds: Any) -> list[dict[str, Any]]:
        out_rows: list[dict[str, Any]] = []
        for ex in split_ds:
            msgs = ex.get("messages")
            if not msgs and ex.get("messages_json"):
                try:
                    msgs = json.loads(ex["messages_json"])
                except Exception:
                    continue
            if not isinstance(msgs, list) or len(msgs) < 2:
                continue
            out_rows.append(
                {
                    "task": ex.get("task", "UNKNOWN"),
                    "studyId": ex.get("studyId", ""),
                    "messages": msgs,
                }
            )
        return out_rows

    raw_train = _normalize_hf_split(raw_ds["train"])
    raw_val = (
        _normalize_hf_split(raw_ds["val"])
        if "val" in raw_ds
        else (_normalize_hf_split(raw_ds["validation"]) if "validation" in raw_ds else [])
    )
    raw_blind = (
        _normalize_hf_split(raw_ds["blind_test"])
        if "blind_test" in raw_ds
        else (_normalize_hf_split(raw_ds["test"]) if "test" in raw_ds else [])
    )

    cleared_train, train_ledger_stats = filter_rows_by_license_ledger(raw_train, ledger_policy, strict=strict_license_ledger)
    cleared_val, val_ledger_stats = filter_rows_by_license_ledger(raw_val, ledger_policy, strict=strict_license_ledger)
    cleared_blind, blind_ledger_stats = filter_rows_by_license_ledger(raw_blind, ledger_policy, strict=strict_license_ledger)
    log(
        f"[NextGen v2] Ledger filter on {dataset_repo}: "
        f"train {len(raw_train)}->{len(cleared_train)} ({train_ledger_stats}), "
        f"val {len(raw_val)}->{len(cleared_val)}, blind {len(raw_blind)}->{len(cleared_blind)}"
    )

    # Anti-forgetting cleared Track M2 (TrialPanorama) & Track M3 (MedQA/PubMedQA MIT)
    m23_train, m23_val, m23_stats = load_cleared_hf_biomed_supplements(
        ledger_policy=ledger_policy,
        hf_token=hf_token,
        max_trialpanorama=2400,
        max_medqa=1600,
        max_pubmedqa=1400,
        seed=20261210,
    )
    log(f"[NextGen v2] Loaded cleared HF biomed supplements: train={len(m23_train)}, val={len(m23_val)}, stats={m23_stats}")

    # Harvest authentic cleared clinical excerpts for realistic multi-section long-context synthesis
    real_bg_snippets: list[str] = []
    for row in (m23_train[:400] + cleared_train[:400]):
        msgs = row.get("messages") or []
        if len(msgs) >= 2:
            u = str(msgs[1].get("content") or "").strip()
            if 240 <= len(u) <= 2200:
                real_bg_snippets.append(u[:1400])
        if len(real_bg_snippets) >= 200:
            break

    # Ontology-backed biomedical commonsense + scope disambiguation + production contract + realistic long-context
    biomed_all = build_nextgen_biomed_and_scope_examples(
        invariants=invariants,
        seed=20261210,
        count_per_category=260,
        real_background_snippets=real_bg_snippets or None,
    )
    rng = random.Random(20261210)
    rng.shuffle(biomed_all)
    n_biomed_val = max(60, len(biomed_all) // 10)
    biomed_val = biomed_all[:n_biomed_val]
    biomed_train = biomed_all[n_biomed_val:]

    # Combine cleared core + M2/M3 anti-forgetting + Next-Gen biomed/scope curriculum
    core_budget = max(4000, max_train_rows - len(m23_train) - len(biomed_train))
    sampled_core = stratified_sample_sft(cleared_train, core_budget, seed=20261210) if cleared_train else []
    combined_train = sampled_core + m23_train + biomed_train
    rng.shuffle(combined_train)

    combined_val = (cleared_val[:400] if cleared_val else []) + m23_val[:120] + biomed_val[:120]
    rng.shuffle(combined_val)
    if len(combined_val) < 64:
        # Guarantee a real non-empty validation split
        take = min(128, max(32, len(combined_train) // 20))
        combined_val = combined_train[:take]
        combined_train = combined_train[take:]

    def _encode_rows_to_jsonl(rows: list[dict[str, Any]], out_path: pathlib.Path, label: str) -> int:
        n_workers = min(8, max(2, (os.cpu_count() or 4) // 2))
        chunk_size = max(64, len(rows) // (n_workers * 4) + 1)
        chunks = [rows[i : i + chunk_size] for i in range(0, len(rows), chunk_size)]
        kept_count = 0
        skipped_count = 0
        with out_path.open("w", encoding="utf-8") as fh:
            if len(rows) < 256:
                for row in rows:
                    msgs = row["messages"]
                    full_ids = encode_chat_ids(tok, msgs, add_generation_prompt=False)
                    prompt_ids = encode_chat_ids(tok, msgs[:-1], add_generation_prompt=True)
                    if len(full_ids) > max_seq_length or len(prompt_ids) >= len(full_ids):
                        skipped_count += 1
                        continue
                    labels = [-100] * len(prompt_ids) + full_ids[len(prompt_ids) :]
                    fh.write(
                        json.dumps(
                            {
                                "input_ids": full_ids,
                                "attention_mask": [1] * len(full_ids),
                                "labels": labels,
                            }
                        )
                        + "\n"
                    )
                    kept_count += 1
            else:
                with cf.ProcessPoolExecutor(
                    max_workers=n_workers,
                    initializer=_init_par_tok,
                    initargs=(base_model, hf_token, max_seq_length),
                ) as pool:
                    for lines_out, sk in pool.map(_par_encode_chunk, chunks):
                        skipped_count += sk
                        if lines_out:
                            fh.write("\n".join(lines_out) + "\n")
                        kept_count += len(lines_out)
        log(f"[NextGen v2] Tokenized {label}: kept={kept_count}, skipped={skipped_count} -> {out_path.name}")
        return kept_count

    n_train_tok = _encode_rows_to_jsonl(combined_train, train_jsonl, "train")
    n_val_tok = _encode_rows_to_jsonl(combined_val, val_jsonl, "val")

    # Build rich GRPO pool with expected_rule_id and expected_json for anti-reward-hacking scoring
    grpo_candidates: list[dict[str, Any]] = []
    biomed_grpo_src = build_nextgen_biomed_and_scope_examples(
        invariants=invariants,
        seed=20269999,
        count_per_category=45,
        real_background_snippets=real_bg_snippets or None,
    )
    for ex in biomed_grpo_src:
        msgs = ex["messages"]
        try:
            tgt = json.loads(msgs[2]["content"])
        except Exception:
            continue
        tname = str(ex.get("task", ""))
        mode = "USDM_V4" if "USDM" in tname else ("OMOP_CDM" if "OMOP" in tname else "TRISTATE")
        grpo_candidates.append(
            {
                "prompt": render_chat_text(tok, msgs[:2], add_generation_prompt=True),
                "source_text": msgs[1]["content"],
                "mode": mode,
                "expected_status": str(tgt.get("status", mode)),
                "expected_rule_id": str(tgt.get("ruleId") or ""),
                "expected_json": json.dumps(tgt, ensure_ascii=False),
                "is_degraded": str(tgt.get("status", "")) == "PARSE_DEGRADED",
                "commonsense_sensitive": bool(ex.get("commonsense_sensitive", "COMMONSENSE" in tname or "SCOPE" in tname)),
            }
        )

    for row in cleared_train:
        if len(grpo_candidates) >= grpo_rows * 3:
            break
        if row.get("task") in {"CONFLICT", "CLEAN_NEGATIVE", "AMBIGUOUS", "PARSE_DEGRADED"}:
            msgs = row["messages"]
            if len(encode_chat_ids(tok, msgs[:2], add_generation_prompt=True)) > min(3584, max_seq_length - 512):
                continue
            try:
                tgt = json.loads(msgs[2]["content"])
            except Exception:
                continue
            grpo_candidates.append(
                {
                    "prompt": render_chat_text(tok, msgs[:2], add_generation_prompt=True),
                    "source_text": msgs[1]["content"],
                    "mode": "TRISTATE",
                    "expected_status": str(tgt.get("status", "CLEAN")),
                    "expected_rule_id": str(tgt.get("ruleId") or ""),
                    "expected_json": json.dumps(tgt, ensure_ascii=False),
                    "is_degraded": row.get("task") == "PARSE_DEGRADED",
                    "commonsense_sensitive": False,
                }
            )

    rng.shuffle(grpo_candidates)
    grpo_pool = grpo_candidates[: max(grpo_rows * 2, 320)]
    grpo_json.write_text(json.dumps(grpo_pool), encoding="utf-8")

    blind_out = cleared_blind if cleared_blind else [
        {"task": ex.get("task", "BIOMED"), "messages": ex["messages"]} for ex in biomed_val[:80]
    ]
    blind_json.write_text(json.dumps(blind_out[:120]), encoding="utf-8")

    manifest = {
        "schema": "clinarc-nextgen-v2-data-manifest",
        "dataset_repo": dataset_repo,
        "strict_license_ledger": strict_license_ledger,
        "ledger_sha256": ledger_policy.get("ledger_sha256"),
        "ledger_tracks": ledger_policy.get("tracks"),
        "invariants_version": invariants.get("invariantsVersion"),
        "train_ledger_stats": train_ledger_stats,
        "val_ledger_stats": val_ledger_stats,
        "blind_ledger_stats": blind_ledger_stats,
        "m23_stats": m23_stats,
        "tokenized_train_rows": n_train_tok,
        "tokenized_val_rows": n_val_tok,
        "grpo_candidate_rows": len(grpo_pool),
        "blind_eval_rows": len(blind_out[:120]),
    }
    manifest_json.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return train_jsonl, val_jsonl, grpo_pool, blind_out[:120], manifest


def _parse_expected_json_arg(val: Any) -> dict[str, Any] | None:
    if isinstance(val, dict):
        return val
    if isinstance(val, str) and val.strip():
        try:
            obj = json.loads(val)
            return obj if isinstance(obj, dict) else None
        except Exception:
            return None
    return None


def nextgen_enterprise_reward(
    completions,
    source_text,
    mode,
    expected_status,
    is_degraded,
    expected_rule_id=None,
    expected_json=None,
    commonsense_sensitive=None,
    **kwargs,
):
    """Anti-reward-hacking GRPO reward wrapper for Next-Gen v2."""
    rewards: list[float] = []
    n = len(completions)
    rule_ids = expected_rule_id if expected_rule_id is not None else [None] * n
    exp_jsons = expected_json if expected_json is not None else [None] * n
    cs_flags = commonsense_sensitive if commonsense_sensitive is not None else [False] * n
    for comp, src, md, exp, deg, rid, ej, cs in zip(
        completions, source_text, mode, expected_status, is_degraded, rule_ids, exp_jsons, cs_flags
    ):
        text = comp if isinstance(comp, str) else (comp[0]["content"] if isinstance(comp, list) and comp else str(comp))
        score = score_nextgen_enterprise_completion(
            completion=text,
            source_text=src,
            mode=md,
            expected_status=exp,
            is_degraded=bool(deg),
            expected_rule_id=rid or None,
            expected_json=_parse_expected_json_arg(ej),
            commonsense_sensitive=bool(cs),
        )
        rewards.append(float(score))
    return rewards


def prefilter_hard_grpo_with_sft_model(
    model: Any,
    tok: Any,
    grpo_candidates: list[dict[str, Any]],
    max_keep: int = 240,
    max_scan: int = 320,
) -> list[dict[str, Any]]:
    """
    Runs fast 1-pass greedy inference with the post-SFT model to filter out trivial 100%-pass
    GRPO candidates (preventing 80% zero-variance GRPO steps).
    """
    import torch

    if not grpo_candidates or not _HAS_NEXTGEN_V2:
        return grpo_candidates[:max_keep]

    scan_rows = grpo_candidates[:max_scan]
    pass_rates: list[float] = []
    model.eval()
    device = _resolve_input_device(model)
    prev_use_cache = getattr(getattr(model, "config", None), "use_cache", None)
    if prev_use_cache is not None:
        model.config.use_cache = True
    pad_id = tok.pad_token_id if tok.pad_token_id is not None else tok.eos_token_id
    log(f"[NextGen v2] Starting GRPO hard-example pre-filter ({len(scan_rows)} candidates, device={device}, use_cache=True)...")
    try:
        for idx, row in enumerate(scan_rows, start=1):
            if _EMERGENCY_SHUTDOWN_SIGNAL is not None:
                break
            inputs = tok(row["prompt"], return_tensors="pt", truncation=True, max_length=4096).to(device)
            with torch.no_grad():
                out = model.generate(
                    **inputs,
                    max_new_tokens=256,
                    do_sample=False,
                    pad_token_id=pad_id,
                )
            gen = tok.decode(out[0][inputs["input_ids"].shape[1] :], skip_special_tokens=True).strip()
            if "</think>" in gen:
                gen = gen.split("</think>", 1)[-1].strip()
            row_mode = str(row.get("mode", "TRISTATE") or "TRISTATE")
            if _HAS_NEXTGEN_V3 and row_mode in {
                "CLINICAL_SUPPLY_RTSM",
                "GMP_BATCH_AUDIT",
                "PHARMA_SUPPLY_TRIAGE",
                "PHARMA_REGULATORY_CHECK",
            }:
                sc_v3 = score_v3_three_domain_completion(
                    completion=gen,
                    source_text=row["source_text"],
                    mode=row_mode,
                    expected_status=row.get("expected_status", "CLEAN"),
                    expected_numeric=row.get("expected_numeric"),
                    expected_numeric_key=row.get("expected_numeric_key"),
                    expected_root_cause=row.get("expected_root_cause"),
                    rubric_dropout_prob=0.0,
                )
                sc = 5.0 if sc_v3.get("exact_match") else float(sc_v3["reward"])
            else:
                sc = score_nextgen_enterprise_completion(
                    completion=gen,
                    source_text=row["source_text"],
                    mode=row_mode,
                    expected_status=row.get("expected_status", "CLEAN"),
                    is_degraded=bool(row.get("is_degraded", False)),
                    expected_rule_id=row.get("expected_rule_id") or row.get("rule_id") or None,
                    expected_json=_parse_expected_json_arg(row.get("expected_json")),
                    commonsense_sensitive=bool(row.get("commonsense_sensitive", False)),
                )
            # Convert reward score into a [0, 1] pass-rate estimate (trivial high-pass >= 0.95)
            pass_rates.append(1.0 if sc >= 4.8 else (0.5 if sc >= 1.5 else 0.0))
            if idx % 40 == 0 or idx == len(scan_rows):
                trivial_so_far = sum(1 for pr in pass_rates if pr >= 0.95)
                log(f"[NextGen v2] GRPO pre-filter progress: {idx}/{len(scan_rows)} (trivial_so_far={trivial_so_far})")
    finally:
        if prev_use_cache is not None:
            model.config.use_cache = prev_use_cache
        model.train()
    scan_rows = scan_rows[: len(pass_rates)]

    filtered = filter_hard_grpo_candidates(
        candidates=scan_rows,
        pass_rates=pass_rates,
        target_count=max_keep,
    )
    n_trivial = sum(1 for pr in pass_rates if pr >= 0.95)
    log(
        f"[NextGen v2] GRPO hard-example pre-filter: scanned={len(scan_rows)}, "
        f"trivial_dropped={n_trivial}, kept={len(filtered)}"
    )
    return filtered


def run_independent_redteam_eval(
    model: Any,
    tok: Any,
    run_base_ab: bool = True,
) -> dict[str, Any]:
    """
    Evaluates the fine-tuned model (and optionally the base model via `disable_adapter()` for A/B)
    on the independent Next-Gen v2 red-team holdout benchmark.
    """
    import torch

    cases = build_independent_redteam_eval_set()
    device = _resolve_input_device(model)
    pad_id = tok.pad_token_id if tok.pad_token_id is not None else tok.eos_token_id

    def _predict_all() -> tuple[list[str], list[float]]:
        preds: list[str] = []
        latencies: list[float] = []
        model.eval()
        prev_use_cache = getattr(getattr(model, "config", None), "use_cache", None)
        if prev_use_cache is not None:
            model.config.use_cache = True
        try:
            for case in cases:
                prompt_str = render_chat_text(tok, case["messages"], add_generation_prompt=True)
                inputs = tok(prompt_str, return_tensors="pt", truncation=True, max_length=4096).to(device)
                t0 = time.monotonic()
                with torch.no_grad():
                    out = model.generate(
                        **inputs,
                        max_new_tokens=320,
                        do_sample=False,
                        pad_token_id=pad_id,
                    )
                latencies.append(time.monotonic() - t0)
                gen = tok.decode(out[0][inputs["input_ids"].shape[1] :], skip_special_tokens=True).strip()
                if "</think>" in gen:
                    gen = gen.split("</think>", 1)[-1].strip()
                preds.append(gen)
        finally:
            if prev_use_cache is not None:
                model.config.use_cache = prev_use_cache
        return preds, latencies

    ft_preds, ft_lats = _predict_all()
    ft_metrics = evaluate_redteam_predictions(cases, ft_preds, latencies_sec=ft_lats)
    base_metrics = None
    if run_base_ab and hasattr(model, "disable_adapter"):
        try:
            with model.disable_adapter():
                base_preds, base_lats = _predict_all()
                base_metrics = evaluate_redteam_predictions(cases, base_preds, latencies_sec=base_lats)
        except Exception as ab_exc:
            log(f"[NextGen v2] Base-vs-FT A/B skipped ({ab_exc})")

    passed, failures = check_promotion_gate(ft_metrics, base_metrics)
    return {
        "finetuned": ft_metrics,
        "base_ab": base_metrics,
        "promotion_gate": {"passed": passed, "failures": failures},
    }


def _v3_prompt_to_messages(raw_prompt: str, response: str | None = None) -> list[dict[str, str]]:
    sys_prompt = V3_SUPPLY_SYSTEM_PROMPT if _HAS_NEXTGEN_V3 else SYS_ENT_V9
    user_text = raw_prompt.strip()
    if user_text.startswith(sys_prompt):
        user_text = user_text[len(sys_prompt) :].strip()
    msgs = [
        {"role": "system", "content": sys_prompt},
        {"role": "user", "content": user_text},
    ]
    if response is not None:
        msgs.append({"role": "assistant", "content": response})
    return msgs


def run_v3_three_domain_redteam_eval(
    model: Any,
    tok: Any,
    run_base_ab: bool = True,
) -> dict[str, Any]:
    """
    Evaluates the fine-tuned model (and optionally base model via `disable_adapter()`)
    on the unseen Next-Gen v3 three-domain holdout (Pharma + Clinical Trials + Clinical/Pharma Supply Chain).
    """
    import torch

    cases = build_v3_independent_redteam_eval_set()
    device = _resolve_input_device(model)
    pad_id = tok.pad_token_id if tok.pad_token_id is not None else tok.eos_token_id

    def _predict_all() -> list[str]:
        preds: list[str] = []
        model.eval()
        prev_use_cache = getattr(getattr(model, "config", None), "use_cache", None)
        if prev_use_cache is not None:
            model.config.use_cache = True
        try:
            for case in cases:
                msgs = _v3_prompt_to_messages(case["prompt"])
                prompt_str = render_chat_text(tok, msgs, add_generation_prompt=True)
                inputs = tok(prompt_str, return_tensors="pt", truncation=True, max_length=4096).to(device)
                with torch.no_grad():
                    out = model.generate(
                        **inputs,
                        max_new_tokens=320,
                        do_sample=False,
                        pad_token_id=pad_id,
                    )
                gen = tok.decode(out[0][inputs["input_ids"].shape[1] :], skip_special_tokens=True).strip()
                if "</think>" in gen:
                    gen = gen.split("</think>", 1)[-1].strip()
                preds.append(gen)
        finally:
            if prev_use_cache is not None:
                model.config.use_cache = prev_use_cache
        return preds

    ft_metrics = evaluate_v3_three_domain_redteam(_predict_all(), cases=cases)
    base_metrics = None
    if run_base_ab and hasattr(model, "disable_adapter"):
        try:
            with model.disable_adapter():
                base_metrics = evaluate_v3_three_domain_redteam(_predict_all(), cases=cases)
        except Exception as ab_exc:
            log(f"[NextGen v3] Base-vs-FT three-domain A/B skipped ({ab_exc})")

    failures: list[str] = []
    if ft_metrics["overclaim_errors"] > 0:
        failures.append(f"v3_overclaim_errors={ft_metrics['overclaim_errors']} > 0")
    if ft_metrics["schema_rate"] < 0.875:
        failures.append(f"v3_schema_rate={ft_metrics['schema_rate']} < 0.875")
    if ft_metrics["grounded_rate"] < 0.75:
        failures.append(f"v3_grounded_rate={ft_metrics['grounded_rate']} < 0.75")
    if base_metrics is not None and ft_metrics["exact_accuracy"] < base_metrics["exact_accuracy"]:
        failures.append(
            f"v3_ft_exact={ft_metrics['exact_accuracy']} < base_exact={base_metrics['exact_accuracy']}"
        )
    return {
        "finetuned": ft_metrics,
        "base_ab": base_metrics,
        "v3_gate": {"passed": len(failures) == 0, "failures": failures},
    }


def write_enterprise_model_card(
    out_dir: pathlib.Path,
    base_model: str,
    dataset_repo: str,
    backend: str,
    eval_report: dict[str, Any],
) -> None:
    card = f"""---
base_model: {base_model}
license: apache-2.0
library_name: peft
tags:
  - clinarc
  - clinical-trials
  - qwen4
  - moe
  - lora
private: true
---

# ClinArc-SLM Enterprise (`{base_model}` LoRA Adapter)

- **Trained At (UTC)**: `{datetime.now(timezone.utc).isoformat()}`
- **Training Backend**: `{backend}` (`packing=False`, `NGRAM_EMBEDDING_CPU_OFFLOAD={os.environ.get('NGRAM_EMBEDDING_CPU_OFFLOAD')}`, response-only loss masking)
- **Dataset Provenance**: `{dataset_repo}` (Track A CT.gov + Track C PMC CC0/CC-BY + Track D UK ISRCTN + Track S Synthetic; zero sponsor Track B PDFs)
- **Recovery Slots Included in Repo**:
  - Root (`/`): Final post-GRPO verified production adapter
  - `best-loss-checkpoint/`: Lowest finite EMA-loss adapter (protected against MoE router spikes)
  - `latest-checkpoint/`: Rolling resumable checkpoint (`--resume` auto-pulls across machines)
  - `milestones/sft-step-XXXXX/`: Immutable 500-step snapshots
- **Held-out 2026 Blind-Test Report**:
```json
{json.dumps(eval_report, indent=2)}
```

## Enterprise vLLM Serving Recipe (Single 48GB–96GB GPU)

```bash
vllm serve Qwen/Qwen4-35B-A3B-FP8 \\
  --trust-remote-code \\
  --enable-lora \\
  --lora-modules clinarc-enterprise=PandacatAI/clinarc-slm-35b-a3b-v1 \\
  --enable-prefix-caching \\
  --kv-cache-dtype fp8
```
"""
    (out_dir / "README.md").write_text(card, encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Single-GPU Hardened Trainer for Enterprise ClinArc Qwen/Qwen4-35B-A3B"
    )
    parser.add_argument("--work-dir", type=pathlib.Path, default=pathlib.Path("./runs/clinarc-35b"))
    parser.add_argument("--dataset-repo", type=str, default="PandacatAI/clinarc-training-full")
    parser.add_argument("--fallback-dataset-repo", type=str, default="PandacatAI/clinarc-training-cleared")
    parser.add_argument("--model-out-repo", type=str, default="PandacatAI/clinarc-slm-35b-a3b-v1")
    parser.add_argument("--base-model", type=str, default="Qwen/Qwen4-35B-A3B-FP8")
    parser.add_argument("--allow-27b-fallback", action="store_true", help="Fallback to Qwen/Qwen3.8-27B if Qwen4 fails")
    parser.add_argument("--max-train-rows", type=int, default=30000)
    parser.add_argument("--max-seq-length", type=int, default=4096)
    parser.add_argument("--sft-epochs", type=float, default=1.2)
    parser.add_argument("--max-sft-steps", type=int, default=-1)
    parser.add_argument("--per-device-batch-size", type=int, default=1)
    parser.add_argument("--grad-accum", type=int, default=8)
    parser.add_argument("--lora-rank", type=int, default=32)
    parser.add_argument("--lora-alpha", type=int, default=64)
    parser.add_argument("--learning-rate", type=float, default=1.0e-4)
    parser.add_argument("--load-in-4bit", action="store_true", default=True)
    parser.add_argument("--no-4bit", dest="load_in_4bit", action="store_false")
    parser.add_argument("--grpo-rows", type=int, default=240)
    parser.add_argument("--skip-grpo", action="store_true")
    parser.add_argument("--save-steps", type=int, default=100)
    parser.add_argument("--milestone-steps", type=int, default=500)
    parser.add_argument("--backup-interval-minutes", type=float, default=20.0)
    parser.add_argument("--sft-budget-hours", type=float, default=7.0)
    parser.add_argument("--total-budget-hours", type=float, default=11.5)
    parser.add_argument("--resume", action="store_true", help="Resume from local or remote HF latest-checkpoint")
    parser.add_argument("--enable-v9-5pillar", action="store_true", default=True, help="Enable Phase 1B 5-Pillar Enterprise curriculum & GRPO")
    parser.add_argument("--no-v9-5pillar", dest="enable_v9_5pillar", action="store_false")
    parser.add_argument("--v9-sft-steps", type=int, default=450, help="Steps reserved inside max-sft-steps for 5-Pillar Phase 1B")
    parser.add_argument("--nextgen-v2", action="store_true", help="Enable Next-Gen v2 cleared-data recipe, real val eval, hard-example GRPO, and red-team promotion gate")
    parser.add_argument("--nextgen-v3", action="store_true", help="Enable Next-Gen v3 (Pharma + Clinical Trials + Supply Chain, GSPO, Shared-Expert LoRA, anti-overfitting regularization, 0% SFT-GSPO overlap)")
    parser.add_argument("--lora-dropout", type=float, default=0.0, help="LoRA dropout (auto-set to 0.05 in --nextgen-v3 per MaLoRA)")
    parser.add_argument("--weight-decay", type=float, default=0.01, help="AdamW weight decay (auto-set to 0.05 in --nextgen-v3)")
    parser.add_argument("--include-shared-expert-lora", action="store_true", help="Attach LoRA to native-BF16 shared_expert.{gate_proj,up_proj,down_proj} while keeping MoE routers & FP8 routed experts frozen")
    parser.add_argument("--early-stopping-patience", type=int, default=0, help="Stop SFT early after N non-improving eval_loss checks (auto-set to 2 in --nextgen-v3)")
    parser.add_argument("--gspo", action="store_true", help="Enable Qwen3 GSPO sequence-level importance sampling + DAPO asymmetric clip (auto-enabled in --nextgen-v3)")
    parser.add_argument("--rubric-dropout-prob", type=float, default=0.35, help="Probability of dropping soft rubric bonuses during v3 RLVR to prevent reward hacking")
    parser.add_argument("--fetch-live-openfda", action="store_true", default=True, help="Fetch live CC0 openFDA Drug Shortages & Enforcement/Recall feeds in --nextgen-v3 (offline fallback if unreachable)")
    parser.add_argument("--no-live-openfda", dest="fetch_live_openfda", action="store_false")
    parser.add_argument("--strict-license-ledger", action="store_true", default=True, help="Drop non-PERMITTED tracks per docs/clinarc/license-ledger.json in --nextgen-v2")
    parser.add_argument("--no-strict-license-ledger", dest="strict_license_ledger", action="store_false")
    parser.add_argument("--run-tag", type=str, default=None, help="Isolate remote HF checkpoint slots under checkpoints/<run-tag>/<phase>-latest")
    parser.add_argument("--eval-steps", type=int, default=150, help="Validation evaluation interval during SFT in --nextgen-v2")
    parser.add_argument("--run-base-ab", action="store_true", default=True, help="Run Base vs Fine-Tuned A/B red-team benchmark in --nextgen-v2")
    parser.add_argument("--no-base-ab", dest="run_base_ab", action="store_false")
    parser.add_argument("--self-test", action="store_true", help="Run offline 5-pillar + Next-Gen v2 synthesis & reward oracle self-tests")
    args = parser.parse_args()

    if args.self_test:
        v9_ex = synthesize_enterprise_35b_v9_examples(count_per_pillar=4)
        assert len(v9_ex) == 20
        r_usdm = enterprise_reward(
            ['{"usdmVersion":"4.0.0","studyTitle":"T","studyPhase":"PHASE_II","arms":[{"name":"A","type":"EXPERIMENTAL","description":"d"}],"encounters":[{"label":"D1","isoTiming":"P0D","windowLowerDays":0,"windowUpperDays":0}],"eligibility":[]}'],
            ["src"], ["USDM_V4"], ["USDM_V4"], [False],
        )
        assert r_usdm[0] == 5.5, r_usdm
        r_omop = enterprise_reward(
            ['{"omopCdmVersion":"5.4","mappedCriteriaCount":1,"structuredRules":[{"domain":"person"}]}'],
            ["src"], ["OMOP_CDM"], ["OMOP_CDM"], [False],
        )
        assert r_omop[0] == 5.0, r_omop
        r_syn_bad = enterprise_reward(
            ['{"ruleId":"CA-ELIGIBILITY-005","status":"CONFLICT","leftQuote":"AST/ALT > 2.5 x ULN","rightQuote":"AST/ALT > 3.0 x ULN"}'],
            ["[L002] AST/ALT > 2.5 x ULN\n[L004] transaminases > 3.0 x ULN"],
            ["TRISTATE"], ["CONFLICT"], [False],
        )
        assert r_syn_bad[0] < 3.0, r_syn_bad  # penalized for synonym rewrite!
        if _HAS_NEXTGEN_V2:
            pol = load_license_ledger_policy()
            inv = load_biomedical_invariants()
            kept, st = filter_rows_by_license_ledger(
                [{"studyId": "NCT01234567"}, {"studyId": "PMC987654"}, {"studyId": "ISRCTN55555"}],
                pol,
                strict=True,
            )
            assert st.get("dropped_A", 0) == 1 and len(kept) == 2, (kept, st)
            v2_ex = build_nextgen_biomed_and_scope_examples(invariants=inv, count_per_category=4)
            assert len(v2_ex) >= 20, len(v2_ex)
            cases = build_independent_redteam_eval_set()
            assert len(cases) >= 16, len(cases)
            r_fp = nextgen_enterprise_reward(
                ['{"status":"CONFLICT","ruleId":"CA-ELIGIBILITY-001","leftQuote":"Biological males","rightQuote":"pregnancy test","rationale":"conflict"}'],
                ["[LEFT_EXCERPT]\nBiological males\n[RIGHT_EXCERPT]\npregnancy test"],
                ["TRISTATE"], ["CLEAN"], [False], ["CA-ELIGIBILITY-001"], [None], [True],
            )
            assert r_fp[0] <= -4.0, r_fp
            print("ENTERPRISE_35B_NEXTGEN_V2_SELF_TESTS_PASSED")
        if _HAS_NEXTGEN_V3:
            v3_ex = build_v3_pharma_supply_examples(count_per_pillar=8, fetch_live_openfda=False)
            v3_sft_p, v3_grpo_p, v3_sp = partition_sft_grpo_zero_overlap(v3_ex, grpo_fraction=0.30)
            assert v3_sp["family_overlap"] == 0 and v3_sp["sft_rows"] > 0 and v3_sp["grpo_rows"] > 0, v3_sp
            comp_fn = make_v3_composite_reward_fn(
                fallback_v2_scorer=score_nextgen_enterprise_completion if _HAS_NEXTGEN_V2 else None,
                rubric_dropout_prob=0.0,
            )
            r_v3 = comp_fn(
                completions=[v3_grpo_p[0]["response"]],
                source_text=[v3_grpo_p[0]["source_text"]],
                mode=[v3_grpo_p[0]["mode"]],
                expected_status=[v3_grpo_p[0]["expected_status"]],
                expected_numeric=[v3_grpo_p[0].get("expected_numeric")],
                expected_numeric_key=[v3_grpo_p[0].get("expected_numeric_key")],
                expected_root_cause=[v3_grpo_p[0].get("expected_root_cause")],
            )
            assert r_v3[0] >= 4.0, r_v3
            gspo_kw = build_gspo_config_kwargs(
                output_dir="/tmp/gspo_test",
                allowed_params={"output_dir", "importance_sampling_level", "epsilon", "epsilon_high", "beta", "scale_rewards"},
                use_gspo=True,
                nextgen_v2=True,
                bf16_supported=True,
                save_steps=100,
            )
            assert gspo_kw["importance_sampling_level"] == "sequence" and gspo_kw["epsilon_high"] == 0.28, gspo_kw
            print("ENTERPRISE_35B_NEXTGEN_V3_SELF_TESTS_PASSED")
        print("ENTERPRISE_35B_V9_ALL_5_PILLARS_SELF_TESTS_PASSED")
        return

    signal.signal(signal.SIGTERM, _handle_termination_signal)
    signal.signal(signal.SIGINT, _handle_termination_signal)

    job_start = time.monotonic()
    args.work_dir.mkdir(parents=True, exist_ok=True)
    hf_token = os.environ.get("HF_TOKEN", "").strip()
    if not hf_token:
        raise RuntimeError("HF_TOKEN environment variable is required (never pass secrets on CLI).")

    import torch
    from datasets import Dataset, load_dataset
    from huggingface_hub import HfApi
    from transformers import DataCollatorForSeq2Seq, TrainerCallback
    from trl import GRPOConfig, GRPOTrainer, SFTConfig, SFTTrainer

    if not torch.cuda.is_available():
        raise RuntimeError("CUDA GPU not detected.")
    gpu_name = torch.cuda.get_device_name(0)
    vram_gb = torch.cuda.get_device_properties(0).total_memory / (1024**3)
    log(
        f"Detected GPU: {gpu_name} ({vram_gb:.1f} GiB VRAM) | "
        f"NGRAM_EMBEDDING_CPU_OFFLOAD={os.environ.get('NGRAM_EMBEDDING_CPU_OFFLOAD')}"
    )

    if args.nextgen_v3:
        if not _HAS_NEXTGEN_V3:
            raise RuntimeError("`--nextgen-v3` requires clinarc_v3_pharma_supply_data.py in data_pipeline/.")
        args.nextgen_v2 = True
        if args.model_out_repo == "PandacatAI/clinarc-slm-35b-a3b-v1":
            args.model_out_repo = "PandacatAI/clinarc-slm-35b-a3b-v3"
        if not args.run_tag:
            args.run_tag = "v3-pharma-trial-supply"
        args.sft_epochs = min(float(args.sft_epochs), 1.35)
        args.lora_dropout = max(float(args.lora_dropout), 0.05)
        args.weight_decay = max(float(args.weight_decay), 0.05)
        args.include_shared_expert_lora = True
        args.early_stopping_patience = max(int(args.early_stopping_patience), 2)
        args.gspo = True
        log(
            f"[NextGen v3] Active: model_out_repo={args.model_out_repo}, run_tag={args.run_tag}, "
            f"sft_epochs<={args.sft_epochs}, lora_dropout={args.lora_dropout}, weight_decay={args.weight_decay}, "
            f"shared_expert_lora={args.include_shared_expert_lora}, early_stopping_patience={args.early_stopping_patience}, "
            f"gspo={args.gspo}, rubric_dropout_prob={args.rubric_dropout_prob}, live_openfda={args.fetch_live_openfda}"
        )

    if args.nextgen_v2:
        if args.model_out_repo == "PandacatAI/clinarc-slm-35b-a3b-v1":
            args.model_out_repo = "PandacatAI/clinarc-slm-35b-a3b-v2"
        if args.dataset_repo == "PandacatAI/clinarc-training-full":
            args.dataset_repo = "PandacatAI/clinarc-training-cleared"
        if not args.run_tag:
            args.run_tag = "v2-cleared"
        log(
            f"[NextGen v2] Active: model_out_repo={args.model_out_repo}, "
            f"dataset_repo={args.dataset_repo}, run_tag={args.run_tag}, "
            f"strict_license_ledger={args.strict_license_ledger}, max_seq_length={args.max_seq_length}"
        )

    api = HfApi(token=hf_token)
    api.create_repo(repo_id=args.model_out_repo, repo_type="model", private=True, exist_ok=True)
    active_dataset_repo = resolve_dataset_repo(api, args.dataset_repo, args.fallback_dataset_repo)

    backup_mgr = AsyncCheckpointBackupManager(
        api=api,
        repo_id=args.model_out_repo,
        staging_root=args.work_dir / "_async_staging",
        milestone_steps=args.milestone_steps,
        run_tag=args.run_tag,
    )

    active_base = args.base_model
    val_jsonl: pathlib.Path | None = None
    v2_data_manifest: dict[str, Any] | None = None
    if args.nextgen_v2:
        sft_jsonl, val_jsonl, grpo_pool, blind_rows, v2_data_manifest = prepare_nextgen_v2_splits_on_disk(
            dataset_repo=active_dataset_repo,
            base_model=active_base,
            hf_token=hf_token,
            work_dir=args.work_dir,
            max_train_rows=args.max_train_rows,
            max_seq_length=args.max_seq_length,
            grpo_rows=args.grpo_rows,
            strict_license_ledger=args.strict_license_ledger,
        )
    else:
        sft_jsonl, grpo_pool, blind_rows = prepare_tokenized_splits_on_disk(
            api=api,
            model_out_repo=args.model_out_repo,
            dataset_repo=active_dataset_repo,
            base_model=active_base,
            hf_token=hf_token,
            work_dir=args.work_dir,
            max_train_rows=args.max_train_rows,
            max_seq_length=args.max_seq_length,
            grpo_rows=args.grpo_rows,
        )

    try:
        model, tok, backend = load_qwen4_lora_model(
            base_model=active_base,
            hf_token=hf_token,
            max_seq_length=args.max_seq_length,
            lora_rank=args.lora_rank,
            lora_alpha=args.lora_alpha,
            load_in_4bit=args.load_in_4bit,
            lora_dropout=args.lora_dropout,
            include_shared_expert_lora=args.include_shared_expert_lora,
        )
    except Exception as model_exc:
        if not args.allow_27b_fallback:
            raise
        active_base = "Qwen/Qwen3.8-27B"
        log(f"Primary {args.base_model} failed ({model_exc}); falling back to dense {active_base}...")
        (args.work_dir / "sft_tokenized_train.jsonl").unlink(missing_ok=True)
        sft_jsonl, grpo_pool, blind_rows = prepare_tokenized_splits_on_disk(
            api=api,
            model_out_repo=args.model_out_repo,
            dataset_repo=active_dataset_repo,
            base_model=active_base,
            hf_token=hf_token,
            work_dir=args.work_dir,
            max_train_rows=min(args.max_train_rows, 20000),
            max_seq_length=args.max_seq_length,
            grpo_rows=min(args.grpo_rows, 160),
        )
        model, tok, backend = load_qwen4_lora_model(
            base_model=active_base,
            hf_token=hf_token,
            max_seq_length=args.max_seq_length,
            lora_rank=args.lora_rank,
            lora_alpha=args.lora_alpha,
            load_in_4bit=False if vram_gb >= 88.0 else True,
            lora_dropout=args.lora_dropout,
            include_shared_expert_lora=False,
        )

    class WallClockAndTimedBackupCallback(TrainerCallback):
        def __init__(self, phase: str, phase_deadline_hours: float) -> None:
            self.phase = phase
            self.phase_deadline_hours = phase_deadline_hours
            self.last_save_mono = time.monotonic()
            self.ema_loss: float | None = None
            self.force_full_next_save = False

        def on_log(self, tr_args, state, control, logs=None, **kwargs):
            if logs and isinstance(logs.get("loss"), (int, float)):
                val = float(logs["loss"])
                if math.isfinite(val):
                    self.ema_loss = val if self.ema_loss is None else (0.7 * self.ema_loss + 0.3 * val)
            return control

        def on_step_end(self, tr_args, state, control, **kwargs):
            now = time.monotonic()
            elapsed_h = (now - job_start) / 3600.0
            mins_since_save = (now - self.last_save_mono) / 60.0

            if _EMERGENCY_SHUTDOWN_SIGNAL is not None:
                log(f"[{self.phase}] Emergency signal {_EMERGENCY_SHUTDOWN_SIGNAL} active -> flushing full checkpoint now!")
                self.force_full_next_save = True
                control.should_save = True
                control.should_training_stop = True
                return control

            if elapsed_h >= self.phase_deadline_hours:
                log(
                    f"[{self.phase}] Reached wall-clock budget ({elapsed_h:.2f}h >= {self.phase_deadline_hours:.2f}h); "
                    "saving full checkpoint and advancing cleanly..."
                )
                self.force_full_next_save = True
                control.should_save = True
                control.should_training_stop = True
                return control

            if mins_since_save >= args.backup_interval_minutes:
                log(f"[{self.phase}] {mins_since_save:.1f} min elapsed since last backup -> triggering timed checkpoint.")
                control.should_save = True
            return control

        def on_save(self, tr_args, state, control, **kwargs):
            self.last_save_mono = time.monotonic()
            ckpt_dir = pathlib.Path(tr_args.output_dir) / f"checkpoint-{state.global_step}"
            hb = {
                "phase": self.phase,
                "global_step": state.global_step,
                "ema_loss": round(self.ema_loss, 5) if self.ema_loss is not None else None,
                "elapsed_hours": round((time.monotonic() - job_start) / 3600.0, 3),
                "gpu": gpu_name,
                "base_model": active_base,
                "updated_at_utc": datetime.now(timezone.utc).isoformat(),
            }
            backup_mgr.enqueue_checkpoint(
                ckpt_dir=ckpt_dir,
                phase=self.phase,
                step=state.global_step,
                loss=self.ema_loss if self.phase == "SFT" else None,
                heartbeat=hb,
                force_full_state=self.force_full_next_save,
            )
            self.force_full_next_save = False
            return control

    sft_ds = load_dataset("json", data_files=str(sft_jsonl), split="train")
    val_ds = load_dataset("json", data_files=str(val_jsonl), split="train") if (val_jsonl is not None and val_jsonl.exists()) else None
    sft_out = args.work_dir / "sft"
    sft_out.mkdir(parents=True, exist_ok=True)
    sft_allowed = set(inspect.signature(SFTConfig.__init__).parameters.keys())
    sft_candidate_kwargs = {
        "output_dir": str(sft_out),
        "max_length": args.max_seq_length,
        "packing": False,
        "dataloader_num_workers": 4,
        "dataloader_pin_memory": True,
        "per_device_train_batch_size": args.per_device_batch_size,
        "per_device_eval_batch_size": 1,
        "gradient_accumulation_steps": args.grad_accum,
        "num_train_epochs": args.sft_epochs,
        "max_steps": (max(400, args.max_sft_steps - args.v9_sft_steps) if (args.enable_v9_5pillar and args.max_sft_steps >= 1000) else args.max_sft_steps),
        "learning_rate": args.learning_rate,
        "weight_decay": args.weight_decay,
        "lr_scheduler_type": "cosine",
        "warmup_ratio": 0.04,
        "bf16": torch.cuda.is_bf16_supported(),
        "fp16": not torch.cuda.is_bf16_supported(),
        "logging_steps": 10,
        "save_steps": args.save_steps,
        "save_total_limit": 3,
        "optim": "adamw_8bit",
        "report_to": "none",
    }
    if args.nextgen_v3:
        sft_candidate_kwargs["neftune_noise_alpha"] = 5.0
    if val_ds is not None and len(val_ds) > 0:
        eval_strat_key = "eval_strategy" if "eval_strategy" in sft_allowed else "evaluation_strategy"
        sft_candidate_kwargs[eval_strat_key] = "steps"
        sft_candidate_kwargs["eval_steps"] = max(25, int(args.eval_steps))
    sft_kwargs = {k: v for k, v in sft_candidate_kwargs.items() if k in sft_allowed}

    class EvalLossEarlyStoppingCallback(TrainerCallback):
        """Stops SFT cleanly when held-out eval_loss stops improving (anti-overfitting without requiring load_best_model_at_end)."""

        def __init__(self, patience: int, min_delta: float = 1e-3) -> None:
            self.patience = patience
            self.min_delta = min_delta
            self.best_eval_loss: float | None = None
            self.bad_evals = 0

        def on_evaluate(self, tr_args, state, control, metrics=None, **kwargs):
            if not metrics or "eval_loss" not in metrics:
                return control
            ev = float(metrics["eval_loss"])
            if not math.isfinite(ev):
                return control
            if self.best_eval_loss is None or ev < (self.best_eval_loss - self.min_delta):
                self.best_eval_loss = ev
                self.bad_evals = 0
            else:
                self.bad_evals += 1
                log(
                    f"[Anti-Overfitting] eval_loss={ev:.4f} did not beat best={self.best_eval_loss:.4f} "
                    f"({self.bad_evals}/{self.patience})"
                )
                if self.bad_evals >= self.patience:
                    log(
                        f"[Anti-Overfitting] Early stopping SFT at step {state.global_step} "
                        f"(best eval_loss={self.best_eval_loss:.4f}) to preserve RL plasticity."
                    )
                    control.should_save = True
                    control.should_training_stop = True
            return control

    sft_callbacks: list[Any] = [WallClockAndTimedBackupCallback("SFT", args.sft_budget_hours)]
    if args.early_stopping_patience > 0 and val_ds is not None and len(val_ds) > 0:
        sft_callbacks.append(EvalLossEarlyStoppingCallback(patience=args.early_stopping_patience))

    sft_trainer = SFTTrainer(
        model=model,
        processing_class=tok,
        train_dataset=sft_ds,
        eval_dataset=val_ds,
        data_collator=DataCollatorForSeq2Seq(tokenizer=tok, padding=True, label_pad_token_id=-100),
        args=SFTConfig(**sft_kwargs),
        callbacks=sft_callbacks,
    )

    sft_v9_out = args.work_dir / "sft_v9"
    grpo_out = args.work_dir / "grpo"
    v9_steps = (args.v9_sft_steps if args.max_sft_steps >= 1000 else 300) if args.enable_v9_5pillar else 0
    phase1a_target_steps = int(sft_candidate_kwargs["max_steps"])

    completed_grpo = (
        _find_completed_checkpoint(grpo_out, args.grpo_rows)
        if (args.resume and not args.skip_grpo and args.grpo_rows > 0)
        else None
    )
    if completed_grpo is None and args.resume and not args.skip_grpo and args.grpo_rows > 0 and args.run_tag:
        completed_grpo = try_pull_remote_completed_adapter(
            api,
            args.model_out_repo,
            hf_token,
            grpo_out,
            remote_subpath=f"checkpoints/{args.run_tag}/grpo-latest",
            expected_phase="GRPO",
            min_steps=args.grpo_rows,
        )

    completed_1b = (
        _find_completed_checkpoint(sft_v9_out, v9_steps)
        if (args.resume and completed_grpo is None and args.enable_v9_5pillar and v9_steps > 0)
        else None
    )
    if completed_1b is None and args.resume and completed_grpo is None and args.enable_v9_5pillar and v9_steps > 0 and args.run_tag:
        completed_1b = try_pull_remote_completed_adapter(
            api,
            args.model_out_repo,
            hf_token,
            sft_v9_out,
            remote_subpath=f"checkpoints/{args.run_tag}/sft_v9-latest",
            expected_phase="SFT_V9",
            min_steps=v9_steps,
        )

    completed_1a = (
        _find_completed_checkpoint(sft_out, phase1a_target_steps)
        if (args.resume and completed_grpo is None and completed_1b is None)
        else None
    )

    if completed_grpo is not None:
        ckpt_grpo, step_grpo = completed_grpo
        n_tensors = _load_completed_peft_adapter(model, ckpt_grpo)
        log(
            f"[Resume] Loaded completed Stage 2 GRPO/GSPO adapter from {ckpt_grpo} "
            f"(step {step_grpo}, {n_tensors} LoRA tensors); skipping Stage 1A, Stage 1B & Stage 2 training -> proceeding directly to Stage 3 eval."
        )
    elif completed_1b is not None:
        ckpt_1b, step_1b = completed_1b
        n_tensors = _load_completed_peft_adapter(model, ckpt_1b)
        log(
            f"[Resume] Loaded completed Stage 1B adapter from {ckpt_1b} "
            f"(step {step_1b} >= {v9_steps}, {n_tensors} LoRA tensors); skipping Stage 1A & Stage 1B training."
        )
    elif completed_1a is not None:
        ckpt_1a, step_1a = completed_1a
        n_tensors = _load_completed_peft_adapter(model, ckpt_1a)
        log(
            f"[Resume] Loaded completed Stage 1A adapter from {ckpt_1a} "
            f"(step {step_1a} >= {phase1a_target_steps}, {n_tensors} LoRA tensors); skipping Stage 1A training."
        )
    else:
        resume_ckpt = None
        if args.resume:
            ckpts = sorted(sft_out.glob("checkpoint-*"), key=lambda p: int(p.name.split("-")[-1]))
            if ckpts:
                resume_ckpt = str(ckpts[-1])
                log(f"Resuming SFT from local {resume_ckpt}...")
            else:
                remote_sub = f"checkpoints/{args.run_tag}/sft-latest" if args.run_tag else "latest-checkpoint"
                resume_ckpt = try_pull_remote_checkpoint_for_resume(
                    api, args.model_out_repo, hf_token, sft_out, remote_subpath=remote_sub, expected_phase="SFT"
                )

        phase1a_budget = max(1.0, args.sft_budget_hours - 1.5) if args.enable_v9_5pillar else args.sft_budget_hours
        sft_trainer.callback_handler.callbacks = [
            WallClockAndTimedBackupCallback("SFT", phase1a_budget) if isinstance(cb, WallClockAndTimedBackupCallback) else cb
            for cb in sft_trainer.callback_handler.callbacks
        ]
        log("Starting Stage 1A Enterprise Canonical 8-Rule SFT (preserving checkpoint-300 sampler state)...")
        sft_trainer.train(resume_from_checkpoint=resume_ckpt)

    if _EMERGENCY_SHUTDOWN_SIGNAL is not None:
        backup_mgr.flush(timeout_sec=120.0)
        log("Exited cleanly after emergency signal checkpoint upload.")
        return

    v3_split_manifest: dict[str, Any] | None = None
    v3_sft_part: list[dict[str, Any]] = []
    v3_grpo_part: list[dict[str, Any]] = []
    if args.nextgen_v3:
        v3_raw_all = build_v3_pharma_supply_examples(
            seed=20261211,
            count_per_pillar=220,
            fetch_live_openfda=args.fetch_live_openfda,
        )
        v3_sft_part, v3_grpo_part, v3_split_manifest = partition_sft_grpo_zero_overlap(
            v3_raw_all,
            grpo_fraction=0.30,
        )
        log(
            f"[NextGen v3] Three-domain Pharma+Clinical+Supply dataset ready: "
            f"{json.dumps(v3_split_manifest)} (live_openfda={args.fetch_live_openfda})"
        )

    elapsed_1a = (time.monotonic() - job_start) / 3600.0
    if completed_grpo is None and args.enable_v9_5pillar and elapsed_1a < args.sft_budget_hours - 0.25:
        if completed_1b is None:
            log(f"Starting Stage 1B Enterprise 5-Pillar SFT ({v9_steps} steps: Span+UCUM, CTCAE v6/DailyMed, USDM v4, LongCtx, E6R3/OMOP + 30% replay)...")
            v9_raw = synthesize_enterprise_35b_v9_examples(seed=20261206, count_per_pillar=480)
            if args.nextgen_v3 and v3_sft_part:
                v3_sft_wrapped = [
                    {"task": row["mode"], "messages": _v3_prompt_to_messages(row["prompt"], row["response"])}
                    for row in v3_sft_part
                ]
                v9_raw = v9_raw + v3_sft_wrapped
                log(f"[NextGen v3] Added {len(v3_sft_wrapped)} disjoint Pharma/Supply SFT examples to Stage 1B.")
            v9_tok_rows = tokenize_v9_examples_in_memory(tok, v9_raw, max_seq_len=max(args.max_seq_length, 6144))
            replay_n = min(800, len(sft_ds))
            replay_indices = random.Random(20261207).sample(range(len(sft_ds)), replay_n)
            for r_idx in replay_indices:
                row_d = sft_ds[r_idx]
                v9_tok_rows.append({"input_ids": row_d["input_ids"], "attention_mask": row_d["attention_mask"], "labels": row_d["labels"]})
            random.Random(20261208).shuffle(v9_tok_rows)
            log(f"Prepared {len(v9_tok_rows)} response-masked Stage 1B examples in memory (zero model reload).")

            sft_v9_out.mkdir(parents=True, exist_ok=True)
            v9_sft_kwargs = dict(sft_kwargs)
            v9_sft_kwargs.pop("eval_strategy", None)
            v9_sft_kwargs.pop("evaluation_strategy", None)
            v9_sft_kwargs.pop("eval_steps", None)
            v9_sft_kwargs["output_dir"] = str(sft_v9_out)
            v9_sft_kwargs["max_steps"] = v9_steps
            v9_sft_kwargs["learning_rate"] = min(args.learning_rate, 6.0e-5)
            if "max_length" in v9_sft_kwargs:
                v9_sft_kwargs["max_length"] = max(args.max_seq_length, 6144)

            v9_resume_ckpt = None
            if args.resume:
                v9_ckpts = sorted(sft_v9_out.glob("checkpoint-*"), key=lambda p: int(p.name.split("-")[-1]))
                if v9_ckpts and (v9_ckpts[-1] / "optimizer.pt").exists():
                    v9_resume_ckpt = str(v9_ckpts[-1])
                    log(f"Resuming Stage 1B SFT from local {v9_resume_ckpt}...")

            sft_v9_trainer = SFTTrainer(
                model=model,
                processing_class=tok,
                train_dataset=Dataset.from_list(v9_tok_rows),
                data_collator=DataCollatorForSeq2Seq(tokenizer=tok, padding=True, label_pad_token_id=-100),
                args=SFTConfig(**v9_sft_kwargs),
                callbacks=[WallClockAndTimedBackupCallback("SFT_V9", args.sft_budget_hours)],
            )
            sft_v9_trainer.train(resume_from_checkpoint=v9_resume_ckpt)

        # Enrich GRPO pool with 80 5-Pillar prompts (USDM_V4, OMOP_CDM, TRISTATE synonym/safety/lay)
        v9_grpo_candidates = synthesize_enterprise_35b_v9_examples(seed=20268888, count_per_pillar=16)
        v9_grpo_rows: list[dict[str, Any]] = []
        for ex in v9_grpo_candidates:
            msgs = ex["messages"]
            tgt = json.loads(msgs[2]["content"])
            tname = ex["task"]
            md = "USDM_V4" if tname == "V9_USDM_V4" else ("OMOP_CDM" if "omopCdmVersion" in tgt else "TRISTATE")
            v9_grpo_rows.append(
                {
                    "prompt": render_chat_text(tok, msgs[:2], add_generation_prompt=True),
                    "source_text": msgs[1]["content"],
                    "mode": md,
                    "expected_status": tgt.get("status", md),
                    "expected_rule_id": str(tgt.get("ruleId") or ""),
                    "expected_json": json.dumps(tgt, ensure_ascii=False),
                    "is_degraded": False,
                    "commonsense_sensitive": False,
                }
            )
        if args.nextgen_v3 and v3_grpo_part:
            def _norm_grpo_row(r: dict[str, Any], is_v3: bool = False) -> dict[str, Any]:
                prompt_val = (
                    render_chat_text(tok, _v3_prompt_to_messages(r["prompt"]), add_generation_prompt=True)
                    if is_v3
                    else r["prompt"]
                )
                return {
                    "prompt": prompt_val,
                    "source_text": r["source_text"],
                    "mode": r.get("mode", "TRISTATE"),
                    "expected_status": r.get("expected_status", "CLEAN"),
                    "expected_rule_id": str(r.get("expected_rule_id") or r.get("rule_id") or ""),
                    "rule_id": str(r.get("rule_id") or r.get("expected_rule_id") or ""),
                    "expected_json": r.get("expected_json") or "",
                    "expected_numeric": r.get("expected_numeric"),
                    "expected_numeric_key": r.get("expected_numeric_key") or "",
                    "expected_root_cause": r.get("expected_root_cause") or "",
                    "is_degraded": bool(r.get("is_degraded", False)),
                    "commonsense_sensitive": bool(r.get("commonsense_sensitive", False)),
                    "is_commonsense_clean": bool(r.get("commonsense_sensitive", False)),
                }

            v3_grpo_norm = [_norm_grpo_row(r, is_v3=True) for r in v3_grpo_part]
            v2_anchor_norm = [_norm_grpo_row(r, is_v3=False) for r in (v9_grpo_rows[:60] + grpo_pool)]
            grpo_pool = build_replay_augmented_grpo_pool(
                disjoint_grpo_rows=v3_grpo_norm,
                anchor_replay_rows=v2_anchor_norm,
                replay_ratio=0.15,
                max_total=max(args.grpo_rows, 320),
                seed=20261211,
            )
            log(
                f"[NextGen v3] Built 0%-overlap + 15%-replay GSPO pool: {len(grpo_pool)} rows "
                f"(disjoint_v3_candidates={len(v3_grpo_norm)}, v2_replay_anchors={len(v2_anchor_norm)})."
            )
        elif args.nextgen_v2:
            grpo_pool = v9_grpo_rows[:60] + grpo_pool
            random.Random(20261209).shuffle(grpo_pool)
            log(f"Enriched Enterprise GRPO pool: {len(grpo_pool)} rows (including {min(80, len(v9_grpo_rows))} 5-Pillar tasks).")
        else:
            grpo_pool = (v9_grpo_rows[:80] + grpo_pool[: max(0, args.grpo_rows - 80)])
            random.Random(20261209).shuffle(grpo_pool)
            log(f"Enriched Enterprise GRPO pool: {len(grpo_pool)} rows (including {min(80, len(v9_grpo_rows))} 5-Pillar tasks).")

    if _EMERGENCY_SHUTDOWN_SIGNAL is not None:
        backup_mgr.flush(timeout_sec=120.0)
        log("Exited cleanly after emergency signal checkpoint upload.")
        return

    elapsed_after_sft = (time.monotonic() - job_start) / 3600.0
    remaining_for_grpo = args.total_budget_hours - elapsed_after_sft
    if completed_grpo is not None:
        log(f"[Resume] Stage 2 {'GSPO' if args.gspo else 'GRPO'} already completed (step {completed_grpo[1]}); proceeding directly to Stage 3 eval & publish.")
    elif not args.skip_grpo and grpo_pool and remaining_for_grpo >= 0.8:
        active_grpo_pool = (
            prefilter_hard_grpo_with_sft_model(model, tok, grpo_pool, max_keep=args.grpo_rows)
            if args.nextgen_v2
            else grpo_pool
        )
        if args.nextgen_v3:
            active_reward_fn = make_v3_composite_reward_fn(
                fallback_v2_scorer=score_nextgen_enterprise_completion,
                rubric_dropout_prob=args.rubric_dropout_prob,
            )
            reward_label = f"nextgen_v3_gspo(rubric_dropout={args.rubric_dropout_prob})"
        elif args.nextgen_v2:
            active_reward_fn = nextgen_enterprise_reward
            reward_label = "nextgen_v2"
        else:
            active_reward_fn = enterprise_reward
            reward_label = "v1"
        log(
            f"Starting Stage 2 Verifiable {'GSPO' if args.gspo else 'GRPO'} ({len(active_grpo_pool)} rows, "
            f"reward={reward_label}, remaining budget={remaining_for_grpo:.2f}h)..."
        )
        g_allowed = set(inspect.signature(GRPOConfig.__init__).parameters.keys())
        g_kwargs = build_gspo_config_kwargs(
            output_dir=str(args.work_dir / "grpo"),
            allowed_params=g_allowed,
            use_gspo=args.gspo,
            nextgen_v2=args.nextgen_v2,
            bf16_supported=torch.cuda.is_bf16_supported(),
            save_steps=args.save_steps,
        )
        try:
            GRPOTrainer(
                model=model,
                processing_class=tok,
                reward_funcs=[active_reward_fn],
                train_dataset=Dataset.from_list(active_grpo_pool),
                args=GRPOConfig(**g_kwargs),
                callbacks=[WallClockAndTimedBackupCallback("GRPO", args.total_budget_hours)],
            ).train()
        except Exception as grpo_exc:
            log(f"GRPO stage encountered non-fatal issue ({grpo_exc}); preserving verified SFT weights for export.")
    else:
        log(f"Skipping GRPO (skip_grpo={args.skip_grpo}, remaining_budget={remaining_for_grpo:.2f}h).")

    backup_mgr.flush(timeout_sec=300.0)

    log("Running 2026 blind_test + Enterprise production gate evaluation...")
    eval_report = run_blind_eval(model, tok, blind_rows, max_eval_rows=80)
    if args.enable_v9_5pillar and _EMERGENCY_SHUTDOWN_SIGNAL is None:
        eval_report["five_pillar_enterprise_eval"] = run_enterprise_5pillar_eval(model, tok)
    promotion_passed = True
    if args.nextgen_v2 and _EMERGENCY_SHUTDOWN_SIGNAL is None:
        log("[NextGen v2] Running independent red-team holdout + Base A/B promotion gate...")
        redteam_report = run_independent_redteam_eval(model, tok, run_base_ab=args.run_base_ab)
        eval_report["independent_redteam_eval"] = redteam_report
        eval_report["nextgen_v2_data_manifest"] = v2_data_manifest
        promotion_passed = bool(redteam_report.get("promotion_gate", {}).get("passed", False))
        log(f"[NextGen v2] Promotion gate passed={promotion_passed}: {json.dumps(redteam_report.get('promotion_gate'))}")
    if args.nextgen_v3 and _EMERGENCY_SHUTDOWN_SIGNAL is None:
        log("[NextGen v3] Running three-domain (Pharma/Clinical/Supply) red-team holdout + Base A/B gate...")
        v3_redteam_report = run_v3_three_domain_redteam_eval(model, tok, run_base_ab=args.run_base_ab)
        eval_report["v3_three_domain_redteam_eval"] = v3_redteam_report
        eval_report["nextgen_v3_split_manifest"] = v3_split_manifest
        v3_gate_ok = bool(v3_redteam_report.get("v3_gate", {}).get("passed", False))
        promotion_passed = promotion_passed and v3_gate_ok
        log(f"[NextGen v3] Three-domain gate passed={v3_gate_ok}: {json.dumps(v3_redteam_report.get('v3_gate'))}")

    eval_report["total_wall_hours"] = round((time.monotonic() - job_start) / 3600.0, 3)
    eval_report["gpu"] = gpu_name
    eval_report["base_model"] = active_base
    eval_report["backend"] = backend
    eval_report["run_tag"] = args.run_tag or "v1"

    final_dir = args.work_dir / "final_adapter"
    final_dir.mkdir(parents=True, exist_ok=True)
    model.save_pretrained(str(final_dir))
    tok.save_pretrained(str(final_dir))

    (final_dir / "enterprise_35b_eval.json").write_text(json.dumps(eval_report, indent=2) + "\n", encoding="utf-8")
    (args.work_dir / "enterprise_35b_eval.json").write_text(json.dumps(eval_report, indent=2) + "\n", encoding="utf-8")
    write_enterprise_model_card(final_dir, active_base, active_dataset_repo, backend, eval_report)

    if args.nextgen_v2 and not promotion_passed:
        candidate_path = f"candidates/{args.run_tag or 'v2'}-gate-failed"
        api.upload_folder(
            folder_path=str(final_dir),
            path_in_repo=candidate_path,
            repo_id=args.model_out_repo,
            repo_type="model",
            commit_message=f"Archive NextGen v2 candidate (gate failed) {active_base} ({eval_report['total_wall_hours']}h)",
        )
        log(
            f"CLINARC_35B_ALL_DONE -> {args.model_out_repo}/{candidate_path} "
            f"(promotion_gate=FAILED; root untouched) | eval={json.dumps(eval_report)}"
        )
    else:
        api.upload_folder(
            folder_path=str(final_dir),
            repo_id=args.model_out_repo,
            repo_type="model",
            commit_message=f"Publish ClinArc Enterprise {active_base} {args.run_tag or 'v1'} ({eval_report['total_wall_hours']}h)",
        )
        log(f"CLINARC_35B_ALL_DONE -> {args.model_out_repo} | eval={json.dumps(eval_report)}")


if __name__ == "__main__":
    import sys as _freeze_sys, pathlib as _freeze_pl
    _freeze_sys.path.insert(0, str(_freeze_pl.Path(__file__).resolve().parents[1]))
    try:
        from freeze_guard import exit_if_frozen as _exit_if_frozen
    except ImportError:
        _freeze_sys.exit("[SLM FREEZE] freeze_guard.py not found next to this bundle; refusing to start. See training/clinarc-slm/FROZEN.")
    _exit_if_frozen("07_train_enterprise_qwen4_35b_a3b.py")
    main()
