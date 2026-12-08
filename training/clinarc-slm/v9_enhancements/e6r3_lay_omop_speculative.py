#!/usr/bin/env python3
"""
Pillar 5 — ICH E6(R3) & EU CTIS Layperson Synopsis / Multilingual ICF Auditor (`CA-ICF-LAY-011`),
OMOP CDM v5.4 Cohort Query Compiler, and 4B->35B Speculative Decoding Synergy Configurator.
"""
from __future__ import annotations

import json
import re
from typing import Any

from .gbnf_span_unit_engine import ClinicalUnitHarmonizer

# Official OMOP CDM v5.4 Standard Concept IDs (Athena / LOINC / SNOMED)
OMOP_CONCEPT_MAP: dict[str, dict[str, Any]] = {
    "age": {"domain": "person", "concept_id": 0, "loinc": "30525-0", "name": "Age at index (years)", "unit_concept_id": 9448},
    "creatinine": {"domain": "measurement", "concept_id": 3016723, "loinc": "2160-0", "name": "Creatinine [Mass/volume] in Serum or Plasma", "unit_concept_id": 8840, "canonical_unit": "mg/dL"},
    "bilirubin": {"domain": "measurement", "concept_id": 3024128, "loinc": "1975-2", "name": "Bilirubin.total [Mass/volume] in Serum or Plasma", "unit_concept_id": 8840, "canonical_unit": "mg/dL"},
    "hemoglobin": {"domain": "measurement", "concept_id": 3000963, "loinc": "718-7", "name": "Hemoglobin [Mass/volume] in Blood", "unit_concept_id": 8713, "canonical_unit": "g/dL"},
    "anc": {"domain": "measurement", "concept_id": 3013650, "loinc": "751-8", "name": "Neutrophils [#/volume] in Blood", "unit_concept_id": 9444, "canonical_unit": "10^9/L"},
    "platelets": {"domain": "measurement", "concept_id": 3024929, "loinc": "777-3", "name": "Platelets [#/volume] in Blood", "unit_concept_id": 9444, "canonical_unit": "10^9/L"},
    "glucose": {"domain": "measurement", "concept_id": 3004501, "loinc": "2345-7", "name": "Glucose [Mass/volume] in Serum or Plasma", "unit_concept_id": 8840, "canonical_unit": "mg/dL"},
    "albumin": {"domain": "measurement", "concept_id": 3024561, "loinc": "1751-7", "name": "Albumin [Mass/volume] in Serum or Plasma", "unit_concept_id": 8713, "canonical_unit": "g/dL"},
    "egfr": {"domain": "measurement", "concept_id": 40771922, "loinc": "62238-1", "name": "Glomerular filtration rate/1.73 sq M.predicted [CKD-EPI]", "unit_concept_id": 8795, "canonical_unit": "mL/min/1.73m2"},
    "transaminases": {"domain": "measurement", "concept_id": 3006923, "loinc": "1742-6", "name": "Alanine aminotransferase [Enzymatic activity/volume] in Serum or Plasma", "unit_concept_id": 0, "canonical_unit": "x ULN"},
}

PROMOTIONAL_PATTERNS: list[tuple[str, str]] = [
    (r"\bsafe\s+and\s+effective\b", "Prohibited pre-approval efficacy/safety guarantee ('safe and effective')"),
    (r"\bproven\s+(?:cure|effective|safe|treatment)\b", "Prohibited unverified claim ('proven cure/effective/safe')"),
    (r"\bguaranteed\s+(?:benefit|cure|recovery|improvement)\b", "Prohibited therapeutic misconception ('guaranteed benefit/cure')"),
    (r"\bno\s+(?:risks?|side\s+effects?)\b", "Prohibited zero-risk statement ('no risks / no side effects')"),
    (r"\bmiracle\s+drug\b|\bbreakthrough\s+cure\b", "Promotional superlative prohibited under EU CTR Annex IV / ICH E6(R3)"),
    (r"保证(?:治愈|有效|康复)|绝对安全|零副作用|完全无风险|特效神药", "违反 ICH E6(R3) 与受试者保护准则的疗效承诺或零风险诱导性表述"),
]


def estimate_readability(text: str) -> dict[str, Any]:
    """Computes Flesch-Kincaid Grade Level (EN) or sentence/jargon complexity score (CJK)."""
    cjk_chars = len(re.findall(r"[\u4e00-\u9fff]", text))
    if cjk_chars > 20:
        sentences = [s.strip() for s in re.split(r"[。！？!?；;\n]+", text) if s.strip()]
        avg_chars_per_sent = round(cjk_chars / max(1, len(sentences)), 1)
        jargon_hits = len(re.findall(r"(?:药代动力学|药效动力学|细胞色素|免疫原性|肾小球滤过率|剂量限制性毒性|置信区间|风险比)", text))
        # Target <= 28 CJK chars/sentence and <= 1 unexplained heavy jargon term per 300 chars
        grade_equiv = round(4.0 + (avg_chars_per_sent / 6.5) + jargon_hits * 1.4, 1)
        return {"language": "zh", "avgCharsPerSentence": avg_chars_per_sent, "unexplainedJargonCount": jargon_hits, "estimatedGradeLevel": grade_equiv}

    words = re.findall(r"[A-Za-z]+", text)
    sentences = [s.strip() for s in re.split(r"[.!?]+", text) if s.strip()]
    if not words:
        return {"language": "en", "estimatedGradeLevel": 0.0}
    syllables = sum(max(1, len(re.findall(r"[aeiouyAEIOUY]+", w))) for w in words)
    w_cnt, s_cnt = len(words), max(1, len(sentences))
    fk_grade = round(0.39 * (w_cnt / s_cnt) + 11.8 * (syllables / w_cnt) - 15.59, 1)
    return {"language": "en", "wordCount": w_cnt, "sentenceCount": s_cnt, "estimatedGradeLevel": max(1.0, fk_grade)}


def audit_e6r3_icf_and_lay_summary(protocol_text: str, participant_doc_text: str, is_lay_summary: bool = True) -> dict[str, Any]:
    """
    Rule `CA-ICF-LAY-011`:
      1. Numerical burden parity: blood draw total volume (mL), total clinic visits, contraception duration (months/days).
      2. Prohibited promotional / coercive claims under ICH E6(R3) & EU CTR §67 / Annex IV.
      3. Plain-language readability gate (<= Grade 8.5 for EU CTIS lay summaries).
    """
    issues: list[dict[str, Any]] = []

    def _extract_metric(txt: str, pat: str) -> tuple[float | None, str]:
        m = re.search(pat, txt, re.IGNORECASE)
        return (float(m.group(1)), m.group(0).strip()) if m else (None, "")

    # 1. Blood draw volume parity (mL)
    p_ml, p_ml_q = _extract_metric(protocol_text, r"(?:total\s+blood\s+(?:volume|drawn?)[^.\n]{0,65}?|总采血量[^。\n]{0,15}?)(\d+(?:\.\d+)?)\s*(?:mL|毫升)")
    i_ml, i_ml_q = _extract_metric(participant_doc_text, r"(?:total\s+blood\s+(?:volume|drawn?)[^.\n]{0,65}?|about\s+|约\s*|总计抽取约?\s*)(\d+(?:\.\d+)?)\s*(?:mL|毫升)")
    if p_ml is not None and i_ml is not None and abs(p_ml - i_ml) > 1.0:
        issues.append({"type": "BLOOD_VOLUME_MISMATCH", "leftQuote": p_ml_q, "rightQuote": i_ml_q, "detail": f"Protocol states {p_ml} mL vs participant document {i_ml} mL."})

    # 2. Clinic visit count parity
    p_vis, p_vis_q = _extract_metric(protocol_text, r"(\d+)\s*(?:scheduled\s+)?(?:clinic\s+visits|study\s+visits|次访视|次医院随访)")
    i_vis, i_vis_q = _extract_metric(participant_doc_text, r"(\d+)\s*(?:clinic\s+visits|study\s+visits|hospital\s+visits|次访视|次医院随访|次到院)")
    if p_vis is not None and i_vis is not None and abs(p_vis - i_vis) >= 1.0:
        issues.append({"type": "VISIT_COUNT_MISMATCH", "leftQuote": p_vis_q, "rightQuote": i_vis_q, "detail": f"Protocol requires {int(p_vis)} visits vs participant document {int(i_vis)} visits."})

    # 3. Contraception duration parity (months)
    p_con, p_con_q = _extract_metric(protocol_text, r"contraception\s+for\s+(?:at\s+least\s+)?(\d+)\s*months|避孕(?:至少)?\s*(\d+)\s*个月")
    if p_con is None:
        m_zh = re.search(r"避孕(?:至少)?\s*(\d+)\s*个月", protocol_text)
        if m_zh:
            p_con, p_con_q = float(m_zh.group(1)), m_zh.group(0)
    m_icon = re.search(r"contraception\s+for\s+(?:at\s+least\s+)?(\d+)\s*months|避孕(?:至少)?\s*(\d+)\s*个月", participant_doc_text, re.IGNORECASE)
    if m_icon:
        i_con = float(m_icon.group(1) or m_icon.group(2))
        i_con_q = m_icon.group(0)
        if p_con is not None and abs(p_con - i_con) >= 1.0:
            issues.append({"type": "CONTRACEPTION_DURATION_MISMATCH", "leftQuote": p_con_q, "rightQuote": i_con_q, "detail": f"Protocol requires {int(p_con)} months contraception vs participant document {int(i_con)} months."})

    # 4. Promotional / coercive language scan
    for pat, reason in PROMOTIONAL_PATTERNS:
        pm = re.search(pat, participant_doc_text, re.IGNORECASE)
        if pm:
            issues.append({"type": "PROMOTIONAL_LANGUAGE", "leftQuote": "ICH E6(R3) / EU CTR Annex IV Non-Promotional Mandate", "rightQuote": pm.group(0), "detail": reason})

    # 5. Readability gate for lay summaries
    readability = estimate_readability(participant_doc_text)
    if is_lay_summary and readability["estimatedGradeLevel"] > 9.0:
        issues.append(
            {
                "type": "EXCESSIVE_READING_COMPLEXITY",
                "leftQuote": "EU CTIS Lay Summary Target <= Grade 8-9",
                "rightQuote": participant_doc_text.strip()[:120],
                "detail": f"Estimated reading grade {readability['estimatedGradeLevel']} exceeds plain-language threshold.",
            }
        )

    if issues:
        has_hard_conflict = any(x["type"] in {"BLOOD_VOLUME_MISMATCH", "VISIT_COUNT_MISMATCH", "CONTRACEPTION_DURATION_MISMATCH", "PROMOTIONAL_LANGUAGE"} for x in issues)
        first = issues[0]
        return {
            "ruleId": "CA-ICF-LAY-011",
            "status": "CONFLICT" if has_hard_conflict else "NEEDS_HUMAN_VERIFICATION",
            "severity": "CRITICAL" if has_hard_conflict else "MAJOR",
            "leftQuote": first["leftQuote"],
            "rightQuote": first["rightQuote"],
            "readability": readability,
            "issues": issues,
            "rationale": "; ".join(i["detail"] for i in issues),
        }
    return {
        "ruleId": "CA-ICF-LAY-011",
        "status": "NO_CONFLICT",
        "severity": "INFO",
        "readability": readability,
        "issues": [],
        "rationale": "Participant document matches protocol numerical burden, is non-promotional, and meets plain-language readability.",
    }


def compile_eligibility_to_omop_cdm(criteria: list[dict[str, Any]], cohort_name: str = "ClinArc_PreScreening_Cohort") -> dict[str, Any]:
    """
    Compiles extracted eligibility thresholds into OMOP CDM v5.4 SQL + JSON Cohort criteria,
    automatically normalizing units via `ClinicalUnitHarmonizer`.
    """
    sql_clauses: list[str] = ["SELECT p.person_id", "FROM cdm.person p"]
    where_clauses: list[str] = ["1 = 1"]
    omop_rules: list[dict[str, Any]] = []

    for idx, c in enumerate(criteria, start=1):
        cat = c.get("category", "INCLUSION").upper()
        raw_param = str(c["parameter"])
        op = str(c["operator"]).strip()
        val = float(c["value"])
        unit = str(c.get("unit", ""))

        canon = ClinicalUnitHarmonizer.canonicalize(raw_param, val, unit)
        meta = OMOP_CONCEPT_MAP.get(canon.parameter)
        if canon.parameter == "age":
            expr = f"(EXTRACT(YEAR FROM CURRENT_DATE) - p.year_of_birth) {op} {int(canon.canonical_value)}"
            where_clauses.append(expr if cat == "INCLUSION" else f"NOT ({expr})")
            omop_rules.append({"index": idx, "category": cat, "domain": "person", "sqlPredicate": expr})
        elif meta and meta["domain"] == "measurement":
            cid = meta["concept_id"]
            if canon.canonical_unit == "x ULN":
                val_expr = f"(m.value_as_number / NULLIF(m.range_high, 0)) {op} {canon.canonical_value}"
            else:
                val_expr = f"m.value_as_number {op} {canon.canonical_value}"
            subq = (
                f"EXISTS (SELECT 1 FROM cdm.measurement m WHERE m.person_id = p.person_id "
                f"AND m.measurement_concept_id = {cid} AND {val_expr})"
            )
            where_clauses.append(subq if cat == "INCLUSION" else f"NOT {subq}")
            omop_rules.append(
                {
                    "index": idx,
                    "category": cat,
                    "domain": "measurement",
                    "measurementConceptId": cid,
                    "loincCode": meta["loinc"],
                    "conceptName": meta["name"],
                    "canonicalOperator": op,
                    "canonicalValue": canon.canonical_value,
                    "canonicalUnit": canon.canonical_unit,
                }
            )

    sql_query = "\n".join(sql_clauses) + "\nWHERE " + "\n  AND ".join(where_clauses) + ";"
    return {
        "omopCdmVersion": "5.4",
        "cohortName": cohort_name,
        "mappedCriteriaCount": len(omop_rules),
        "structuredRules": omop_rules,
        "executableSql": sql_query,
    }


def build_speculative_decoding_configs(
    draft_4b_gguf: str = "/models/clinarc-slm-4b-v8-q8_0.gguf",
    target_35b_gguf: str = "/models/clinarc-slm-35b-a3b-v1-q4_k_m.gguf",
    draft_hf_repo: str = "PandacatAI/clinarc-slm-4b-v8",
    target_hf_repo: str = "PandacatAI/clinarc-slm-35b-a3b-v1",
) -> dict[str, Any]:
    """Generates ready-to-run llama.cpp & vLLM 4B-as-Draft speculative decoding configurations."""
    return {
        "llamaCppCliCommand": [
            "llama-speculative",
            "-m", target_35b_gguf,
            "-md", draft_4b_gguf,
            "--draft-max", "8",
            "--draft-min", "2",
            "--draft-p-min", "0.75",
            "-ngl", "99",
            "-ngld", "99",
            "--ctx-size", "32768",
            "--temp", "0.0",
        ],
        "llamaServerCommand": [
            "llama-server",
            "--host", "127.0.0.1",
            "--port", "18421",
            "-m", target_35b_gguf,
            "-md", draft_4b_gguf,
            "--draft-max", "8",
            "--ctx-size", "32768",
            "-ngl", "99",
            "-ngld", "99",
        ],
        "vllmSpeculativeConfig": {
            "model": target_hf_repo,
            "speculative_config": {
                "model": draft_hf_repo,
                "num_speculative_tokens": 5,
                "draft_tensor_parallel_size": 1,
            },
            "max_model_len": 32768,
            "enable_prefix_caching": True,
        },
    }


if __name__ == "__main__":
    audit = audit_e6r3_icf_and_lay_summary(
        "Protocol Synopsis: Total blood volume drawn across 12 clinic visits is 180 mL. Women of childbearing potential must use contraception for 6 months.",
        "Lay Summary: This proven safe study only needs 8 clinic visits and about 90 mL of blood. Use contraception for 3 months.",
        is_lay_summary=True,
    )
    assert audit["status"] == "CONFLICT" and len(audit["issues"]) >= 4, audit

    omop = compile_eligibility_to_omop_cdm(
        [
            {"category": "INCLUSION", "parameter": "Age", "operator": ">=", "value": 18, "unit": "years"},
            {"category": "EXCLUSION", "parameter": "肌酐", "operator": ">", "value": 132.63, "unit": "μmol/L"},
            {"category": "EXCLUSION", "parameter": "AST/ALT", "operator": ">", "value": 2.5, "unit": "x ULN"},
        ]
    )
    assert omop["mappedCriteriaCount"] == 3 and "3016723" in omop["executableSql"], omop
    spec = build_speculative_decoding_configs()
    assert "-md" in spec["llamaCppCliCommand"]
    print("PILLAR_5_E6R3_LAY_OMOP_SPECULATIVE_SELF_TESTS_PASSED")
