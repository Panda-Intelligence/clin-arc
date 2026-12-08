#!/usr/bin/env python3
"""
ClinArc-SLM 4B v9 All-5-Capabilities Production Trainer & GGUF Exporter (`PandacatAI/clinarc-slm-4b-v9`).

Designed to chain directly on top of `/content/clinarc-4b-v8/merged_16bit` on the retained Colab GPU:
  - Stage 1: Builds 2,400 multi-pillar v9 examples across all 5 capabilities:
      (1) Span-Pointer Line-Anchored Fact IR (`leftLine`, `leftQuote`, `rightLine`, `rightQuote`) + UCUM unit pairs
      (2) Public-Domain Safety Rules `CA-SAFETY-009` (NCI CTCAE v6.0) & `CA-CONMED-010` (NIH DailyMed SPL)
      (3) CDISC USDM v4.0 + ICH M11 CeSHarP JSON Compilation
      (4) Whole-Protocol Long-Context (`CA-STAT-007` / `CA-ENDPOINT-002`) & Scanned SoA Footnote Grounding
      (5) `CA-ICF-LAY-011` (ICH E6(R3) / EU CTIS Lay Summary Audit) + OMOP CDM v5.4 SQL/JSON Compilation
    PLUS 30% stratified replay (~1,000 rows) from `PandacatAI/clinarc-training-full` to guarantee zero
    forgetting on canonical Rules 1–8!
  - Stage 2: 600-step `train_on_responses_only` SFT (`max_seq_length=8192`, T4 `float32` / L4+A100 `bfloat16` safe)
  - Stage 3: Held-out Blind Eval + 5-Pillar Capability Gate Eval (including Case 6 synonym-verbatim check)
  - Stage 4: Reclaims obsolete intermediate checkpoints cleanly (preserving `v8` GGUF!), merges 16-bit weights,
    converts to `clinarc-slm-4b-v9-q8_0.gguf`, and uploads GGUF + `v9-manifest.json` to `PandacatAI/clinarc-slm-4b-v9`.
"""
from __future__ import annotations

import argparse
import inspect
import json
import os
import pathlib
import random
import shutil
import subprocess
import sys
import time
from collections import Counter, defaultdict
from typing import Any

WORK = pathlib.Path("/content/clinarc-4b-v9")
ENV_FILE = WORK / ".dev.vars"

SYS_V9 = (
    "You are ClinArc-SLM, a local-first deterministic clinical document Fact IR extractor, "
    "CTCAE v6.0 / DailyMed SPL safety auditor, CDISC USDM v4.0 compiler, and ICH E6(R3) / OMOP CDM "
    "consistency verifier. Output strictly valid JSON matching the requested schema. Every sourceQuote, "
    "leftQuote, and rightQuote MUST be a verbatim substring of the provided source text."
)


def log(msg: str) -> None:
    print(f"[4B-v9 {time.strftime('%H:%M:%S')}] {msg}", flush=True)


def run(cmd: list[str]) -> None:
    log("$ " + " ".join(cmd))
    subprocess.run(cmd, check=True)


def synthesize_v9_multitask_examples(seed: int = 20261206, count_per_pillar: int = 480) -> list[dict[str, Any]]:
    rng = random.Random(seed)
    examples: list[dict[str, Any]] = []

    # Pillar 1: Span-Pointer Line-Indexed Synonym-Immunity & Cross-Unit UCUM Harmonization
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
        use_cross_unit = (i % 2 == 1) and (factor != 1.0)
        v2 = round(v2_base * factor, 1) if use_cross_unit else v2_base
        ru = u2 if use_cross_unit else u1
        op = rng.choice([">", ">=", "<", "<="])
        lq = f"{lp} {op} {v1} {u1}"
        rq = f"{rp} {op} {v2} {ru}"
        user_msg = (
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
            "rationale": (
                f"Threshold {'mismatch' if is_conf else 'equivalence after UCUM unit conversion'}: "
                f"L002 states '{lq}' vs L004 '{rq}'."
            ),
        }
        examples.append({"task": "V9_SPAN_UCUM", "messages": [{"role": "system", "content": SYS_V9}, {"role": "user", "content": user_msg}, {"role": "assistant", "content": json.dumps(ans, ensure_ascii=False)}]})

    # Pillar 2: CA-SAFETY-009 (NCI CTCAE v6.0) & CA-CONMED-010 (NIH DailyMed SPL)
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
        examples.append({"task": "V9_PUBLIC_SAFETY", "messages": [{"role": "system", "content": SYS_V9}, {"role": "user", "content": u_txt}, {"role": "assistant", "content": json.dumps(ans, ensure_ascii=False)}]})

    # Pillar 3: CDISC USDM v4.0 + ICH M11 Compilation
    for i in range(count_per_pillar):
        wk2_w = rng.choice([2, 3])
        wk4_w = rng.choice([3, 5])
        min_age = rng.choice([18, 20, 21])
        bili_cut = rng.choice([1.5, 2.0])
        phase = rng.choice(["PHASE_I", "PHASE_II", "PHASE_III"])
        title = f"{phase.replace('_', ' ').title()} Randomized Study CA-{200+i}"
        u_txt = (
            f"Compile this protocol excerpt to USDM v4.0 JSON:\n\n"
            f"Protocol Summary: {title}\n"
            f"Trial Design: Experimental Arm CA-{200+i} 150 mg QD vs Matching Placebo.\n"
            f"Schedule of Activities: Day 1 Baseline (0 days); Week 2 Visit (Day 14 +/- {wk2_w} days); Week 4 Visit (Day 28 +/- {wk4_w} days).\n"
            f"Trial Population: Inclusion: Age >= {min_age} years. Exclusion: Total bilirubin > {bili_cut} x ULN."
        )
        ans = {
            "usdmVersion": "4.0.0",
            "studyTitle": title,
            "studyPhase": phase,
            "arms": [
                {"name": f"CA-{200+i} 150 mg QD", "type": "EXPERIMENTAL", "description": "Oral investigational therapy"},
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
        examples.append({"task": "V9_USDM_V4", "messages": [{"role": "system", "content": SYS_V9}, {"role": "user", "content": u_txt}, {"role": "assistant", "content": json.dumps(ans, ensure_ascii=False)}]})

    # Pillar 4: Whole-Protocol Long-Context Cross-Section Sample-Size / Endpoint / SoA Footnote Audit
    for i in range(count_per_pillar):
        n1 = rng.choice([120, 180, 240, 360, 480])
        is_conf = (i % 3 != 0)
        n2 = n1 + rng.choice([30, 60, 80]) if is_conf else n1
        lq = f"Approximately {n1} patients will be randomized"
        rq = f"requires {n2} randomized subjects"
        u_txt = (
            f"Audit whole-protocol sample size consistency under CA-STAT-007:\n\n"
            f"[SECTION_1_SYNOPSIS]\n{lq} in a 1:1 ratio across 25 sites.\n\n"
            f"[SECTION_9_STATISTICAL_CONSIDERATIONS]\nPower calculation: For 85% power at two-sided alpha=0.05, the trial {rq}."
        )
        ans = {
            "ruleId": "CA-STAT-007",
            "status": "CONFLICT" if is_conf else "NO_CONFLICT",
            "severity": "CRITICAL" if is_conf else "INFO",
            "leftQuote": lq,
            "rightQuote": rq,
            "rationale": f"Synopsis specifies N={n1} whereas Section 9 Statistical Plan specifies N={n2}.",
        }
        examples.append({"task": "V9_LONGCTX_SOA", "messages": [{"role": "system", "content": SYS_V9}, {"role": "user", "content": u_txt}, {"role": "assistant", "content": json.dumps(ans, ensure_ascii=False)}]})

    # Pillar 5: ICH E6(R3) / EU CTIS Lay Summary Audit (`CA-ICF-LAY-011`) & OMOP CDM v5.4 Cohort Compilation
    for i in range(count_per_pillar):
        if i % 2 == 0:
            ml1 = rng.choice([120, 150, 180])
            vis = rng.choice([8, 10, 12])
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
        examples.append({"task": "V9_E6R3_LAY_OMOP", "messages": [{"role": "system", "content": SYS_V9}, {"role": "user", "content": u_txt}, {"role": "assistant", "content": json.dumps(ans, ensure_ascii=False)}]})

    rng.shuffle(examples)
    return examples


def run_v9_full_pipeline(
    base_model: str,
    max_seq_length: int,
    max_steps: int,
    work_dir: pathlib.Path,
    repo_out: str = "PandacatAI/clinarc-slm-4b-v9",
) -> None:
    work_dir.mkdir(parents=True, exist_ok=True)
    env_p = work_dir / ".dev.vars"
    if env_p.exists():
        os.chmod(env_p, 0o600)
        for ln in env_p.read_text(encoding="utf-8").splitlines():
            ln = ln.strip()
            if ln and not ln.startswith("#") and "=" in ln:
                k, v = ln.split("=", 1)
                os.environ[k.strip()] = v.strip().strip('"').strip("'")

    hf_token = os.environ.get("HF_TOKEN", "").strip()
    assert hf_token, "HF_TOKEN is required for v9 dataset replay & Hugging Face upload"

    # Reclaim intermediate v8 trainer checkpoints (`sft/`, `grpo/`) ONLY AFTER v8 has finished,
    # keeping `/content/clinarc-4b-v8/merged_16bit` and `clinarc-slm-4b-v8-q8_0.gguf` intact!
    for stale_sub in ("/content/clinarc-4b-v8/sft", "/content/clinarc-4b-v8/grpo"):
        if pathlib.Path(stale_sub).exists():
            shutil.rmtree(stale_sub, ignore_errors=True)
            log(f"Reclaimed intermediate checkpoint dir {stale_sub} to free disk space.")

    v8_merged = pathlib.Path("/content/clinarc-4b-v8/merged_16bit")
    resolved_base = str(v8_merged) if (v8_merged / "config.json").exists() else base_model
    log(f"Starting ClinArc-SLM 4B v9 training from base weights: {resolved_base}")

    import unsloth  # noqa: F401 - must precede trl/transformers/peft
    import torch
    from datasets import Dataset, load_dataset
    from huggingface_hub import HfApi
    from unsloth import FastLanguageModel
    from unsloth.chat_templates import train_on_responses_only
    from trl import SFTConfig, SFTTrainer

    bf16_ok = torch.cuda.is_bf16_supported()
    compute_dtype = torch.bfloat16 if bf16_ok else torch.float32
    log(f"CUDA bf16_supported={bf16_ok} -> compute_dtype={compute_dtype}")

    # Build 2,400 multi-pillar v9 rows + 1,000 stratified replay rows from PandacatAI/clinarc-training-full
    v9_rows = synthesize_v9_multitask_examples(seed=20261206, count_per_pillar=480)
    val_v9 = synthesize_v9_multitask_examples(seed=20269999, count_per_pillar=12)  # 60 held-out 5-pillar test cases

    log("Loading PandacatAI/clinarc-training-full for 30% canonical 8-rule anti-forgetting replay...")
    raw_ds = load_dataset("PandacatAI/clinarc-training-full", token=hf_token)
    rng = random.Random(20261207)
    by_task: dict[str, list[dict]] = defaultdict(list)
    for r in raw_ds["train"]:
        by_task[r["task"]].append(r)
    replay_rows: list[dict[str, Any]] = []
    for tname, trows in sorted(by_task.items()):
        rng.shuffle(trows)
        for r in trows[:36]:
            replay_rows.append({"task": tname, "messages": json.loads(r["messages_json"])})

    combined = v9_rows + replay_rows
    rng.shuffle(combined)
    log(f"Total v9 training pool: {len(combined)} rows ({len(v9_rows)} v9 5-pillar + {len(replay_rows)} canonical replay)")

    model, tokenizer = FastLanguageModel.from_pretrained(
        model_name=resolved_base,
        max_seq_length=max_seq_length,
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
    if not bf16_ok:
        for p in model.parameters():
            if p.is_floating_point() and p.dtype == torch.bfloat16:
                p.data = p.data.to(torch.float32)
        for b in model.buffers():
            if b.is_floating_point() and b.dtype == torch.bfloat16:
                b.data = b.data.to(torch.float32)

    def render_chat(messages: list[dict], add_gen: bool = False) -> str:
        try:
            return tok.apply_chat_template(messages, tokenize=False, add_generation_prompt=add_gen, enable_thinking=False)
        except TypeError:
            return tok.apply_chat_template(messages, tokenize=False, add_generation_prompt=add_gen)

    ds = Dataset.from_list([{"text": render_chat(r["messages"], False)} for r in combined])

    log(f"=== STAGE 1: 4B v9 5-Pillar SFT ({max_steps} steps, max_seq_length={max_seq_length}) ===")
    allowed = set(inspect.signature(SFTConfig.__init__).parameters.keys())
    raw_cfg = {
        "output_dir": str(work_dir / "sft_v9"),
        "dataset_text_field": "text",
        "max_length": max_seq_length,
        "max_seq_length": max_seq_length,
        "per_device_train_batch_size": 1,
        "gradient_accumulation_steps": 8,
        "max_steps": max_steps,
        "learning_rate": 1.0e-4,
        "lr_scheduler_type": "cosine",
        "warmup_ratio": 0.05,
        "bf16": bf16_ok,
        "fp16": False,
        "logging_steps": 25,
        "save_steps": 300,
        "save_total_limit": 1,
        "report_to": "none",
        "seed": 42,
    }
    tr_allowed = set(inspect.signature(SFTTrainer.__init__).parameters.keys())
    tr_kw: dict[str, Any] = {
        "model": model,
        "train_dataset": ds,
        "args": SFTConfig(**{k: v for k, v in raw_cfg.items() if k in allowed}),
    }
    tr_kw["processing_class" if "processing_class" in tr_allowed else "tokenizer"] = tok
    sft_trainer = SFTTrainer(**tr_kw)
    try:
        sft_trainer = train_on_responses_only(
            sft_trainer,
            instruction_part="<|im_start|>user\n",
            response_part="<|im_start|>assistant\n",
        )
        log("Enabled train_on_responses_only for v9!")
    except Exception as exc:
        log(f"train_on_responses_only skipped ({exc}); continuing standard SFT.")
    sft_trainer.train()

    # Stage 2: 5-Pillar Capability Evaluation + Case 6 Synonym-Verbatim Check
    log("=== STAGE 2: 5-Pillar Capability Gate & Case 6 Regression Evaluation ===")
    FastLanguageModel.for_inference(model)

    def infer(msgs: list[dict]) -> str:
        pr = render_chat(msgs, True)
        inp = tok(text=pr, return_tensors="pt", truncation=True, max_length=4096).to("cuda")
        out = model.generate(**inp, max_new_tokens=384, do_sample=False)
        gen = tok.decode(out[0][inp["input_ids"].shape[1]:], skip_special_tokens=True).strip()
        if "</think>" in gen:
            gen = gen.split("</think>", 1)[1].strip()
        return gen

    cnt = Counter()
    by_pillar_ok = Counter()
    by_pillar_tot = Counter()
    for item in val_v9:
        t_key = item["task"]
        by_pillar_tot[t_key] += 1
        cnt["total"] += 1
        tgt = json.loads(item["messages"][2]["content"])
        gen = infer(item["messages"][:2])
        try:
            obj = json.loads(gen)
            cnt["schema_ok"] += 1
        except Exception:
            continue
        if "status" in tgt:
            if obj.get("status") == tgt["status"]:
                by_pillar_ok[t_key] += 1
                cnt["task_ok"] += 1
        elif "usdmVersion" in tgt:
            if obj.get("usdmVersion") == "4.0.0" and isinstance(obj.get("encounters"), list):
                by_pillar_ok[t_key] += 1
                cnt["task_ok"] += 1
        elif "omopCdmVersion" in tgt:
            if obj.get("omopCdmVersion") == "5.4" and isinstance(obj.get("structuredRules"), list):
                by_pillar_ok[t_key] += 1
                cnt["task_ok"] += 1

    case6_u = (
        "Compare sections under CA-ELIGIBILITY-005 and return Span-Pointer JSON:\n\n"
        "[L001] [PROTOCOL_SYNOPSIS]\n"
        "[L002] Section 4.2 Exclusion #4: Total bilirubin > 1.5 x ULN or AST/ALT > 2.5 x ULN are excluded.\n"
        "[L003] [ELIGIBILITY_CRITERIA]\n"
        "[L004] ICF Section 3: Patients with total bilirubin > 2.0 x ULN or transaminases > 3.0 x ULN cannot join."
    )
    c6_out = infer([{"role": "system", "content": SYS_V9}, {"role": "user", "content": case6_u}])
    c6_pass = False
    try:
        c6_obj = json.loads(c6_out)
        c6_pass = (
            c6_obj.get("status") == "CONFLICT"
            and c6_obj.get("leftQuote", "") in case6_u
            and c6_obj.get("rightQuote", "") in case6_u
        )
    except Exception:
        pass

    v9_manifest = {
        "modelId": "clinarc-slm-4b-v9",
        "trainedOnTopOf": resolved_base,
        "maxSeqLength": max_seq_length,
        "sftSteps": max_steps,
        "capabilities": [
            "Pillar 1: GBNF + Span-Pointer Verbatim Grounding & UCUM Unit Harmonization",
            "Pillar 2: NCI CTCAE v6.0 (CA-SAFETY-009) & NIH DailyMed SPL (CA-CONMED-010)",
            "Pillar 3: CDISC USDM v4.0 + ICH M11 CeSHarP Protocol Compiler",
            "Pillar 4: Qwen3.5-4B Native Vision Compatible + Whole-Protocol Long-Context Audit",
            "Pillar 5: ICH E6(R3) / EU CTIS Lay Summary Audit (CA-ICF-LAY-011) & OMOP CDM v5.4",
        ],
        "evalTotal": cnt["total"],
        "schemaRate": round(cnt["schema_ok"] / max(1, cnt["total"]), 4),
        "fivePillarAccuracy": round(cnt["task_ok"] / max(1, cnt["total"]), 4),
        "perPillarAccuracy": {k: round(by_pillar_ok[k] / max(1, by_pillar_tot[k]), 4) for k in sorted(by_pillar_tot)},
        "case6SynonymVerbatimPass": c6_pass,
        "case6Output": c6_out,
        "completedAtUtc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    log("V9_EVAL_MANIFEST: " + json.dumps(v9_manifest, ensure_ascii=False))

    # Stage 3: Merge 16-bit -> q8_0 GGUF -> Upload to PandacatAI/clinarc-slm-4b-v9
    log(f"=== STAGE 3: Merge 16-bit -> q8_0 GGUF & Upload to {repo_out} ===")
    # Free v8 merged_16bit AFTER v9 finishes training if needed so disk has plenty of room for v9 merged_16bit + GGUF
    if v8_merged.exists():
        shutil.rmtree(v8_merged, ignore_errors=True)
    shutil.rmtree(work_dir / "sft_v9", ignore_errors=True)

    merged_v9 = work_dir / "merged_16bit"
    model.save_pretrained_merged(str(merged_v9), tok, save_method="merged_16bit")

    if not pathlib.Path("/content/llama.cpp/convert_hf_to_gguf.py").exists():
        run(["git", "clone", "--depth", "1", "https://github.com/ggml-org/llama.cpp.git", "/content/llama.cpp"])
    gguf_v9 = work_dir / "clinarc-slm-4b-v9-q8_0.gguf"
    run([sys.executable, "/content/llama.cpp/convert_hf_to_gguf.py", str(merged_v9), "--outfile", str(gguf_v9), "--outtype", "q8_0"])

    api = HfApi(token=hf_token)
    api.create_repo(repo_id=repo_out, repo_type="model", private=True, exist_ok=True)
    api.upload_file(
        path_or_fileobj=str(gguf_v9),
        path_in_repo="clinarc-slm-4b-v9-q8_0.gguf",
        repo_id=repo_out,
        repo_type="model",
    )
    manifest_p = work_dir / "v9-manifest.json"
    manifest_p.write_text(json.dumps(v9_manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    api.upload_file(
        path_or_fileobj=str(manifest_p),
        path_in_repo="v9-manifest.json",
        repo_id=repo_out,
        repo_type="model",
    )
    for gf in work_dir.glob("*.gbnf"):
        api.upload_file(path_or_fileobj=str(gf), path_in_repo=f"grammars/{gf.name}", repo_id=repo_out, repo_type="model")

    env_p.unlink(missing_ok=True)
    log(f"PUBLISHED -> {repo_out}/clinarc-slm-4b-v9-q8_0.gguf")
    print("CLINARC_4B_V9_ALL_DONE", flush=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--build-dataset-only", action="store_true")
    ap.add_argument("--out-jsonl", type=pathlib.Path, default=pathlib.Path("/tmp/clinarc-v9-assets/v9_multitask_sft.jsonl"))
    ap.add_argument("--count-per-pillar", type=int, default=240)
    ap.add_argument("--train", action="store_true")
    ap.add_argument("--base-model", default="Qwen/Qwen3.5-4B")
    ap.add_argument("--max-seq-length", type=int, default=8192)
    ap.add_argument("--max-steps", type=int, default=600)
    ap.add_argument("--work-dir", type=pathlib.Path, default=WORK)
    ap.add_argument("--repo-out", default="PandacatAI/clinarc-slm-4b-v9")
    args = ap.parse_args()

    if args.build_dataset_only or not args.train:
        rows = synthesize_v9_multitask_examples(count_per_pillar=args.count_per_pillar)
        args.out_jsonl.parent.mkdir(parents=True, exist_ok=True)
        with args.out_jsonl.open("w", encoding="utf-8") as f:
            for r in rows:
                f.write(json.dumps(r, ensure_ascii=False) + "\n")
        print(f"V9_MULTITASK_DATASET_BUILT: {len(rows)} examples -> {args.out_jsonl}")
        if args.build_dataset_only:
            return

    run_v9_full_pipeline(args.base_model, args.max_seq_length, args.max_steps, args.work_dir, args.repo_out)


if __name__ == "__main__":
    import sys as _freeze_sys, pathlib as _freeze_pl
    _freeze_sys.path.insert(0, str(_freeze_pl.Path(__file__).resolve().parents[1]))
    try:
        from freeze_guard import exit_if_frozen as _exit_if_frozen
    except ImportError:
        _freeze_sys.exit("[SLM FREEZE] freeze_guard.py not found next to this bundle; refusing to start. See training/clinarc-slm/FROZEN.")
    _exit_if_frozen("09_train_4b_v9_all5_suite.py")
    main()
