#!/usr/bin/env python3
"""
Pillar 1 — ClinArc 4B GBNF Constrained Decoding, Span-Pointer Verbatim Resolver & UCUM Clinical Unit Engine.
"""
from __future__ import annotations

import json
import pathlib
import re
import subprocess
import time
from dataclasses import dataclass
from typing import Any

GRAMMAR_DIR = pathlib.Path(__file__).resolve().parent.parent / "grammars"


@dataclass(frozen=True)
class CanonicalLabValue:
    parameter: str
    raw_value: float
    raw_unit: str
    canonical_value: float
    canonical_unit: str
    conversion_factor: float


class ClinicalUnitHarmonizer:
    """Deterministic UCUM & clinical laboratory unit converter (zero floating guesswork)."""

    PARAM_ALIASES: dict[str, str] = {
        "creatinine": "creatinine",
        "serum creatinine": "creatinine",
        "scr": "creatinine",
        "肌酐": "creatinine",
        "血肌酐": "creatinine",
        "bilirubin": "bilirubin",
        "total bilirubin": "bilirubin",
        "tbil": "bilirubin",
        "总胆红素": "bilirubin",
        "胆红素": "bilirubin",
        "hemoglobin": "hemoglobin",
        "haemoglobin": "hemoglobin",
        "hgb": "hemoglobin",
        "hb": "hemoglobin",
        "血红蛋白": "hemoglobin",
        "glucose": "glucose",
        "fasting glucose": "glucose",
        "血糖": "glucose",
        "anc": "anc",
        "absolute neutrophil count": "anc",
        "中性粒细胞绝对值": "anc",
        "platelets": "platelets",
        "platelet count": "platelets",
        "plt": "platelets",
        "血小板": "platelets",
        "albumin": "albumin",
        "serum albumin": "albumin",
        "白蛋白": "albumin",
        "ast": "transaminases",
        "alt": "transaminases",
        "ast/alt": "transaminases",
        "transaminases": "transaminases",
        "aminotransferases": "transaminases",
        "转氨酶": "transaminases",
        "egfr": "egfr",
        "crcl": "crcl",
        "creatinine clearance": "crcl",
    }

    CONVERSIONS: dict[tuple[str, str], tuple[str, float]] = {
        ("creatinine", "mg/dl"): ("mg/dL", 1.0),
        ("creatinine", "umol/l"): ("mg/dL", 1.0 / 88.42),
        ("creatinine", "μmol/l"): ("mg/dL", 1.0 / 88.42),
        ("creatinine", "mcmol/l"): ("mg/dL", 1.0 / 88.42),
        ("creatinine", "x uln"): ("x ULN", 1.0),
        ("bilirubin", "mg/dl"): ("mg/dL", 1.0),
        ("bilirubin", "umol/l"): ("mg/dL", 1.0 / 17.104),
        ("bilirubin", "μmol/l"): ("mg/dL", 1.0 / 17.104),
        ("bilirubin", "x uln"): ("x ULN", 1.0),
        ("hemoglobin", "g/dl"): ("g/dL", 1.0),
        ("hemoglobin", "g/l"): ("g/dL", 0.1),
        ("hemoglobin", "mmol/l"): ("g/dL", 1.6113),
        ("glucose", "mg/dl"): ("mg/dL", 1.0),
        ("glucose", "mmol/l"): ("mg/dL", 18.016),
        ("albumin", "g/dl"): ("g/dL", 1.0),
        ("albumin", "g/l"): ("g/dL", 0.1),
        ("anc", "/ul"): ("10^9/L", 0.001),
        ("anc", "/μl"): ("10^9/L", 0.001),
        ("anc", "cells/ul"): ("10^9/L", 0.001),
        ("anc", "mm3"): ("10^9/L", 0.001),
        ("anc", "/mm3"): ("10^9/L", 0.001),
        ("anc", "x 10^9/l"): ("10^9/L", 1.0),
        ("anc", "10^9/l"): ("10^9/L", 1.0),
        ("anc", "x 10^3/ul"): ("10^9/L", 1.0),
        ("anc", "k/ul"): ("10^9/L", 1.0),
        ("platelets", "/ul"): ("10^9/L", 0.001),
        ("platelets", "/μl"): ("10^9/L", 0.001),
        ("platelets", "x 10^9/l"): ("10^9/L", 1.0),
        ("platelets", "10^9/l"): ("10^9/L", 1.0),
        ("platelets", "x 10^3/ul"): ("10^9/L", 1.0),
        ("platelets", "k/ul"): ("10^9/L", 1.0),
        ("transaminases", "x uln"): ("x ULN", 1.0),
        ("egfr", "ml/min"): ("mL/min", 1.0),
        ("egfr", "ml/min/1.73m2"): ("mL/min/1.73m2", 1.0),
        ("crcl", "ml/min"): ("mL/min", 1.0),
    }

    @classmethod
    def normalize_unit_token(cls, unit: str) -> str:
        u = unit.strip().lower().replace("×", "x").replace("µ", "μ")
        u = re.sub(r"\s+", " ", u)
        if u in {"uln", "× uln"}:
            return "x uln"
        return u

    @classmethod
    def canonicalize(cls, parameter: str, value: float, unit: str) -> CanonicalLabValue:
        p_key = cls.PARAM_ALIASES.get(parameter.strip().lower(), parameter.strip().lower())
        u_key = cls.normalize_unit_token(unit)
        canon_unit, factor = cls.CONVERSIONS.get((p_key, u_key), (unit.strip(), 1.0))
        return CanonicalLabValue(
            parameter=p_key,
            raw_value=float(value),
            raw_unit=unit.strip(),
            canonical_value=round(float(value) * factor, 4),
            canonical_unit=canon_unit,
            conversion_factor=round(factor, 6),
        )

    @staticmethod
    def cockcroft_gault_crcl(age_years: float, weight_kg: float, scr_mg_dl: float, is_female: bool = False) -> float:
        if scr_mg_dl <= 0:
            raise ValueError("scr_mg_dl must be positive")
        base = ((140.0 - age_years) * weight_kg) / (72.0 * scr_mg_dl)
        return round(base * (0.85 if is_female else 1.0), 2)

    @classmethod
    def compare_thresholds(
        cls,
        left_param: str,
        left_op: str,
        left_val: float,
        left_unit: str,
        right_param: str,
        right_op: str,
        right_val: float,
        right_unit: str,
        rel_tol: float = 0.03,
    ) -> dict[str, Any]:
        lhs = cls.canonicalize(left_param, left_val, left_unit)
        rhs = cls.canonicalize(right_param, right_val, right_unit)
        if lhs.parameter != rhs.parameter or lhs.canonical_unit != rhs.canonical_unit:
            return {
                "comparable": False,
                "status": "NEEDS_HUMAN_VERIFICATION",
                "lhs": lhs.__dict__,
                "rhs": rhs.__dict__,
            }
        denom = max(abs(lhs.canonical_value), abs(rhs.canonical_value), 1e-6)
        rel_diff = abs(lhs.canonical_value - rhs.canonical_value) / denom
        same_op = left_op.strip() == right_op.strip()
        is_same = same_op and (rel_diff <= rel_tol)
        return {
            "comparable": True,
            "status": "NO_CONFLICT" if is_same else "CONFLICT",
            "relative_diff": round(rel_diff, 4),
            "lhs": lhs.__dict__,
            "rhs": rhs.__dict__,
        }


class SpanPointerDocument:
    """
    Indexes raw source text by immutable line IDs (`L001`, `L002`, ...) and slices exact
    verbatim substrings from boundary anchors — guaranteeing 0% quote hallucination or synonym rewrite.
    """

    def __init__(self, source_text: str) -> None:
        self.source_text = source_text
        self.lines: dict[str, str] = {}
        idx = 1
        for raw_ln in source_text.splitlines():
            if not raw_ln.strip():
                continue
            self.lines[f"L{idx:03d}"] = raw_ln
            idx += 1

    def render_numbered_prompt_view(self) -> str:
        return "\n".join(f"[{lid}] {txt}" for lid, txt in self.lines.items())

    def resolve_span(self, line_id: str, start_anchor: str, end_anchor: str, fallback_quote: str = "") -> str:
        target_line = self.lines.get(line_id, "")
        search_spaces = [target_line, self.source_text] if target_line else [self.source_text]
        s_a = (start_anchor or "").strip()
        e_a = (end_anchor or "").strip()
        probe = f"{s_a} {e_a} {fallback_quote}".strip()
        num_m = re.search(
            r"(>=|<=|>|<|≥|≤)\s*\d+(?:\.\d+)?(?:\s*(?:x\s*ULN|ULN|mg/dL|g/dL|mL/min|umol/L|μmol/L|years|/uL|10\^9/L|%))?",
            probe,
            re.IGNORECASE,
        )

        # Evaluate each candidate scope completely (target_line first!) before widening to whole document
        for buf in search_spaces:
            if not buf:
                continue
            if s_a and e_a:
                i_start = buf.find(s_a)
                if i_start < 0:
                    i_start = buf.lower().find(s_a.lower())
                if i_start >= 0:
                    i_end = buf.find(e_a, i_start + len(s_a))
                    if i_end < 0:
                        i_end = buf.lower().find(e_a.lower(), i_start + len(s_a))
                    if i_end >= 0 and (i_end - i_start) <= 180 and "\n" not in buf[i_start : i_end + len(e_a)]:
                        return buf[i_start : i_end + len(e_a)].strip()
            if num_m:
                tail_pat = re.escape(num_m.group(0)).replace(r"\ ", r"\s+")
                clause_re = re.compile(
                    r"([A-Za-z0-9/\u4e00-\u9fff][A-Za-z0-9/\-\s\u4e00-\u9fff]{1,42}?" + tail_pat + r")",
                    re.IGNORECASE,
                )
                for cm in clause_re.finditer(buf):
                    cand = cm.group(1).strip(" ,;:.")
                    # Split on conjunctions like ' or ' / ' and ' so only the atomic clinical phrase is returned
                    parts = re.split(r"\b(?:or|and|with)\b\s+", cand, flags=re.IGNORECASE)
                    cand = parts[-1].strip(" ,;:.")
                    if cand and cand in buf:
                        return cand
            if buf == target_line and target_line:
                return target_line.strip()
        return ""

    def materialize_tristate_finding(self, raw_span_obj: dict[str, Any]) -> dict[str, Any]:
        lq = self.resolve_span(
            str(raw_span_obj.get("leftLine", "")),
            str(raw_span_obj.get("leftStart", "")),
            str(raw_span_obj.get("leftEnd", "")),
            str(raw_span_obj.get("leftQuote", "")),
        )
        rq = self.resolve_span(
            str(raw_span_obj.get("rightLine", "")),
            str(raw_span_obj.get("rightStart", "")),
            str(raw_span_obj.get("rightEnd", "")),
            str(raw_span_obj.get("rightQuote", "")),
        )
        assert lq in self.source_text, f"Span resolver invariant violated for leftQuote: {lq!r}"
        assert rq in self.source_text, f"Span resolver invariant violated for rightQuote: {rq!r}"
        return {
            "ruleId": raw_span_obj["ruleId"],
            "status": raw_span_obj["status"],
            "severity": raw_span_obj["severity"],
            "leftQuote": lq,
            "rightQuote": rq,
            "leftLine": raw_span_obj.get("leftLine"),
            "rightLine": raw_span_obj.get("rightLine"),
            "rationale": raw_span_obj.get("rationale", ""),
        }


def run_local_gbnf_span_inference(
    source_text: str,
    rule_id: str,
    model_gguf: pathlib.Path,
    llama_completion_bin: str = "/opt/homebrew/bin/llama-completion",
    grammar_path: pathlib.Path | None = None,
) -> dict[str, Any]:
    doc = SpanPointerDocument(source_text)
    g_path = grammar_path or (GRAMMAR_DIR / "clinarc_tristate_span.gbnf")
    numbered = doc.render_numbered_prompt_view()

    prompt = (
        "<|im_start|>system\n"
        "You are ClinArc-SLM, a deterministic clinical Fact IR and consistency verifier. Inspect the "
        "line-numbered clinical sections and output JSON with ruleId, status, severity, leftLine, "
        "leftQuote, rightLine, rightQuote, and rationale.\n"
        "<|im_end|>\n"
        f"<|im_start|>user\nCompare sections under {rule_id} and return JSON:\n\n{numbered}<|im_end|>\n"
        "<|im_start|>assistant\n<think>\n\n</think>\n\n"
    )

    t0 = time.perf_counter()
    cmd = [
        llama_completion_bin,
        "-m", str(model_gguf),
        "--grammar-file", str(g_path),
        "-p", prompt,
        "-n", "240",
        "--temp", "0.0",
        "-ngl", "99",
        "--no-display-prompt",
        "--simple-io",
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=90, check=True)
    latency_ms = round((time.perf_counter() - t0) * 1000.0, 1)
    raw_out = proc.stdout.strip()
    m = re.search(r"\{[\s\S]*\}", raw_out)
    if not m:
        raise RuntimeError(f"GBNF output missing JSON object: {raw_out!r}")
    parsed = json.loads(m.group(0))
    res = doc.materialize_tristate_finding(parsed)
    res["latencyMs"] = latency_ms
    return res


def _run_self_tests() -> None:
    c_ok = ClinicalUnitHarmonizer.compare_thresholds(
        "Total bilirubin", ">", 1.5, "mg/dL",
        "总胆红素", ">", 25.65, "μmol/L",
    )
    assert c_ok["status"] == "NO_CONFLICT", c_ok

    c_conf = ClinicalUnitHarmonizer.compare_thresholds(
        "Serum creatinine", ">", 1.5, "mg/dL",
        "creatinine", ">", 177.0, "umol/L",
    )
    assert c_conf["status"] == "CONFLICT" and abs(c_conf["rhs"]["canonical_value"] - 2.0018) < 0.01, c_conf

    crcl = ClinicalUnitHarmonizer.cockcroft_gault_crcl(age_years=65, weight_kg=70, scr_mg_dl=1.4, is_female=True)
    assert abs(crcl - 44.27) < 0.05, crcl

    case6_src = (
        "[PROTOCOL_SYNOPSIS]\n"
        "Section 4.2 Exclusion #4: Total bilirubin > 1.5 x ULN or AST/ALT > 2.5 x ULN are excluded.\n\n"
        "[ELIGIBILITY_CRITERIA]\n"
        "ICF Section 3: Patients with total bilirubin > 2.0 x ULN or transaminases > 3.0 x ULN cannot join."
    )
    doc = SpanPointerDocument(case6_src)
    resolved = doc.materialize_tristate_finding(
        {
            "ruleId": "CA-ELIGIBILITY-005",
            "status": "CONFLICT",
            "severity": "CRITICAL",
            "leftLine": "L002",
            "leftStart": "AST/ALT",
            "leftEnd": "2.5 x ULN",
            "rightLine": "L004",
            "rightStart": "AST/ALT",
            "rightEnd": "> 3.0 x ULN",
            "rationale": "Threshold mismatch between synopsis and ICF.",
        }
    )
    assert resolved["leftQuote"] == "AST/ALT > 2.5 x ULN", resolved
    assert resolved["rightQuote"] == "transaminases > 3.0 x ULN", resolved
    print("PILLAR_1_GBNF_SPAN_UNIT_SELF_TESTS_PASSED")


if __name__ == "__main__":
    _run_self_tests()
