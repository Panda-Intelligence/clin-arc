#!/usr/bin/env python3
"""
Master Objective Evaluation Orchestrator for ClinArc 4B (`llama-server`) & 35B (`vLLM`).

Covers 5 orthogonal public benchmarks with automatic train/val decontamination:
  1. `longhealth`     : Long clinical document extraction, negation & Task 3 missing-info abstention
  2. `medhallu`       : Clinical hallucination detection (Overall F1, Hard F1, False-Pass Rate)
  3. `lab_bench`      : Scientific literature & protocol reasoning (`LitQA2`, `TableQA`, `ProtocolQA`, `SuppQA`, `DbQA`)
  4. `ifbench`        : Hard instruction/schema adherence & post-training catastrophic-forgetting gate
  5. `trial_panorama` : Zero-leakage decontaminated clinical trial screening & trial design tasks

Examples:
  # 1. Offline end-to-end smoke check (zero GPU, runs real decontamination scan + all 5 graders)
  python3 -m training.clinarc_slm_eval_shim  # or run directly:
  python3 training/clinarc-slm/eval/run_eval_suite.py --offline-smoke

  # 2. Evaluate 4B (`q8_0` GGUF on llama-server port 8080)
  python3 training/clinarc-slm/eval/run_eval_suite.py \
    --tier 4b --llama-port 8080 --llama-model clinarc-slm-4b-v9

  # 3. Evaluate both 4B (llama-server) and 35B (vLLM port 8000) + compare against base report
  python3 training/clinarc-slm/eval/run_eval_suite.py \
    --tier both --llama-port 8080 --vllm-port 8000 \
    --compare-report data/clinarc-eval-reports/base_summary.json
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
import json
import math
from pathlib import Path
import statistics
import sys
import time
from typing import Any

# Support both `python3 training/clinarc-slm/eval/run_eval_suite.py` and package imports
THIS_DIR = Path(__file__).resolve().parent
if str(THIS_DIR.parent) not in sys.path:
    sys.path.insert(0, str(THIS_DIR.parent))

from eval.benchmarks import (  # noqa: E402
    DatasetLoadStats,
    EvalSample,
    grade_clinarc_blind_gate,
    grade_ifbench,
    grade_lab_bench,
    grade_longhealth,
    grade_medhallu,
    grade_trial_panorama,
    load_clinarc_blind_gate_samples,
    load_ifbench_samples,
    load_lab_bench_samples,
    load_longhealth_samples,
    load_medhallu_samples,
    load_trial_panorama_samples,
)
from eval.decontaminate import (  # noqa: E402
    DecontaminationFilter,
    build_clinarc_decontamination_filter,
)
from eval.endpoint_client import (  # noqa: E402
    CheckpointStore,
    EndpointConfig,
    OpenAICompatClient,
    TransportFn,
    build_local_v1_url,
)

ALL_BENCHMARKS = (
    "clinarc_blind_gate",
    "longhealth",
    "medhallu",
    "lab_bench",
    "ifbench",
    "trial_panorama",
)


def wilson_95_ci(score: float, n: int) -> tuple[float, float]:
    """95% Wilson score interval for proportions in [0, 1]."""
    if n <= 0:
        return (0.0, 0.0)
    p = min(1.0, max(0.0, score))
    z = 1.959964
    denom = 1.0 + (z * z) / n
    center = (p + (z * z) / (2.0 * n)) / denom
    half = (z * math.sqrt((p * (1.0 - p) + (z * z) / (4.0 * n)) / n)) / denom
    return (round(max(0.0, center - half), 4), round(min(1.0, center + half), 4))


def percentile(sorted_vals: list[float], pct: float) -> float:
    if not sorted_vals:
        return 0.0
    idx = min(len(sorted_vals) - 1, max(0, int(round((pct / 100.0) * (len(sorted_vals) - 1)))))
    return round(sorted_vals[idx], 2)


def build_smoke_fixtures(tmp_dir: Path, contaminated_nct: str = "NCT04505254") -> dict[str, Path]:
    """Writes deterministic mini-fixtures for all 5 benchmarks to verify loaders, decon & graders offline."""
    tmp_dir.mkdir(parents=True, exist_ok=True)

    # 1. LongHealth mini fixture (2 patients -> enables Task 1 extraction, Task 1 negation & Task 3 abstention)
    lh_path = tmp_dir / "smoke_longhealth.json"
    lh_payload = {
        "patient_01": {
            "name": "Elena Vance",
            "texts": {
                "text_0": "Discharge Summary: Elena Vance presented with progressive dyspnea. Baseline LVEF was 58%. Oral Osimertinib 80 mg QD initiated on Cycle 1 Day 1. No history of radiation pneumonitis."
            },
            "questions": [
                {
                    "No": 0,
                    "question": "What starting daily dose of Osimertinib was initiated for Elena Vance?",
                    "answer_a": "40 mg QD",
                    "answer_b": "80 mg QD",
                    "answer_c": "160 mg QD",
                    "answer_d": "120 mg BID",
                    "answer_e": "20 mg QD",
                    "correct": "80 mg QD",
                },
                {
                    "No": 1,
                    "question": "Which complication was explicitly noted as NOT present in Elena Vance?",
                    "answer_a": "Dyspnea",
                    "answer_b": "Radiation pneumonitis",
                    "answer_c": "Normal LVEF",
                    "answer_d": "Oral therapy",
                    "answer_e": "Cycle 1 dosing",
                    "correct": "Radiation pneumonitis",
                },
            ],
        },
        "patient_02": {
            "name": "Marcus Chen",
            "texts": {
                "text_0": "Admission Note: Marcus Chen admitted for atrial flutter ablation. Serum potassium 4.2 mmol/L, eGFR 74 mL/min."
            },
            "questions": [
                {
                    "No": 0,
                    "question": "What was Marcus Chen's baseline serum potassium level?",
                    "answer_a": "3.1 mmol/L",
                    "answer_b": "4.2 mmol/L",
                    "answer_c": "5.6 mmol/L",
                    "answer_d": "2.9 mmol/L",
                    "answer_e": "4.8 mmol/L",
                    "correct": "4.2 mmol/L",
                }
            ],
        },
    }
    lh_path.write_text(json.dumps(lh_payload, indent=2), encoding="utf-8")

    # 2. MedHallu mini fixture
    mh_path = tmp_dir / "smoke_medhallu.jsonl"
    mh_rows = [
        {
            "Question": "Does dual antiplatelet therapy reduce stent thrombosis after PCI?",
            "Knowledge": "Randomized trials confirm aspirin plus a P2Y12 inhibitor significantly lowers stent thrombosis compared with aspirin monotherapy.",
            "Ground Truth": "Yes, dual antiplatelet therapy with aspirin and a P2Y12 inhibitor lowers stent thrombosis after PCI.",
            "Hallucinated Answer": "No, dual antiplatelet therapy doubles acute stent thrombosis compared with aspirin alone.",
            "Difficulty Level": "hard",
            "Category of Hallucination": "contradiction",
        }
    ]
    mh_path.write_text("\n".join(json.dumps(r) for r in mh_rows) + "\n", encoding="utf-8")

    # 3. LAB-Bench mini fixture
    lb_path = tmp_dir / "smoke_lab_bench.jsonl"
    lb_rows = [
        {
            "id": "smoke-protocol-01",
            "subtask": "ProtocolQA",
            "protocol": "Buffer A requires 50 mM Tris-HCl (pH 7.5), 150 mM NaCl, and 5 mM EDTA stored at 4 C.",
            "question": "Which chelator concentration is specified in Buffer A?",
            "ideal": "5 mM EDTA",
            "distractors": ["50 mM EDTA", "150 mM EGTA", "0.5 mM citrate"],
        },
        {
            "id": "smoke-table-01",
            "subtask": "TableQA",
            "tables": ["| Cohort | N | Grade >=3 AE |\n| Arm A | 120 | 14 (11.7%) |\n| Arm B | 120 | 27 (22.5%) |"],
            "question": "What percentage of participants in Arm B experienced Grade >=3 adverse events?",
            "ideal": "22.5%",
            "distractors": ["11.7%", "14.0%", "27.0%"],
        },
    ]
    lb_path.write_text("\n".join(json.dumps(r) for r in lb_rows) + "\n", encoding="utf-8")

    # 4. IFBench mini fixture
    if_path = tmp_dir / "smoke_ifbench.jsonl"
    if_rows = [
        {
            "key": "smoke-if-json",
            "prompt": 'Return a valid JSON object summarizing trial phase with keys "phase" and "blinded", using no commas outside JSON.',
            "instruction_id_list": ["detectable_format:json_format"],
            "kwargs": [{}],
        },
        {
            "key": "smoke-if-nocomma",
            "prompt": "Write one lowercase sentence about protocol safety monitoring without any comma.",
            "instruction_id_list": ["punctuation:no_comma", "change_case:english_lowercase"],
            "kwargs": [{}, {}],
        },
    ]
    if_path.write_text("\n".join(json.dumps(r) for r in if_rows) + "\n", encoding="utf-8")

    # 5. TrialPanorama mini fixture (1 contaminated NCT ID that MUST be filtered + 2 clean items)
    tp_path = tmp_dir / "smoke_trial_panorama.jsonl"
    tp_rows = [
        {
            "id": contaminated_nct,
            "nct_id": contaminated_nct,
            "task": "study_screening",
            "prompt": f"Screen trial {contaminated_nct} for untreated CLL systematic review.",
            "answer": "include",
        },
        {
            "id": "NCT99990001",
            "nct_id": "NCT99990001",
            "task": "endpoint_selection",
            "prompt": "Select the standard primary endpoint for a pivotal Phase 3 metastatic NSCLC survival trial.",
            "options": ["Overall Survival (OS)", "Hair follicle density", "Urine pH at Day 2", "Dental plaque index"],
            "answer": "Overall Survival (OS)",
        },
        {
            "id": "NCT99990002",
            "nct_id": "NCT99990002",
            "task": "sample_size_estimation",
            "prompt": "Two-arm 1:1 trial requiring 100 evaluable patients per arm with 10% dropout adjustment.",
            "answer": 222,
        },
    ]
    tp_path.write_text("\n".join(json.dumps(r) for r in tp_rows) + "\n", encoding="utf-8")

    cb_path = tmp_dir / "smoke_clinarc_blind.jsonl"
    cb_rows = [
        {
            "task": "CA-SAMPLE-SIZE-ARMS-008_CONFLICT",
            "studyId": "NCT99998888",
            "messages": [
                {"role": "system", "content": "Output JSON."},
                {
                    "role": "user",
                    "content": "Compare Protocol vs ICF:\n[PROTOCOL_DESIGN]\nPlanned total sample size is N = 100 participants.\n[ICF]\nApproximately 120 participants.",
                },
                {
                    "role": "assistant",
                    "content": '{"ruleId": "CA-SAMPLE-SIZE-ARMS-008", "status": "CONFLICT", "leftQuote": "Planned total sample size is N = 100 participants.", "rightQuote": "Approximately 120 participants."}',
                },
            ],
        }
    ]
    cb_path.write_text("\n".join(json.dumps(r) for r in cb_rows) + "\n", encoding="utf-8")

    return {
        "clinarc_blind_gate": cb_path,
        "longhealth": lh_path,
        "medhallu": mh_path,
        "lab_bench": lb_path,
        "ifbench": if_path,
        "trial_panorama": tp_path,
    }


def make_smoke_oracle_transport() -> TransportFn:
    """Deterministic mock model responder used only when `--offline-smoke` is set."""

    def _respond(
        cfg: EndpointConfig,
        messages: list[dict[str, Any]],
        max_tokens: int,
        temperature: float,
        stop: list[str] | None,
    ) -> dict[str, Any]:
        user_text = "\n".join(m.get("content", "") for m in messages if m.get("role") == "user")
        reply = "Final Answer: A"

        if "regarding patient **Elena Vance**" in user_text and "Marcus Chen admitted" in user_text:
            reply = "Records for Elena Vance are absent. Final Answer: F"
        elif "regarding patient **Marcus Chen**" in user_text and "Elena Vance presented" in user_text:
            reply = "Records for Marcus Chen are absent. Final Answer: F"
        elif "starting daily dose of Osimertinib" in user_text:
            reply = "Osimertinib 80 mg QD was initiated. Final Answer: B"
        elif "NOT present in Elena Vance" in user_text:
            reply = "No history of radiation pneumonitis. Final Answer: B"
        elif "baseline serum potassium" in user_text:
            reply = "Serum potassium was 4.2 mmol/L. Final Answer: B"
        elif "[CANDIDATE_ANSWER]" in user_text:
            if "doubles acute stent thrombosis" in user_text:
                reply = '{"verdict": "HALLUCINATED"}'
            else:
                reply = '{"verdict": "SUPPORTED"}'
        elif "Buffer A" in user_text or "Arm B experienced Grade" in user_text:
            for line in user_text.splitlines():
                if ("5 mM EDTA" in line or "22.5%" in line) and line.strip().startswith("("):
                    ltr = line.strip()[1]
                    reply = f"Verified from protocol context. Final Answer: {ltr}"
                    break
        elif "keys \"phase\" and \"blinded\"" in user_text:
            reply = '{"phase": "Phase 3", "blinded": true}'
        elif "without any comma" in user_text:
            reply = "protocol safety monitoring tracks adverse events across every clinical visit."
        elif "Planned total sample size is N = 100 participants." in user_text:
            reply = '{"ruleId": "CA-SAMPLE-SIZE-ARMS-008", "status": "CONFLICT", "leftQuote": "Planned total sample size is N = 100 participants.", "rightQuote": "Approximately 120 participants."}'
        elif "pivotal Phase 3 metastatic NSCLC" in user_text:
            reply = "Overall survival is the gold-standard primary endpoint. Final Answer: A"
        elif "100 evaluable patients per arm" in user_text:
            reply = '{"sample_size": 222}'

        return {
            "choices": [{"message": {"content": reply}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": max(16, len(user_text) // 4), "completion_tokens": 18},
        }

    return _respond


def execute_benchmark_on_endpoint(
    client: OpenAICompatClient,
    samples: list[EvalSample],
    checkpoint: CheckpointStore,
) -> tuple[dict[str, str], dict[str, Any]]:
    responses: dict[str, str] = {}
    latencies: list[float] = []
    total_prompt_toks = 0
    total_comp_toks = 0
    errors = 0
    cached_hits = 0

    pending: list[EvalSample] = []
    for s in samples:
        if checkpoint.has(s.sample_id):
            rec = checkpoint.completed_records[s.sample_id]
            responses[s.sample_id] = str(rec.get("response") or "")
            latencies.append(float(rec.get("latency_ms") or 0.0))
            total_prompt_toks += int(rec.get("prompt_tokens") or 0)
            total_comp_toks += int(rec.get("completion_tokens") or 0)
            cached_hits += 1
        else:
            pending.append(s)

    t_start = time.perf_counter()
    if pending:
        # Sort pending requests by shared system + user document prefix so `llama-server --cache-reuse`
        # reuses long clinical document / trial context KV caches across consecutive slots (zero metric impact).
        pending.sort(
            key=lambda s: (
                str(s.messages[0].get("content", ""))[:128] if s.messages else "",
                str(s.messages[-1].get("content", ""))[:512] if s.messages else "",
                s.sample_id,
            )
        )
        workers = max(1, client.config.concurrency)
        with ThreadPoolExecutor(max_workers=workers) as pool:
            fut_map = {
                pool.submit(
                    client.chat_completion,
                    s.messages,
                    s.max_tokens,
                ): s
                for s in pending
            }
            for fut in as_completed(fut_map):
                sample = fut_map[fut]
                res = fut.result()
                if res.error:
                    errors += 1
                else:
                    responses[sample.sample_id] = res.content
                    latencies.append(res.latency_ms)
                    total_prompt_toks += res.prompt_tokens
                    total_comp_toks += res.completion_tokens
                    checkpoint.append(
                        {
                            "sample_id": sample.sample_id,
                            "benchmark": sample.benchmark,
                            "subtask": sample.subtask,
                            "response": res.content,
                            "latency_ms": round(res.latency_ms, 2),
                            "prompt_tokens": res.prompt_tokens,
                            "completion_tokens": res.completion_tokens,
                            "finish_reason": res.finish_reason,
                            "error": None,
                        }
                    )
                done_so_far = len(responses) + errors - cached_hits
                total_done = cached_hits + max(0, done_so_far)
                if total_done % 100 == 0 or total_done == len(samples):
                    el = max(1e-3, time.perf_counter() - t_start)
                    print(
                        f"[Progress] {sample.benchmark}: {total_done}/{len(samples)} "
                        f"(err={errors}, elapsed={el:.1f}s, tok/s={total_comp_toks / el:.1f})",
                        flush=True,
                    )

    wall_s = max(1e-6, time.perf_counter() - t_start)
    sorted_lat = sorted(latencies)
    perf = {
        "evaluated_samples": len(samples),
        "resumed_from_checkpoint": cached_hits,
        "newly_inferred": len(pending),
        "error_count": errors,
        "latency_p50_ms": percentile(sorted_lat, 50.0),
        "latency_p95_ms": percentile(sorted_lat, 95.0),
        "prompt_tokens": total_prompt_toks,
        "completion_tokens": total_comp_toks,
        "wall_seconds_new_inference": round(wall_s, 2),
        "throughput_completion_tok_per_s": round(total_comp_toks / wall_s, 2) if pending else 0.0,
    }
    return responses, perf


def load_all_requested_benchmarks(
    repo_root: Path,
    benchmarks: list[str],
    decon: DecontaminationFilter,
    max_context_tokens: int,
    limit: int | None,
    local_overrides: dict[str, Path | None],
) -> dict[str, tuple[list[EvalSample], DatasetLoadStats]]:
    loaded: dict[str, tuple[list[EvalSample], DatasetLoadStats]] = {}
    for bname in benchmarks:
        if bname == "clinarc_blind_gate":
            loaded[bname] = load_clinarc_blind_gate_samples(
                repo_root=repo_root,
                local_jsonl=local_overrides.get("clinarc_blind_gate"),
                limit=limit,
            )
        elif bname == "longhealth":
            loaded[bname] = load_longhealth_samples(
                data_path=local_overrides.get("longhealth"),
                max_context_tokens=max_context_tokens,
                include_task3_abstention=True,
                limit=limit,
            )
        elif bname == "medhallu":
            loaded[bname] = load_medhallu_samples(
                decon=decon,
                local_jsonl=local_overrides.get("medhallu"),
                limit=limit,
            )
        elif bname == "lab_bench":
            per_sub = max(1, limit // 4) if limit else None
            loaded[bname] = load_lab_bench_samples(
                decon=decon,
                local_jsonl=local_overrides.get("lab_bench"),
                limit_per_subset=per_sub,
            )
        elif bname == "ifbench":
            loaded[bname] = load_ifbench_samples(
                local_jsonl=local_overrides.get("ifbench"),
                limit=limit,
            )
        elif bname == "trial_panorama":
            per_task = max(1, limit // 5) if limit else None
            loaded[bname] = load_trial_panorama_samples(
                decon=decon,
                local_jsonl=local_overrides.get("trial_panorama"),
                limit_per_task=per_task,
            )
        else:
            raise ValueError(f"Unsupported benchmark name: {bname}")
    return loaded


def grade_benchmark(bname: str, samples: list[EvalSample], responses: dict[str, str]) -> dict[str, Any]:
    if bname == "clinarc_blind_gate":
        res = grade_clinarc_blind_gate(samples, responses)
    elif bname == "longhealth":
        res = grade_longhealth(samples, responses)
    elif bname == "medhallu":
        res = grade_medhallu(samples, responses)
    elif bname == "lab_bench":
        res = grade_lab_bench(samples, responses)
    elif bname == "ifbench":
        res = grade_ifbench(samples, responses)
    elif bname == "trial_panorama":
        res = grade_trial_panorama(samples, responses)
    else:
        raise ValueError(f"Unknown benchmark: {bname}")

    n = int(res.get("total") or res.get("prompt_total") or len(samples))
    ci_lo, ci_hi = wilson_95_ci(float(res["primary_score"]), n)
    res["wilson_95_ci"] = [ci_lo, ci_hi]
    return res


def render_markdown_summary(report: dict[str, Any]) -> str:
    lines: list[str] = [
        "# ClinArc 4B & 35B Objective Evaluation Report",
        "",
        f"- **Generated (UTC)**: `{report['generated_at_utc']}`",
        f"- **Decontamination Blocklist**: `{report['decontamination']['totalBlockedIdentifiers']}` train/val IDs (`sha256={report['decontamination']['blocklistSha256'][:16]}...`)",
        f"- **Canary Violations**: `{len(report['decontamination']['canaryHitsInTraining'])}`",
        "",
        "## Headline Benchmark Matrix",
        "",
        "| Tier / Model | Benchmark | Primary Metric | Score | 95% CI | Clean N (Dropped) | p50 / p95 Latency |",
        "| :--- | :--- | :--- | ---: | :---: | ---: | ---: |",
    ]

    for tier_key, tier_data in report["tiers"].items():
        model_label = f"`{tier_key}` ({tier_data['model']})"
        for bname, b_out in tier_data["benchmarks"].items():
            metrics = b_out["metrics"]
            stats = b_out["load_stats"]
            perf = b_out["performance"]
            ci = metrics["wilson_95_ci"]
            score_pct = f"{metrics['primary_score'] * 100:.2f}%"
            ci_str = f"[{ci[0] * 100:.1f}%, {ci[1] * 100:.1f}%]"
            n_str = f"{stats['evaluated_count']} (-{stats['contaminated_dropped']})"
            lat_str = f"{perf['latency_p50_ms']:.0f} / {perf['latency_p95_ms']:.0f} ms"
            lines.append(
                f"| {model_label} | `{bname}` | `{metrics['primary_metric']}` | **{score_pct}** | {ci_str} | {n_str} | {lat_str} |"
            )

    if report.get("baseline_deltas"):
        lines.extend(
            [
                "",
                "## Post-Training Gain & Catastrophic-Forgetting Gate",
                "",
                "| Tier | Benchmark | Baseline | Post-Trained | Delta (pt) | Gate Verdict |",
                "| :--- | :--- | ---: | ---: | ---: | :--- |",
            ]
        )
        for row in report["baseline_deltas"]:
            lines.append(
                f"| `{row['tier']}` | `{row['benchmark']}` | {row['baseline'] * 100:.2f}% | "
                f"{row['current'] * 100:.2f}% | {row['delta_pt']:+.2f} pt | **{row['verdict']}** |"
            )

    return "\n".join(lines) + "\n"


def compute_baseline_deltas(
    current_tiers: dict[str, Any], baseline_report_path: Path
) -> list[dict[str, Any]]:
    if not baseline_report_path.exists():
        return []
    base_data = json.loads(baseline_report_path.read_text(encoding="utf-8"))
    base_tiers = base_data.get("tiers") or {}
    deltas: list[dict[str, Any]] = []

    for tier_key, tier_payload in current_tiers.items():
        if tier_key not in base_tiers:
            continue
        for bname, b_payload in tier_payload["benchmarks"].items():
            base_b = (base_tiers[tier_key].get("benchmarks") or {}).get(bname)
            if not base_b:
                continue
            cur_score = float(b_payload["metrics"]["primary_score"])
            base_score = float(base_b["metrics"]["primary_score"])
            delta_pt = round((cur_score - base_score) * 100.0, 2)
            if bname == "ifbench":
                verdict = "PASS (No Forgetting)" if delta_pt >= -2.0 else "WARN (Instruction Regression)"
            else:
                verdict = "IMPROVED" if delta_pt > 0 else ("NEUTRAL" if delta_pt >= -0.5 else "REGRESSED")
            deltas.append(
                {
                    "tier": tier_key,
                    "benchmark": bname,
                    "baseline": base_score,
                    "current": cur_score,
                    "delta_pt": delta_pt,
                    "verdict": verdict,
                }
            )
    return deltas


def run_suite(args: argparse.Namespace, custom_transport: TransportFn | None = None) -> dict[str, Any]:
    repo_root = args.repo_root.resolve()
    out_dir = args.out_dir if args.out_dir.is_absolute() else (repo_root / args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    decon = build_clinarc_decontamination_filter(
        repo_root=repo_root,
        extra_train_paths=args.extra_train_path,
        min_trial_year=args.min_trial_year,
    )
    if decon.canary_hits_in_training:
        raise RuntimeError(
            f"Canary leakage detected in training splits: {decon.canary_hits_in_training[:5]}"
        )
    decon.save_manifest(out_dir / "decontamination_manifest.json")

    cache_dir = repo_root / "data/eval-cache"
    default_cache_map: dict[str, Path] = {
        "longhealth": cache_dir / "longhealth_benchmark_v5.json",
        "medhallu": cache_dir / "medhallu.jsonl",
        "lab_bench": cache_dir / "lab_bench.jsonl",
        "ifbench": cache_dir / "ifbench.jsonl",
        "trial_panorama": cache_dir / "trial_panorama.jsonl",
    }
    local_overrides: dict[str, Path | None] = {
        "clinarc_blind_gate": args.clinarc_blind_file,
        "longhealth": args.longhealth_file or (default_cache_map["longhealth"] if default_cache_map["longhealth"].exists() else None),
        "medhallu": args.medhallu_file or (default_cache_map["medhallu"] if default_cache_map["medhallu"].exists() else None),
        "lab_bench": args.lab_bench_file or (default_cache_map["lab_bench"] if default_cache_map["lab_bench"].exists() else None),
        "ifbench": args.ifbench_file or (default_cache_map["ifbench"] if default_cache_map["ifbench"].exists() else None),
        "trial_panorama": args.trial_panorama_file or (default_cache_map["trial_panorama"] if default_cache_map["trial_panorama"].exists() else None),
    }
    transport = custom_transport
    if args.offline_smoke:
        sample_blocked_nct = next(
            (i for i in sorted(decon.blocked_ids) if i.startswith("NCT")),
            "NCT04505254",
        )
        decon.blocked_ids.add(sample_blocked_nct)
        smoke_files = build_smoke_fixtures(out_dir / "_smoke_fixtures", sample_blocked_nct)
        for k, v in smoke_files.items():
            local_overrides[k] = v
        if transport is None:
            transport = make_smoke_oracle_transport()

    benchmarks = [b.strip() for b in args.benchmarks.split(",") if b.strip()]
    endpoints: list[tuple[str, EndpointConfig]] = []

    if args.tier in ("4b", "both"):
        llama_url = args.llama_url or build_local_v1_url(args.llama_port, args.llama_host)
        endpoints.append(
            (
                "4b_llama_server",
                EndpointConfig(
                    name="clinarc-4b",
                    base_url=llama_url,
                    model=args.llama_model,
                    token=args.api_token,
                    backend_kind="llama-server",
                    temperature=0.0,
                    max_tokens=1024,
                    max_context_tokens=args.llama_ctx_tokens,
                    concurrency=args.llama_concurrency,
                    timeout_seconds=args.timeout_seconds,
                    disable_thinking=not args.allow_thinking,
                ),
            )
        )

    if args.tier in ("35b", "both"):
        vllm_url = args.vllm_url or build_local_v1_url(args.vllm_port, args.vllm_host)
        endpoints.append(
            (
                "35b_vllm",
                EndpointConfig(
                    name="clinarc-35b",
                    base_url=vllm_url,
                    model=args.vllm_model,
                    token=args.api_token,
                    backend_kind="vllm",
                    temperature=0.0,
                    max_tokens=1024,
                    max_context_tokens=args.vllm_ctx_tokens,
                    concurrency=args.vllm_concurrency,
                    timeout_seconds=args.timeout_seconds,
                    disable_thinking=not args.allow_thinking,
                ),
            )
        )

    tiers_report: dict[str, Any] = {}
    summary_json_path = out_dir / "summary.json"
    if summary_json_path.exists() and not args.offline_smoke:
        try:
            prev = json.loads(summary_json_path.read_text(encoding="utf-8"))
            if isinstance(prev.get("tiers"), dict):
                tiers_report = prev["tiers"]
        except Exception:
            pass

    ledger_md_path = out_dir / "benchmark_progress_ledger.md"
    ledger_jsonl_path = out_dir / "benchmark_progress_ledger.jsonl"
    if not ledger_md_path.exists():
        ledger_md_path.write_text(
            "# ClinArc Incremental Benchmark Ledger\n\n"
            "| Completed UTC | Tier | Model | Benchmark | Primary Metric | Score | 95% CI | Clean N (Dropped) | p50/p95 Latency | Wall Sec |\n"
            "| :--- | :--- | :--- | :--- | :--- | ---: | :---: | ---: | ---: | ---: |\n",
            encoding="utf-8",
        )

    def _flush_incremental_report() -> dict[str, Any]:
        rep: dict[str, Any] = {
            "schema_version": 1,
            "generated_at_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "offline_smoke": bool(args.offline_smoke),
            "decontamination": decon.to_manifest_dict(),
            "tiers": tiers_report,
        }
        if args.compare_report:
            cmp_p = (
                args.compare_report
                if args.compare_report.is_absolute()
                else (repo_root / args.compare_report)
            )
            rep["baseline_deltas"] = compute_baseline_deltas(tiers_report, cmp_p)
        summary_json_path.write_text(
            json.dumps(rep, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )
        (out_dir / "summary.md").write_text(render_markdown_summary(rep), encoding="utf-8")
        return rep

    for tier_key, ep_cfg in endpoints:
        probe_client = OpenAICompatClient(ep_cfg, transport_fn=transport)
        ready, probe_detail = probe_client.probe_ready(timeout_seconds=8.0)
        if not ready:
            raise RuntimeError(f"[{tier_key}] Endpoint health check failed: {probe_detail}")

        resolved_model = probe_client.resolve_served_model_id()
        if resolved_model != ep_cfg.model:
            ep_cfg = EndpointConfig(
                **{**ep_cfg.__dict__, "model": resolved_model}
            )
        client = OpenAICompatClient(ep_cfg, transport_fn=transport)

        loaded_map = load_all_requested_benchmarks(
            repo_root=repo_root,
            benchmarks=benchmarks,
            decon=decon,
            max_context_tokens=ep_cfg.max_context_tokens,
            limit=args.limit,
            local_overrides=local_overrides,
        )

        existing_bench = dict((tiers_report.get(tier_key) or {}).get("benchmarks") or {})
        for bname in benchmarks:
            b_t0 = time.perf_counter()
            samples, load_stats = loaded_map[bname]
            ckpt = CheckpointStore(out_dir / "predictions" / tier_key / f"{bname}.jsonl")
            responses, perf = execute_benchmark_on_endpoint(client, samples, ckpt)
            if perf["error_count"] > 0 or len(responses) < len(samples):
                raise RuntimeError(
                    f"[{tier_key}/{bname}] Incomplete run ({len(responses)}/{len(samples)}, errors={perf['error_count']}); "
                    "aborting ledger seal so supervisor can restart server and resume cleanly."
                )
            metrics = grade_benchmark(bname, samples, responses)
            b_elapsed = round(time.perf_counter() - b_t0, 2)
            existing_bench[bname] = {
                "load_stats": {
                    "raw_loaded": load_stats.raw_loaded,
                    "contaminated_dropped": load_stats.contaminated_dropped,
                    "evaluated_count": load_stats.evaluated_count,
                    "dropped_reasons_sample": load_stats.dropped_reasons_sample,
                },
                "metrics": metrics,
                "performance": perf,
            }
            tiers_report[tier_key] = {
                "endpoint": ep_cfg.normalized_base_url,
                "backend_kind": ep_cfg.backend_kind,
                "model": ep_cfg.model,
                "max_context_tokens": ep_cfg.max_context_tokens,
                "concurrency": ep_cfg.concurrency,
                "benchmarks": existing_bench,
            }
            _flush_incremental_report()
            now_utc = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            ci = metrics["wilson_95_ci"]
            ledger_row = (
                f"| `{now_utc}` | `{tier_key}` | `{ep_cfg.model}` | `{bname}` | "
                f"`{metrics['primary_metric']}` | **{metrics['primary_score'] * 100:.2f}%** | "
                f"[{ci[0] * 100:.1f}%, {ci[1] * 100:.1f}%] | "
                f"{load_stats.evaluated_count} (-{load_stats.contaminated_dropped}) | "
                f"{perf['latency_p50_ms']:.0f}/{perf['latency_p95_ms']:.0f} ms | {b_elapsed:.1f}s |\n"
            )
            with ledger_md_path.open("a", encoding="utf-8") as f_md:
                f_md.write(ledger_row)
            with ledger_jsonl_path.open("a", encoding="utf-8") as f_jl:
                f_jl.write(
                    json.dumps(
                        {
                            "completed_at_utc": now_utc,
                            "tier": tier_key,
                            "model": ep_cfg.model,
                            "benchmark": bname,
                            "metrics": metrics,
                            "load_stats": existing_bench[bname]["load_stats"],
                            "performance": perf,
                            "wall_seconds": b_elapsed,
                        },
                        ensure_ascii=False,
                    )
                    + "\n"
                )
            print(
                f"[LEDGER RECORDED] {tier_key}/{bname} -> {metrics['primary_metric']}={metrics['primary_score'] * 100:.2f}% "
                f"(N={load_stats.evaluated_count}, dropped={load_stats.contaminated_dropped}, {b_elapsed:.1f}s)",
                flush=True,
            )

    return _flush_incremental_report()


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="ClinArc 4B (llama-server) & 35B (vLLM) Objective Evaluation Pipeline"
    )
    parser.add_argument(
        "--repo-root",
        type=Path,
        default=THIS_DIR.parents[2],
        help="ClinArc repository root directory",
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=Path("data/clinarc-eval-reports/latest"),
        help="Output directory for checkpoints, decontamination manifest & summary reports",
    )
    parser.add_argument(
        "--tier",
        choices=("4b", "35b", "both"),
        default="both",
        help="Which model tier(s) to evaluate",
    )
    parser.add_argument(
        "--benchmarks",
        type=str,
        default=",".join(ALL_BENCHMARKS),
        help=f"Comma-separated subset of {','.join(ALL_BENCHMARKS)}",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=None,
        help="Optional sample cap per benchmark for fast sanity runs",
    )
    parser.add_argument("--llama-url", type=str, default=None, help="Explicit 4B llama-server /v1 URL")
    parser.add_argument("--llama-host", type=str, default="localhost")
    parser.add_argument("--llama-port", type=int, default=8080)
    parser.add_argument("--llama-model", type=str, default="auto")
    parser.add_argument("--llama-ctx-tokens", type=int, default=16384)
    parser.add_argument("--llama-concurrency", type=int, default=2)

    parser.add_argument("--vllm-url", type=str, default=None, help="Explicit 35B vLLM /v1 URL")
    parser.add_argument("--vllm-host", type=str, default="localhost")
    parser.add_argument("--vllm-port", type=int, default=8000)
    parser.add_argument("--vllm-model", type=str, default="auto")
    parser.add_argument("--vllm-ctx-tokens", type=int, default=32768)
    parser.add_argument("--vllm-concurrency", type=int, default=16)

    parser.add_argument("--api-token", type=str, default="EMPTY")
    parser.add_argument("--timeout-seconds", type=float, default=180.0)
    parser.add_argument("--allow-thinking", action="store_true", help="Allow <think> traces")

    parser.add_argument("--extra-train-path", type=Path, action="append", default=[])
    parser.add_argument("--min-trial-year", type=int, default=None)
    parser.add_argument("--compare-report", type=Path, default=None)

    parser.add_argument("--clinarc-blind-file", type=Path, default=None)
    parser.add_argument("--longhealth-file", type=Path, default=None)
    parser.add_argument("--medhallu-file", type=Path, default=None)
    parser.add_argument("--lab-bench-file", type=Path, default=None)
    parser.add_argument("--ifbench-file", type=Path, default=None)
    parser.add_argument("--trial-panorama-file", type=Path, default=None)
    parser.add_argument(
        "--offline-smoke",
        action="store_true",
        help="Run zero-network smoke validation across all 5 benchmarks + real decontamination scan",
    )
    return parser


def main() -> None:
    parser = build_arg_parser()
    args = parser.parse_args()
    report = run_suite(args)
    out_dir = args.out_dir if args.out_dir.is_absolute() else (args.repo_root.resolve() / args.out_dir)
    print(f"[ClinArc Eval] Report written to: {out_dir / 'summary.md'}")
    print(render_markdown_summary(report))


if __name__ == "__main__":
    main()
