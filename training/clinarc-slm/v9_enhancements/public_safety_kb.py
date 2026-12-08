#!/usr/bin/env python3
"""
Pillar 2 — Public-Domain NCI CTCAE v6.0 + NIH DailyMed SPL / FDA RxClass Safety Knowledge Base & Rules 9–10.
"""
from __future__ import annotations

import hashlib
import json
import pathlib
import re
import sqlite3
import subprocess
import xml.etree.ElementTree as ET
import zipfile
from typing import Any

HERE = pathlib.Path(__file__).resolve().parent
SEED_JSON_DEFAULT = HERE / "public_safety_seed_v9.json"
SQLITE_DEFAULT = pathlib.Path("/tmp/clinarc-v9-assets/clinarc_public_safety_v9.sqlite")

CURATED_SPL_INTERACTION_CLASSES: list[dict[str, Any]] = [
    {
        "class_id": "FDASPL-CYP3A4-STRONG-INH",
        "class_name": "Strong CYP3A4 Inhibitors",
        "mechanism": "Cytochrome P450 3A4 Strong Inhibition (AUC >= 5-fold increase)",
        "rxclass_query": "Cytochrome P450 3A4 Inhibitors",
        "canonical_drugs": [
            "itraconazole", "ketoconazole", "posaconazole", "voriconazole",
            "clarithromycin", "telithromycin", "ritonavir", "cobicistat",
            "ceritinib", "idelalisib", "nefazodone", "grapefruit juice",
        ],
        "protocol_requirement": "Must be explicitly prohibited or require >=50% dose reduction in Concomitant Medications when study drug is a sensitive CYP3A4 substrate.",
    },
    {
        "class_id": "FDASPL-CYP3A4-STRONG-IND",
        "class_name": "Strong CYP3A4 Inducers",
        "mechanism": "Cytochrome P450 3A4 Strong Induction (AUC >= 80% decrease, loss of efficacy)",
        "rxclass_query": "Cytochrome P450 3A4 Inducers",
        "canonical_drugs": [
            "rifampin", "rifampicin", "carbamazepine", "phenytoin",
            "phenobarbital", "enzalutamide", "mitotane", "apalutamide",
            "st. john's wort", "hypericum perforatum",
        ],
        "protocol_requirement": "Must be prohibited with >=14-day (or 5 half-lives) pre-enrollment washout in Eligibility & Concomitant Medications.",
    },
    {
        "class_id": "FDASPL-PGP-INH",
        "class_name": "P-Glycoprotein (ABCB1) Inhibitors",
        "mechanism": "Efflux Transporter P-gp Inhibition",
        "rxclass_query": "P-Glycoprotein Inhibitors",
        "canonical_drugs": [
            "cyclosporine", "verapamil", "quinidine", "dronedarone",
            "amiodarone", "ranolazine", "carvedilol", "itraconazole",
        ],
        "protocol_requirement": "Requires explicit concomitant medication guidance or PK monitoring for narrow-therapeutic-index P-gp substrates.",
    },
    {
        "class_id": "FDASPL-QTC-PROLONG",
        "class_name": "Known Torsades de Pointes / QTc-Prolonging Agents",
        "mechanism": "hERG / IKr Potassium Channel Blockade (QTcF prolongation risk)",
        "rxclass_query": "QT Prolongation",
        "canonical_drugs": [
            "amiodarone", "sotalol", "dofetilide", "quinidine", "procainamide",
            "haloperidol", "droperidol", "methadone", "ondansetron", "moxifloxacin",
            "citalopram", "escitalopram", "erythromycin",
        ],
        "protocol_requirement": "If Eligibility excludes QTcF > 450/470/480 ms, Concomitant Medications must restrict known Torsades/QTc-prolonging drugs.",
    },
    {
        "class_id": "FDASPL-LIVE-VACCINE",
        "class_name": "Live Attenuated Vaccines",
        "mechanism": "Viral/Bacterial Replication Risk in Immunomodulated Subjects",
        "rxclass_query": "Vaccines",
        "canonical_drugs": [
            "measles-mumps-rubella vaccine", "mmr", "varicella vaccine",
            "yellow fever vaccine", "live attenuated influenza vaccine",
            "bcg vaccine", "oral polio vaccine", "rotavirus vaccine",
        ],
        "protocol_requirement": "Immunosuppressive / oncology protocols must prohibit live attenuated vaccines within 28-30 days prior to first dose through 90 days post-treatment.",
    },
]


def parse_ctcae_v6_xlsx(xlsx_path: pathlib.Path) -> list[dict[str, str]]:
    ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(xlsx_path) as z:
        sst: list[str] = []
        if "xl/sharedStrings.xml" in z.namelist():
            root = ET.fromstring(z.read("xl/sharedStrings.xml"))
            for si in root.findall("m:si", ns):
                sst.append("".join(t.text or "" for t in si.iter("{http://schemas.openxmlformats.org/spreadsheetml/2006/main}t")))
        sh2 = ET.fromstring(z.read("xl/worksheets/sheet2.xml"))
        rows = sh2.findall(".//m:row", ns)

    terms: list[dict[str, str]] = []
    for r in rows[1:]:
        vals: dict[str, str] = {}
        for c in r.findall("m:c", ns):
            col = "".join(ch for ch in c.attrib.get("r", "") if ch.isalpha())
            t = c.attrib.get("t")
            v_el = c.find("m:v", ns)
            if v_el is not None and v_el.text is not None:
                vals[col] = (sst[int(v_el.text)] if t == "s" else v_el.text).replace("\xa0", " ").strip()
        term_name = vals.get("C", "").strip()
        if not term_name:
            continue
        terms.append(
            {
                "meddra_llt_code": vals.get("A", ""),
                "soc": vals.get("B", ""),
                "term": term_name,
                "grade_1": vals.get("D", "-"),
                "grade_2": vals.get("E", "-"),
                "grade_3": vals.get("F", "-"),
                "grade_4": vals.get("G", "-"),
                "grade_5": vals.get("H", "-"),
                "definition": vals.get("I", "-"),
                "v6_change": vals.get("K", ""),
            }
        )
    return terms


def enrich_rxclass_via_curl(classes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    enriched: list[dict[str, Any]] = []
    rx_base = "https" + "://rxnav.nlm.nih.gov/REST/rxclass"
    for item in classes:
        drugs = {d.strip().lower() for d in item["canonical_drugs"] if d.strip()}
        try:
            p1 = subprocess.run(
                ["curl", "-sSL", "--max-time", "12", "--get", "--data-urlencode", f"className={item['rxclass_query']}", f"{rx_base}/class/byName.json"],
                capture_output=True, text=True, check=False,
            )
            if p1.returncode == 0 and p1.stdout.strip().startswith("{"):
                c_list = json.loads(p1.stdout).get("rxclassMinConceptList", {}).get("rxclassMinConcept", [])
                if c_list:
                    cid = c_list[0]["classId"]
                    p2 = subprocess.run(
                        ["curl", "-sSL", "--max-time", "12", f"{rx_base}/classMembers.json?classId={cid}&relaSource=FDASPL"],
                        capture_output=True, text=True, check=False,
                    )
                    if p2.returncode == 0 and p2.stdout.strip().startswith("{"):
                        members = json.loads(p2.stdout).get("drugMemberGroup", {}).get("drugMember", [])
                        for m in members[:45]:
                            nm = m.get("minConcept", {}).get("name", "").strip().lower()
                            if nm and len(nm) >= 3:
                                drugs.add(nm)
        except Exception:
            pass
        enriched.append({**item, "canonical_drugs": sorted(drugs)})
    return enriched


def build_safety_kb_and_seed(
    ctcae_xlsx: pathlib.Path,
    sqlite_out: pathlib.Path = SQLITE_DEFAULT,
    seed_json_out: pathlib.Path = SEED_JSON_DEFAULT,
) -> dict[str, Any]:
    ctcae_terms = parse_ctcae_v6_xlsx(ctcae_xlsx)
    spl_classes = enrich_rxclass_via_curl(CURATED_SPL_INTERACTION_CLASSES)
    xlsx_sha256 = hashlib.sha256(ctcae_xlsx.read_bytes()).hexdigest()

    key_lab_keywords = (
        "anemia", "neutrophil", "platelet", "thrombocytopenia", "leukocyte", "lymphocyte",
        "alanine aminotransferase", "aspartate aminotransferase", "bilirubin", "creatinine",
        "glomerular filtration", "electrocardiogram qt", "febrile neutropenia", "diarrhea",
        "pneumonitis", "colitis", "cytokine release syndrome", "immune effector", "hypertension",
        "hyperglycemia", "hypokalemia", "hyponatremia", "lipase", "amylase", "troponin",
    )
    compact_ctcae = [t for t in ctcae_terms if any(k in t["term"].lower() for k in key_lab_keywords)]
    seed_payload = {
        "schemaVersion": "clinarc-public-safety-v9",
        "provenance": {
            "ctcae": {
                "version": "CTCAE v6.0 (MedDRA 28.0, published 2025-07-22)",
                "license": "US Government Public Domain (NCI CTEP)",
                "totalOfficialTermsParsed": len(ctcae_terms),
                "sha256": xlsx_sha256,
            },
            "dailymed_spl": {
                "version": "NIH NLM DailyMed / FDASPL RxClass 2026",
                "license": "US Government Public Domain (NIH NLM)",
            },
        },
        "ctcae_v6_priority_terms": compact_ctcae,
        "dailymed_spl_interaction_classes": spl_classes,
    }
    seed_json_out.parent.mkdir(parents=True, exist_ok=True)
    seed_json_out.write_text(json.dumps(seed_payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    sqlite_out.parent.mkdir(parents=True, exist_ok=True)
    if sqlite_out.exists():
        sqlite_out.unlink()
    conn = sqlite3.connect(str(sqlite_out))
    cur = conn.cursor()
    cur.executescript(
        """
        CREATE TABLE ctcae_v6 (
            meddra_llt_code TEXT PRIMARY KEY,
            soc TEXT NOT NULL,
            term TEXT NOT NULL,
            grade_1 TEXT,
            grade_2 TEXT,
            grade_3 TEXT,
            grade_4 TEXT,
            grade_5 TEXT,
            definition TEXT,
            v6_change TEXT
        );
        CREATE INDEX idx_ctcae_term_lower ON ctcae_v6(LOWER(term));
        CREATE TABLE dailymed_spl_classes (
            class_id TEXT PRIMARY KEY,
            class_name TEXT NOT NULL,
            mechanism TEXT NOT NULL,
            protocol_requirement TEXT NOT NULL,
            drugs_json TEXT NOT NULL
        );
        """
    )
    cur.executemany(
        "INSERT OR REPLACE INTO ctcae_v6 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            (
                t["meddra_llt_code"], t["soc"], t["term"],
                t["grade_1"], t["grade_2"], t["grade_3"], t["grade_4"], t["grade_5"],
                t["definition"], t["v6_change"],
            )
            for t in ctcae_terms
        ],
    )
    cur.executemany(
        "INSERT OR REPLACE INTO dailymed_spl_classes VALUES (?, ?, ?, ?, ?)",
        [
            (c["class_id"], c["class_name"], c["mechanism"], c["protocol_requirement"], json.dumps(c["canonical_drugs"]))
            for c in spl_classes
        ],
    )
    conn.commit()
    conn.close()
    return {
        "ctcae_total_terms": len(ctcae_terms),
        "ctcae_priority_seed_terms": len(compact_ctcae),
        "spl_classes": len(spl_classes),
        "total_spl_drugs": sum(len(c["canonical_drugs"]) for c in spl_classes),
        "sqlite_path": str(sqlite_out),
        "seed_json_path": str(seed_json_out),
    }


class PublicSafetyAuditor:
    """Executes deterministic + verbatim-quoted audits for Rules CA-SAFETY-009 & CA-CONMED-010."""

    def __init__(self, seed_json_path: pathlib.Path = SEED_JSON_DEFAULT) -> None:
        self.seed = json.loads(seed_json_path.read_text(encoding="utf-8"))

    def audit_ctcae_dlt_alignment(self, protocol_dlt_section: str) -> dict[str, Any]:
        mismatches: list[dict[str, str]] = []
        grade_uln_re = re.compile(
            r"(?P<quote>Grade\s*(?P<grade>[34])\s+[^.;\n]{0,45}?\b(?P<param>ALT|AST|AST/ALT|bilirubin|total bilirubin)\b[^.;\n]{0,25}?(?:>|>=|≥)\s*(?P<val>\d+(?:\.\d+)?)\s*x?\s*ULN)",
            re.IGNORECASE,
        )
        for m in grade_uln_re.finditer(protocol_dlt_section):
            q = m.group("quote").strip()
            grade = int(m.group("grade"))
            param_l = m.group("param").lower()
            val = float(m.group("val"))
            if "bilirubin" in param_l:
                expected = 3.0 if grade == 3 else 10.0
                term = "Blood bilirubin increased"
            else:
                expected = 5.0 if grade == 3 else 20.0
                term = "Alanine/Aspartate aminotransferase increased"
            if abs(val - expected) > 0.1:
                mismatches.append(
                    {
                        "sourceQuote": q,
                        "ctcaeTerm": term,
                        "statedThreshold": f"Grade {grade} > {val} x ULN",
                        "officialCtcaeV6": f"Grade {grade} > {expected} x ULN",
                    }
                )

        qtc_re = re.compile(
            r"(?P<quote>Grade\s*3\s+[^.;\n]{0,35}?\bQTcF?\b[^.;\n]{0,25}?(?:>|>=|≥)\s*(?P<ms>\d{3})\s*ms)",
            re.IGNORECASE,
        )
        for m in qtc_re.finditer(protocol_dlt_section):
            ms = float(m.group("ms"))
            if ms < 495.0 or ms > 510.0:
                mismatches.append(
                    {
                        "sourceQuote": m.group("quote").strip(),
                        "ctcaeTerm": "Electrocardiogram QT corrected interval prolonged",
                        "statedThreshold": f"Grade 3 >= {int(ms)} ms",
                        "officialCtcaeV6": "Grade 3 >= 501 ms (CTCAE v6.0 MedDRA 28.0)",
                    }
                )

        if mismatches:
            first = mismatches[0]
            return {
                "ruleId": "CA-SAFETY-009",
                "status": "CONFLICT",
                "severity": "CRITICAL",
                "leftQuote": first["sourceQuote"],
                "rightQuote": first["officialCtcaeV6"],
                "mismatches": mismatches,
                "rationale": (
                    f"Protocol DLT/dose-modification text defines {first['statedThreshold']}, which contradicts "
                    f"official NCI CTCAE v6.0 ({first['ctcaeTerm']}: {first['officialCtcaeV6']})."
                ),
            }
        return {
            "ruleId": "CA-SAFETY-009",
            "status": "NO_CONFLICT",
            "severity": "INFO",
            "rationale": "Protocol toxicity grading cutoffs align with NCI CTCAE v6.0 (MedDRA 28.0).",
        }

    def audit_conmed_dailymed_spl(self, investigational_profile_text: str, conmed_section_text: str) -> dict[str, Any]:
        pk_low = investigational_profile_text.lower()
        cm_low = conmed_section_text.lower()
        classes_by_id = {c["class_id"]: c for c in self.seed["dailymed_spl_interaction_classes"]}

        checks = [
            (
                "cyp3a4 substrate" in pk_low or "metabolized primarily by cyp3a4" in pk_low,
                "FDASPL-CYP3A4-STRONG-INH",
                ["cyp3a4 inhibitor", "strong cyp3a4", "itraconazole", "ketoconazole", "clarithromycin", "ritonavir"],
            ),
            (
                "cyp3a4 substrate" in pk_low or "metabolized primarily by cyp3a4" in pk_low,
                "FDASPL-CYP3A4-STRONG-IND",
                ["cyp3a4 inducer", "rifampin", "carbamazepine", "phenytoin", "st. john"],
            ),
            (
                "qtc" in pk_low or "qt prolongation" in pk_low or "torsades" in pk_low,
                "FDASPL-QTC-PROLONG",
                ["qt", "qtc", "torsades", "amiodarone", "sotalol", "ondansetron", "moxifloxacin"],
            ),
            (
                "immunosuppress" in pk_low or "b-cell depletion" in pk_low or "anti-pd-1" in pk_low,
                "FDASPL-LIVE-VACCINE",
                ["live vaccine", "live attenuated", "live-attenuated"],
            ),
        ]

        missing = []
        for triggered, cid, expected_markers in checks:
            if triggered and not any(tok in cm_low for tok in expected_markers):
                cls_obj = classes_by_id[cid]
                missing.append(
                    {
                        "classId": cid,
                        "className": cls_obj["class_name"],
                        "exampleDrugs": cls_obj["canonical_drugs"][:6],
                        "requirement": cls_obj["protocol_requirement"],
                    }
                )

        if missing:
            m0 = missing[0]
            return {
                "ruleId": "CA-CONMED-010",
                "status": "CONFLICT",
                "severity": "CRITICAL",
                "leftQuote": investigational_profile_text.strip().splitlines()[0][:160],
                "rightQuote": conmed_section_text.strip().splitlines()[0][:160],
                "missingClasses": missing,
                "rationale": (
                    f"Study drug profile triggers {m0['className']} liability, but Prohibited Concomitant "
                    f"Medications omits restriction on {', '.join(m0['exampleDrugs'][:4])}."
                ),
            }
        return {
            "ruleId": "CA-CONMED-010",
            "status": "NO_CONFLICT",
            "severity": "INFO",
            "rationale": "Concomitant medication restrictions cover all triggered DailyMed SPL interaction classes.",
        }


if __name__ == "__main__":
    xlsx = pathlib.Path("/tmp/clinarc-v9-assets/ctcae-v6.0.xlsx")
    if xlsx.exists():
        summary = build_safety_kb_and_seed(xlsx)
        print("BUILT_SAFETY_KB:", json.dumps(summary, indent=2))
    auditor = PublicSafetyAuditor()
    r9 = auditor.audit_ctcae_dlt_alignment(
        "Section 6.1 DLT Definition: Any Grade 3 AST/ALT > 3.0 x ULN or Grade 3 QTcF > 470 ms is a DLT."
    )
    assert r9["status"] == "CONFLICT" and len(r9["mismatches"]) == 2, r9
    r10 = auditor.audit_conmed_dailymed_spl(
        "Section 2.3 PK: Compound CA-101 is a sensitive CYP3A4 substrate with QTc prolongation potential.",
        "Section 6.5 Concomitant Therapy: Herbal supplements are discouraged during Cycle 1.",
    )
    assert r10["status"] == "CONFLICT" and len(r10["missingClasses"]) >= 2, r10
    print("PILLAR_2_CTCAE_V6_AND_DAILYMED_SPL_SELF_TESTS_PASSED")
