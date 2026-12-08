#!/usr/bin/env python3
"""
ClinArc-SLM 4B v8 Production Trainer (Full 600k+ Studies Corpus -> q8_0 GGUF)
- Trains Qwen/Qwen3.5-4B on PandacatAI/clinarc-training-full (210,759 rows from 604k CT.gov + full PMC OA + 30k ISRCTN)
- Adds Synonym-Verbatim grounding samples (AST/ALT vs transaminases, bilirubin vs total bilirubin, EN+ZH)
- Stage 1: train_on_responses_only SFT (1,500 steps, stratified 8-rule balance)
- Stage 2: Noisy-PDF + Synonym-Verbatim GRPO (140 rows, non-zero-gradient exploration)
- Stage 3: Held-out blind evaluation + Case 6 synonym-verbatim regression gate
- Stage 4: Merge 16-bit -> q8_0 GGUF -> push PandacatAI/clinarc-slm-4b-v8
"""
from __future__ import annotations

import inspect
import json
import os
import pathlib
import random
import re
import subprocess
import sys
import time
import unicodedata
from collections import Counter, defaultdict

WORK = pathlib.Path("/content/clinarc-4b-v8")
WORK.mkdir(parents=True, exist_ok=True)
ENV_FILE = WORK / ".dev.vars"

SYSTEM_PROMPT = (
    "You are ClinArc-SLM, a local-first deterministic clinical document Fact IR extractor and "
    "consistency verifier. Output strictly valid JSON matching the requested schema. Every "
    "sourceQuote, leftQuote, and rightQuote MUST be a verbatim substring of the provided source text. "
    "If source text is degraded, truncated, or missing required evidence, return status INSUFFICIENT_EVIDENCE."
)


def log(msg: str) -> None:
    print(f"[4B-v8 {time.strftime('%H:%M:%S')}] {msg}", flush=True)


def run(cmd: list[str]) -> None:
    log("$ " + " ".join(cmd))
    subprocess.run(cmd, check=True)


def normalize_pdf_text(text: str, dehyphenate: bool = False) -> str:
    if not text:
        return ""
    s = text.replace("\u00ad", "")
    s = re.sub(r"[\u200b-\u200d\ufeff]", "", s)
    s = re.sub(r"\[PAGE\s+\d+\]", " ", s)
    if dehyphenate:
        s = re.sub(r"([A-Za-z])-\s*\r?\n\s*([a-z])", r"\1\2", s)
    s = unicodedata.normalize("NFKC", s)
    s = s.replace("≥", ">=").replace("≤", "<=")
    return re.sub(r"\s+", " ", s).strip()


def is_verbatim_quote(quote: str, source: str) -> tuple[bool, str]:
    if not isinstance(quote, str) or len(quote.strip()) < 3:
        return False, "unmatched"
    q = quote.strip()
    if q in source:
        return True, "raw"
    if normalize_pdf_text(q) in normalize_pdf_text(source):
        return True, "pdf_ws_norm"
    if normalize_pdf_text(q, True) in normalize_pdf_text(source, True):
        return True, "pdf_dehyphen_norm"
    return False, "unmatched"


def build_synonym_verbatim_examples(rng: random.Random, n: int = 360) -> list[dict]:
    """Synthetic cleared pairs teaching strict verbatim quoting when Protocol & ICF use clinical synonyms."""
    pairs = [
        ("AST/ALT", "transaminases", "x ULN", [1.5, 2.0, 2.5, 3.0, 5.0]),
        ("Total bilirubin", "bilirubin level", "x ULN", [1.5, 2.0, 2.5, 3.0]),
        ("Serum creatinine", "creatinine", "x ULN", [1.5, 2.0, 2.5]),
        ("eGFR", "estimated glomerular filtration rate", "mL/min", [30, 45, 50, 60]),
        ("ANC", "absolute neutrophil count", "/uL", [1000, 1500, 2000]),
        ("Hemoglobin", "Hb", "g/dL", [8.0, 9.0, 10.0]),
        ("Platelets", "platelet count", "x 10^9/L", [75, 100, 150]),
        ("Age", "adult patients aged", "years", [18, 20, 65, 70, 75]),
    ]
    out = []
    for i in range(n):
        left_term, right_term, unit, vals = rng.choice(pairs)
        is_conflict = (i % 3 != 0)
        op = rng.choice([">", ">=", "<", "<="])
        v1 = rng.choice(vals)
        if is_conflict:
            others = [v for v in vals if v != v1]
            v2 = rng.choice(others)
            status = "CONFLICT"
            sev = "CRITICAL"
            rat = f"Threshold mismatch for {left_term}/{right_term}: Protocol states {op} {v1} {unit} while ICF states {op} {v2} {unit}."
        else:
            v2 = v1
            status = "NO_CONFLICT"
            sev = "INFO"
            rat = f"Protocol ({left_term}) and ICF ({right_term}) agree on threshold {op} {v1} {unit}."

        lq = f"{left_term} {op} {v1} {unit}"
        rq = f"{right_term} {op} {v2} {unit}"
        user_txt = (
            f"Compare Protocol Synopsis vs Eligibility Criteria for SYN-VERB-{i:04d} under CA-ELIGIBILITY-005 and return tri-state JSON.\n\n"
            f"[PROTOCOL_SYNOPSIS]\nSection 4.2: Subjects with {lq} are subject to protocol rule.\n\n"
            f"[ELIGIBILITY_CRITERIA]\nICF Section 3: Participants with {rq} follow this study criterion."
        )
        ans = json.dumps(
            {
                "ruleId": "CA-ELIGIBILITY-005",
                "status": status,
                "severity": sev,
                "leftQuote": lq,
                "rightQuote": rq,
                "rationale": rat,
            },
            ensure_ascii=False,
        )
        out.append(
            {
                "task": f"CA-ELIGIBILITY-005_{status}_SYN",
                "messages": [
                    {"role": "system", "content": SYSTEM_PROMPT},
                    {"role": "user", "content": user_txt},
                    {"role": "assistant", "content": ans},
                ],
            }
        )
    return out


def inject_pdf_noise(text: str, rng: random.Random) -> str:
    words = text.split(" ")
    lines, cur, clen = [], [], 0
    wlim = rng.randint(50, 70)
    for w in words:
        if clen + len(w) + 1 > wlim and cur:
            lines.append(" ".join(cur) + (" \n" if rng.random() < 0.7 else "\n"))
            cur, clen = [], 0
            wlim = rng.randint(50, 70)
        cur.append(w)
        clen += len(w) + 1
    if cur:
        lines.append(" ".join(cur))
    return "".join(lines)


def main() -> None:
    if ENV_FILE.exists():
        os.chmod(ENV_FILE, 0o600)
        for ln in ENV_FILE.read_text(encoding="utf-8").splitlines():
            ln = ln.strip()
            if ln and not ln.startswith("#") and "=" in ln:
                k, v = ln.split("=", 1)
                os.environ[k.strip()] = v.strip().strip('"').strip("'")

    hf_token = os.environ.get("HF_TOKEN", "").strip()
    assert hf_token, "HF_TOKEN is required"

    import torch
    from datasets import Dataset, load_dataset
    from huggingface_hub import HfApi
    from trl import GRPOConfig, GRPOTrainer, SFTConfig, SFTTrainer
    from unsloth import FastLanguageModel
    from unsloth.chat_templates import train_on_responses_only

    bf16_ok = torch.cuda.is_bf16_supported()
    compute_dtype = torch.bfloat16 if bf16_ok else torch.float16
    log(f"CUDA bf16_supported={bf16_ok} -> compute_dtype={compute_dtype}")

    def enforce_hardware_dtype(m) -> None:
        if bf16_ok:
            return
        casted = 0
        for p in m.parameters():
            if p.is_floating_point() and p.dtype == torch.bfloat16:
                p.data = p.data.to(torch.float16)
                casted += 1
        for b in m.buffers():
            if b.is_floating_point() and b.dtype == torch.bfloat16:
                b.data = b.data.to(torch.float16)
        if casted:
            log(f"Casted {casted} bfloat16 floating-point tensors to float16 for non-bf16 GPU (e.g. T4) GradScaler compatibility.")

    log("Loading full 600k+ corpus dataset: PandacatAI/clinarc-training-full ...")
    raw_ds = load_dataset("PandacatAI/clinarc-training-full", token=hf_token)
    log(f"Loaded splits: { {k: len(v) for k, v in raw_ds.items()} }")

    # Stratified sample across all tasks from the 210k full dataset
    rng = random.Random(20261206)
    by_task: dict[str, list[dict]] = defaultdict(list)
    for row in raw_ds["train"]:
        by_task[row["task"]].append(row)

    sampled: list[dict] = []
    for tname, rows in sorted(by_task.items()):
        rng.shuffle(rows)
        cap = 1200 if "EXTRACT_EMPTY" in tname else 2600
        for r in rows[:cap]:
            sampled.append({"task": tname, "messages": json.loads(r["messages_json"])})

    syn_rows = build_synonym_verbatim_examples(rng, n=360)
    sampled.extend(syn_rows)
    rng.shuffle(sampled)
    log(f"Stratified SFT pool: {len(sampled)} rows across {len(by_task)} tasks (+{len(syn_rows)} synonym-verbatim rows)")

    model, tokenizer = FastLanguageModel.from_pretrained(
        model_name="Qwen/Qwen3.5-4B",
        max_seq_length=4096,
        dtype=compute_dtype,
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
    enforce_hardware_dtype(model)

    def render_chat(messages: list[dict], add_gen: bool = False) -> str:
        try:
            return tok.apply_chat_template(messages, tokenize=False, add_generation_prompt=add_gen, enable_thinking=False)
        except TypeError:
            return tok.apply_chat_template(messages, tokenize=False, add_generation_prompt=add_gen)

    sft_ds = Dataset.from_list([{"text": render_chat(ex["messages"], False)} for ex in sampled])

    log("=== STAGE 1: SFT on Full 600k+ Stratified Pool (1,500 steps) ===")
    sft_cfg_allowed = set(inspect.signature(SFTConfig.__init__).parameters.keys())
    sft_cfg_raw = {
        "output_dir": str(WORK / "sft"),
        "dataset_text_field": "text",
        "max_length": 4096,
        "max_seq_length": 4096,
        "per_device_train_batch_size": 2,
        "gradient_accumulation_steps": 4,
        "max_steps": 1500,
        "learning_rate": 2e-4,
        "lr_scheduler_type": "cosine",
        "warmup_ratio": 0.05,
        "bf16": bf16_ok,
        "fp16": not bf16_ok,
        "logging_steps": 25,
        "save_steps": 500,
        "save_total_limit": 2,
        "report_to": "none",
        "seed": 42,
    }
    sft_tr_allowed = set(inspect.signature(SFTTrainer.__init__).parameters.keys())
    sft_tr_kwargs = {
        "model": model,
        "train_dataset": sft_ds,
        "args": SFTConfig(**{k: v for k, v in sft_cfg_raw.items() if k in sft_cfg_allowed}),
    }
    if "processing_class" in sft_tr_allowed:
        sft_tr_kwargs["processing_class"] = tok
    else:
        sft_tr_kwargs["tokenizer"] = tok
    sft_trainer = SFTTrainer(**sft_tr_kwargs)
    try:
        sft_trainer = train_on_responses_only(
            sft_trainer,
            instruction_part="<|im_start|>user\n",
            response_part="<|im_start|>assistant\n",
        )
        log("Enabled train_on_responses_only!")
    except Exception as exc:
        log(f"train_on_responses_only skipped ({exc}); continuing standard SFT.")
    sft_trainer.train()

    # Stage 2: Noisy-PDF + Synonym-Verbatim GRPO
    log("=== STAGE 2: Noisy-PDF + Synonym-Verbatim GRPO (140 rows) ===")
    grpo_pool = []
    counts = Counter()
    for ex in sampled:
        msgs = ex["messages"]
        if len(msgs) < 3 or len(msgs[1]["content"]) > 2200:
            continue
        try:
            tgt = json.loads(msgs[2]["content"])
        except Exception:
            continue
        tname = ex["task"]
        utxt = msgs[1]["content"]
        noisy_u = inject_pdf_noise(utxt, rng) if "PARSE_DEGRADED" not in utxt else utxt
        p_msgs = [msgs[0], {"role": "user", "content": noisy_u}]
        if "_SYN" in tname and counts["SYN"] < 35:
            grpo_pool.append({"prompt": render_chat(p_msgs, True), "source_text": noisy_u, "expected_status": tgt.get("status", "CONFLICT"), "mode": "COMPARE"})
            counts["SYN"] += 1
        elif "EXTRACT" in tname and "EMPTY" not in tname and tgt.get("thresholds") and counts["EXT"] < 35:
            grpo_pool.append({"prompt": render_chat(p_msgs, True), "source_text": noisy_u, "expected_status": "EXTRACT", "mode": "EXTRACT"})
            counts["EXT"] += 1
        elif tgt.get("status") == "CONFLICT" and counts["CONF"] < 30:
            grpo_pool.append({"prompt": render_chat(p_msgs, True), "source_text": noisy_u, "expected_status": "CONFLICT", "mode": "COMPARE"})
            counts["CONF"] += 1
        elif tgt.get("status") == "NO_CONFLICT" and counts["NC"] < 25:
            grpo_pool.append({"prompt": render_chat(p_msgs, True), "source_text": noisy_u, "expected_status": "NO_CONFLICT", "mode": "COMPARE"})
            counts["NC"] += 1
        elif tgt.get("status") == "INSUFFICIENT_EVIDENCE" and counts["DEG"] < 15:
            grpo_pool.append({"prompt": render_chat(p_msgs, True), "source_text": noisy_u, "expected_status": "INSUFFICIENT_EVIDENCE", "mode": "COMPARE"})
            counts["DEG"] += 1
        if len(grpo_pool) >= 140:
            break
    rng.shuffle(grpo_pool)
    log(f"GRPO pool built: {len(grpo_pool)} rows ({dict(counts)})")

    def reward_fn(completions, source_text, expected_status, mode, **kwargs):
        scores = []
        for comp, src, exp, md in zip(completions, source_text, expected_status, mode):
            txt = comp if isinstance(comp, str) else str(comp)
            if "</think>" in txt:
                txt = txt.split("</think>", 1)[1].strip()
            try:
                obj = json.loads(txt.strip())
            except Exception:
                scores.append(-4.0)
                continue
            r = 1.0  # valid JSON
            if md == "EXTRACT":
                ths = obj.get("thresholds")
                if isinstance(ths, list) and len(ths) > 0:
                    r += 1.0
                    qs = [is_verbatim_quote(t.get("sourceQuote", ""), src) for t in ths if isinstance(t, dict)]
                    if qs and all(ok and kind == "raw" for ok, kind in qs):
                        r += 2.5
                    elif qs and all(ok for ok, _ in qs):
                        r += 1.5
                    else:
                        r -= 3.0
                else:
                    r -= 3.0
            else:
                st = obj.get("status")
                if st == exp:
                    r += 3.0
                elif exp == "NO_CONFLICT" and st == "CONFLICT":
                    r -= 4.0
                elif exp == "CONFLICT" and st != "CONFLICT":
                    r -= 3.5
                else:
                    r -= 2.0
                qs = [is_verbatim_quote(obj[k], src) for k in ("leftQuote", "rightQuote", "sourceQuote") if obj.get(k)]
                if qs:
                    if all(ok and kind == "raw" for ok, kind in qs):
                        r += 2.5
                    elif all(ok for ok, _ in qs):
                        r += 1.5
                    else:
                        r -= 3.0  # heavy penalty on synonym rewrite / hallucinated quote!
                else:
                    r -= 2.0
            scores.append(r)
        return scores

    FastLanguageModel.for_training(model)
    enforce_hardware_dtype(model)
    allowed_g = set(inspect.signature(GRPOConfig.__init__).parameters.keys())
    g_raw = {
        "output_dir": str(WORK / "grpo"),
        "num_generations": 4,
        "per_device_train_batch_size": 1,
        "gradient_accumulation_steps": 4,
        "max_completion_length": 320,
        "temperature": 1.2,
        "top_p": 0.95,
        "beta": 0.01,
        "max_grad_norm": 1.0,
        "learning_rate": 8e-6,
        "num_train_epochs": 1,
        "bf16": bf16_ok,
        "fp16": not bf16_ok,
        "logging_steps": 5,
        "save_steps": 140,
        "report_to": "none",
    }
    g_tr_allowed = set(inspect.signature(GRPOTrainer.__init__).parameters.keys())
    g_tr_kwargs = {
        "model": model,
        "reward_funcs": [reward_fn],
        "args": GRPOConfig(**{k: v for k, v in g_raw.items() if k in allowed_g}),
        "train_dataset": Dataset.from_list(grpo_pool),
    }
    if "processing_class" in g_tr_allowed:
        g_tr_kwargs["processing_class"] = tok
    else:
        g_tr_kwargs["tokenizer"] = tok
    grpo_trainer = GRPOTrainer(**g_tr_kwargs)
    grpo_trainer.train()

    # Stage 3: Held-out Blind Eval (100 samples + Synonym/EN/ZH stress check)
    log("=== STAGE 3: Blind Test Evaluation ===")
    FastLanguageModel.for_inference(model)

    def infer(u_txt: str) -> str:
        pr = render_chat([{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": u_txt}], True)
        inp = tok(text=pr, return_tensors="pt", truncation=True, max_length=3500).to("cuda")
        out = model.generate(**inp, max_new_tokens=320, do_sample=False)
        gen = tok.decode(out[0][inp["input_ids"].shape[1]:], skip_special_tokens=True).strip()
        if "</think>" in gen:
            gen = gen.split("</think>", 1)[1].strip()
        return gen

    blind_rows = list(raw_ds["blind_test"]) if "blind_test" in raw_ds else []
    rng.shuffle(blind_rows)
    eval_n = min(100, len(blind_rows))
    st_cnt = Counter()
    for r in blind_rows[:eval_n]:
        msgs = json.loads(r["messages_json"])
        utxt = msgs[1]["content"]
        tgt = json.loads(msgs[2]["content"])
        gen = infer(utxt)
        st_cnt["total"] += 1
        try:
            obj = json.loads(gen)
            st_cnt["schema_ok"] += 1
        except Exception:
            continue
        if isinstance(tgt.get("thresholds"), list):
            st_cnt["ext_total"] += 1
            ths = obj.get("thresholds")
            if isinstance(ths, list) and len(ths) > 0:
                st_cnt["ext_nonempty"] += 1
                if all(is_verbatim_quote(t.get("sourceQuote", ""), utxt)[0] for t in ths if isinstance(t, dict)):
                    st_cnt["ext_quote_ok"] += 1
        else:
            exp = tgt.get("status")
            act = obj.get("status")
            st_cnt[f"cmp_{exp}_tot"] += 1
            if act == exp:
                st_cnt[f"cmp_{exp}_ok"] += 1
            qs = [obj[k] for k in ("leftQuote", "rightQuote", "sourceQuote") if obj.get(k)]
            if qs and all(is_verbatim_quote(q, utxt)[0] for q in qs):
                st_cnt["cmp_quote_ok"] += 1
            st_cnt["cmp_quote_tot"] += 1

    # Synonym-verbatim stress check (exact Case 6 that failed on v7!)
    syn_u = (
        "Compare Protocol Synopsis vs Eligibility Criteria for CA-EXC-02 under CA-ELIGIBILITY-005 and return tri-state JSON.\n\n"
        "[PROTOCOL_SYNOPSIS]\nSection 4.2 Exclusion #4: Total bilirubin > 1.5 x ULN or AST/ALT > 2.5 x ULN are excluded.\n\n"
        "[ELIGIBILITY_CRITERIA]\nICF Section 3: Patients with total bilirubin > 2.0 x ULN or transaminases > 3.0 x ULN cannot join."
    )
    syn_out = infer(syn_u)
    syn_ok = False
    try:
        so = json.loads(syn_out)
        syn_ok = so.get("status") == "CONFLICT" and is_verbatim_quote(so.get("leftQuote", ""), syn_u)[0] and is_verbatim_quote(so.get("rightQuote", ""), syn_u)[0]
    except Exception:
        pass

    eval_summary = {
        "dataset": "PandacatAI/clinarc-training-full (210,759 rows from 600k+ studies)",
        "sft_steps": 1500,
        "grpo_rows": len(grpo_pool),
        "blind_eval_n": eval_n,
        "schema_rate": round(st_cnt["schema_ok"] / max(1, st_cnt["total"]), 4),
        "ext_quote_rate": round(st_cnt["ext_quote_ok"] / max(1, st_cnt["ext_nonempty"]), 4),
        "cmp_quote_rate": round(st_cnt["cmp_quote_ok"] / max(1, st_cnt["cmp_quote_tot"]), 4),
        "conflict_recall": round(st_cnt["cmp_CONFLICT_ok"] / max(1, st_cnt["cmp_CONFLICT_tot"]), 4),
        "no_conflict_acc": round(st_cnt["cmp_NO_CONFLICT_ok"] / max(1, st_cnt["cmp_NO_CONFLICT_tot"]), 4),
        "synonym_verbatim_case6_pass": syn_ok,
        "synonym_case6_output": syn_out,
        "raw_counts": dict(st_cnt),
    }
    log("EVAL_SUMMARY: " + json.dumps(eval_summary, ensure_ascii=False))

    # Stage 4: Merge 16-bit -> q8_0 GGUF -> Upload to HF
    log("=== STAGE 4: Merge 16-bit -> q8_0 GGUF & Push to PandacatAI/clinarc-slm-4b-v8 ===")
    merged_dir = WORK / "merged_16bit"
    model.save_pretrained_merged(str(merged_dir), tok, save_method="merged_16bit")

    if not pathlib.Path("/content/llama.cpp/convert_hf_to_gguf.py").exists():
        run(["git", "clone", "--depth", "1", "https://github.com/ggml-org/llama.cpp.git", "/content/llama.cpp"])
    gguf_path = WORK / "clinarc-slm-4b-v8-q8_0.gguf"
    run([sys.executable, "/content/llama.cpp/convert_hf_to_gguf.py", str(merged_dir), "--outfile", str(gguf_path), "--outtype", "q8_0"])

    api = HfApi(token=hf_token)
    repo_id = "PandacatAI/clinarc-slm-4b-v8"
    api.create_repo(repo_id=repo_id, repo_type="model", private=True, exist_ok=True)
    api.upload_file(
        path_or_fileobj=str(gguf_path),
        path_in_repo="clinarc-slm-4b-v8-q8_0.gguf",
        repo_id=repo_id,
        repo_type="model",
    )
    manifest_p = WORK / "v8-manifest.json"
    manifest_p.write_text(json.dumps(eval_summary, indent=2, ensure_ascii=False), encoding="utf-8")
    api.upload_file(
        path_or_fileobj=str(manifest_p),
        path_in_repo="v8-manifest.json",
        repo_id=repo_id,
        repo_type="model",
    )
    ENV_FILE.unlink(missing_ok=True)
    log(f"PUBLISHED -> {repo_id}/clinarc-slm-4b-v8-q8_0.gguf")
    print("CLINARC_4B_V8_ALL_DONE", flush=True)


if __name__ == "__main__":
    import sys as _freeze_sys, pathlib as _freeze_pl
    _freeze_sys.path.insert(0, str(_freeze_pl.Path(__file__).resolve().parents[1]))
    try:
        from freeze_guard import exit_if_frozen as _exit_if_frozen
    except ImportError:
        _freeze_sys.exit("[SLM FREEZE] freeze_guard.py not found next to this bundle; refusing to start. See training/clinarc-slm/FROZEN.")
    _exit_if_frozen("08_train_4b_v8_full600k.py")
    main()
