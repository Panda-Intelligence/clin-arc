#!/usr/bin/env python3
"""Unit tests for ClinArc Next-Gen v2 35B training data, rewards, red-team gate, and HA orchestrator."""
from __future__ import annotations

import json
import pathlib
import sys
import unittest

SLM_ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SLM_ROOT / "data_pipeline"))
sys.path.insert(0, str(SLM_ROOT / "orchestration"))

import clinarc_nextgen_data_and_rewards as ng
import orchestrator_35b_ha as orch


class TestLicenseLedgerEnforcement(unittest.TestCase):
    def test_real_ledger_drops_track_a_and_keeps_cleared_tracks(self) -> None:
        policy = ng.load_license_ledger_policy()
        self.assertFalse(policy["tracks"]["A"])
        self.assertTrue(policy["tracks"]["C"])
        self.assertTrue(policy["tracks"]["D"])
        self.assertTrue(policy["tracks"]["M2"])
        self.assertTrue(policy["tracks"]["M3"])

        rows = [
            {"studyId": "NCT04567890", "task": "CONFLICT"},
            {"studyId": "PMC10987654", "task": "CONFLICT"},
            {"studyId": "ISRCTN12345678", "task": "CLEAN_NEGATIVE"},
            {"studyId": "TRIALPANORAMA-42", "task": "TRACK_M2"},
            {"studyId": "MEDQA-101", "task": "TRACK_M3"},
            {"studyId": "BIOMED-CS-001", "task": "BIOMED"},
        ]
        kept, stats = ng.filter_rows_by_license_ledger(rows, policy, strict=True)
        kept_ids = [r["studyId"] for r in kept]
        self.assertNotIn("NCT04567890", kept_ids)
        self.assertEqual(stats.get("dropped_A"), 1)
        self.assertEqual(len(kept), 5)


class TestNextGenBiomedAndScopeData(unittest.TestCase):
    def test_examples_align_with_production_contract_and_no_repeated_filler(self) -> None:
        inv = ng.load_biomedical_invariants()
        examples = ng.build_nextgen_biomed_and_scope_examples(
            invariants=inv,
            seed=20261210,
            count_per_category=8,
            real_background_snippets=[
                "Section 4.1 Study Design: Randomized, double-blind, placebo-controlled Phase 3 study.",
                "Section 7.2 PK Sampling: Pre-dose trough plasma samples collected on Cycle 1 Day 1 and Cycle 2 Day 1.",
            ],
        )
        self.assertGreaterEqual(len(examples), 40)
        for ex in examples:
            msgs = ex["messages"]
            self.assertEqual(len(msgs), 3)
            user_text = msgs[1]["content"]
            asst_obj = json.loads(msgs[2]["content"])
            self.assertIn("status", asst_obj)
            self.assertIn("ruleId", asst_obj)
            self.assertIn("[LEFT_EXCERPT]", user_text)
            self.assertIn("[RIGHT_EXCERPT]", user_text)
            # Ensure no artificial repeated boilerplate padding like 10x identical filler paragraphs
            self.assertLess(user_text.count("Standard GCP compliance boilerplate"), 2)


class TestAntiRewardHackingScorer(unittest.TestCase):
    def test_penalizes_wrong_rule_id_and_swapped_quotes(self) -> None:
        src = "[LEFT_EXCERPT]\nSerum creatinine <= 1.5 mg/dL required.\n[RIGHT_EXCERPT]\nSerum creatinine <= 2.5 mg/dL permitted."
        good = json.dumps({
            "ruleId": "CA-ELIGIBILITY-005",
            "status": "CONFLICT",
            "leftQuote": "Serum creatinine <= 1.5 mg/dL required.",
            "rightQuote": "Serum creatinine <= 2.5 mg/dL permitted.",
            "rationale": "Threshold mismatch between protocol sections.",
        })
        wrong_rule = json.dumps({
            "ruleId": "CA-TIMING-002",
            "status": "CONFLICT",
            "leftQuote": "Serum creatinine <= 1.5 mg/dL required.",
            "rightQuote": "Serum creatinine <= 2.5 mg/dL permitted.",
            "rationale": "Wrong rule ID.",
        })
        swapped_quotes = json.dumps({
            "ruleId": "CA-ELIGIBILITY-005",
            "status": "CONFLICT",
            "leftQuote": "Serum creatinine <= 2.5 mg/dL permitted.",
            "rightQuote": "Serum creatinine <= 1.5 mg/dL required.",
            "rationale": "Swapped side quotes.",
        })
        s_good = ng.score_nextgen_enterprise_completion(good, src, "TRISTATE", "CONFLICT", expected_rule_id="CA-ELIGIBILITY-005")
        s_wrong_rule = ng.score_nextgen_enterprise_completion(wrong_rule, src, "TRISTATE", "CONFLICT", expected_rule_id="CA-ELIGIBILITY-005")
        s_swapped = ng.score_nextgen_enterprise_completion(swapped_quotes, src, "TRISTATE", "CONFLICT", expected_rule_id="CA-ELIGIBILITY-005")
        self.assertGreater(s_good, 6.0)
        self.assertLess(s_wrong_rule, s_good - 2.0)
        self.assertLess(s_swapped, s_good - 4.0)

    def test_hard_commonsense_fp_and_degraded_penalties(self) -> None:
        src = "[LEFT_EXCERPT]\nCohort enrolls exclusively cisgender males.\n[RIGHT_EXCERPT]\nFemales of childbearing potential require monthly pregnancy testing."
        fp_pred = json.dumps({
            "ruleId": "CA-ELIGIBILITY-005",
            "status": "CONFLICT",
            "leftQuote": "Cohort enrolls exclusively cisgender males.",
            "rightQuote": "Females of childbearing potential require monthly pregnancy testing.",
            "rationale": "False positive.",
        })
        score_fp = ng.score_nextgen_enterprise_completion(
            fp_pred, src, "TRISTATE", "NO_CONFLICT", expected_rule_id="CA-ELIGIBILITY-005", commonsense_sensitive=True
        )
        self.assertLessEqual(score_fp, -5.0)

        deg_pred = json.dumps({
            "ruleId": "CA-SAFETY-009",
            "status": "CONFLICT",
            "leftQuote": "Cohort enrolls exclusively cisgender males.",
            "rightQuote": "Females of childbearing potential require monthly pregnancy testing.",
        })
        score_deg = ng.score_nextgen_enterprise_completion(
            deg_pred, src, "TRISTATE", "INSUFFICIENT_EVIDENCE", is_degraded=True
        )
        self.assertLessEqual(score_deg, -5.0)

    def test_usdm_and_omop_exact_value_verification(self) -> None:
        expected_usdm = {
            "usdmVersion": "4.0.0",
            "studyTitle": "Real Study",
            "arms": [{"name": "Drug A"}],
            "encounters": [{"label": "D1", "isoTiming": "P0D", "windowLowerDays": -3}],
            "eligibility": [{"value": 18, "operator": ">="}],
        }
        fake_usdm = json.dumps({
            "usdmVersion": "4.0.0",
            "studyTitle": "Hallucinated Study",
            "arms": [{"name": "Drug A"}],
            "encounters": [{"label": "D1", "isoTiming": "P0D", "windowLowerDays": -99}],
            "eligibility": [{"value": 65, "operator": "<"}],
        })
        self.assertGreater(
            ng.score_nextgen_enterprise_completion(json.dumps(expected_usdm), "src", "USDM_V4", "USDM_V4", expected_json=expected_usdm),
            5.0,
        )
        self.assertLess(
            ng.score_nextgen_enterprise_completion(fake_usdm, "src", "USDM_V4", "USDM_V4", expected_json=expected_usdm),
            0.0,
        )


class TestHardGrpoFilterAndRedTeamGate(unittest.TestCase):
    def test_filter_hard_grpo_prioritizes_boundary_over_trivial(self) -> None:
        cands = [{"id": f"c{i}"} for i in range(6)]
        pass_rates = [1.0, 0.5, 1.0, 0.0, 0.25, 1.0]
        selected = ng.filter_hard_grpo_candidates(cands, pass_rates=pass_rates, target_count=3)
        self.assertEqual([c["id"] for c in selected], ["c1", "c4", "c3"])

    def test_redteam_gate_passes_perfect_and_blocks_commonsense_fp_or_base_regression(self) -> None:
        cases = ng.build_independent_redteam_eval_set()
        self.assertGreaterEqual(len(cases), 16)
        perfect_preds = [
            json.dumps({
                "ruleId": c["expected_rule_id"],
                "status": c["expected_status"],
                "leftQuote": c["left_excerpt"][:48],
                "rightQuote": c["right_excerpt"][:48],
                "rationale": "Verified.",
            })
            for c in cases
        ]
        ft_rep = ng.evaluate_redteam_predictions(cases, perfect_preds, latencies_sec=[0.8] * len(cases))
        self.assertIsNotNone(ft_rep["clean_false_positive_rate"])
        self.assertEqual(ft_rep["clean_false_positive_rate"], 0.0)
        self.assertEqual(ft_rep["commonsense_violation_rate"], 0.0)
        passed, failures = ng.check_promotion_gate(ft_rep, base_redteam_report=ft_rep)
        self.assertTrue(passed, failures)

        # Flip one commonsense_clean case to CONFLICT -> must fail gate
        bad_preds = list(perfect_preds)
        for idx, c in enumerate(cases):
            if c["category"] == "commonsense_clean":
                bad_preds[idx] = json.dumps({
                    "ruleId": c["expected_rule_id"],
                    "status": "CONFLICT",
                    "leftQuote": c["left_excerpt"][:48],
                    "rightQuote": c["right_excerpt"][:48],
                })
                break
        bad_rep = ng.evaluate_redteam_predictions(cases, bad_preds)
        passed_bad, failures_bad = ng.check_promotion_gate(bad_rep, base_redteam_report=ft_rep)
        self.assertFalse(passed_bad)
        self.assertTrue(len(failures_bad) >= 1)


class TestOrchestratorNextGenControls(unittest.TestCase):
    def test_parse_gpu_specs_and_cli_flags(self) -> None:
        specs = orch.parse_gpu_specs("G4,H100,A100")
        self.assertEqual(specs, [["--gpu", "G4"], ["--gpu", "H100"], ["--gpu", "A100", "--high-mem"]])
        self.assertTrue(orch.is_allowed_hardware_line("clinarc-35b | Hardware: A100 | Shape: High-RAM"))
        self.assertFalse(orch.is_allowed_hardware_line("clinarc-35b | Hardware: A100 | Shape: Standard"))

        args = orch.parse_args(["--gpu-specs", "G4,H100,A100", "--retain-on-done", "--queue-nextgen-v2", "--silence-timeout", "90"])
        self.assertTrue(args.retain_on_done)
        self.assertTrue(args.queue_nextgen_v2)
        self.assertEqual(args.mode, "v1")
        self.assertEqual(args.silence_timeout, 90.0)

    def test_keepalive_detects_preempted_session_even_when_cli_prints_not_found(self) -> None:
        from unittest import mock

        class FakeProc:
            pid = 99999
            def __init__(self, lines, rc=1):
                self.stdout = iter(lines)
                self._rc = rc
            def wait(self, timeout=None):
                return self._rc

        with mock.patch.object(orch.subprocess, "Popen", return_value=FakeProc(["[colab] Session 'clinarc-35b' not found.\n"], rc=1)), \
             mock.patch.object(orch, "probe_session_state", return_value="GONE"), \
             mock.patch.object(orch.time, "sleep", return_value=None):
            outcome, _ = orch.stream_persistent_keepalive(stop_on_done=False)
            self.assertEqual(outcome, "PREEMPTED")

    def test_probe_session_state_distinguishes_unknown_network_error_from_gone(self) -> None:
        from unittest import mock

        with mock.patch.object(orch, "colab_cmd", return_value=(1, "ProxyError: 503 Service Unavailable")):
            self.assertEqual(orch.probe_session_state(), "UNKNOWN")
        with mock.patch.object(orch, "colab_cmd", return_value=(0, "[colab] No active sessions found on server.")):
            self.assertEqual(orch.probe_session_state(), "GONE")
        with mock.patch.object(orch, "colab_cmd", return_value=(0, "[clinarc-35b] Hardware: G4 | Shape: Standard")):
            self.assertEqual(orch.probe_session_state(), "ALIVE")


    def test_resolve_input_device_prefers_input_embeddings_under_cpu_offload(self) -> None:
        import importlib.util

        spec = importlib.util.spec_from_file_location(
            "trainer_07_mod",
            pathlib.Path(__file__).resolve().parent / "07_train_enterprise_qwen4_35b_a3b.py",
        )
        assert spec and spec.loader
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)

        class FakeDev:
            def __init__(self, kind: str) -> None:
                self.type = kind
                self.name = f"{kind}:0" if kind == "cuda" else kind
            def __repr__(self) -> str:
                return self.name

        class FakeParam:
            def __init__(self, dev: FakeDev) -> None:
                self.device = dev

        class FakeEmb:
            def __init__(self, dev: FakeDev) -> None:
                self.weight = FakeParam(dev)

        cpu_dev = FakeDev("cpu")
        cuda_dev = FakeDev("cuda")

        class OffloadedModel:
            def get_input_embeddings(self):
                return FakeEmb(cuda_dev)
            def parameters(self):
                # First parameter is CPU-offloaded ngram embedding; later params are CUDA.
                return iter([FakeParam(cpu_dev), FakeParam(cuda_dev)])

        self.assertIs(mod._resolve_input_device(OffloadedModel()), cuda_dev)

        class FallbackModel:
            def get_input_embeddings(self):
                raise RuntimeError("no emb")
            def parameters(self):
                return iter([FakeParam(cpu_dev), FakeParam(cuda_dev)])

        self.assertIs(mod._resolve_input_device(FallbackModel()), cuda_dev)

        class PatchedVisualOffloadModel:
            @property
            def device(self):
                return next(p.device for p in self.parameters())
            def get_input_embeddings(self):
                return FakeEmb(cuda_dev)
            def parameters(self):
                return iter([FakeParam(cpu_dev), FakeParam(cuda_dev)])

        pm = PatchedVisualOffloadModel()
        self.assertIs(pm.device, cpu_dev)
        mod._patch_model_device_property(pm)
        self.assertIs(pm.device, cuda_dev)

    def test_find_completed_checkpoint_detects_stage1b_completion(self) -> None:
        import importlib.util
        import json
        import tempfile

        spec = importlib.util.spec_from_file_location(
            "trainer_07_mod2",
            pathlib.Path(__file__).resolve().parent / "07_train_enterprise_qwen4_35b_a3b.py",
        )
        assert spec and spec.loader
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)

        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            # Partial checkpoint (< 450) should not count as completed
            c300 = root / "checkpoint-300"
            c300.mkdir()
            (c300 / "adapter_model.safetensors").write_bytes(b"ok")
            (c300 / "trainer_state.json").write_text(json.dumps({"global_step": 300}), encoding="utf-8")
            self.assertIsNone(mod._find_completed_checkpoint(root, 450))

            # Completed checkpoint without adapter file should be skipped
            c500_empty = root / "checkpoint-500"
            c500_empty.mkdir()
            (c500_empty / "trainer_state.json").write_text(json.dumps({"global_step": 500}), encoding="utf-8")
            self.assertIsNone(mod._find_completed_checkpoint(root, 450))

            # Completed checkpoint with adapter weights should be returned
            c450 = root / "checkpoint-450"
            c450.mkdir()
            (c450 / "adapter_model.safetensors").write_bytes(b"ok")
            (c450 / "trainer_state.json").write_text(json.dumps({"global_step": 450}), encoding="utf-8")
            found = mod._find_completed_checkpoint(root, 450)
            self.assertIsNotNone(found)
            assert found is not None
            self.assertEqual(found[0], c450)
            self.assertEqual(found[1], 450)


if __name__ == "__main__":
    unittest.main()
