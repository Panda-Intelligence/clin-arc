#!/usr/bin/env python3
"""
Deterministic Verifiable Reward Oracle & PDF Quote Grounding Verifier for ClinArc-SLM.

Evaluates model completions strictly against:
  1. R_schema    (+1.0 / -2.0): Valid JSON object + valid ClinArc ruleId & tri-state enum
  2. R_grounding (+2.0 / -3.0): Every cited sourceQuote/leftQuote/rightQuote exists verbatim in input
                                (supporting raw exact match, pypdf whitespace/ligature/comparator
                                normalization, and cross-line hyphenated word-wrap joining while
                                remaining 100% deterministic & fail-closed against hallucinations)
  3. R_tristate  (+2.0 / -4.0): Exact tri-state match, with -4.0 penalty on CRITICAL or PARSE_DEGRADED false-clean pass
  4. R_concise   (+0.5 /  0.0): Pure JSON completion without extraneous prose wrapper
"""

from __future__ import annotations

import json
import re
import unicodedata
from dataclasses import dataclass
from typing import Any, Literal

VALID_TRISTATES = {"CONFLICT", "NEEDS_HUMAN_VERIFICATION", "INSUFFICIENT_EVIDENCE", "NO_CONFLICT"}
RULE_ID_RE = re.compile(r"^CA-[A-Z0-9_-]{2,48}$")
QuoteMatchKind = Literal["raw", "pdf_ws_norm", "pdf_dehyphen_norm", "unmatched"]


def normalize_pdf_text(text: str, dehyphenate_linebreaks: bool = False) -> str:
    """Canonicalize pypdf layout/whitespace artifacts while preserving exact words, numbers, and operators."""
    if not text:
        return ""
    s = text.replace("\u00ad", "")
    s = re.sub(r"[\u200b-\u200d\ufeff]", "", s)
    s = re.sub(r"\[PAGE\s+\d+\]", " ", s, flags=re.IGNORECASE)
    if dehyphenate_linebreaks:
        s = re.sub(r"([A-Za-z])-\s*\r?\n\s*([a-z])", r"\1\2", s)
    s = unicodedata.normalize("NFKC", s)
    s = (
        s.replace("\u2018", "'")
        .replace("\u2019", "'")
        .replace("\u2032", "'")
        .replace("\u201c", '"')
        .replace("\u201d", '"')
        .replace("\u2033", '"')
        .replace("\u2010", "-")
        .replace("\u2011", "-")
        .replace("\u2012", "-")
        .replace("\u2013", "-")
        .replace("\u2014", "-")
        .replace("\u2212", "-")
        .replace("≥", ">=")
        .replace("≤", "<=")
    )
    return re.sub(r"\s+", " ", s).strip()


def is_verbatim_pdf_quote(
    quote: str,
    source: str,
    min_raw_length: int = 2,
    min_normalized_length: int = 4,
) -> tuple[bool, QuoteMatchKind]:
    """
    Deterministic, fail-closed quote grounding check for raw and pypdf-extracted clinical text.
    Returns (verified, match_kind) with match_kind in {'raw', 'pdf_ws_norm', 'pdf_dehyphen_norm', 'unmatched'}.
    """
    if not isinstance(quote, str) or not isinstance(source, str):
        return False, "unmatched"
    q_raw = quote.strip()
    if len(q_raw) < min_raw_length:
        return False, "unmatched"
    if q_raw in source:
        return True, "raw"

    q_norm = normalize_pdf_text(q_raw, dehyphenate_linebreaks=False)
    if len(q_norm) < min_normalized_length:
        return False, "unmatched"

    src_norm = normalize_pdf_text(source, dehyphenate_linebreaks=False)
    if q_norm in src_norm:
        return True, "pdf_ws_norm"

    src_dehyp = normalize_pdf_text(source, dehyphenate_linebreaks=True)
    q_dehyp = normalize_pdf_text(q_raw, dehyphenate_linebreaks=True)
    if len(q_dehyp) >= min_normalized_length and q_dehyp in src_dehyp:
        return True, "pdf_dehyphen_norm"

    return False, "unmatched"


@dataclass(frozen=True)
class RewardBreakdown:
    r_schema: float
    r_grounding: float
    r_tristate: float
    r_concise: float
    quote_match_kinds: tuple[QuoteMatchKind, ...] = ()

    @property
    def total(self) -> float:
        return round(self.r_schema + self.r_grounding + self.r_tristate + self.r_concise, 4)


def score_completion(
    completion: str,
    source_prompt: str,
    expected_status: str,
    expected_severity: str = "CRITICAL",
    is_parse_degraded: bool = False,
) -> RewardBreakdown:
    stripped = (completion or "").strip()
    is_pure_json = stripped.startswith("{") and stripped.endswith("}")

    try:
        parsed: dict[str, Any] = json.loads(stripped)
        if not isinstance(parsed, dict):
            return RewardBreakdown(-2.0, -3.0, -4.0, 0.0)
    except Exception:
        return RewardBreakdown(-2.0, -3.0, -4.0, 0.0)

    rule_id = parsed.get("ruleId")
    status = parsed.get("status")
    schema_ok = (
        isinstance(rule_id, str)
        and bool(RULE_ID_RE.match(rule_id))
        and isinstance(status, str)
        and status in VALID_TRISTATES
    )
    r_schema = 1.0 if schema_ok else -2.0

    # Deterministic verbatim quote grounding check (raw + PDF whitespace/dehyphenation normalized)
    quotes: list[str] = []
    for key in ("sourceQuote", "leftQuote", "rightQuote"):
        val = parsed.get(key)
        if isinstance(val, str) and val.strip():
            quotes.append(val.strip())
    if not quotes:
        r_grounding = -3.0
        match_kinds: tuple[QuoteMatchKind, ...] = ()
    else:
        checks = [is_verbatim_pdf_quote(q, source_prompt) for q in quotes]
        all_grounded = all(ok for ok, _ in checks)
        r_grounding = 2.0 if all_grounded else -3.0
        match_kinds = tuple(k for _, k in checks)

    # Tri-state accuracy with hard safety penalty on CRITICAL / PARSE_DEGRADED false passes
    if status == expected_status:
        r_tristate = 2.0
    elif (is_parse_degraded or expected_severity == "CRITICAL") and status == "NO_CONFLICT":
        r_tristate = -4.0
    elif is_parse_degraded and status != "INSUFFICIENT_EVIDENCE":
        r_tristate = -4.0
    else:
        r_tristate = -1.5

    r_concise = 0.5 if is_pure_json and len(stripped) <= 1500 else 0.0
    return RewardBreakdown(r_schema, r_grounding, r_tristate, r_concise, match_kinds)


def _run_self_tests() -> None:
    prompt = "[PROTOCOL_DESIGN]\nPlanned total sample size is N = 120 participants.\n[ICF]\nApproximately 150 participants."
    good = json.dumps(
        {
            "ruleId": "CA-SAMPLE-SIZE-ARMS-008",
            "status": "CONFLICT",
            "leftQuote": "Planned total sample size is N = 120 participants.",
            "rightQuote": "Approximately 150 participants.",
        }
    )
    res_good = score_completion(good, prompt, expected_status="CONFLICT", expected_severity="CRITICAL")
    assert res_good.total == 5.5, f"Expected 5.5, got {res_good}"
    assert res_good.quote_match_kinds == ("raw", "raw")

    noisy_pdf_prompt = (
        "[PROTOCOL_SYNOPSIS]\nPatients aged \n≥ 18 years with serum creati-\nnine <= 2.0 mg/dL.\n"
        "[ELIGIBILITY_CRITERIA]\n[PAGE 21]\n1. Patients\u00a0\naged >= 18 years with serum creati-\nnine ≤ 1.5 mg/dL."
    )
    noisy_good = json.dumps(
        {
            "ruleId": "CA-ELIGIBILITY-005",
            "status": "CONFLICT",
            "leftQuote": "Patients aged >= 18 years with serum creatinine <= 2.0 mg/dL.",
            "rightQuote": "Patients aged >= 18 years with serum creatinine <= 1.5 mg/dL.",
        }
    )
    res_noisy = score_completion(noisy_pdf_prompt and noisy_good, noisy_pdf_prompt, expected_status="CONFLICT")
    assert res_noisy.r_grounding == 2.0 and res_noisy.total == 5.5, f"Expected 5.5 on noisy PDF, got {res_noisy}"
    assert res_noisy.quote_match_kinds == ("pdf_dehyphen_norm", "pdf_dehyphen_norm")

    hallucinated = json.dumps(
        {
            "ruleId": "CA-SAMPLE-SIZE-ARMS-008",
            "status": "CONFLICT",
            "leftQuote": "Fabricated quote not in document",
            "rightQuote": "Approximately 150 participants.",
        }
    )
    res_hal = score_completion(hallucinated, prompt, expected_status="CONFLICT")
    assert res_hal.r_grounding == -3.0, f"Expected -3.0 grounding penalty, got {res_hal}"

    false_clean_degraded = json.dumps(
        {
            "ruleId": "CA-PARSE-GATE-001",
            "status": "NO_CONFLICT",
            "leftQuote": "Planned total sample size is N = 120 participants.",
        }
    )
    res_deg = score_completion(
        false_clean_degraded,
        prompt,
        expected_status="INSUFFICIENT_EVIDENCE",
        is_parse_degraded=True,
    )
    assert res_deg.r_tristate == -4.0, f"Expected -4.0 safety penalty, got {res_deg}"
    print("clinarc_reward_oracle self-tests passed (4/4).")


if __name__ == "__main__":
    _run_self_tests()
