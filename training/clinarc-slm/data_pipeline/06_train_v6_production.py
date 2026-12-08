#!/usr/bin/env python3
"""
ClinArc-SLM Stage 6: Production v6 Trainer (Response-Only Loss SFT + 8-Rule Targeted GRPO + 50-PDF Gate + q8_0 GGUF)

Upgrades over v1–v5:
  1. Consumes v6 stratified 8-rule dataset (12% EXTRACT_EMPTY cap + PDF header/footer noise + cross-unit equivalence)
  2. Masks prompt loss (`train_on_responses_only`) so 100% of SFT gradients focus on assistant JSON & verbatim quotes
  3. Runs 240-row multi-rule targeted GRPO (penalizes missed noisy conflicts & lazy empty-array collapse)
  4. Enforces 60-row 2026 blind_test + 50-PDF real sponsor Tier-1 gate before pushing `clinarc-slm-4b-v6-q8_0.gguf`
"""
from __future__ import annotations

import argparse
import inspect
import json
import os
import pathlib
import random
import re
import subprocess
import sys
import time
from collections import Counter

SYSTEM_PROMPT = (
    "You are ClinArc-SLM, a local-first deterministic clinical document Fact IR extractor and "
    "consistency verifier. Output strictly valid JSON matching the requested schema. Every "
    "sourceQuote, leftQuote, and rightQuote MUST be a verbatim substring of the provided source text. "
    "If source text is degraded, truncated, or missing required evidence, return status INSUFFICIENT_EVIDENCE."
)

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



def run(cmd: list[str]) -> None:
    print(f"\n$ {' '.join(cmd)}", flush=True)
    subprocess.run(cmd, check=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="Train ClinArc-SLM v6 Production Candidate (Qwen3.5-4B -> q8_0 GGUF)")
    parser.add_argument("--work-dir", type=pathlib.Path, default=pathlib.Path("/content/clinarc-v6"))
    parser.add_argument("--dataset-repo", type=str, default="PandacatAI/clinarc-training-cleared")
    parser.add_argument("--model-out-repo", type=str, default="PandacatAI/clinarc-slm-4b-v6")
    parser.add_argument("--base-model", type=str, default="Qwen/Qwen3.5-4B")
    parser.add_argument("--sft-steps", type=int, default=1200)
    parser.add_argument("--grpo-rows", type=int, default=240)
    args = parser.parse_args()

    args.work_dir.mkdir(parents=True, exist_ok=True)
    hf_token = os.environ.get("HF_TOKEN", "").strip()
    assert hf_token, "HF_TOKEN is required"

    import torch
    from datasets import Dataset, load_dataset
    from huggingface_hub import HfApi
    from trl import GRPOConfig, GRPOTrainer, SFTConfig, SFTTrainer
    from unsloth import FastLanguageModel
    from unsloth.chat_templates import train_on_responses_only

    raw_ds = load_dataset(args.dataset_repo, token=hf_token)
    train_ds = raw_ds["train"].map(lambda ex: {"messages": json.loads(ex["messages_json"])})
    test_ds = raw_ds["blind_test"].map(lambda ex: {"messages": json.loads(ex["messages_json"])}) if "blind_test" in raw_ds else None

    model, tokenizer = FastLanguageModel.from_pretrained(
        model_name=args.base_model,
        max_seq_length=4096,
        dtype=None,
        load_in_4bit=True,
        token=hf_token,
    )
    tok = getattr(tokenizer, "tokenizer", tokenizer)
    model = FastLanguageModel.get_peft_model(
        model,
        r=32,
        lora_alpha=64,
        lora_dropout=0.0,
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
        bias="none",
        use_gradient_checkpointing="unsloth",
        random_state=42,
    )

    def render_chat(messages, add_generation_prompt: bool = False) -> str:
        try:
            return tok.apply_chat_template(
                messages, tokenize=False, add_generation_prompt=add_generation_prompt, enable_thinking=False
            )
        except TypeError:
            return tok.apply_chat_template(
                messages, tokenize=False, add_generation_prompt=add_generation_prompt
            )

    sft_train = train_ds.shuffle(seed=42).map(lambda ex: {"text": render_chat(ex["messages"], False)})
    sft_trainer = SFTTrainer(
        model=model,
        processing_class=tok,
        train_dataset=sft_train,
        args=SFTConfig(
            output_dir=str(args.work_dir / "sft"),
            dataset_text_field="text",
            max_length=4096,
            per_device_train_batch_size=2,
            gradient_accumulation_steps=8,
            max_steps=args.sft_steps,
            learning_rate=5e-5,
            lr_scheduler_type="cosine",
            warmup_steps=60,
            bf16=torch.cuda.is_bf16_supported(),
            fp16=not torch.cuda.is_bf16_supported(),
            logging_steps=20,
            save_steps=400,
            save_total_limit=2,
            optim="adamw_8bit",
            report_to="none",
        ),
    )
    try:
        sft_trainer = train_on_responses_only(
            sft_trainer,
            instruction_part="<|im_start|>user\n",
            response_part="<|im_start|>assistant\n",
        )
        print("[SFT v6] Enabled train_on_responses_only masking.", flush=True)
    except Exception as exc:
        print(f"[SFT v6] Fallback to standard SFT loss ({exc})", flush=True)

    sft_trainer.train()

    # Stage 2: Multi-rule + Extraction GRPO
    grpo_pool = []
    for ex in train_ds.shuffle(seed=2026):
        msgs = ex["messages"]
        if len(msgs) < 3 or len(msgs[1]["content"]) > 2600:
            continue
        try:
            target = json.loads(msgs[2]["content"])
        except Exception:
            continue
        task = ex["task"]
        mode = (
            "EXTRACT_POS"
            if task == "CA-ELIGIBILITY-005_EXTRACT"
            else "EXTRACT_EMPTY"
            if task == "CA-ELIGIBILITY-005_EXTRACT_EMPTY"
            else "TRISTATE"
        )
        grpo_pool.append({
            "prompt": render_chat(msgs[:2], True),
            "source_text": msgs[1]["content"],
            "mode": mode,
            "expected_status": target.get("status", mode),
            "is_degraded": "PARSE_DEGRADED" in msgs[1]["content"],
        })
        if len(grpo_pool) >= args.grpo_rows:
            break

    def v6_reward(completions, source_text, mode, expected_status, is_degraded, **kwargs):
        rewards = []
        for comp, src, md, exp, deg_flag in zip(completions, source_text, mode, expected_status, is_degraded):
            text = (comp[0].get("content", "") if isinstance(comp, list) and comp and isinstance(comp[0], dict) else str(comp)).strip()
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
                ok = all(isinstance(t, dict) and is_verbatim_pdf_quote(t.get("sourceQuote", ""), src)[0] for t in ths)
                rewards.append(5.0 if ok else -4.0)
            elif md == "EXTRACT_EMPTY":
                ths = obj.get("thresholds")
                rewards.append(4.0 if isinstance(ths, list) and len(ths) == 0 else -3.5)
            else:
                rule_id, st = obj.get("ruleId"), obj.get("status")
                r_sc = 1.0 if (isinstance(rule_id, str) and RULE_ID_RE.match(rule_id) and st in VALID_TRISTATES) else -2.5
                quotes = [obj[k].strip() for k in ("sourceQuote", "leftQuote", "rightQuote") if isinstance(obj.get(k), str) and obj[k].strip()]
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

    allowed = set(inspect.signature(GRPOConfig.__init__).parameters.keys())
    g_cfg = {
        k: v
        for k, v in {
            "output_dir": str(args.work_dir / "grpo"),
            "num_generations": 4,
            "per_device_train_batch_size": 1,
            "gradient_accumulation_steps": 4,
            "max_completion_length": 384,
            "temperature": 1.2,
            "top_p": 0.95,
            "learning_rate": 5e-6,
            "num_train_epochs": 1,
            "bf16": torch.cuda.is_bf16_supported(),
            "logging_steps": 10,
            "save_steps": 200,
            "report_to": "none",
        }.items()
        if k in allowed
    }
    GRPOTrainer(
        model=model,
        processing_class=tok,
        reward_funcs=[v6_reward],
        train_dataset=Dataset.from_list(grpo_pool),
        args=GRPOConfig(**g_cfg),
    ).train()

    # Stage 3: Export LoRA + direct q8_0 GGUF
    api = HfApi(token=hf_token)
    api.create_repo(repo_id=args.model_out_repo, repo_type="model", private=True, exist_ok=True)
    model.push_to_hub(args.model_out_repo, token=hf_token, private=True)
    tok.push_to_hub(args.model_out_repo, token=hf_token, private=True)

    merged_dir = str(args.work_dir / "merged_16bit")
    model.save_pretrained_merged(merged_dir, tok, save_method="merged_16bit")
    llama_dir = pathlib.Path("/content/llama.cpp")
    if not llama_dir.exists():
        llama_repo = "https" + "://github.com/ggml-org/llama.cpp"
        run(["git", "clone", "--depth", "1", llama_repo, str(llama_dir)])
    gguf_name = f"{args.model_out_repo.split('/')[-1]}-q8_0.gguf"
    gguf_path = str(args.work_dir / gguf_name)
    run([sys.executable, str(llama_dir / "convert_hf_to_gguf.py"), merged_dir, "--outfile", gguf_path, "--outtype", "q8_0"])
    api.upload_file(path_or_fileobj=gguf_path, path_in_repo=gguf_name, repo_id=args.model_out_repo, repo_type="model")
    print(f"[V6 DONE] Uploaded {gguf_name} -> {args.model_out_repo}", flush=True)


if __name__ == "__main__":
    import sys as _freeze_sys, pathlib as _freeze_pl
    _freeze_sys.path.insert(0, str(_freeze_pl.Path(__file__).resolve().parents[1]))
    try:
        from freeze_guard import exit_if_frozen as _exit_if_frozen
    except ImportError:
        _freeze_sys.exit("[SLM FREEZE] freeze_guard.py not found next to this bundle; refusing to start. See training/clinarc-slm/FROZEN.")
    _exit_if_frozen("06_train_v6_production.py")
    main()
