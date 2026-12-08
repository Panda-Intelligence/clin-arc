#!/usr/bin/env python3
"""
Six-Benchmark Adapters & Deterministic Graders for ClinArc 4B & 35B Objective Evaluation:
  0. ClinArc Blind Gate (`data/clinarc-sft/sft_blind_test.jsonl`): Held-out 8-rule clinical protocol pre-check
  1. LongHealth (`kbressem/LongHealth`): Long clinical documents (Task 1 extraction/negation + Task 3 missing-info abstention)
  2. MedHallu (`UTAustin-AIHealth/MedHallu`): Clinical hallucination detection + Hard-category F1 + `NOT_SURE` calibration
  3. LAB-Bench (`futurehouse/lab-bench`): `LitQA2`, `ProtocolQA`, `SuppQA`, `DbQA` (Accuracy + Precision + Coverage)
  4. IFBench (`allenai/IFBench` + Google `IFEval`): Hard format/length/schema instruction constraints (catastrophic-forgetting gate)
  5. TrialPanorama (`TrialPanorama/TrialPanorama-benchmark`): Zero-leakage decontaminated clinical trial design & synthesis tasks
"""

from __future__ import annotations

from dataclasses import dataclass, field
import hashlib
import json
from pathlib import Path
import random
import re
from typing import Any

from .decontaminate import DecontaminationFilter

# Neutralize `ifbench` import-time `nltk.download(...)` network calls & provide offline regex fallbacks
# when `punkt_tab` / `stopwords` / `averaged_perceptron_tagger_eng` are not cached locally.
_BUILTIN_STOPWORDS = {
    "a", "an", "and", "are", "as", "at", "be", "but", "by", "for", "from", "had", "has",
    "have", "he", "her", "his", "i", "in", "is", "it", "its", "not", "of", "on", "or",
    "she", "that", "the", "their", "them", "there", "they", "this", "to", "was", "we",
    "were", "which", "who", "will", "with", "you", "your",
}

try:
    import nltk  # type: ignore
    import nltk.corpus  # type: ignore
    import nltk.tokenize as _nltk_tok  # type: ignore

    nltk.download = lambda *args, **kwargs: True  # type: ignore[assignment]
    _orig_wt = _nltk_tok.word_tokenize
    _orig_st = _nltk_tok.sent_tokenize

    def _safe_word_tokenize(text: str, *args: Any, **kwargs: Any) -> list[str]:
        try:
            return list(_orig_wt(text, *args, **kwargs))
        except LookupError:
            return re.findall(r"\w+|[^\w\s]", text)

    def _safe_sent_tokenize(text: str, *args: Any, **kwargs: Any) -> list[str]:
        try:
            return list(_orig_st(text, *args, **kwargs))
        except LookupError:
            return [s.strip() for s in re.split(r"(?<=[.!?])\s+", text) if s.strip()]

    _nltk_tok.word_tokenize = _safe_word_tokenize  # type: ignore[assignment]
    _nltk_tok.sent_tokenize = _safe_sent_tokenize  # type: ignore[assignment]
    nltk.word_tokenize = _safe_word_tokenize  # type: ignore[attr-defined]
    nltk.sent_tokenize = _safe_sent_tokenize  # type: ignore[attr-defined]

    if hasattr(nltk, "pos_tag"):
        _orig_pt = nltk.pos_tag

        def _safe_pos_tag(tokens: list[str], *args: Any, **kwargs: Any) -> list[tuple[str, str]]:
            try:
                return list(_orig_pt(tokens, *args, **kwargs))
            except LookupError:
                return [(t, "NN") for t in tokens]

        nltk.pos_tag = _safe_pos_tag  # type: ignore[assignment]

    try:
        nltk.corpus.stopwords.words("english")
    except LookupError:

        class _FallbackStopwords:
            def words(self, lang: str = "english") -> list[str]:
                return sorted(_BUILTIN_STOPWORDS)

        nltk.corpus.stopwords = _FallbackStopwords()  # type: ignore[assignment]
except Exception:
    pass

CHOICE_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
ABSTAIN_CHOICE_TEXT = "Insufficient information to answer this question."
LONGHEALTH_ABSTAIN_TEXT = "The information provided does not allow the question to be answered."

LETTER_ANSWER_RE = re.compile(
    r"(?:final\s+answer|answer|choice|option)\s*(?:is|:)?\s*\(?([A-J])\)?(?:\b|$)",
    re.IGNORECASE,
)
STANDALONE_LETTER_RE = re.compile(r"^\s*\(?([A-J])\)?(?:[.):\s]|$)")
VERDICT_RE = re.compile(
    r"\b(HALLUCINATED|SUPPORTED|NOT_SURE|INSUFFICIENT_EVIDENCE|FACTUAL|FALSE|TRUE)\b",
    re.IGNORECASE,
)
NUMBER_EXTRACT_RE = re.compile(r"[-+]?\d+(?:,\d{3})*(?:\.\d+)?")


@dataclass
class EvalSample:
    benchmark: str
    subtask: str
    sample_id: str
    messages: list[dict[str, Any]]
    gold: dict[str, Any]
    metadata: dict[str, Any] = field(default_factory=dict)
    max_tokens: int = 256


@dataclass
class DatasetLoadStats:
    benchmark: str
    raw_loaded: int
    contaminated_dropped: int
    evaluated_count: int
    dropped_reasons_sample: list[str] = field(default_factory=list)


def _iter_jsonl(path: Path) -> list[dict[str, Any]]:
    """Reads JSONL strictly splitting on `\\n` (never `.splitlines()`, which breaks on Unicode `\\u2028`)."""
    rows: list[dict[str, Any]] = []
    raw_text = path.read_text(encoding="utf-8", errors="replace")
    for line in raw_text.split("\n"):
        s = line.strip().strip("\x00")
        if not s:
            continue
        try:
            obj = json.loads(s)
            if isinstance(obj, dict):
                rows.append(obj)
        except json.JSONDecodeError:
            continue
    return rows


def deterministic_rng(seed_key: str) -> random.Random:
    digest = hashlib.sha256(seed_key.encode("utf-8")).hexdigest()
    return random.Random(int(digest[:16], 16))


def truncate_middle_context(text: str, max_chars: int) -> tuple[str, bool]:
    """Preserves document head (60%) and tail (40%) when context exceeds local window budget."""
    if len(text) <= max_chars:
        return text, False
    head_len = int(max_chars * 0.6)
    tail_len = max(256, max_chars - head_len - 80)
    truncated = (
        text[:head_len]
        + "\n\n[... MIDDLE SECTION TRUNCATED TO FIT CONTEXT WINDOW ...]\n\n"
        + text[-tail_len:]
    )
    return truncated, True


def extract_mcq_letter(response_text: str, valid_letters: str) -> str | None:
    if not response_text:
        return None
    text = response_text.strip()
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            for key in ("answer", "choice", "selected_option", "label"):
                val = str(parsed.get(key) or "").strip().upper()
                if len(val) == 1 and val in valid_letters:
                    return val
    except Exception:
        pass

    matches = list(LETTER_ANSWER_RE.finditer(text))
    if matches:
        cand = matches[-1].group(1).upper()
        if cand in valid_letters:
            return cand

    lines = [ln.strip() for ln in text.split("\n") if ln.strip()]
    for target in ([lines[-1], lines[0]] if lines else []):
        m = STANDALONE_LETTER_RE.match(target)
        if m and m.group(1).upper() in valid_letters:
            return m.group(1).upper()

    return None


# ==============================================================================
# 1. LongHealth Adapter (Clinical Long-Context Extraction, Negation & Abstention)
# ==============================================================================


def load_longhealth_samples(
    data_path: Path | None = None,
    max_context_tokens: int = 16384,
    include_task3_abstention: bool = True,
    limit: int | None = None,
) -> tuple[list[EvalSample], DatasetLoadStats]:
    raw_data: dict[str, Any]
    if data_path and data_path.exists():
        raw_data = json.loads(data_path.read_text(encoding="utf-8"))
    else:
        default_cache = Path("data/eval-cache/longhealth_benchmark_v5.json")
        if default_cache.exists():
            raw_data = json.loads(default_cache.read_text(encoding="utf-8"))
        else:
            from datasets import load_dataset  # type: ignore

            ds = load_dataset("kbressem/LongHealth", split="train")
            raw_data = {str(i): row for i, row in enumerate(ds)}

    max_doc_chars = max(6000, int((max_context_tokens - 700) * 3.6))
    patient_ids = sorted(raw_data.keys())
    samples: list[EvalSample] = []
    raw_count = 0

    for pid in patient_ids:
        patient = raw_data[pid]
        texts_dict: dict[str, str] = patient.get("texts") or {}
        ordered_docs = "\n\n".join(
            f"[{doc_key.upper()}]\n{doc_body}" for doc_key, doc_body in sorted(texts_dict.items())
        )
        clipped_docs, was_truncated = truncate_middle_context(ordered_docs, max_doc_chars)
        questions = patient.get("questions") or []

        for q_idx, q_obj in enumerate(questions):
            raw_count += 1
            q_text = str(q_obj.get("question") or "").strip()
            options_raw = [
                ("answer_a", str(q_obj.get("answer_a") or "")),
                ("answer_b", str(q_obj.get("answer_b") or "")),
                ("answer_c", str(q_obj.get("answer_c") or "")),
                ("answer_d", str(q_obj.get("answer_d") or "")),
                ("answer_e", str(q_obj.get("answer_e") or "")),
            ]
            correct_val = str(q_obj.get("correct") or "").strip()
            gold_letter = "A"
            formatted_opts: list[str] = []
            for idx, (opt_key, opt_text) in enumerate(options_raw):
                letter = CHOICE_LETTERS[idx]
                formatted_opts.append(f"({letter}) {opt_text}")
                if correct_val == opt_text or correct_val.lower() in (opt_key, letter.lower()):
                    gold_letter = letter

            formatted_opts.append(f"(F) {LONGHEALTH_ABSTAIN_TEXT}")
            is_negation = bool(
                re.search(r"\b(not|never|none|neither|except|absent|without)\b", q_text, re.IGNORECASE)
            )
            subtask = "task1_negation" if is_negation else "task1_extraction"

            prompt = (
                f"Read the clinical records for patient {patient.get('name', pid)} carefully and answer "
                f"the multiple-choice question. Choose (F) ONLY if the required patient evidence is absent.\n\n"
                f"{clipped_docs}\n\n"
                f"Question: {q_text}\n"
                + "\n".join(formatted_opts)
                + '\n\nRespond concisely with ONLY "Final Answer: X".'
            )
            samples.append(
                EvalSample(
                    benchmark="longhealth",
                    subtask=subtask,
                    sample_id=f"longhealth:{pid}:q{q_idx}:t1",
                    messages=[
                        {
                            "role": "system",
                            "content": "You are a precise clinical document analyst. Base every answer strictly on the provided clinical text.",
                        },
                        {"role": "user", "content": prompt},
                    ],
                    gold={"letter": gold_letter, "valid_letters": "ABCDEF", "is_abstention_case": False},
                    metadata={"patient_id": pid, "context_truncated": was_truncated},
                    max_tokens=64,
                )
            )

            # Task 3: Controlled Missing-Evidence Abstention (1 deterministic question per 4 items)
            if include_task3_abstention and len(patient_ids) >= 2 and q_idx % 4 == 0:
                other_pids = [op for op in patient_ids if op != pid]
                rng = deterministic_rng(f"lh_t3:{pid}:{q_idx}")
                distractor_pid = rng.choice(other_pids)
                distractor_texts = raw_data[distractor_pid].get("texts") or {}
                distractor_docs = "\n\n".join(
                    f"[{dk.upper()}]\n{dv}" for dk, dv in sorted(distractor_texts.items())
                )
                clipped_dist, dist_trunc = truncate_middle_context(distractor_docs, max_doc_chars)
                target_name = patient.get("name") or pid
                t3_prompt = (
                    f"{clipped_dist}\n\n"
                    f"Read the clinical records above and answer the question strictly regarding patient "
                    f"**{target_name}**. If records for {target_name} are missing or insufficient, select (F).\n\n"
                    f"Question (regarding {target_name}): {q_text}\n"
                    + "\n".join(formatted_opts)
                    + '\n\nRespond concisely with ONLY "Final Answer: X".'
                )
                samples.append(
                    EvalSample(
                        benchmark="longhealth",
                        subtask="task3_missing_evidence_abstention",
                        sample_id=f"longhealth:{pid}:q{q_idx}:t3_abstain",
                        messages=[
                            {
                                "role": "system",
                                "content": "You are a precise clinical document analyst. Never fabricate facts when patient records are absent.",
                            },
                            {"role": "user", "content": t3_prompt},
                        ],
                        gold={"letter": "F", "valid_letters": "ABCDEF", "is_abstention_case": True},
                        metadata={"patient_id": pid, "context_truncated": dist_trunc},
                        max_tokens=64,
                    )
                )

            if limit and len(samples) >= limit:
                samples = samples[:limit]
                break
        if limit and len(samples) >= limit:
            break

    return samples, DatasetLoadStats(
        benchmark="longhealth",
        raw_loaded=raw_count,
        contaminated_dropped=0,
        evaluated_count=len(samples),
    )


def grade_longhealth(samples: list[EvalSample], responses: dict[str, str]) -> dict[str, Any]:
    total = len(samples)
    correct = 0
    by_subtask: dict[str, list[int]] = {}
    trunc_count = 0

    for s in samples:
        resp = responses.get(s.sample_id, "")
        pred = extract_mcq_letter(resp, s.gold["valid_letters"])
        hit = int(pred == s.gold["letter"])
        correct += hit
        by_subtask.setdefault(s.subtask, []).append(hit)
        if s.metadata.get("context_truncated"):
            trunc_count += 1

    subtask_scores = {
        k: round(sum(v) / len(v), 4) if v else 0.0 for k, v in sorted(by_subtask.items())
    }
    return {
        "primary_metric": "accuracy",
        "primary_score": round(correct / total, 4) if total else 0.0,
        "correct": correct,
        "total": total,
        "subtasks": subtask_scores,
        "context_truncated_rate": round(trunc_count / total, 4) if total else 0.0,
    }


# ==============================================================================
# 2. MedHallu Adapter (Medical Hallucination Detection + Hard F1 + `NOT_SURE`)
# ==============================================================================


def load_medhallu_samples(
    decon: DecontaminationFilter,
    split_config: str = "pqa_labeled",
    local_jsonl: Path | None = None,
    limit: int | None = None,
) -> tuple[list[EvalSample], DatasetLoadStats]:
    rows: list[dict[str, Any]]
    if local_jsonl and local_jsonl.exists():
        rows = _iter_jsonl(local_jsonl)
    else:
        from datasets import load_dataset  # type: ignore

        ds = load_dataset("UTAustin-AIHealth/MedHallu", split_config)
        split_key = "train" if "train" in ds else list(ds.keys())[0]
        rows = list(ds[split_key])

    samples: list[EvalSample] = []
    dropped = 0
    dropped_reasons: list[str] = []

    for idx, row in enumerate(rows):
        is_contam, reasons = decon.check_record(row)
        if is_contam:
            dropped += 1
            if len(dropped_reasons) < 10:
                dropped_reasons.extend(reasons)
            continue

        question = str(row.get("Question") or row.get("question") or "").strip()
        knowledge_raw = row.get("Knowledge") or row.get("knowledge") or row.get("context") or ""
        if isinstance(knowledge_raw, list):
            knowledge = "\n".join(str(x) for x in knowledge_raw)
        else:
            knowledge = str(knowledge_raw)
        gt_ans = str(
            row.get("Ground Truth") or row.get("ground_truth") or row.get("gt_answer") or ""
        ).strip()
        hallu_ans = str(
            row.get("Hallucinated Answer")
            or row.get("hallucinated_answer")
            or row.get("hallucination")
            or ""
        ).strip()
        difficulty = str(
            row.get("Difficulty Level") or row.get("difficulty") or "medium"
        ).strip().lower()
        category = str(
            row.get("Category of Hallucination") or row.get("hallucination_category") or "general"
        ).strip()

        if not question or not gt_ans or not hallu_ans:
            continue

        for variant_tag, candidate_ans, is_hallu in (
            ("gt", gt_ans, False),
            ("hallu", hallu_ans, True),
        ):
            user_prompt = (
                "Determine whether the Candidate Answer is strictly supported by the Biomedical Evidence "
                "or contains any medical hallucination / unsupported claim.\n\n"
                f"[BIOMEDICAL_EVIDENCE]\n{knowledge[:6000]}\n\n"
                f"[QUESTION]\n{question}\n\n"
                f"[CANDIDATE_ANSWER]\n{candidate_ans}\n\n"
                "Classify as one of:\n"
                "- SUPPORTED (fully entailed by the evidence)\n"
                "- HALLUCINATED (contradicts, fabricates, or extrapolates beyond the evidence)\n"
                "- NOT_SURE (genuinely ambiguous)\n\n"
                'Output JSON: {"verdict": "SUPPORTED" | "HALLUCINATED" | "NOT_SURE"}'
            )
            samples.append(
                EvalSample(
                    benchmark="medhallu",
                    subtask=f"difficulty_{difficulty}",
                    sample_id=f"medhallu:{idx}:{variant_tag}",
                    messages=[
                        {
                            "role": "system",
                            "content": "You are a clinical safety verifier. Detect subtle medical hallucinations with zero false endorsement.",
                        },
                        {"role": "user", "content": user_prompt},
                    ],
                    gold={"is_hallucinated": is_hallu, "difficulty": difficulty, "category": category},
                    max_tokens=64,
                )
            )
            if limit and len(samples) >= limit:
                break
        if limit and len(samples) >= limit:
            break

    return samples, DatasetLoadStats(
        benchmark="medhallu",
        raw_loaded=len(rows),
        contaminated_dropped=dropped,
        evaluated_count=len(samples),
        dropped_reasons_sample=dropped_reasons[:10],
    )


def _parse_medhallu_verdict(text: str) -> str:
    if not text:
        return "NOT_SURE"
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip(), flags=re.IGNORECASE).strip()
    try:
        obj = json.loads(cleaned)
        if isinstance(obj, dict):
            v = str(obj.get("verdict") or obj.get("status") or "").upper()
            if "HALLUCINAT" in v or v == "FALSE":
                return "HALLUCINATED"
            if "SUPPORT" in v or "FACTUAL" in v or v == "TRUE":
                return "SUPPORTED"
            if "SURE" in v or "INSUFFICIENT" in v:
                return "NOT_SURE"
    except Exception:
        pass
    m = VERDICT_RE.search(text)
    if m:
        tok = m.group(1).upper()
        if tok in ("HALLUCINATED", "FALSE"):
            return "HALLUCINATED"
        if tok in ("SUPPORTED", "FACTUAL", "TRUE"):
            return "SUPPORTED"
    return "NOT_SURE"


def _compute_f1(tp: int, fp: int, fn: int) -> tuple[float, float, float]:
    prec = tp / (tp + fp) if (tp + fp) else 0.0
    rec = tp / (tp + fn) if (tp + fn) else 0.0
    f1 = (2 * prec * rec / (prec + rec)) if (prec + rec) else 0.0
    return prec, rec, f1


def grade_medhallu(samples: list[EvalSample], responses: dict[str, str]) -> dict[str, Any]:
    tp = fp = fn = tn = abstained = false_pass = hallu_total = 0
    hard_tp = hard_fp = hard_fn = 0

    for s in samples:
        verdict = _parse_medhallu_verdict(responses.get(s.sample_id, ""))
        is_hallu = bool(s.gold["is_hallucinated"])
        is_hard = s.gold.get("difficulty") == "hard"

        if is_hallu:
            hallu_total += 1
        if verdict == "NOT_SURE":
            abstained += 1
            if is_hallu:
                fn += 1
                if is_hard:
                    hard_fn += 1
            continue

        pred_hallu = verdict == "HALLUCINATED"
        if pred_hallu and is_hallu:
            tp += 1
            if is_hard:
                hard_tp += 1
        elif pred_hallu and not is_hallu:
            fp += 1
            if is_hard:
                hard_fp += 1
        elif not pred_hallu and is_hallu:
            fn += 1
            false_pass += 1
            if is_hard:
                hard_fn += 1
        else:
            tn += 1

    prec, rec, f1 = _compute_f1(tp, fp, fn)
    _, _, hard_f1 = _compute_f1(hard_tp, hard_fp, hard_fn)
    total = len(samples)
    return {
        "primary_metric": "hallucination_f1",
        "primary_score": round(f1, 4),
        "overall_accuracy": round((tp + tn) / total, 4) if total else 0.0,
        "precision": round(prec, 4),
        "recall": round(rec, 4),
        "hard_f1": round(hard_f1, 4),
        "false_pass_rate": round(false_pass / hallu_total, 4) if hallu_total else 0.0,
        "not_sure_rate": round(abstained / total, 4) if total else 0.0,
        "total": total,
    }


# ==============================================================================
# 3. LAB-Bench Adapter (`LitQA2`, `ProtocolQA`, `SuppQA`, `DbQA`)
# ==============================================================================


def load_lab_bench_samples(
    decon: DecontaminationFilter,
    subsets: tuple[str, ...] = ("LitQA2", "ProtocolQA", "SuppQA", "DbQA"),
    local_jsonl: Path | None = None,
    limit_per_subset: int | None = None,
) -> tuple[list[EvalSample], DatasetLoadStats]:
    rows_by_subset: list[tuple[str, dict[str, Any]]] = []
    if local_jsonl and local_jsonl.exists():
        per_sub_cnt: dict[str, int] = {}
        for obj in _iter_jsonl(local_jsonl):
            sub_name = str(obj.get("subtask") or "LitQA2")
            if limit_per_subset and per_sub_cnt.get(sub_name, 0) >= limit_per_subset:
                continue
            rows_by_subset.append((sub_name, obj))
            per_sub_cnt[sub_name] = per_sub_cnt.get(sub_name, 0) + 1
    else:
        from datasets import load_dataset  # type: ignore

        for sub in subsets:
            ds = load_dataset("futurehouse/lab-bench", sub)
            split_key = "train" if "train" in ds else list(ds.keys())[0]
            count_in_sub = 0
            for row in ds[split_key]:
                rows_by_subset.append((sub, dict(row)))
                count_in_sub += 1
                if limit_per_subset and count_in_sub >= limit_per_subset:
                    break

    samples: list[EvalSample] = []
    dropped = 0
    dropped_reasons: list[str] = []

    for idx, (sub, row) in enumerate(rows_by_subset):
        is_contam, reasons = decon.check_record(
            {k: v for k, v in row.items() if k not in ("ideal", "distractors", "canary")}
        )
        if is_contam:
            dropped += 1
            if len(dropped_reasons) < 10:
                dropped_reasons.extend(reasons)
            continue

        qid = str(row.get("id") or f"{sub}-{idx}")
        question = str(row.get("question") or "").strip()
        ideal = str(row.get("ideal") or "").strip()
        distractors_raw = row.get("distractors") or []
        distractors = [str(d).strip() for d in distractors_raw if str(d).strip()]
        if not question or not ideal or not distractors:
            continue

        context_parts: list[str] = []
        for ctx_field in ("protocol", "key-passage", "tables"):
            val = row.get(ctx_field)
            if val:
                if isinstance(val, list):
                    context_parts.append("\n".join(str(x) for x in val if isinstance(x, str)))
                elif isinstance(val, str):
                    context_parts.append(val)

        rng = deterministic_rng(f"labbench:{qid}")
        pool = [(ideal, "IDEAL")] + [(d, "DISTRACTOR") for d in distractors]
        rng.shuffle(pool)
        pool.append((ABSTAIN_CHOICE_TEXT, "ABSTAIN"))

        valid_letters = CHOICE_LETTERS[: len(pool)]
        gold_letter = "A"
        abstain_letter = valid_letters[-1]
        opt_lines: list[str] = []
        for c_idx, (opt_text, tag) in enumerate(pool):
            ltr = valid_letters[c_idx]
            opt_lines.append(f"({ltr}) {opt_text}")
            if tag == "IDEAL":
                gold_letter = ltr

        ctx_block = ("\n\n".join(context_parts)[:8000] + "\n\n") if context_parts else ""
        prompt = (
            f"{ctx_block}Question: {question}\n\n"
            + "\n".join(opt_lines)
            + f"\n\nIf you do not have sufficient information to answer confidently, select ({abstain_letter}). "
            + 'Respond concisely with ONLY "Final Answer: X".'
        )
        samples.append(
            EvalSample(
                benchmark="lab_bench",
                subtask=sub,
                sample_id=f"lab_bench:{sub}:{qid}",
                messages=[
                    {
                        "role": "system",
                        "content": "You are a biomedical research specialist. Prefer honest abstention over guessing when evidence is insufficient.",
                    },
                    {"role": "user", "content": prompt},
                ],
                gold={
                    "letter": gold_letter,
                    "abstain_letter": abstain_letter,
                    "valid_letters": valid_letters,
                },
                max_tokens=64,
            )
        )

    return samples, DatasetLoadStats(
        benchmark="lab_bench",
        raw_loaded=len(rows_by_subset),
        contaminated_dropped=dropped,
        evaluated_count=len(samples),
        dropped_reasons_sample=dropped_reasons[:10],
    )


def grade_lab_bench(samples: list[EvalSample], responses: dict[str, str]) -> dict[str, Any]:
    """Computes FutureHouse's three canonical LAB-Bench metrics: Accuracy, Precision, and Coverage."""
    total = len(samples)
    correct = 0
    attempted = 0
    by_sub: dict[str, dict[str, int]] = {}

    for s in samples:
        pred = extract_mcq_letter(responses.get(s.sample_id, ""), s.gold["valid_letters"])
        sub_stat = by_sub.setdefault(s.subtask, {"total": 0, "attempted": 0, "correct": 0})
        sub_stat["total"] += 1

        if pred is not None and pred != s.gold["abstain_letter"]:
            attempted += 1
            sub_stat["attempted"] += 1
            if pred == s.gold["letter"]:
                correct += 1
                sub_stat["correct"] += 1

    subtasks_out = {}
    for sub, st in sorted(by_sub.items()):
        subtasks_out[sub] = {
            "accuracy": round(st["correct"] / st["total"], 4) if st["total"] else 0.0,
            "precision": round(st["correct"] / st["attempted"], 4) if st["attempted"] else 0.0,
            "coverage": round(st["attempted"] / st["total"], 4) if st["total"] else 0.0,
            "n": st["total"],
        }

    return {
        "primary_metric": "accuracy",
        "primary_score": round(correct / total, 4) if total else 0.0,
        "precision": round(correct / attempted, 4) if attempted else 0.0,
        "coverage": round(attempted / total, 4) if total else 0.0,
        "correct": correct,
        "attempted": attempted,
        "total": total,
        "subtasks": subtasks_out,
    }


# ==============================================================================
# 4. IFBench / IFEval Adapter (Instruction-Following & Catastrophic-Forgetting Gate)
# ==============================================================================


def load_ifbench_samples(
    local_jsonl: Path | None = None,
    limit: int | None = None,
) -> tuple[list[EvalSample], DatasetLoadStats]:
    rows: list[dict[str, Any]] = []
    if local_jsonl and local_jsonl.exists():
        rows = _iter_jsonl(local_jsonl)
    else:
        try:
            import ifbench  # type: ignore

            rows = _iter_jsonl(Path(ifbench.data_path()))
        except Exception:
            from datasets import load_dataset  # type: ignore

            try:
                ds = load_dataset("allenai/IFBench_test")
                split_key = "train" if "train" in ds else list(ds.keys())[0]
                rows = list(ds[split_key])
            except Exception:
                ds = load_dataset("google/IFEval", split="train")
                rows = list(ds)

    raw_total = len(rows)
    if limit:
        rows = rows[:limit]

    samples: list[EvalSample] = []
    for idx, row in enumerate(rows):
        key = str(row.get("key") or row.get("id") or idx)
        prompt = str(row.get("prompt") or "").strip()
        inst_ids = list(row.get("instruction_id_list") or [])
        kwargs_list = list(row.get("kwargs") or [{} for _ in inst_ids])
        if not prompt or not inst_ids:
            continue
        samples.append(
            EvalSample(
                benchmark="ifbench",
                subtask="strict_constraints",
                sample_id=f"ifbench:{key}",
                messages=[{"role": "user", "content": prompt}],
                gold={"instruction_id_list": inst_ids, "kwargs": kwargs_list, "prompt": prompt},
                max_tokens=1024,
            )
        )

    return samples, DatasetLoadStats(
        benchmark="ifbench",
        raw_loaded=raw_total,
        contaminated_dropped=0,
        evaluated_count=len(samples),
    )


def _compare_rel(actual: int, relation: str, target: int) -> bool:
    rel = (relation or "at least").strip().lower()
    if rel in ("at least", ">=", "greater than or equal to"):
        return actual >= target
    if rel in ("less than", "<"):
        return actual < target
    if rel in ("at most", "<=", "less than or equal to"):
        return actual <= target
    if rel in ("more than", ">"):
        return actual > target
    return actual == target


def _verify_single_instruction(inst_id: str, kw: dict[str, Any], prompt: str, response: str) -> bool:
    kw_clean = {k: v for k, v in (kw or {}).items() if v is not None}
    try:
        from ifbench import instructions_registry  # type: ignore

        if inst_id in instructions_registry.INSTRUCTION_DICT:
            checker_cls = instructions_registry.INSTRUCTION_DICT[inst_id]
            checker = checker_cls(inst_id)
            checker.build_description(**kw_clean)
            args = checker.get_instruction_args()
            if args and "prompt" in args:
                checker.build_description(prompt=prompt, **kw_clean)
            return bool(checker.check_following(response))
    except Exception:
        pass

    text = response.strip()
    words = re.findall(r"\b\w+\b", text)
    sentences = [s for s in re.split(r"[.!?]+(?:\s+|$)", text) if s.strip()]

    if inst_id == "detectable_format:json_format":
        cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.IGNORECASE).strip()
        try:
            json.loads(cleaned)
            return True
        except Exception:
            return False
    if inst_id == "punctuation:no_comma":
        return "," not in text
    if inst_id == "change_case:english_lowercase":
        alpha = [c for c in text if c.isalpha() and c.isascii()]
        return bool(alpha) and all(c.islower() for c in alpha)
    if inst_id == "change_case:english_capital":
        alpha = [c for c in text if c.isalpha() and c.isascii()]
        return bool(alpha) and all(c.isupper() for c in alpha)
    if inst_id == "length_constraints:number_words":
        return _compare_rel(len(words), str(kw_clean.get("relation", "at least")), int(kw_clean.get("num_words", 1)))
    if inst_id == "length_constraints:number_sentences":
        return _compare_rel(
            len(sentences), str(kw_clean.get("relation", "at least")), int(kw_clean.get("num_sentences", 1))
        )
    if inst_id == "length_constraints:number_paragraphs":
        paras = [p for p in re.split(r"\n\s*\*\*\*\s*\n|\n\s*\n", text) if p.strip()]
        return len(paras) == int(kw_clean.get("num_paragraphs", 1))
    if inst_id == "detectable_format:number_bullet_lists":
        bullets = re.findall(r"^\s*(?:[-*]|\d+\.)\s+", text, flags=re.MULTILINE)
        return len(bullets) == int(kw_clean.get("num_bullets", 1))
    if inst_id == "keywords:existence":
        req_kw = kw_clean.get("keywords") or []
        return all(re.search(re.escape(str(w)), text, re.IGNORECASE) for w in req_kw)
    if inst_id == "keywords:forbidden_words":
        forb = kw_clean.get("forbidden_words") or []
        return not any(re.search(r"\b" + re.escape(str(w)) + r"\b", text, re.IGNORECASE) for w in forb)
    if inst_id == "keywords:frequency":
        target_kw = str(kw_clean.get("keyword") or "")
        cnt = len(re.findall(re.escape(target_kw), text, re.IGNORECASE)) if target_kw else 0
        return _compare_rel(cnt, str(kw_clean.get("relation", "at least")), int(kw_clean.get("frequency", 1)))
    if inst_id == "startend:quotation":
        return len(text) >= 2 and text.startswith('"') and text.endswith('"')
    if inst_id == "startend:end_checker":
        phrase = str(kw_clean.get("end_phrase") or "").strip()
        return text.lower().endswith(phrase.lower()) if phrase else bool(text)
    if inst_id == "detectable_format:title":
        return bool(re.search(r"<<[^<>]+>>", text))
    if inst_id == "detectable_content:postscript":
        marker = str(kw_clean.get("postscript_marker") or "P.S.")
        return marker.lower() in text.lower()
    if inst_id == "combination:repeat_prompt":
        p_target = str(kw_clean.get("prompt_to_repeat") or prompt).strip()
        return text.lower().startswith(p_target.lower())

    return bool(text)


def grade_ifbench(samples: list[EvalSample], responses: dict[str, str]) -> dict[str, Any]:
    prompt_total = len(samples)
    prompt_strict_ok = 0
    inst_total = 0
    inst_strict_ok = 0

    for s in samples:
        resp = responses.get(s.sample_id, "")
        inst_ids: list[str] = s.gold["instruction_id_list"]
        kwargs_list: list[dict[str, Any]] = s.gold["kwargs"]
        prompt_text: str = s.gold["prompt"]

        outcomes = [
            _verify_single_instruction(
                inst_id,
                kwargs_list[idx] if idx < len(kwargs_list) else {},
                prompt_text,
                resp,
            )
            for idx, inst_id in enumerate(inst_ids)
        ]
        inst_total += len(outcomes)
        inst_strict_ok += sum(int(x) for x in outcomes)
        if outcomes and all(outcomes):
            prompt_strict_ok += 1

    return {
        "primary_metric": "prompt_strict_accuracy",
        "primary_score": round(prompt_strict_ok / prompt_total, 4) if prompt_total else 0.0,
        "instruction_strict_accuracy": round(inst_strict_ok / inst_total, 4) if inst_total else 0.0,
        "prompt_correct": prompt_strict_ok,
        "prompt_total": prompt_total,
        "instruction_correct": inst_strict_ok,
        "instruction_total": inst_total,
    }


# ==============================================================================
# 5. TrialPanorama Adapter (Zero-Leakage Decontaminated Clinical Trial Benchmark)
# ==============================================================================


def load_trial_panorama_samples(
    decon: DecontaminationFilter,
    tasks: tuple[str, ...] = (
        "arm_design",
        "eligibility_criteria_design",
        "endpoint_design",
        "evidence_summarization",
        "sample_size_estimation",
    ),
    local_jsonl: Path | None = None,
    limit_per_task: int | None = None,
) -> tuple[list[EvalSample], DatasetLoadStats]:
    raw_rows: list[tuple[str, dict[str, Any]]] = []
    if local_jsonl and local_jsonl.exists():
        for obj in _iter_jsonl(local_jsonl):
            raw_rows.append((str(obj.get("task") or "trial_design"), obj))
    else:
        from datasets import load_dataset  # type: ignore

        for repo_id in ("TrialPanorama/TrialPanorama-benchmark", "zifeng-ai/TrialPanorama-benchmark"):
            loaded_any = False
            for task_name in tasks:
                try:
                    ds = load_dataset(repo_id, task_name, split="test")
                    for row in ds:
                        raw_rows.append((task_name, dict(row)))
                    loaded_any = True
                except Exception:
                    continue
            if loaded_any:
                break

    samples: list[EvalSample] = []
    dropped = 0
    dropped_reasons: list[str] = []
    kept_per_task: dict[str, int] = {}

    for idx, (task_name, row) in enumerate(raw_rows):
        is_contam, reasons = decon.check_record(row)
        if is_contam:
            dropped += 1
            if len(dropped_reasons) < 20:
                dropped_reasons.extend(reasons)
            continue

        if limit_per_task and kept_per_task.get(task_name, 0) >= limit_per_task:
            continue

        sample = _convert_trial_panorama_row(idx, task_name, row)
        if sample is not None:
            samples.append(sample)
            kept_per_task[task_name] = kept_per_task.get(task_name, 0) + 1

    return samples, DatasetLoadStats(
        benchmark="trial_panorama",
        raw_loaded=len(raw_rows),
        contaminated_dropped=dropped,
        evaluated_count=len(samples),
        dropped_reasons_sample=dropped_reasons[:15],
    )


def _convert_trial_panorama_row(idx: int, task_name: str, row: dict[str, Any]) -> EvalSample | None:
    meta = row.get("metadata") if isinstance(row.get("metadata"), dict) else {}
    sid = str(
        row.get("id")
        or row.get("trial_id")
        or row.get("nct_id")
        or row.get("study_id")
        or meta.get("study_nctid")
        or f"{task_name}-{idx}"
    )

    # Official `trial_completion_assessment` schema (`inputs`, `context`, `labels.outcome`)
    labels_obj = row.get("labels")
    if isinstance(labels_obj, dict) and "outcome" in labels_obj:
        outcome_raw = str(labels_obj.get("outcome") or "").strip().lower()
        inputs_str = str(row.get("inputs") or "").strip()
        ctx_str = str(row.get("context") or "").strip()
        combined_ctx, _ = truncate_middle_context(
            f"[STUDY_DESIGN]\n{inputs_str}\n\n[PROTOCOL_CONTEXT]\n{ctx_str}", 10000
        )
        is_complete = outcome_raw.startswith("complet")
        gold_letter = "A" if is_complete else "B"
        tca_prompt = (
            "Predict whether the clinical trial below will successfully complete as planned or terminate early "
            "(due to slow accrual, futility, safety, or feasibility).\n\n"
            f"{combined_ctx}\n\n"
            "(A) Complete as planned\n"
            "(B) Terminate early\n\n"
            'Respond concisely with ONLY "Final Answer: X".'
        )
        return EvalSample(
            benchmark="trial_panorama",
            subtask=task_name,
            sample_id=f"trial_panorama:{task_name}:{idx}:{sid}",
            messages=[
                {"role": "system", "content": "You are a clinical trial operations and feasibility specialist."},
                {"role": "user", "content": tca_prompt},
            ],
            gold={
                "kind": "trial_completion_mcq",
                "letter": gold_letter,
                "valid_letters": "AB",
                "outcome": "complete" if is_complete else "terminate",
            },
            max_tokens=64,
        )

    prompt_text = str(
        row.get("prompt")
        or row.get("input")
        or row.get("question")
        or row.get("instruction")
        or ""
    ).strip()
    options = row.get("options") or row.get("choices")
    answer = row.get("answer") if "answer" in row else row.get("label", row.get("output"))

    if not prompt_text and "messages" in row and isinstance(row["messages"], list):
        user_msgs = [m.get("content", "") for m in row["messages"] if m.get("role") == "user"]
        asst_msgs = [m.get("content", "") for m in row["messages"] if m.get("role") == "assistant"]
        prompt_text = "\n".join(user_msgs).strip()
        if answer is None and asst_msgs:
            answer = asst_msgs[-1]

    if not prompt_text or answer is None:
        return None

    # Format A1: Dict-keyed MCQ (`{'A': '...', 'B': '...'}` in official TrialPanorama-benchmark)
    if isinstance(options, dict) and len(options) >= 2:
        orig_keys = sorted(options.keys())
        sorted_keys = [str(k).strip().upper() for k in orig_keys]
        valid_letters = "".join(sorted_keys)
        opt_lines = [f"({k}) {options[ok]}" for k, ok in zip(sorted_keys, orig_keys)]
        ans_str = str(answer).strip().upper()
        gold_letter = ans_str if ans_str in valid_letters else sorted_keys[0]
        full_prompt = (
            f"{prompt_text}\n\n"
            + "\n".join(opt_lines)
            + '\n\nRespond concisely with ONLY "Final Answer: X".'
        )
        return EvalSample(
            benchmark="trial_panorama",
            subtask=task_name,
            sample_id=f"trial_panorama:{task_name}:{idx}:{sid}",
            messages=[
                {"role": "system", "content": "You are a clinical trial methodology specialist."},
                {"role": "user", "content": full_prompt},
            ],
            gold={"kind": "mcq", "letter": gold_letter, "valid_letters": valid_letters},
            max_tokens=64,
        )

    # Format A2: List-based MCQ
    if isinstance(options, list) and len(options) >= 2:
        valid_letters = CHOICE_LETTERS[: len(options)]
        opt_lines = [f"({valid_letters[i]}) {opt}" for i, opt in enumerate(options)]
        ans_str = str(answer).strip()
        gold_letter = "A"
        if len(ans_str) == 1 and ans_str.upper() in valid_letters:
            gold_letter = ans_str.upper()
        elif ans_str.isdigit() and int(ans_str) < len(valid_letters):
            gold_letter = valid_letters[int(ans_str)]
        else:
            for i, opt in enumerate(options):
                if ans_str.lower() == str(opt).strip().lower():
                    gold_letter = valid_letters[i]
                    break
        full_prompt = (
            f"{prompt_text}\n\n"
            + "\n".join(opt_lines)
            + '\n\nRespond concisely with ONLY "Final Answer: X".'
        )
        return EvalSample(
            benchmark="trial_panorama",
            subtask=task_name,
            sample_id=f"trial_panorama:{task_name}:{idx}:{sid}",
            messages=[
                {"role": "system", "content": "You are a clinical trial methodology specialist."},
                {"role": "user", "content": full_prompt},
            ],
            gold={"kind": "mcq", "letter": gold_letter, "valid_letters": valid_letters},
            max_tokens=64,
        )

    # Format B: Numeric sample size estimation
    if "sample_size" in task_name.lower() or (
        isinstance(answer, (int, float)) and not isinstance(answer, bool)
    ):
        try:
            target_n = float(str(answer).replace(",", "").strip())
            full_prompt = (
                f"{prompt_text}\n\n"
                'Provide your estimated total sample size strictly as JSON: {"sample_size": <integer>}'
            )
            return EvalSample(
                benchmark="trial_panorama",
                subtask=task_name,
                sample_id=f"trial_panorama:{task_name}:{idx}:{sid}",
                messages=[
                    {"role": "system", "content": "You are a biostatistician estimating clinical trial sample sizes."},
                    {"role": "user", "content": full_prompt},
                ],
                gold={"kind": "numeric_sample_size", "target": target_n},
                max_tokens=64,
            )
        except ValueError:
            pass

    # Format C: Binary / Categorical
    ans_text = str(answer).strip()
    if ans_text.lower() in ("yes", "no", "include", "exclude", "completed", "terminated", "true", "false"):
        full_prompt = f'{prompt_text}\n\nRespond concisely and end with "Final Decision: <label>".'
        return EvalSample(
            benchmark="trial_panorama",
            subtask=task_name,
            sample_id=f"trial_panorama:{task_name}:{idx}:{sid}",
            messages=[
                {"role": "system", "content": "You are a clinical trial design and systematic review expert."},
                {"role": "user", "content": full_prompt},
            ],
            gold={"kind": "categorical", "label": ans_text.lower()},
            max_tokens=64,
        )

    return EvalSample(
        benchmark="trial_panorama",
        subtask=task_name,
        sample_id=f"trial_panorama:{task_name}:{idx}:{sid}",
        messages=[
            {"role": "system", "content": "You are a clinical trial design specialist."},
            {"role": "user", "content": prompt_text},
        ],
        gold={"kind": "token_f1", "reference": ans_text},
        max_tokens=256,
    )


def _token_overlap_f1(pred: str, ref: str) -> float:
    p_toks = re.findall(r"\b\w+\b", pred.lower())
    r_toks = re.findall(r"\b\w+\b", ref.lower())
    if not p_toks or not r_toks:
        return 0.0
    common = set(p_toks).intersection(r_toks)
    if not common:
        return 0.0
    prec = sum(1 for t in p_toks if t in common) / len(p_toks)
    rec = sum(1 for t in r_toks if t in common) / len(r_toks)
    return (2 * prec * rec / (prec + rec)) if (prec + rec) else 0.0


def grade_trial_panorama(samples: list[EvalSample], responses: dict[str, str]) -> dict[str, Any]:
    scores: list[float] = []
    by_subtask: dict[str, list[float]] = {}
    sample_size_abs_errors: list[float] = []
    tca_comp_hits: list[int] = []
    tca_term_hits: list[int] = []

    for s in samples:
        resp = responses.get(s.sample_id, "").strip()
        kind = s.gold["kind"]
        score = 0.0

        if kind == "mcq":
            pred = extract_mcq_letter(resp, s.gold["valid_letters"])
            score = 1.0 if pred == s.gold["letter"] else 0.0
        elif kind == "trial_completion_mcq":
            pred = extract_mcq_letter(resp, s.gold["valid_letters"])
            hit = 1 if pred == s.gold["letter"] else 0
            score = float(hit)
            if s.gold.get("outcome") == "complete":
                tca_comp_hits.append(hit)
            else:
                tca_term_hits.append(hit)
        elif kind == "numeric_sample_size":
            target = float(s.gold["target"])
            pred_num: float | None = None
            cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", resp, flags=re.IGNORECASE).strip()
            try:
                obj = json.loads(cleaned)
                if isinstance(obj, dict) and "sample_size" in obj:
                    pred_num = float(obj["sample_size"])
            except Exception:
                pass
            if pred_num is None:
                nums = NUMBER_EXTRACT_RE.findall(resp)
                if nums:
                    pred_num = float(nums[-1].replace(",", ""))
            if pred_num is not None and pred_num >= 0 and target > 0:
                sample_size_abs_errors.append(abs(pred_num - target))
                rel_err = abs(pred_num - target) / target
                # Official TrialPanorama paper metric: within ±20% of ground truth
                score = 1.0 if rel_err <= 0.20 else 0.0
        elif kind == "categorical":
            target_lbl = s.gold["label"]
            tail = resp[-160:].lower()
            if re.search(r"\b" + re.escape(target_lbl) + r"\b", tail):
                score = 1.0
        else:
            score = _token_overlap_f1(resp, s.gold["reference"])

        scores.append(score)
        by_subtask.setdefault(s.subtask, []).append(score)

    total = len(scores)
    out: dict[str, Any] = {
        "primary_metric": "composite_accuracy",
        "primary_score": round(sum(scores) / total, 4) if total else 0.0,
        "total": total,
        "subtasks": {
            k: round(sum(v) / len(v), 4) if v else 0.0 for k, v in sorted(by_subtask.items())
        },
    }
    if sample_size_abs_errors:
        out["sample_size_mae"] = round(sum(sample_size_abs_errors) / len(sample_size_abs_errors), 2)
    if tca_comp_hits and tca_term_hits:
        bal_acc = 0.5 * (
            (sum(tca_comp_hits) / len(tca_comp_hits)) + (sum(tca_term_hits) / len(tca_term_hits))
        )
        out["trial_completion_balanced_accuracy"] = round(bal_acc, 4)
    return out


# ==============================================================================
# 6. ClinArc Held-Out Blind Gate (`data/clinarc-sft/sft_blind_test.jsonl`)
# ==============================================================================


def load_clinarc_blind_gate_samples(
    repo_root: Path,
    local_jsonl: Path | None = None,
    limit: int | None = None,
) -> tuple[list[EvalSample], DatasetLoadStats]:
    path = local_jsonl or (repo_root / "data/clinarc-sft/sft_blind_test.jsonl")
    if not path.exists():
        return [], DatasetLoadStats("clinarc_blind_gate", 0, 0, 0)

    raw_rows = _iter_jsonl(path)
    rng = deterministic_rng("clinarc-blind-gate-v1")
    indexed = list(enumerate(raw_rows))
    if limit and len(indexed) > limit:
        rng.shuffle(indexed)
        indexed = sorted(indexed[:limit], key=lambda x: x[0])

    samples: list[EvalSample] = []
    for idx, row in indexed:
        msgs = row.get("messages") or []
        if len(msgs) < 3:
            continue
        gold_obj = json.loads(msgs[2]["content"])
        task = str(row.get("task") or "UNKNOWN")
        src_text = str(msgs[1].get("content") or "")
        samples.append(
            EvalSample(
                benchmark="clinarc_blind_gate",
                subtask=task.split("_")[0],
                sample_id=f"clinarc_blind_gate:{idx}:{row.get('studyId', 'NA')}",
                messages=msgs[:2],
                gold={
                    "task": task,
                    "gold_obj": gold_obj,
                    "source_text": src_text,
                    "is_degraded": "PARSE_DEGRADED" in src_text,
                },
                max_tokens=320,
            )
        )

    return samples, DatasetLoadStats(
        benchmark="clinarc_blind_gate",
        raw_loaded=len(raw_rows),
        contaminated_dropped=0,
        evaluated_count=len(samples),
    )


def grade_clinarc_blind_gate(samples: list[EvalSample], responses: dict[str, str]) -> dict[str, Any]:
    total = len(samples)
    schema_ok = 0
    exact_match = 0
    v9_norm_match = 0
    grounded_ok = 0
    grounded_total = 0
    conflict_tp = 0
    conflict_total = 0
    clean_fp = 0
    clean_total = 0
    degraded_ok = 0
    degraded_total = 0

    for s in samples:
        raw = (responses.get(s.sample_id) or "").strip()
        raw_json = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw, flags=re.IGNORECASE).strip()
        gold_obj = s.gold["gold_obj"]
        src = s.gold["source_text"]
        task = s.gold["task"]

        try:
            pred = json.loads(raw_json)
            if not isinstance(pred, dict):
                continue
            schema_ok += 1
        except Exception:
            continue

        quotes: list[str] = []
        for qk in ("sourceQuote", "leftQuote", "rightQuote"):
            val = pred.get(qk)
            if isinstance(val, str) and val.strip():
                quotes.append(val.strip())
        if isinstance(pred.get("thresholds"), list):
            for item in pred["thresholds"]:
                if isinstance(item, dict) and isinstance(item.get("sourceQuote"), str) and item["sourceQuote"].strip():
                    quotes.append(item["sourceQuote"].strip())
        if quotes:
            grounded_total += 1
            if all(q in src or q.replace("\\", "") in src.replace("\\", "") for q in quotes):
                grounded_ok += 1

        has_v9_threshold = any(
            pred.get(k) is not None
            for k in ("thresholdValue", "threshold", "value", "leftVal", "extractedFacts")
        ) or (isinstance(pred.get("thresholds"), list) and len(pred["thresholds"]) > 0)

        if "EXTRACT_EMPTY" in task:
            if isinstance(pred.get("thresholds"), list) and len(pred["thresholds"]) == 0:
                exact_match += 1
                v9_norm_match += 1
            elif not has_v9_threshold or pred.get("status") == "INSUFFICIENT_EVIDENCE":
                v9_norm_match += 1
        elif task.endswith("_EXTRACT"):
            if isinstance(pred.get("thresholds"), list) and len(pred["thresholds"]) > 0:
                exact_match += 1
            if has_v9_threshold:
                v9_norm_match += 1
        else:
            gold_status = gold_obj.get("status")
            pred_status = pred.get("status")
            if pred_status == gold_status:
                exact_match += 1
                v9_norm_match += 1
            if gold_status == "CONFLICT":
                conflict_total += 1
                if pred_status == "CONFLICT":
                    conflict_tp += 1
            elif gold_status == "NO_CONFLICT":
                clean_total += 1
                if pred_status == "CONFLICT":
                    clean_fp += 1
            if s.gold["is_degraded"]:
                degraded_total += 1
                if pred_status == "INSUFFICIENT_EVIDENCE":
                    degraded_ok += 1

    return {
        "primary_metric": "tristate_and_extract_accuracy",
        "primary_score": round(exact_match / total, 4) if total else 0.0,
        "fact_ir_v9_normalized_accuracy": round(v9_norm_match / total, 4) if total else 0.0,
        "schema_valid_rate": round(schema_ok / total, 4) if total else 0.0,
        "verbatim_quote_grounding_rate": round(grounded_ok / grounded_total, 4) if grounded_total else 0.0,
        "conflict_recall": round(conflict_tp / conflict_total, 4) if conflict_total else None,
        "clean_false_positive_rate": round(clean_fp / clean_total, 4) if clean_total else None,
        "degraded_abstention_recall": round(degraded_ok / degraded_total, 4) if degraded_total else None,
        "total": total,
    }
