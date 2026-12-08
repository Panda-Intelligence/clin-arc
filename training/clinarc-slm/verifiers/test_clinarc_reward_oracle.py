#!/usr/bin/env python3
from __future__ import annotations

import json
import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from clinarc_reward_oracle import is_verbatim_pdf_quote, normalize_pdf_text, score_completion


class TestClinArcPdfQuoteVerifier(unittest.TestCase):
    def test_raw_exact_substring(self) -> None:
        src = "Inclusion Criteria: Male or female patients aged >= 18 years."
        self.assertEqual(is_verbatim_pdf_quote("patients aged >= 18 years", src), (True, "raw"))

    def test_pypdf_whitespace_nbsp_ligature_and_page_markers(self) -> None:
        noisy = (
            "[PAGE 19]\n5.1\u00a0 Inclusion Criteria \n"
            "1. Histologically con\ufb01rmed disease in patients \n"
            "[PAGE 20]\naged\u00a0\n≥ 18 years and ECOG perfor\u00admance status 0\u20131."
        )
        self.assertEqual(
            is_verbatim_pdf_quote("Histologically confirmed disease in patients aged >= 18 years", noisy),
            (True, "pdf_ws_norm"),
        )
        self.assertEqual(
            is_verbatim_pdf_quote("ECOG performance status 0-1", noisy),
            (True, "pdf_ws_norm"),
        )

    def test_cross_line_hyphenated_word_split_vs_compound_hyphen(self) -> None:
        src = "3. Adequate renal function: serum creati-\nnine ≤ 1.5 mg/dL or post-prostatectomy PSA < 0.2 ng/mL."
        self.assertEqual(
            is_verbatim_pdf_quote("serum creatinine <= 1.5 mg/dL", src),
            (True, "pdf_dehyphen_norm"),
        )
        self.assertEqual(
            is_verbatim_pdf_quote("post-prostatectomy PSA < 0.2 ng/mL", src),
            (True, "raw"),
        )

    def test_fail_closed_against_numeric_comparator_and_lexical_hallucinations(self) -> None:
        src = "1. Patients aged \n≥ 18 years with serum creati-\nnine <= 1.5 mg/dL."
        self.assertEqual(is_verbatim_pdf_quote("serum creatinine <= 2.5 mg/dL", src), (False, "unmatched"))
        self.assertEqual(is_verbatim_pdf_quote("Patients aged <= 18 years", src), (False, "unmatched"))
        self.assertEqual(is_verbatim_pdf_quote("plasma creatinine <= 1.5 mg/dL", src), (False, "unmatched"))
        self.assertEqual(is_verbatim_pdf_quote(">=", src), (False, "unmatched"))

    def test_score_completion_rewards_normalized_pdf_quotes_and_penalizes_hallucinations(self) -> None:
        src = "[LEFT]\nPatients aged \n≥ 18 years.\n[RIGHT]\nPatients creati-\nnine <= 1.5 mg/dL."
        valid_comp = json.dumps(
            {
                "ruleId": "CA-ELIGIBILITY-005",
                "status": "CONFLICT",
                "leftQuote": "Patients aged >= 18 years.",
                "rightQuote": "Patients creatinine <= 1.5 mg/dL.",
            }
        )
        bd = score_completion(valid_comp, src, expected_status="CONFLICT")
        self.assertEqual(bd.r_grounding, 2.0)
        self.assertEqual(bd.quote_match_kinds, ("pdf_ws_norm", "pdf_dehyphen_norm"))

        bad_comp = json.dumps(
            {
                "ruleId": "CA-ELIGIBILITY-005",
                "status": "CONFLICT",
                "leftQuote": "Patients aged >= 18 years.",
                "rightQuote": "Patients creatinine <= 2.0 mg/dL.",
            }
        )
        bd_bad = score_completion(bad_comp, src, expected_status="CONFLICT")
        self.assertEqual(bd_bad.r_grounding, -3.0)

    def test_normalize_pdf_text_zero_width_and_spaces(self) -> None:
        self.assertEqual(
            normalize_pdf_text("  ANC\u200b \r\n  ≥   1.5\u00a0x\n10^9/L  "),
            "ANC >= 1.5 x 10^9/L",
        )


if __name__ == "__main__":
    unittest.main()
