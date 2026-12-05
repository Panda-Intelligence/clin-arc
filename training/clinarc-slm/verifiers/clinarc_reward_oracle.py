#!/usr/bin/env python3
"""
Deterministic Verifiable Reward Oracle for ClinArc-SLM GRPO / RL Alignment.

Evaluates model completions strictly against:
  1. R_schema    (+1.0 / -2.0): Valid JSON object + valid ClinArc ruleId & tri-state enum
  2. R_grounding (+2.0 / -3.0): Every cited sourceQuote/leftQuote/rightQuote exists verbatim in input
  3. R_tristate  (+2.0 / -4.0): Exact tri-state match, with -4.0 penalty on CRITICAL or PARSE_DEGRADED false-clean pass
  4. R_concise   (+0.5 /  0.0): Pure JSON completion without extraneous prose wrapper
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any

VALID_TRISTATES = {"CONFLICT", "NEEDS_HUMAN_VERIFICATION", "INSUFFICIENT_EVIDENCE", "NO_CONFLICT"}
RULE_ID_RE = re.compile(r"^CA-[A-Z0-9_-]{2,48}$")


@dataclass(frozen=True)
class RewardBreakdown:
    r_schema: float
    r_grounding: float
    r_tristate: float
    r_concise: float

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

    # Verbatim quote grounding check
    quotes: list[str] = []
    for key in ("sourceQuote", "leftQuote", "rightQuote"):
        val = parsed.get(key)
        if isinstance(val, str) and val.strip():
            quotes.append(val.strip())
    if not quotes:
        r_grounding = -3.0
    else:
        all_grounded = all(q in source_prompt for q in quotes)
        r_grounding = 2.0 if all_grounded else -3.0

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
    return RewardBreakdown(r_schema, r_grounding, r_tristate, r_concise)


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
    print("clinarc_reward_oracle self-tests passed (3/3).")


if __name__ == "__main__":
    _run_self_tests()
