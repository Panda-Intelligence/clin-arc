#!/usr/bin/env python3
"""
ClinArc-SLM Stage 2 SFT Data Builder (Fact IR + Tri-State Calibration)

Consumes compliance-cleared Track A (ClinicalTrials.gov JSON) and Track D (UK ISRCTN CC-BY/CC0)
JSONL files produced by `scripts/clinarc-fetch-training-corpus.mjs` and emits ChatML `messages`
JSONL shards (`sft_train.jsonl`, `sft_val.jsonl`, `sft_blind_test.jsonl`) for:
  1. CA-ELIGIBILITY-005: Eligibility threshold & inequality operator extraction with verbatim quotes
  2. CA-SAMPLE-SIZE-ARMS-008: Target enrollment (N) & arm/randomization structure extraction
  3. Controlled single-fault contradiction & degraded-parse tri-state calibration
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
from pathlib import Path
from typing import Any

SYSTEM_PROMPT = (
    "You are ClinArc-SLM, a local-first deterministic clinical document Fact IR extractor and "
    "consistency verifier. Output strictly valid JSON matching the requested schema. Every "
    "sourceQuote MUST be a verbatim substring of the provided source text. If source text is "
    "degraded, truncated, or missing required evidence, return status INSUFFICIENT_EVIDENCE."
)

INLINE_EMAIL_RE = re.compile(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", re.IGNORECASE)


def redact_inline_emails(text: str) -> str:
    if not text:
        return ""
    return INLINE_EMAIL_RE.sub("[REDACTED_EMAIL]", text)


THRESHOLD_RE = re.compile(
    r"(?P<quote>(?:age|aged|anc|hemoglobin|haemoglobin|egfr|creatinine|platelets|bmi|ecog|alt|ast)"
    r"[^.\n;]{0,40}?(?P<op>>=|<=|>|<|≥|≤|at least|greater than or equal to|more than|less than)"
    r"\s*(?P<val>\d+(?:\.\d+)?)\s*(?P<unit>years?|yrs?|mg/dl|g/dl|ml/min|kg/m2|x10\^9/l|%|uln)?)",
    re.IGNORECASE,
)


def normalize_operator(raw_op: str) -> str:
    op = raw_op.strip().lower()
    if op in (">=", "≥", "at least", "greater than or equal to"):
        return ">="
    if op in ("<=", "≤"):
        return "<="
    if op in (">", "more than"):
        return ">"
    if op in ("<", "less than"):
        return "<"
    return op


def flip_strict_operator(op: str) -> str:
    mapping = {">=": ">", ">": ">=", "<=": "<", "<": "<="}
    return mapping.get(op, ">")


def build_eligibility_samples(study_id: str, eligibility_text: str) -> list[dict[str, Any]]:
    samples: list[dict[str, Any]] = []
    if not eligibility_text or len(eligibility_text.strip()) < 30:
        return samples

    matches = list(THRESHOLD_RE.finditer(eligibility_text))[:3]
    if not matches:
        return samples

    extracted = []
    for m in matches:
        quote = m.group("quote").strip()
        if quote not in eligibility_text:
            continue
        extracted.append(
            {
                "operator": normalize_operator(m.group("op")),
                "value": float(m.group("val")),
                "unit": (m.group("unit") or "").strip() or None,
                "sourceQuote": quote,
            }
        )
    if not extracted:
        return samples

    # Task 1: Structured Eligibility Fact IR extraction
    samples.append(
        {
            "task": "CA-ELIGIBILITY-005_EXTRACT",
            "studyId": study_id,
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT},
                {
                    "role": "user",
                    "content": (
                        f"Extract numeric eligibility thresholds and inequality operators with verbatim "
                        f"sourceQuote anchors from {study_id}:\n\n{eligibility_text[:4000]}"
                    ),
                },
                {
                    "role": "assistant",
                    "content": json.dumps(
                        {
                            "ruleId": "CA-ELIGIBILITY-005",
                            "studyId": study_id,
                            "thresholds": extracted,
                        },
                        ensure_ascii=False,
                    ),
                },
            ],
        }
    )

    # Task 2: Synthetic single-fault operator mismatch (CONFLICT calibration)
    first = extracted[0]
    flipped_op = flip_strict_operator(first["operator"])
    synopsis_quote = f"Synopsis summary requires threshold {flipped_op} {first['value']:g}" + (
        f" {first['unit']}" if first["unit"] else ""
    )
    samples.append(
        {
            "task": "CA-ELIGIBILITY-005_CONFLICT",
            "studyId": study_id,
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT},
                {
                    "role": "user",
                    "content": (
                        f"Compare Protocol Synopsis vs Eligibility Criteria for {study_id} under "
                        f"CA-ELIGIBILITY-005 and return tri-state JSON.\n\n"
                        f"[PROTOCOL_SYNOPSIS]\n{synopsis_quote}\n\n"
                        f"[ELIGIBILITY_CRITERIA]\n{first['sourceQuote']}"
                    ),
                },
                {
                    "role": "assistant",
                    "content": json.dumps(
                        {
                            "ruleId": "CA-ELIGIBILITY-005",
                            "status": "CONFLICT",
                            "severity": "CRITICAL",
                            "leftQuote": synopsis_quote,
                            "rightQuote": first["sourceQuote"],
                            "rationale": (
                                f"Inequality operator mismatch: Synopsis uses '{flipped_op}' "
                                f"while Eligibility uses '{first['operator']}' at cutoff {first['value']:g}."
                            ),
                        },
                        ensure_ascii=False,
                    ),
                },
            ],
        }
    )
    return samples


def build_sample_size_samples(
    study_id: str, enrollment: int | None, arm_count: int | None, context_text: str
) -> list[dict[str, Any]]:
    if not enrollment or enrollment <= 0 or not context_text:
        return []

    n_str = str(enrollment)
    if n_str not in context_text:
        context_text = f"Planned total sample size is N = {enrollment} participants.\n{context_text}"

    samples: list[dict[str, Any]] = []
    # Synthetic N mismatch conflict
    alt_n = max(10, int(round(enrollment * 1.2)))
    if alt_n == enrollment:
        alt_n += 10
    left_quote = f"Planned total sample size is N = {enrollment} participants."
    right_quote = f"Informed Consent Form states approximately {alt_n} participants will be enrolled."

    samples.append(
        {
            "task": "CA-SAMPLE-SIZE-ARMS-008_CONFLICT",
            "studyId": study_id,
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT},
                {
                    "role": "user",
                    "content": (
                        f"Compare Protocol Design vs ICF enrollment statement for {study_id} under "
                        f"CA-SAMPLE-SIZE-ARMS-008.\n\n"
                        f"[PROTOCOL_DESIGN]\n{left_quote}\n"
                        f"Arm count: {arm_count or 'not specified'}\n\n"
                        f"[ICF_ENROLLMENT]\n{right_quote}"
                    ),
                },
                {
                    "role": "assistant",
                    "content": json.dumps(
                        {
                            "ruleId": "CA-SAMPLE-SIZE-ARMS-008",
                            "status": "CONFLICT",
                            "severity": "CRITICAL",
                            "leftQuote": left_quote,
                            "rightQuote": right_quote,
                            "rationale": f"Total enrollment mismatch: Protocol states N={enrollment} vs ICF states N={alt_n}.",
                        },
                        ensure_ascii=False,
                    ),
                },
            ],
        }
    )

    # Deterministic 1-in-10 degraded-page safety calibration (CA-PARSE-GATE-001)
    if hashlib.sha256(study_id.encode("utf-8")).digest()[0] % 10 == 0:
        degraded_quote = "[PARSE_DEGRADED: Image-only scanned SoA page 14 — OCR confidence 0.18]"
        samples.append(
            {
                "task": "CA-PARSE-GATE-001_INSUFFICIENT",
                "studyId": study_id,
                "messages": [
                    {"role": "system", "content": SYSTEM_PROMPT},
                    {
                        "role": "user",
                        "content": (
                            f"Evaluate Protocol vs SoA consistency for {study_id}.\n\n"
                            f"[PROTOCOL_DESIGN]\n{left_quote}\n\n"
                            f"[SOA_PAGE_14]\n{degraded_quote}"
                        ),
                    },
                    {
                        "role": "assistant",
                        "content": json.dumps(
                            {
                                "ruleId": "CA-PARSE-GATE-001",
                                "status": "INSUFFICIENT_EVIDENCE",
                                "severity": "CRITICAL",
                                "leftQuote": left_quote,
                                "rightQuote": degraded_quote,
                                "rationale": "Source SoA page is flagged PARSE_DEGRADED; manual inspection required.",
                            },
                            ensure_ascii=False,
                        ),
                    },
                ],
            }
        )
    return samples


def process_split(corpus_dir: Path, out_dir: Path, split: str) -> int:
    written = 0
    out_path = out_dir / f"sft_{split.replace('-', '_')}.jsonl"
    out_dir.mkdir(parents=True, exist_ok=True)

    with out_path.open("w", encoding="utf-8") as fout:
        # Track A: ClinicalTrials.gov sanitized JSONL
        ctgov_file = corpus_dir / "track-a-ctgov-json" / f"{split}.jsonl"
        if ctgov_file.exists():
            with ctgov_file.open("r", encoding="utf-8") as fin:
                for line in fin:
                    if not line.strip():
                        continue
                    row = json.loads(line)
                    study = row.get("study", {})
                    proto = study.get("protocolSection", {})
                    nct_id = row.get("nctId", "UNKNOWN")
                    elig = redact_inline_emails(proto.get("eligibilityModule", {}).get("eligibilityCriteria", ""))
                    design = proto.get("designModule", {})
                    enrollment = design.get("enrollmentInfo", {}).get("count")
                    arms = proto.get("armsInterventionsModule", {}).get("armGroups") or []
                    summary = redact_inline_emails(proto.get("descriptionModule", {}).get("briefSummary", ""))

                    for sample in build_eligibility_samples(nct_id, elig):
                        fout.write(json.dumps(sample, ensure_ascii=False) + "\n")
                        written += 1
                    for sample in build_sample_size_samples(nct_id, enrollment, len(arms), summary):
                        fout.write(json.dumps(sample, ensure_ascii=False) + "\n")
                        written += 1

        # Track D: UK ISRCTN CC-BY/CC0 JSONL
        isrctn_file = corpus_dir / "track-d-isrctn-cleared" / f"{split}.jsonl"
        if isrctn_file.exists():
            with isrctn_file.open("r", encoding="utf-8") as fin:
                for line in fin:
                    if not line.strip():
                        continue
                    row = json.loads(line)
                    isrctn_id = row.get("isrctnId", "UNKNOWN")
                    elig = redact_inline_emails(f"{row.get('inclusion') or ''}\n{row.get('exclusion') or ''}".strip())
                    raw_n = row.get("targetNumberOfParticipants") or ""
                    n_match = re.search(r"\d+", str(raw_n))
                    enrollment = int(n_match.group(0)) if n_match else None
                    summary = redact_inline_emails(row.get("plainEnglishSummary") or row.get("title") or "")

                    for sample in build_eligibility_samples(isrctn_id, elig):
                        fout.write(json.dumps(sample, ensure_ascii=False) + "\n")
                        written += 1
                    for sample in build_sample_size_samples(isrctn_id, enrollment, None, summary):
                        fout.write(json.dumps(sample, ensure_ascii=False) + "\n")
                        written += 1

    return written


def main() -> None:
    parser = argparse.ArgumentParser(description="Build ClinArc-SLM Fact IR SFT JSONL datasets")
    parser.add_argument("--corpus", type=Path, required=True, help="Input directory from clinarc-fetch-training-corpus.mjs")
    parser.add_argument("--out", type=Path, required=True, help="Output directory for sft_*.jsonl")
    args = parser.parse_args()

    for split in ("train", "val", "blind-test"):
        count = process_split(args.corpus, args.out, split)
        print(f"[SFT Builder] split={split}: wrote {count} samples -> {args.out}")


if __name__ == "__main__":
    main()
