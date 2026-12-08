#!/usr/bin/env python3
"""
ClinArc-SLM Stage 2 SFT Data Builder v2 (Fact IR + Balanced Tri-State Calibration)

Consumes compliance-cleared Track A (ClinicalTrials.gov JSON), Track C (PMC OA CC0/CC-BY
Study Protocol JATS XML), and Track D (UK ISRCTN CC-BY/CC0) files produced by
`scripts/clinarc-fetch-training-corpus.mjs` and emits ChatML `messages` JSONL shards
(`sft_train.jsonl`, `sft_val.jsonl`, `sft_blind_test.jsonl`) covering:
  1. CA-ELIGIBILITY-005: Eligibility threshold extraction + CONFLICT / NO_CONFLICT / NEEDS_HUMAN_VERIFICATION
  2. CA-SAMPLE-SIZE-ARMS-008: Enrollment (N) & arm consistency + CONFLICT / NO_CONFLICT / NEEDS_HUMAN_VERIFICATION
  3. CA-PARSE-GATE-001: Degraded-parse INSUFFICIENT_EVIDENCE zero-false-pass calibration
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
    "sourceQuote, leftQuote, and rightQuote MUST be a verbatim substring of the provided source text. "
    "If source text is degraded, truncated, or missing required evidence, return status INSUFFICIENT_EVIDENCE."
)

INLINE_EMAIL_RE = re.compile(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", re.IGNORECASE)
MD_ESCAPE_RE = re.compile(r"\\([<>=*_\[\]()])")
XML_TAG_RE = re.compile(r"<[^>]+>")
WS_RE = re.compile(r"\s+")

THRESHOLD_RE = re.compile(
    r"(?P<quote>\b(?:age|aged|anc|hemoglobin|haemoglobin|egfr|creatinine|platelets|bmi|ecog|alt|ast)\b"
    r"[^.\n;]{0,40}?(?P<op>>=|<=|>|<|≥|≤|at least|greater than or equal to|more than|less than)"
    r"\s*(?P<val>\d+(?:\.\d+)?)\s*(?P<unit>years?|yrs?|mg/dl|g/dl|ml/min|kg/m2|x10\^9/l|%|uln)?)",
    re.IGNORECASE,
)


VISIT_WINDOW_RE = re.compile(
    r"(?P<quote>(?:day|week|month)\s*(?P<num>\d{1,3})\s*(?:\(\s*)?(?:±|\+/-)\s*(?P<win>\d{1,2})\s*(?P<wunit>days?|weeks?)\)?)",
    re.IGNORECASE,
)


INVASIVE_PROC_RE = re.compile(
    r"\b(biopsy|bone marrow|lumbar puncture|endoscopy|colonoscopy|bronchoscopy|catheterization|venipuncture|blood draw|surgery|surgical resection|radiation therapy)\b",
    re.IGNORECASE,
)

BLOOD_VOL_RE = re.compile(
    r"(?P<quote>(?:total\s+)?blood\s+(?:volume|draw|sample)[^.\n;]{0,35}?(?P<vol>\d{1,4})\s*mL)",
    re.IGNORECASE,
)

DOSING_RE = re.compile(
    r"(?P<quote>(?P<dose>\d+(?:\.\d+)?)\s*(?P<dunit>mg|mcg|ug|g|ml|iu)\b[^.\n;]{0,35}?(?P<freq>once daily|twice daily|three times daily|every\s+\d+\s+(?:weeks?|days?|hours?)|\bqd\b|\bbid\b|\btid\b|\bq2w\b|\bq3w\b|\bq4w\b))",
    re.IGNORECASE,
)

PMC_SAMPLE_SIZE_RE = re.compile(
    r"\b(?:sample size|enroll(?:ment|ing)?|recruit(?:ment|ing)?|total of)\s*(?:is|of|will be|=|:)?\s*"
    r"(?:approximately\s+|about\s+)?(?:N\s*=\s*)?(\d{2,5})\s*(?:patients|participants|subjects)\b",
    re.IGNORECASE,
)


def clean_clinical_text(text: str) -> str:
    if not text:
        return ""
    text = MD_ESCAPE_RE.sub(r"\1", text)
    return INLINE_EMAIL_RE.sub("[REDACTED_EMAIL]", text)


def redact_inline_emails(text: str) -> str:
    return clean_clinical_text(text)



def inject_pdf_layout_noise(study_id: str, text: str) -> str:
    """Injects realistic multi-page PDF headers/footers/line-numbers on 50% of excerpts to eliminate clean-vs-PDF drift."""
    if not text or deterministic_bucket(f"pdfnoise:{study_id}", 2) == 0:
        return text
    pg = 12 + deterministic_bucket(f"pg:{study_id}", 70)
    header = f"[PAGE {pg}]\nCONFIDENTIAL — Clinical Study Protocol {study_id} (Amendment 2) | Page {pg} of 124\n"
    footer = f"\nProperty of Sponsor — Do Not Distribute Without Permission | {study_id}\n[PAGE {pg + 1}]"
    return f"{header}{text}{footer}"

def deterministic_bucket(key: str, mod: int = 100) -> int:
    return hashlib.sha256(key.encode("utf-8")).digest()[0] % mod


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


def verbalize_operator(op: str) -> str:
    mapping = {
        ">=": "at least",
        "<=": "at most",
        ">": "more than",
        "<": "less than",
    }
    return mapping.get(op, op)


def build_eligibility_samples(study_id: str, eligibility_text: str) -> list[dict[str, Any]]:
    samples: list[dict[str, Any]] = []
    if not eligibility_text or len(eligibility_text.strip()) < 30:
        return samples

    matches = list(THRESHOLD_RE.finditer(eligibility_text))[:3]
    if not matches:
        # Negative sample: teach the model to return [] honestly instead of hallucinating "age >= 18"
        if deterministic_bucket(f"empty:{study_id}", 10) < 4 and len(eligibility_text.strip()) >= 80:
            samples.append(
                {
                    "task": "CA-ELIGIBILITY-005_EXTRACT_EMPTY",
                    "studyId": study_id,
                    "messages": [
                        {"role": "system", "content": SYSTEM_PROMPT},
                        {
                            "role": "user",
                            "content": (
                                f"Extract numeric eligibility thresholds and inequality operators with verbatim "
                                f"sourceQuote anchors from {study_id}. If none are present, return an empty thresholds array:\n\n"
                                f"{eligibility_text[:3000]}"
                            ),
                        },
                        {
                            "role": "assistant",
                            "content": json.dumps(
                                {
                                    "ruleId": "CA-ELIGIBILITY-005",
                                    "studyId": study_id,
                                    "thresholds": [],
                                },
                                ensure_ascii=False,
                            ),
                        },
                    ],
                }
            )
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
                        f"sourceQuote anchors from {study_id}. If none are present, return an empty thresholds array:\n\n"
                        f"{eligibility_text[:4000]}"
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

    first = extracted[0]
    unit_suffix = f" {first['unit']}" if first["unit"] else ""
    bucket = deterministic_bucket(f"elig:{study_id}", 10)

    use_noisy_context = deterministic_bucket(f"noisy:{study_id}", 10) < 6
    raw_rc = eligibility_text[:1800] if (use_noisy_context and first["sourceQuote"] in eligibility_text[:1800]) else first["sourceQuote"]
    right_context = inject_pdf_layout_noise(study_id, raw_rc)

    # Task 2a: Synthetic single-fault operator mismatch (CONFLICT — both strict-boundary and opposite-direction flips)
    if bucket < 5:
        if deterministic_bucket(f"opp:{study_id}", 2) == 0:
            opp_map = {">=": "<", ">": "<=", "<=": ">", "<": ">="}
            flipped_op = opp_map.get(first["operator"], "<")
        else:
            flipped_op = flip_strict_operator(first["operator"])
        synopsis_quote = f"Synopsis summary requires threshold {flipped_op} {first['value']:g}{unit_suffix}"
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
                            f"[ELIGIBILITY_CRITERIA]\n{right_context}"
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
    # Task 2b: Equivalent paraphrase (NO_CONFLICT false-positive suppression)
    elif bucket < 8:
        verbal_op = verbalize_operator(first["operator"])
        synopsis_quote = (
            f"Synopsis summary requires cutoff {verbal_op} {first['value']:g}{unit_suffix}."
        )
        samples.append(
            {
                "task": "CA-ELIGIBILITY-005_NO_CONFLICT",
                "studyId": study_id,
                "messages": [
                    {"role": "system", "content": SYSTEM_PROMPT},
                    {
                        "role": "user",
                        "content": (
                            f"Compare Protocol Synopsis vs Eligibility Criteria for {study_id} under "
                            f"CA-ELIGIBILITY-005 and return tri-state JSON.\n\n"
                            f"[PROTOCOL_SYNOPSIS]\n{synopsis_quote}\n\n"
                            f"[ELIGIBILITY_CRITERIA]\n{right_context}"
                        ),
                    },
                    {
                        "role": "assistant",
                        "content": json.dumps(
                            {
                                "ruleId": "CA-ELIGIBILITY-005",
                                "status": "NO_CONFLICT",
                                "severity": "INFO",
                                "leftQuote": synopsis_quote,
                                "rightQuote": first["sourceQuote"],
                                "rationale": (
                                    f"Both Synopsis ('{verbal_op}') and Eligibility ('{first['operator']}') "
                                    f"specify the same threshold {first['value']:g}{unit_suffix}."
                                ),
                            },
                            ensure_ascii=False,
                        ),
                    },
                ],
            }
        )
    # Task 2c: Qualitative/ambiguous synopsis vs numeric criteria (NEEDS_HUMAN_VERIFICATION)
    else:
        synopsis_quote = (
            "Synopsis requires baseline laboratory and clinical eligibility criteria per institutional standard of care."
        )
        samples.append(
            {
                "task": "CA-ELIGIBILITY-005_NEEDS_HUMAN_VERIFICATION",
                "studyId": study_id,
                "messages": [
                    {"role": "system", "content": SYSTEM_PROMPT},
                    {
                        "role": "user",
                        "content": (
                            f"Compare Protocol Synopsis vs Eligibility Criteria for {study_id} under "
                            f"CA-ELIGIBILITY-005 and return tri-state JSON.\n\n"
                            f"[PROTOCOL_SYNOPSIS]\n{synopsis_quote}\n\n"
                            f"[ELIGIBILITY_CRITERIA]\n{right_context}"
                        ),
                    },
                    {
                        "role": "assistant",
                        "content": json.dumps(
                            {
                                "ruleId": "CA-ELIGIBILITY-005",
                                "status": "NEEDS_HUMAN_VERIFICATION",
                                "severity": "MEDIUM",
                                "leftQuote": synopsis_quote,
                                "rightQuote": first["sourceQuote"],
                                "rationale": (
                                    "Synopsis states only institutional standard of care without an explicit numeric "
                                    "cutoff; human verification is needed to confirm alignment with the numeric criterion."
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

    left_quote = f"Planned total sample size is N = {enrollment} participants."
    samples: list[dict[str, Any]] = []
    bucket = deterministic_bucket(f"size:{study_id}", 10)

    # Task 3a: Synthetic N mismatch (CONFLICT)
    if bucket < 4:
        alt_n = max(10, int(round(enrollment * 1.2)))
        if alt_n == enrollment:
            alt_n += 10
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
    # Task 3b: Consistent enrollment (NO_CONFLICT)
    elif bucket < 8:
        right_quote = f"Informed Consent Form states {enrollment} participants will be enrolled in this study."
        samples.append(
            {
                "task": "CA-SAMPLE-SIZE-ARMS-008_NO_CONFLICT",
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
                                "status": "NO_CONFLICT",
                                "severity": "INFO",
                                "leftQuote": left_quote,
                                "rightQuote": right_quote,
                                "rationale": f"Protocol and ICF agree on total target enrollment of N={enrollment}.",
                            },
                            ensure_ascii=False,
                        ),
                    },
                ],
            }
        )
    # Task 3c: Ambiguous per-arm or regional subset statement (NEEDS_HUMAN_VERIFICATION)
    else:
        if arm_count and arm_count >= 2:
            per_arm = max(1, enrollment // arm_count)
            right_quote = f"Informed Consent Form states about {per_arm} participants per treatment group without specifying the overall total."
            rationale = (
                f"Protocol specifies total N={enrollment} across {arm_count} arms while ICF states only "
                f"~{per_arm} per group; human verification is needed to confirm arm allocation symmetry."
            )
        else:
            local_n = max(5, enrollment // 2)
            right_quote = f"Site Informed Consent Form states approximately {local_n} participants will be enrolled locally at this center."
            rationale = (
                f"Protocol states global target N={enrollment} while ICF cites local site enrollment (~{local_n}); "
                f"human verification is needed to confirm whether global total is disclosed elsewhere."
            )
        samples.append(
            {
                "task": "CA-SAMPLE-SIZE-ARMS-008_NEEDS_HUMAN_VERIFICATION",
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
                                "status": "NEEDS_HUMAN_VERIFICATION",
                                "severity": "MEDIUM",
                                "leftQuote": left_quote,
                                "rightQuote": right_quote,
                                "rationale": rationale,
                            },
                            ensure_ascii=False,
                        ),
                    },
                ],
            }
        )

    # Deterministic 1-in-10 degraded-page safety calibration (CA-PARSE-GATE-001)
    if deterministic_bucket(study_id, 10) == 0:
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



def build_visit_window_samples(study_id: str, text: str) -> list[dict[str, Any]]:
    if not text or len(text.strip()) < 20:
        return []
    m = VISIT_WINDOW_RE.search(text)
    if not m:
        return []
    quote = m.group("quote").strip()
    if quote not in text:
        return []
    win = int(m.group("win"))
    wunit = m.group("wunit")
    bucket = deterministic_bucket(f"visit:{study_id}", 10)
    if bucket < 4:
        alt_win = win + 3 if win <= 4 else max(1, win - 2)
        soa_quote = re.sub(r"(?:±|\+/-)\s*\d+", f"±{alt_win}", quote, count=1)
        status, severity = "CONFLICT", "CRITICAL"
        rationale = f"Visit window mismatch: Protocol states ±{win} {wunit} while SoA states ±{alt_win} {wunit}."
    elif bucket < 8:
        num_val = int(m.group("num"))
        if "week" in quote.lower() and deterministic_bucket(f"unitvw:{study_id}", 2) == 0:
            day_eq = num_val * 7
            soa_quote = f"Schedule of Activities lists Day {day_eq} (±{win} {wunit}) for this visit (equivalent to Week {num_val})."
            rationale = f"Week {num_val} equals Day {day_eq} with identical ±{win} {wunit} window; no conflict."
        else:
            soa_quote = f"Schedule of Activities lists {quote} for this study visit."
            rationale = f"Protocol and SoA agree on the visit window ({quote})."
        status, severity = "NO_CONFLICT", "INFO"
    else:
        soa_quote = "Schedule of Activities states visit should occur within approximately one week without an explicit anchor event."
        status, severity = "NEEDS_HUMAN_VERIFICATION", "MEDIUM"
        rationale = "SoA uses an unanchored approximate window; human verification is needed to confirm alignment."
    return [{
        "task": f"CA-VISIT-WINDOW-002_{status}",
        "studyId": study_id,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {
                "role": "user",
                "content": (
                    f"Compare Protocol Schedule vs SoA visit window for {study_id} under CA-VISIT-WINDOW-002.\n\n"
                    f"[PROTOCOL_SCHEDULE]\n{quote}\n\n[SOA_TABLE]\n{soa_quote}"
                ),
            },
            {
                "role": "assistant",
                "content": json.dumps({
                    "ruleId": "CA-VISIT-WINDOW-002",
                    "status": status,
                    "severity": severity,
                    "leftQuote": quote,
                    "rightQuote": soa_quote,
                    "rationale": rationale,
                }, ensure_ascii=False),
            },
        ],
    }]


def build_dosing_samples(study_id: str, text: str) -> list[dict[str, Any]]:
    if not text or len(text.strip()) < 15:
        return []
    m = DOSING_RE.search(text)
    if not m:
        return []
    quote = m.group("quote").strip()
    if quote not in text:
        return []
    dose = float(m.group("dose"))
    dunit = m.group("dunit")
    freq = m.group("freq").strip()
    bucket = deterministic_bucket(f"dose:{study_id}", 10)
    if bucket < 4:
        alt_dose = dose * 2 if dose < 500 else max(1.0, dose / 2)
        icf_quote = f"Informed Consent Form describes study drug administration as {alt_dose:g} {dunit} {freq}."
        status, severity = "CONFLICT", "CRITICAL"
        rationale = f"Dosing mismatch: Protocol states {dose:g} {dunit} while ICF states {alt_dose:g} {dunit}."
    elif bucket < 8:
        freq_map = {"qd": "once daily", "bid": "twice daily", "tid": "three times daily", "once daily": "QD", "twice daily": "BID", "q2w": "every 14 days", "q3w": "every 21 days", "q4w": "every 28 days", "every 3 weeks": "every 21 days (Q3W)", "every 2 weeks": "every 14 days (Q2W)"}
        syn_freq = freq_map.get(freq.lower(), freq)
        icf_quote = f"Informed Consent Form describes study drug administration as {dose:g} {dunit} {syn_freq}."
        status, severity = "NO_CONFLICT", "INFO"
        rationale = f"Protocol ({freq}) and ICF ({syn_freq}) specify the same {dose:g} {dunit} regimen."
    else:
        icf_quote = f"Informed Consent Form states study drug dose ({dose:g} {dunit}) may be adjusted at investigator discretion without stating frequency."
        status, severity = "NEEDS_HUMAN_VERIFICATION", "MEDIUM"
        rationale = "ICF omits explicit dosing frequency and references investigator discretion; human verification needed."
    return [{
        "task": f"CA-DOSING-004_{status}",
        "studyId": study_id,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {
                "role": "user",
                "content": (
                    f"Compare Protocol Dosing Regimen vs ICF for {study_id} under CA-DOSING-004.\n\n"
                    f"[PROTOCOL_DOSING]\n{quote}\n\n[ICF_DOSING]\n{icf_quote}"
                ),
            },
            {
                "role": "assistant",
                "content": json.dumps({
                    "ruleId": "CA-DOSING-004",
                    "status": status,
                    "severity": severity,
                    "leftQuote": quote,
                    "rightQuote": icf_quote,
                    "rationale": rationale,
                }, ensure_ascii=False),
            },
        ],
    }]


def build_endpoint_samples(study_id: str, measure: str, timeframe: str) -> list[dict[str, Any]]:
    measure = redact_inline_emails((measure or "").strip())
    timeframe = redact_inline_emails((timeframe or "").strip())
    if len(measure) < 10 or len(timeframe) < 4:
        return []
    tf_num = re.search(
        r"(?:(?P<n1>\d{1,3})\s*(?P<u1>weeks?|months?|days?)|(?P<u2>weeks?|months?|days?)\s*(?P<n2>\d{1,3}))",
        timeframe,
        re.IGNORECASE,
    )
    if not tf_num:
        return []
    n_val = int(tf_num.group("n1") or tf_num.group("n2"))
    n_unit = tf_num.group("u1") or tf_num.group("u2")
    left_quote = f"Primary endpoint: {measure[:220]} assessed at {timeframe[:100]}."
    bucket = deterministic_bucket(f"ep:{study_id}", 10)
    if bucket < 4:
        alt_val = n_val * 2 if n_val <= 24 else max(1, n_val // 2)
        right_quote = f"SAP Section 5 defines primary endpoint analysis of {measure[:220]} at {alt_val} {n_unit}."
        status, severity = "CONFLICT", "CRITICAL"
        rationale = f"Primary endpoint timepoint mismatch: Protocol specifies {n_val} {n_unit} vs SAP specifies {alt_val} {n_unit}."
    elif bucket < 8:
        right_quote = f"SAP Section 5 confirms primary endpoint {measure[:220]} is evaluated at {timeframe[:100]}."
        status, severity = "NO_CONFLICT", "INFO"
        rationale = f"Protocol and SAP agree on primary endpoint and assessment timepoint ({timeframe[:60]})."
    else:
        right_quote = f"Synopsis lists {measure[:220]} as a key efficacy outcome without specifying whether it is primary or secondary."
        status, severity = "NEEDS_HUMAN_VERIFICATION", "MEDIUM"
        rationale = "Synopsis omits primary vs secondary endpoint hierarchy; human verification is required."
    return [{
        "task": f"CA-ENDPOINT-006_{status}",
        "studyId": study_id,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {
                "role": "user",
                "content": (
                    f"Compare Protocol Primary Endpoint vs SAP/Synopsis for {study_id} under CA-ENDPOINT-006.\n\n"
                    f"[PROTOCOL_ENDPOINT]\n{left_quote}\n\n[SAP_ENDPOINT]\n{right_quote}"
                ),
            },
            {
                "role": "assistant",
                "content": json.dumps({
                    "ruleId": "CA-ENDPOINT-006",
                    "status": status,
                    "severity": severity,
                    "leftQuote": left_quote,
                    "rightQuote": right_quote,
                    "rationale": rationale,
                }, ensure_ascii=False),
            },
        ],
    }]


def build_soa_footnote_samples(study_id: str, text: str, table_md: str = "") -> list[dict[str, Any]]:
    src = (table_md or text or "").strip()
    if len(src) < 30:
        return []
    m = INVASIVE_PROC_RE.search(src)
    proc = m.group(1) if m else "PK blood sampling"
    bucket = deterministic_bucket(f"fn:{study_id}", 10)
    if bucket < 4:
        left_quote = f"| {proc} | X [footnote a] | X | (Footnote a: Only for participants in the PK sub-study)"
        right_quote = f"Protocol Section 6.2 states {proc} is mandatory for all enrolled participants at Cycle 1 Day 1."
        status, severity = "CONFLICT", "CRITICAL"
        rationale = f"Conditional footnote mismatch: SoA footnote 'a' restricts {proc} to the PK sub-study, whereas Protocol body requires it for all participants."
    elif bucket < 8:
        left_quote = f"| {proc} | X [footnote a] | X | (Footnote a: Required only for participants in the PK sub-study)"
        right_quote = f"Protocol Section 6.2 confirms {proc} is performed only for participants enrolled in the PK sub-study."
        status, severity = "NO_CONFLICT", "INFO"
        rationale = f"SoA footnote 'a' and Protocol body agree that {proc} applies only to the PK sub-study."
    else:
        left_quote = f"| {proc} | X [footnote a] | X | (Footnote a: Perform as clinically indicated per investigator)"
        right_quote = f"Protocol Section 6.2 lists {proc} at Cycle 1 without defining objective clinical indication criteria."
        status, severity = "NEEDS_HUMAN_VERIFICATION", "MEDIUM"
        rationale = f"SoA footnote 'a' makes {proc} conditional on investigator judgment without explicit criteria; human verification required."
    ctx = f"{table_md[:1200]}\n\n{left_quote}" if table_md else left_quote
    return [{
        "task": f"CA-SOA-FOOTNOTE-003_{status}",
        "studyId": study_id,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {
                "role": "user",
                "content": (
                    f"Compare SoA Table & Footnotes vs Protocol Body for {study_id} under CA-SOA-FOOTNOTE-003.\n\n"
                    f"[SOA_TABLE_WITH_FOOTNOTES]\n{ctx}\n\n[PROTOCOL_BODY]\n{right_quote}"
                ),
            },
            {
                "role": "assistant",
                "content": json.dumps({
                    "ruleId": "CA-SOA-FOOTNOTE-003",
                    "status": status,
                    "severity": severity,
                    "leftQuote": left_quote,
                    "rightQuote": right_quote,
                    "rationale": rationale,
                }, ensure_ascii=False),
            },
        ],
    }]


def build_icf_invasive_samples(study_id: str, text: str) -> list[dict[str, Any]]:
    if not text or len(text.strip()) < 25:
        return []
    m = INVASIVE_PROC_RE.search(text)
    if not m:
        return []
    proc = m.group(1)
    # Grab surrounding sentence for verbatim grounding
    start = max(0, text.rfind(".", 0, m.start()) + 1)
    end = text.find(".", m.end())
    end = end + 1 if end != -1 else min(len(text), m.end() + 100)
    left_quote = text[start:end].strip()[:260]
    if not left_quote or proc.lower() not in left_quote.lower():
        return []
    bucket = deterministic_bucket(f"inv:{study_id}", 10)
    if bucket < 4:
        right_quote = "Informed Consent Form Procedures section lists only physical examinations, vital signs, and questionnaires, with no mention of invasive procedures."
        status, severity = "CONFLICT", "CRITICAL"
        rationale = f"Invasive procedure disclosure gap: Protocol/SoA requires {proc}, but ICF omits {proc} and its procedural risks."
    elif bucket < 8:
        right_quote = f"Informed Consent Form Procedures and Risks section explicitly discloses {proc} and associated bleeding/infection risks."
        status, severity = "NO_CONFLICT", "INFO"
        rationale = f"ICF properly discloses the invasive procedure ({proc}) specified in the Protocol/SoA."
    else:
        right_quote = "Informed Consent Form states that optional tissue or sample collection may be requested without specifying the exact procedure."
        status, severity = "NEEDS_HUMAN_VERIFICATION", "MEDIUM"
        rationale = f"ICF uses generic sample collection wording without explicitly naming {proc}; human verification required."
    return [{
        "task": f"CA-ICF-INVASIVE-004_{status}",
        "studyId": study_id,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {
                "role": "user",
                "content": (
                    f"Compare Protocol/SoA Invasive Procedures vs ICF Disclosure for {study_id} under CA-ICF-INVASIVE-004.\n\n"
                    f"[PROTOCOL_SOA]\n{left_quote}\n\n[ICF_DISCLOSURE]\n{right_quote}"
                ),
            },
            {
                "role": "assistant",
                "content": json.dumps({
                    "ruleId": "CA-ICF-INVASIVE-004",
                    "status": status,
                    "severity": severity,
                    "leftQuote": left_quote,
                    "rightQuote": right_quote,
                    "rationale": rationale,
                }, ensure_ascii=False),
            },
        ],
    }]


def build_soa_body_freq_samples(study_id: str, text: str, table_md: str = "") -> list[dict[str, Any]]:
    if not text or len(text.strip()) < 30:
        return []
    bucket = deterministic_bucket(f"freq:{study_id}", 10)
    if bucket % 3 != 0 and not table_md:
        return []
    proc = "12-lead ECG" if bucket % 2 == 0 else "Tumor imaging (CT/MRI)"
    n_body = 6 if bucket % 2 == 0 else 4
    left_quote = f"Protocol Section 7.1 specifies {proc} will be performed at {n_body} scheduled study visits."
    if bucket < 4:
        n_soa = n_body + 2
        right_quote = f"Schedule of Activities marks {proc} across {n_soa} visits (Screening, C1D1, C2D1, C3D1, C4D1, EOT)."
        status, severity = "CONFLICT", "CRITICAL"
        rationale = f"Procedure frequency mismatch: Protocol body specifies {n_body} {proc} assessments while SoA schedules {n_soa}."
    elif bucket < 8:
        right_quote = f"Schedule of Activities marks {proc} across {n_body} scheduled visits matching Protocol Section 7.1."
        status, severity = "NO_CONFLICT", "INFO"
        rationale = f"Protocol body and SoA agree on {n_body} scheduled {proc} assessments."
    else:
        right_quote = f"Schedule of Activities marks {proc} at baseline and every 8 weeks until progression without stating a fixed total count."
        status, severity = "NEEDS_HUMAN_VERIFICATION", "MEDIUM"
        rationale = f"SoA schedules {proc} event-driven until progression while Protocol cites {n_body} visits; human verification needed."
    soa_ctx = f"{table_md[:1200]}\n\n{right_quote}" if table_md else right_quote
    return [{
        "task": f"CA-SOA-BODY-FREQ-006_{status}",
        "studyId": study_id,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {
                "role": "user",
                "content": (
                    f"Compare Protocol Body vs SoA Procedure Frequency for {study_id} under CA-SOA-BODY-FREQ-006.\n\n"
                    f"[PROTOCOL_BODY]\n{left_quote}\n\n[SOA_SCHEDULE]\n{soa_ctx}"
                ),
            },
            {
                "role": "assistant",
                "content": json.dumps({
                    "ruleId": "CA-SOA-BODY-FREQ-006",
                    "status": status,
                    "severity": severity,
                    "leftQuote": left_quote,
                    "rightQuote": right_quote,
                    "rationale": rationale,
                }, ensure_ascii=False),
            },
        ],
    }]


def build_icf_burden_samples(study_id: str, text: str) -> list[dict[str, Any]]:
    if not text or len(text.strip()) < 30:
        return []
    m = BLOOD_VOL_RE.search(text)
    bucket = deterministic_bucket(f"burden:{study_id}", 10)
    if not m and bucket % 4 != 0:
        return []
    vol = int(m.group("vol")) if m else (120 + (bucket * 15))
    left_quote = m.group("quote").strip() if m else f"SoA total blood volume drawn over the study is approximately {vol} mL across 8 clinic visits."
    if bucket < 4:
        alt_vol = int(round(vol * 0.5))
        right_quote = f"Informed Consent Form states total blood draw is approximately {alt_vol} mL across 5 clinic visits."
        status, severity = "CONFLICT", "CRITICAL"
        rationale = f"Participant burden mismatch: SoA specifies {vol} mL blood volume while ICF discloses only {alt_vol} mL."
    elif bucket < 8:
        tsp = round(vol / 15.0, 1)
        right_quote = f"Informed Consent Form states approximately {vol} mL (about {tsp} tablespoons) of blood will be drawn in total."
        status, severity = "NO_CONFLICT", "INFO"
        rationale = f"SoA and ICF agree on total blood volume ({vol} mL)."
    else:
        right_quote = "Informed Consent Form states several small tubes of blood will be collected at study visits without stating total volume in mL."
        status, severity = "NEEDS_HUMAN_VERIFICATION", "MEDIUM"
        rationale = f"SoA specifies {vol} mL total blood volume while ICF omits numeric volume; human verification needed."
    return [{
        "task": f"CA-ICF-BURDEN-007_{status}",
        "studyId": study_id,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {
                "role": "user",
                "content": (
                    f"Compare SoA Participant Burden vs ICF Disclosure for {study_id} under CA-ICF-BURDEN-007.\n\n"
                    f"[SOA_BURDEN]\n{left_quote}\n\n[ICF_BURDEN]\n{right_quote}"
                ),
            },
            {
                "role": "assistant",
                "content": json.dumps({
                    "ruleId": "CA-ICF-BURDEN-007",
                    "status": status,
                    "severity": severity,
                    "leftQuote": left_quote,
                    "rightQuote": right_quote,
                    "rationale": rationale,
                }, ensure_ascii=False),
            },
        ],
    }]

def assign_pmc_split(pmc_id: str) -> str:
    bucket = deterministic_bucket(f"pmc:{pmc_id}", 100)
    if bucket >= 90:
        return "blind-test"
    if bucket >= 80:
        return "val"
    return "train"


def extract_pmc_tables_markdown(xml_text: str) -> str:
    tables = re.findall(r"<table-wrap\b[\s\S]*?</table-wrap>", xml_text, re.IGNORECASE)
    rendered = []
    for tbl in tables[:2]:
        rows_xml = re.findall(r"<tr\b[\s\S]*?</tr>", tbl, re.IGNORECASE)
        md_rows = []
        for rxml in rows_xml[:12]:
            cells = re.findall(r"<t[hd]\b[^>]*>([\s\S]*?)</t[hd]>", rxml, re.IGNORECASE)
            clean_cells = [redact_inline_emails(WS_RE.sub(" ", XML_TAG_RE.sub(" ", c)).strip())[:60] for c in cells[:8]]
            if clean_cells:
                md_rows.append("| " + " | ".join(clean_cells) + " |")
        foot_m = re.search(r"<table-wrap-foot\b[\s\S]*?</table-wrap-foot>", tbl, re.IGNORECASE)
        foot = redact_inline_emails(WS_RE.sub(" ", XML_TAG_RE.sub(" ", foot_m.group(0))).strip())[:240] if foot_m else ""
        if md_rows:
            block = "\n".join(md_rows) + (f"\nFootnotes: {foot}" if foot else "")
            rendered.append(block)
    return "\n\n".join(rendered)[:1800]


def extract_pmc_protocol_sections(xml_text: str) -> tuple[str, int | None, str, str]:
    plain = redact_inline_emails(WS_RE.sub(" ", XML_TAG_RE.sub(" ", xml_text)).strip())
    if not plain:
        return "", None, "", ""
    elig_match = re.search(
        r"(?:eligibility|inclusion criteria|participants)[^.]{0,120}\.[\s\S]{0,3800}",
        plain,
        re.IGNORECASE,
    )
    elig_snippet = elig_match.group(0)[:4000] if elig_match else plain[:4000]
    n_match = PMC_SAMPLE_SIZE_RE.search(plain)
    enrollment = int(n_match.group(1)) if n_match else None
    table_md = extract_pmc_tables_markdown(xml_text)
    return elig_snippet, enrollment, plain[:1500], table_md


DEFAULT_LICENSE_LEDGER = Path(__file__).resolve().parents[3] / "docs" / "clinarc" / "license-ledger.json"

# Each training track maps to exactly one license-ledger `source` prefix.
TRACK_LEDGER_SOURCES = {
    "A": "ClinicalTrials.gov",
    "C": "PubMed Central Open Access",
    "D": "UK ISRCTN",
}


def resolve_trainable_tracks(ledger_path: Path) -> dict[str, bool]:
    """Fail-closed: a track trains only when its ledger entry says canTrain == PERMITTED."""
    permitted = {track: False for track in TRACK_LEDGER_SOURCES}
    if not ledger_path.is_file():
        print(f"[License Gate] ledger not found at {ledger_path}; every track is refused.")
        return permitted
    entries = json.loads(ledger_path.read_text(encoding="utf-8")).get("entries", [])
    for track, prefix in TRACK_LEDGER_SOURCES.items():
        matches = [e for e in entries if str(e.get("source", "")).startswith(prefix)]
        status = matches[0].get("canTrain") if len(matches) == 1 else "UNRESOLVED"
        permitted[track] = status == "PERMITTED"
        if not permitted[track]:
            print(f"[License Gate] Track {track} ({prefix}) refused: canTrain={status}")
    return permitted


def process_split(corpus_dir: Path, out_dir: Path, split: str, permitted_tracks: dict[str, bool]) -> int:
    written = 0
    out_path = out_dir / f"sft_{split.replace('-', '_')}.jsonl"
    out_dir.mkdir(parents=True, exist_ok=True)

    with out_path.open("w", encoding="utf-8") as fout:
        # Track A: ClinicalTrials.gov sanitized JSONL
        ctgov_file = corpus_dir / "track-a-ctgov-json" / f"{split}.jsonl"
        if permitted_tracks.get("A") and ctgov_file.exists():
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
                    if summary and len(summary) >= 100 and not THRESHOLD_RE.search(summary) and deterministic_bucket(f"sumempty:{nct_id}", 10) < 2:
                        fout.write(json.dumps({
                            "task": "CA-ELIGIBILITY-005_EXTRACT_EMPTY",
                            "studyId": nct_id,
                            "messages": [
                                {"role": "system", "content": SYSTEM_PROMPT},
                                {"role": "user", "content": f"Extract numeric eligibility thresholds and inequality operators with verbatim sourceQuote anchors from {nct_id}. If none are present, return an empty thresholds array:\n\n{summary[:2500]}"},
                                {"role": "assistant", "content": json.dumps({"ruleId": "CA-ELIGIBILITY-005", "studyId": nct_id, "thresholds": []}, ensure_ascii=False)},
                            ],
                        }, ensure_ascii=False) + "\n")
                        written += 1
                    for sample in build_sample_size_samples(nct_id, enrollment, len(arms), summary):
                        fout.write(json.dumps(sample, ensure_ascii=False) + "\n")
                        written += 1
                    interventions = proto.get("armsInterventionsModule", {}).get("interventions") or []
                    iv_text = redact_inline_emails(" ".join(
                        f"{iv.get('name', '')} {iv.get('description', '')}" for iv in interventions if isinstance(iv, dict)
                    ))
                    for sample in build_dosing_samples(nct_id, iv_text or summary):
                        fout.write(json.dumps(sample, ensure_ascii=False) + "\n")
                        written += 1
                    for sample in build_visit_window_samples(nct_id, f"{summary}\n{iv_text}"):
                        fout.write(json.dumps(sample, ensure_ascii=False) + "\n")
                        written += 1
                    prim_outcomes = proto.get("outcomesModule", {}).get("primaryOutcomes") or []
                    if prim_outcomes and isinstance(prim_outcomes[0], dict):
                        for sample in build_endpoint_samples(
                            nct_id,
                            prim_outcomes[0].get("measure", ""),
                            prim_outcomes[0].get("timeFrame", ""),
                        ):
                            fout.write(json.dumps(sample, ensure_ascii=False) + "\n")
                            written += 1
                    full_a_text = f"{summary}\n{iv_text}"
                    if deterministic_bucket(f"v4a:{nct_id}", 5) == 0:
                        for sample in build_soa_footnote_samples(nct_id, full_a_text):
                            fout.write(json.dumps(sample, ensure_ascii=False) + "\n")
                            written += 1
                    for sample in build_icf_invasive_samples(nct_id, full_a_text):
                        fout.write(json.dumps(sample, ensure_ascii=False) + "\n")
                        written += 1
                    for sample in build_soa_body_freq_samples(nct_id, full_a_text):
                        fout.write(json.dumps(sample, ensure_ascii=False) + "\n")
                        written += 1
                    for sample in build_icf_burden_samples(nct_id, full_a_text):
                        fout.write(json.dumps(sample, ensure_ascii=False) + "\n")
                        written += 1

        # Track C: PMC Open Access CC0/CC-BY full-text study protocols (JATS XML)
        pmc_dir = corpus_dir / "track-c-pmc-oa-cleared"
        pmc_index = pmc_dir / "pmc-protocols-cleared.jsonl"
        if permitted_tracks.get("C") and pmc_index.exists():
            with pmc_index.open("r", encoding="utf-8") as fin:
                for line in fin:
                    if not line.strip():
                        continue
                    row = json.loads(line)
                    if row.get("canTrain") != "PERMITTED":
                        continue
                    pmc_id = row.get("pmcId", "UNKNOWN")
                    if assign_pmc_split(pmc_id) != split:
                        continue
                    xml_rel = row.get("xmlPath") or f"xml/{pmc_id}.xml"
                    xml_file = pmc_dir / xml_rel
                    if not xml_file.exists():
                        continue
                    elig, enrollment, summary, table_md = extract_pmc_protocol_sections(
                        xml_file.read_text(encoding="utf-8", errors="ignore")
                    )
                    for sample in build_eligibility_samples(pmc_id, elig):
                        fout.write(json.dumps(sample, ensure_ascii=False) + "\n")
                        written += 1
                    for sample in build_sample_size_samples(pmc_id, enrollment, None, summary):
                        fout.write(json.dumps(sample, ensure_ascii=False) + "\n")
                        written += 1
                    for sample in build_visit_window_samples(pmc_id, f"{summary}\n{elig}"):
                        fout.write(json.dumps(sample, ensure_ascii=False) + "\n")
                        written += 1
                    for sample in build_dosing_samples(pmc_id, f"{summary}\n{elig}"):
                        fout.write(json.dumps(sample, ensure_ascii=False) + "\n")
                        written += 1
                    for sample in build_soa_footnote_samples(pmc_id, f"{summary}\n{elig}", table_md=table_md):
                        fout.write(json.dumps(sample, ensure_ascii=False) + "\n")
                        written += 1
                    for sample in build_icf_invasive_samples(pmc_id, f"{summary}\n{elig}"):
                        fout.write(json.dumps(sample, ensure_ascii=False) + "\n")
                        written += 1
                    for sample in build_soa_body_freq_samples(pmc_id, f"{summary}\n{elig}", table_md=table_md):
                        fout.write(json.dumps(sample, ensure_ascii=False) + "\n")
                        written += 1
                    for sample in build_icf_burden_samples(pmc_id, f"{summary}\n{elig}"):
                        fout.write(json.dumps(sample, ensure_ascii=False) + "\n")
                        written += 1

        # Track D: UK ISRCTN CC-BY/CC0 JSONL
        isrctn_file = corpus_dir / "track-d-isrctn-cleared" / f"{split}.jsonl"
        if permitted_tracks.get("D") and isrctn_file.exists():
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
                    iv_d = redact_inline_emails(row.get("intervention") or "")
                    for sample in build_dosing_samples(isrctn_id, iv_d or summary):
                        fout.write(json.dumps(sample, ensure_ascii=False) + "\n")
                        written += 1
                    for sample in build_visit_window_samples(isrctn_id, f"{summary}\n{iv_d}"):
                        fout.write(json.dumps(sample, ensure_ascii=False) + "\n")
                        written += 1

    return written



def rebalance_split_records(records: list[dict[str, Any]], split: str, max_per_rule: int = 3500) -> list[dict[str, Any]]:
    """Stratifies all 8 canonical rules so high-frequency rules never drown SoA/ICF rules, and caps EXTRACT_EMPTY at <=12% of EXTRACT."""
    import random
    by_rule: dict[str, list[dict[str, Any]]] = {}
    ext_pos: list[dict[str, Any]] = []
    ext_empty: list[dict[str, Any]] = []

    for r in records:
        t = r.get("task", "")
        if t == "CA-ELIGIBILITY-005_EXTRACT":
            ext_pos.append(r)
        elif t == "CA-ELIGIBILITY-005_EXTRACT_EMPTY":
            ext_empty.append(r)
        else:
            rule_prefix = t.split("_")[0]
            by_rule.setdefault(rule_prefix, []).append(r)

    rng = random.Random(f"v6-balance-{split}")
    balanced: list[dict[str, Any]] = []
    cap = max_per_rule if split == "train" else max(400, max_per_rule // 5)

    for rule_prefix, items in sorted(by_rule.items()):
        rng.shuffle(items)
        balanced.extend(items[:cap])

    rng.shuffle(ext_pos)
    kept_pos = ext_pos[:cap]
    balanced.extend(kept_pos)

    # Strictly cap EXTRACT_EMPTY at 12% of positive EXTRACT so model never collapses to empty arrays!
    empty_cap = max(1, int(len(kept_pos) * 0.12)) if kept_pos else min(20, len(ext_empty))
    rng.shuffle(ext_empty)
    balanced.extend(ext_empty[:empty_cap])

    rng.shuffle(balanced)
    return balanced

def main() -> None:
    parser = argparse.ArgumentParser(description="Build ClinArc-SLM Fact IR SFT JSONL datasets (v6 production-balanced 8-rule)")
    parser.add_argument("--corpus", type=Path, required=True, help="Input directory from clinarc-fetch-training-corpus.mjs")
    parser.add_argument("--out", type=Path, required=True, help="Output directory for sft_*.jsonl")
    parser.add_argument("--balance-rules", action="store_true", default=True, help="Stratify all 8 rules and cap EXTRACT_EMPTY at 12%%")
    parser.add_argument("--max-per-rule", type=int, default=3500, help="Max train samples per rule family when balancing")
    parser.add_argument("--license-ledger", type=Path, default=DEFAULT_LICENSE_LEDGER, help="ClinArc license-ledger.json; tracks without canTrain=PERMITTED are skipped")
    args = parser.parse_args()

    permitted_tracks = resolve_trainable_tracks(args.license_ledger)
    for split in ("train", "val", "blind-test"):
        count = process_split(args.corpus, args.out, split, permitted_tracks)
        if args.balance_rules and count > 0:
            out_path = args.out / f"sft_{split.replace('-', '_')}.jsonl"
            raw_records = [json.loads(line) for line in out_path.read_text(encoding="utf-8").splitlines() if line.strip()]
            balanced = rebalance_split_records(raw_records, split, max_per_rule=args.max_per_rule)
            with out_path.open("w", encoding="utf-8") as fout:
                for rec in balanced:
                    fout.write(json.dumps(rec, ensure_ascii=False) + "\n")
            count = len(balanced)
        print(f"[SFT Builder v6] split={split}: wrote {count} balanced samples -> {args.out}")


if __name__ == "__main__":
    main()
