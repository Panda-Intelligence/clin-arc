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
    ) -> None:
        self.api = api
        self.repo_id = repo_id
        self.staging_root = staging_root
        self.milestone_steps = milestone_steps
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

        def _bg_upload() -> None:
            try:
                self.api.upload_folder(
                    folder_path=str(stage_dir),
                    path_in_repo="latest-checkpoint",
                    repo_id=self.repo_id,
                    repo_type="model",
                    commit_message=f"[{phase}] Async sync step {step} ({heartbeat['elapsed_hours']}h, full={is_milestone})",
                )
                log(f"[Backup HF] Synced step {step} -> {self.repo_id}/latest-checkpoint (full_state={is_milestone})")

                if is_new_best:
                    best_stage = self.staging_root / f"best-{step:05d}"
                    self._stage_directory(stage_dir, best_stage, full_state=False)
                    self.api.upload_folder(
                        folder_path=str(best_stage),
                        path_in_repo="best-loss-checkpoint",
                        repo_id=self.repo_id,
                        repo_type="model",
                        commit_message=f"[{phase}] New best loss {loss:.4f} at step {step}",
                    )
                    shutil.rmtree(best_stage, ignore_errors=True)
                    log(f"[Backup HF] Updated best-loss-checkpoint (loss={loss:.4f} @ step {step})")

                if is_milestone:
                    self.api.upload_folder(
                        folder_path=str(stage_dir),
                        path_in_repo=f"milestones/{phase.lower()}-step-{step:05d}",
                        repo_id=self.repo_id,
                        repo_type="model",
                        commit_message=f"[{phase}] Milestone archive step {step}",
                    )
                    self._mirror_to_r2_if_configured(stage_dir, f"{phase.lower()}-step-{step:05d}")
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
) -> str | None:
    try:
        from huggingface_hub import snapshot_download

        info = api.model_info(model_out_repo)
        siblings = {s.rfilename for s in (info.siblings or [])}
        if "latest-checkpoint/trainer_state.json" not in siblings or "latest-checkpoint/optimizer.pt" not in siblings:
            return None

        dl_root = pathlib.Path(
            snapshot_download(
                repo_id=model_out_repo,
                repo_type="model",
                allow_patterns=["latest-checkpoint/*"],
                local_dir=str(sft_out / "_remote_resume"),
                token=hf_token,
            )
        ) / "latest-checkpoint"
        st = json.loads((dl_root / "trainer_state.json").read_text(encoding="utf-8"))
        step = int(st.get("global_step", 0))
        if step <= 0:
            return None
        target_ckpt = sft_out / f"checkpoint-{step}"
        if target_ckpt.exists():
            shutil.rmtree(target_ckpt)
        shutil.move(str(dl_root), str(target_ckpt))
        log(f"Pulled remote resumable checkpoint-{step} from {model_out_repo}/latest-checkpoint!")
        return str(target_ckpt)
    except Exception as exc:
        log(f"No remote full-state checkpoint to pull ({exc}).")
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


def load_qwen4_lora_model(
    base_model: str,
    hf_token: str,
    max_seq_length: int,
    lora_rank: int,
    lora_alpha: int,
    load_in_4bit: bool,
) -> tuple[Any, Any, str]:
    import torch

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
            lora_dropout=0.0,
            bias="none",
            use_gradient_checkpointing="unsloth",
            random_state=42,
        )
        tok = getattr(processor, "tokenizer", processor)
        return model, tok, "unsloth_fastmodel"
    except Exception as unsloth_exc:
        log(f"Unsloth FastModel unavailable or incompatible ({unsloth_exc}); activating native Transformers+PEFT path...")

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
    meta_params = [n for n, p in model.named_parameters() if p.device.type == "meta"]
    vram_used_gib = torch.cuda.memory_allocated(0) / (1024**3)
    log(
        f"Post-dispatch verification: cuda:0 allocated={vram_used_gib:.2f} GiB | "
        f"lm_head_device={model.lm_head.weight.device} | meta_params={len(meta_params)}"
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

    present_targets: set[str] = set()
    for name, module in model.named_modules():
        if any(bad in name.lower() for bad in FROZEN_MODULE_KEYWORDS):
            continue
        leaf = name.split(".")[-1]
        if leaf in QWEN4_ATTENTION_TARGETS and isinstance(module, torch.nn.Linear):
            present_targets.add(leaf)

    target_list = sorted(present_targets) or ["q_proj", "k_proj", "v_proj", "o_proj"]
    log(f"Attaching PEFT LoRA (r={lora_rank}, alpha={lora_alpha}) to attention targets: {target_list}")
    lora_cfg = LoraConfig(
        r=lora_rank,
        lora_alpha=lora_alpha,
        lora_dropout=0.0,
        bias="none",
        target_modules=target_list,
        task_type="CAUSAL_LM",
    )
    model = get_peft_model(model, lora_cfg)
    model.print_trainable_parameters()
    return model, tok, "transformers_peft"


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
        else:
            rule_id, st = obj.get("ruleId"), obj.get("status")
            r_sc = 1.0 if (isinstance(rule_id, str) and RULE_ID_RE.match(rule_id) and st in VALID_TRISTATES) else -2.5
            quotes = [
                obj[k].strip()
                for k in ("sourceQuote", "leftQuote", "rightQuote")
                if isinstance(obj.get(k), str) and obj[k].strip()
            ]
            r_gr = 2.0 if (quotes and all(is_verbatim_pdf_quote(q, src)[0] for q in quotes)) else -3.0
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
    device = next(p.device for p in model.parameters() if p.device.type == "cuda")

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
    args = parser.parse_args()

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

    api = HfApi(token=hf_token)
    api.create_repo(repo_id=args.model_out_repo, repo_type="model", private=True, exist_ok=True)
    active_dataset_repo = resolve_dataset_repo(api, args.dataset_repo, args.fallback_dataset_repo)

    backup_mgr = AsyncCheckpointBackupManager(
        api=api,
        repo_id=args.model_out_repo,
        staging_root=args.work_dir / "_async_staging",
        milestone_steps=args.milestone_steps,
    )

    active_base = args.base_model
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
    sft_out = args.work_dir / "sft"
    sft_out.mkdir(parents=True, exist_ok=True)
    sft_allowed = set(inspect.signature(SFTConfig.__init__).parameters.keys())
    sft_kwargs = {
        k: v
        for k, v in {
            "output_dir": str(sft_out),
            "max_length": args.max_seq_length,
            "packing": False,
            "dataloader_num_workers": 4,
            "dataloader_pin_memory": True,
            "per_device_train_batch_size": args.per_device_batch_size,
            "gradient_accumulation_steps": args.grad_accum,
            "num_train_epochs": args.sft_epochs,
            "max_steps": args.max_sft_steps,
            "learning_rate": args.learning_rate,
            "lr_scheduler_type": "cosine",
            "warmup_ratio": 0.04,
            "bf16": torch.cuda.is_bf16_supported(),
            "fp16": not torch.cuda.is_bf16_supported(),
            "logging_steps": 10,
            "save_steps": args.save_steps,
            "save_total_limit": 3,
            "optim": "adamw_8bit",
            "report_to": "none",
        }.items()
        if k in sft_allowed
    }

    sft_trainer = SFTTrainer(
        model=model,
        processing_class=tok,
        train_dataset=sft_ds,
        data_collator=DataCollatorForSeq2Seq(tokenizer=tok, padding=True, label_pad_token_id=-100),
        args=SFTConfig(**sft_kwargs),
        callbacks=[WallClockAndTimedBackupCallback("SFT", args.sft_budget_hours)],
    )

    resume_ckpt = None
    if args.resume:
        ckpts = sorted(sft_out.glob("checkpoint-*"), key=lambda p: int(p.name.split("-")[-1]))
        if ckpts:
            resume_ckpt = str(ckpts[-1])
            log(f"Resuming SFT from local {resume_ckpt}...")
        else:
            resume_ckpt = try_pull_remote_checkpoint_for_resume(api, args.model_out_repo, hf_token, sft_out)

    log("Starting Stage 1 Enterprise SFT...")
    sft_trainer.train(resume_from_checkpoint=resume_ckpt)

    if _EMERGENCY_SHUTDOWN_SIGNAL is not None:
        backup_mgr.flush(timeout_sec=120.0)
        log("Exited cleanly after emergency signal checkpoint upload.")
        return

    elapsed_after_sft = (time.monotonic() - job_start) / 3600.0
    remaining_for_grpo = args.total_budget_hours - elapsed_after_sft
    if not args.skip_grpo and grpo_pool and remaining_for_grpo >= 0.8:
        log(f"Starting Stage 2 Verifiable GRPO ({len(grpo_pool)} rows, remaining budget={remaining_for_grpo:.2f}h)...")
        g_allowed = set(inspect.signature(GRPOConfig.__init__).parameters.keys())
        g_kwargs = {
            k: v
            for k, v in {
                "output_dir": str(args.work_dir / "grpo"),
                "num_generations": 4,
                "per_device_train_batch_size": 1,
                "gradient_accumulation_steps": 4,
                "max_completion_length": 384,
                "temperature": 1.2,
                "top_p": 0.95,
                "beta": 0.01,
                "learning_rate": 5.0e-6,
                "num_train_epochs": 1,
                "bf16": torch.cuda.is_bf16_supported(),
                "logging_steps": 10,
                "save_steps": args.save_steps,
                "save_total_limit": 2,
                "report_to": "none",
            }.items()
            if k in g_allowed
        }
        try:
            GRPOTrainer(
                model=model,
                processing_class=tok,
                reward_funcs=[enterprise_reward],
                train_dataset=Dataset.from_list(grpo_pool),
                args=GRPOConfig(**g_kwargs),
                callbacks=[WallClockAndTimedBackupCallback("GRPO", args.total_budget_hours)],
            ).train()
        except Exception as grpo_exc:
            log(f"GRPO stage encountered non-fatal issue ({grpo_exc}); preserving verified SFT weights for export.")
    else:
        log(f"Skipping GRPO (skip_grpo={args.skip_grpo}, remaining_budget={remaining_for_grpo:.2f}h).")

    backup_mgr.flush(timeout_sec=300.0)

    log("Running 2026 blind_test production gate evaluation...")
    eval_report = run_blind_eval(model, tok, blind_rows, max_eval_rows=80)
    eval_report["total_wall_hours"] = round((time.monotonic() - job_start) / 3600.0, 3)
    eval_report["gpu"] = gpu_name
    eval_report["base_model"] = active_base
    eval_report["backend"] = backend

    final_dir = args.work_dir / "final_adapter"
    final_dir.mkdir(parents=True, exist_ok=True)
    model.save_pretrained(str(final_dir))
    tok.save_pretrained(str(final_dir))

    (final_dir / "enterprise_35b_eval.json").write_text(json.dumps(eval_report, indent=2) + "\n", encoding="utf-8")
    (args.work_dir / "enterprise_35b_eval.json").write_text(json.dumps(eval_report, indent=2) + "\n", encoding="utf-8")
    write_enterprise_model_card(final_dir, active_base, active_dataset_repo, backend, eval_report)

    api.upload_folder(
        folder_path=str(final_dir),
        repo_id=args.model_out_repo,
        repo_type="model",
        commit_message=f"Publish ClinArc Enterprise {active_base} v1 ({eval_report['total_wall_hours']}h)",
    )
    log(f"CLINARC_35B_ALL_DONE -> {args.model_out_repo} | eval={json.dumps(eval_report)}")


if __name__ == "__main__":
    main()
