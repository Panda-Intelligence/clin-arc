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

    def test_v3_pharma_supply_zero_overlap_replay_and_composite_reward(self) -> None:
        from clinarc_nextgen_data_and_rewards import score_nextgen_enterprise_completion
        from clinarc_v3_pharma_supply_data import (
            build_replay_augmented_grpo_pool,
            build_v3_independent_redteam_eval_set,
            build_v3_pharma_supply_examples,
            evaluate_v3_three_domain_redteam,
            make_v3_composite_reward_fn,
            partition_sft_grpo_zero_overlap,
            score_v3_three_domain_completion,
        )

        examples = build_v3_pharma_supply_examples(count_per_pillar=16, fetch_live_openfda=False)
        self.assertGreaterEqual(len(examples), 60)
        sft_part, grpo_part, stats = partition_sft_grpo_zero_overlap(examples, grpo_fraction=0.30)
        self.assertEqual(stats["family_overlap"], 0)
        self.assertGreater(stats["sft_rows"], 0)
        self.assertGreater(stats["grpo_rows"], 0)

        anchors = [{"mode": "TRISTATE", "source_text": "a", "expected_status": "CLEAN"} for _ in range(30)]
        mixed = build_replay_augmented_grpo_pool(grpo_part, anchors, replay_ratio=0.15, max_total=20)
        self.assertEqual(len(mixed), 20)
        n_anchors = sum(1 for r in mixed if r["mode"] == "TRISTATE")
        self.assertEqual(n_anchors, 3)

        # Positive grounded v3 completion vs premature <think> leak
        sample = grpo_part[0]
        good = score_v3_three_domain_completion(
            completion=sample["response"],
            source_text=sample["source_text"],
            mode=sample["mode"],
            expected_status=sample["expected_status"],
            expected_numeric=sample.get("expected_numeric"),
            expected_numeric_key=sample.get("expected_numeric_key"),
            expected_root_cause=sample.get("expected_root_cause"),
            rubric_dropout_prob=0.0,
        )
        self.assertTrue(good["exact_match"])
        self.assertGreaterEqual(good["reward"], 4.0)

        leaked = score_v3_three_domain_completion(
            completion="<think>unfinished reasoning without closing tag",
            source_text=sample["source_text"],
            mode=sample["mode"],
            expected_status=sample["expected_status"],
            rubric_dropout_prob=0.0,
        )
        self.assertLessEqual(leaked["reward"], -3.0)

        # Composite reward handles both v3 rows and v2 fallback rows cleanly
        comp_fn = make_v3_composite_reward_fn(
            fallback_v2_scorer=score_nextgen_enterprise_completion,
            rubric_dropout_prob=0.0,
        )
        rewards = comp_fn(
            completions=[
                sample["response"],
                '{"status":"CONFLICT","ruleId":"CA-ELIGIBILITY-001","leftQuote":"Biological males","rightQuote":"pregnancy test","rationale":"conflict"}',
            ],
            source_text=[
                sample["source_text"],
                "[LEFT_EXCERPT]\nBiological males\n[RIGHT_EXCERPT]\npregnancy test",
            ],
            mode=[sample["mode"], "TRISTATE"],
            expected_status=[sample["expected_status"], "CLEAN"],
            expected_rule_id=[sample.get("rule_id", ""), "CA-ELIGIBILITY-001"],
            expected_numeric=[sample.get("expected_numeric"), None],
            expected_numeric_key=[sample.get("expected_numeric_key"), None],
            expected_root_cause=[sample.get("expected_root_cause"), None],
            commonsense_sensitive=[False, True],
        )
        self.assertGreaterEqual(rewards[0], 4.0)
        self.assertLessEqual(rewards[1], -4.0)

        # Independent three-domain red-team holdout structure
        rt_cases = build_v3_independent_redteam_eval_set()
        self.assertEqual(len(rt_cases), 8)
        bad_report = evaluate_v3_three_domain_redteam(["not json"] * len(rt_cases), cases=rt_cases)
        self.assertEqual(bad_report["exact_accuracy"], 0.0)
        self.assertGreater(bad_report["overclaim_errors"], 0)

    def test_v3_lora_target_selection_and_gspo_config(self) -> None:
        import importlib.util
        import torch

        spec = importlib.util.spec_from_file_location(
            "trainer_07_mod_v3",
            pathlib.Path(__file__).resolve().parent / "07_train_enterprise_qwen4_35b_a3b.py",
        )
        assert spec and spec.loader
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)

        class FakeQwen4MoeBlock(torch.nn.Module):
            def __init__(self) -> None:
                super().__init__()
                self.self_attn = torch.nn.ModuleDict(
                    {
                        "q_proj": torch.nn.Linear(4, 4),
                        "k_proj": torch.nn.Linear(4, 4),
                        "v_proj": torch.nn.Linear(4, 4),
                        "o_proj": torch.nn.Linear(4, 4),
                    }
                )
                self.mlp = torch.nn.ModuleDict(
                    {
                        "gate": torch.nn.Linear(4, 4),  # MoE router: MUST remain frozen
                        "shared_expert": torch.nn.ModuleDict(
                            {
                                "gate_proj": torch.nn.Linear(4, 4),
                                "up_proj": torch.nn.Linear(4, 4),
                                "down_proj": torch.nn.Linear(4, 4),
                            }
                        ),
                        "experts": torch.nn.ModuleDict(
                            {
                                "0": torch.nn.ModuleDict(
                                    {
                                        "gate_proj": torch.nn.Linear(4, 4),
                                    }
                                )
                            }
                        ),
                    }
                )
                self.visual = torch.nn.ModuleDict({"q_proj": torch.nn.Linear(4, 4)})

        fake = FakeQwen4MoeBlock()
        v2_targets = mod._select_qwen4_lora_targets(fake, include_shared_expert=False)
        self.assertEqual(v2_targets, ["k_proj", "o_proj", "q_proj", "v_proj"])
        v3_targets = mod._select_qwen4_lora_targets(fake, include_shared_expert=True)
        self.assertIn("shared_expert.gate_proj", v3_targets)
        self.assertIn("shared_expert.up_proj", v3_targets)
        self.assertIn("shared_expert.down_proj", v3_targets)
        self.assertNotIn("gate", v3_targets)
        self.assertNotIn("gate_proj", v3_targets)

        gspo_kw = mod.build_gspo_config_kwargs(
            output_dir="/tmp/gspo",
            allowed_params={
                "output_dir",
                "num_generations",
                "generation_batch_size",
                "per_device_train_batch_size",
                "gradient_accumulation_steps",
                "importance_sampling_level",
                "epsilon",
                "epsilon_high",
                "beta",
                "scale_rewards",
            },
            use_gspo=True,
            nextgen_v2=True,
            bf16_supported=True,
            save_steps=100,
        )
        self.assertEqual(gspo_kw["importance_sampling_level"], "sequence")
        self.assertEqual(gspo_kw["epsilon"], 0.2)
        self.assertEqual(gspo_kw["epsilon_high"], 0.28)
        self.assertEqual(gspo_kw["beta"], 0.03)
        self.assertTrue(gspo_kw["scale_rewards"])
        self.assertEqual(gspo_kw["generation_batch_size"] % gspo_kw["num_generations"], 0)
        self.assertEqual(
            (gspo_kw["per_device_train_batch_size"] * gspo_kw["gradient_accumulation_steps"])
            % gspo_kw["num_generations"],
            0,
        )

    def test_gguf_exporter_fp8_dequant_and_shared_expert_lora_merge(self) -> None:
        import importlib.util
        import json
        import tempfile
        import torch
        from safetensors.torch import load_file, save_file

        spec = importlib.util.spec_from_file_location(
            "gguf_export_mod",
            pathlib.Path(__file__).resolve().parent / "10_export_qwen4_35b_gguf.py",
        )
        assert spec and spec.loader
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)

        # Verify PEFT key normalization works for both attention and shared_expert adapters
        self.assertEqual(
            mod.normalize_peft_base_key("base_model.model.model.language_model.layers.0.mlp.shared_expert.gate_proj.lora_A.weight"),
            ("model.language_model.layers.0.mlp.shared_expert.gate_proj.weight", "A"),
        )

        # Verify block FP8 dequantization + LoRA merge round-trip
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            base_dir = root / "base"
            adapter_dir = root / "adapter"
            merged_dir = root / "merged"
            base_dir.mkdir()
            adapter_dir.mkdir()

            base_w = torch.randn(16, 16, dtype=torch.bfloat16)
            ple_w = torch.randn(8, 8, dtype=torch.bfloat16)
            save_file(
                {"model.language_model.layers.0.mlp.shared_expert.gate_proj.weight": base_w},
                str(base_dir / "model-00001-of-00002.safetensors"),
            )
            save_file(
                {"model.language_model.ngram_embedding.weight": ple_w},
                str(base_dir / "model-00002-of-00002.safetensors"),
            )
            (base_dir / "model.safetensors.index.json").write_text(
                json.dumps(
                    {
                        "metadata": {"total_size": 0},
                        "weight_map": {
                            "model.language_model.layers.0.mlp.shared_expert.gate_proj.weight": "model-00001-of-00002.safetensors",
                            "model.language_model.ngram_embedding.weight": "model-00002-of-00002.safetensors",
                        },
                    }
                ),
                encoding="utf-8",
            )
            (base_dir / "config.json").write_text(json.dumps({"architectures": ["Qwen4MoeForConditionalGeneration"]}), encoding="utf-8")

            lora_a = torch.randn(4, 16, dtype=torch.bfloat16)
            lora_b = torch.randn(16, 4, dtype=torch.bfloat16)
            save_file(
                {
                    "base_model.model.model.language_model.layers.0.mlp.shared_expert.gate_proj.lora_A.weight": lora_a,
                    "base_model.model.model.language_model.layers.0.mlp.shared_expert.gate_proj.lora_B.weight": lora_b,
                },
                str(adapter_dir / "adapter_model.safetensors"),
            )
            (adapter_dir / "adapter_config.json").write_text(
                json.dumps({"r": 4, "lora_alpha": 8}),
                encoding="utf-8",
            )

            stats = mod.merge_lora_into_bf16_shards(base_dir, adapter_dir, merged_dir)
            self.assertEqual(stats["lora_pairs_merged"], 1)
            self.assertTrue((merged_dir / "model-00002-of-00002.safetensors").is_symlink())
            merged_t = load_file(str(merged_dir / "model-00001-of-00002.safetensors"))[
                "model.language_model.layers.0.mlp.shared_expert.gate_proj.weight"
            ]
            expected = (base_w.float() + (lora_b.float() @ lora_a.float()) * 2.0).to(torch.bfloat16)
            self.assertTrue(torch.allclose(merged_t.float(), expected.float(), atol=2e-2))

    def test_orchestrator_supports_nextgen_v3_mode(self) -> None:
        import importlib.util

        orch_path = pathlib.Path(__file__).resolve().parents[1] / "orchestration" / "orchestrator_35b_ha.py"
        spec = importlib.util.spec_from_file_location("orch_35b_mod", orch_path)
        assert spec and spec.loader
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)

        parsed = mod.parse_args(["--mode", "nextgen-v3", "--gpu-only", "G4", "--retain-on-done"])
        self.assertEqual(parsed.mode, "nextgen-v3")
        self.assertEqual(parsed.gpu_only, "G4")
        self.assertTrue(parsed.retain_on_done)
        self.assertIn("--nextgen-v3", mod.REMOTE_BOOT_V3_SH)
        self.assertIn("v3-pharma-trial-supply", mod.REMOTE_BOOT_V3_SH)

    def test_try_pull_remote_completed_adapter_skips_to_stage3(self) -> None:
        import importlib.util
        import json
        import tempfile
        from types import SimpleNamespace
        from unittest import mock

        spec = importlib.util.spec_from_file_location(
            "trainer_07_resume_mod",
            pathlib.Path(__file__).resolve().parent / "07_train_enterprise_qwen4_35b_a3b.py",
        )
        assert spec and spec.loader
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)

        sub = "checkpoints/v3-pharma-trial-supply/grpo-latest"

        class FakeApi:
            def model_info(self, repo_id: str) -> Any:
                return SimpleNamespace(
                    siblings=[
                        SimpleNamespace(rfilename=f"{sub}/adapter_model.safetensors"),
                        SimpleNamespace(rfilename=f"{sub}/trainer_state.json"),
                        SimpleNamespace(rfilename=f"{sub}/training_heartbeat.json"),
                    ]
                )

        with tempfile.TemporaryDirectory() as tmp:
            dest_root = pathlib.Path(tmp) / "grpo"

            def fake_snapshot_download(repo_id: str, repo_type: str, allow_patterns: list[str], local_dir: str, token: str) -> str:
                root = pathlib.Path(local_dir)
                sub_dir = root / sub
                sub_dir.mkdir(parents=True, exist_ok=True)
                (sub_dir / "adapter_model.safetensors").write_bytes(b"fake")
                (sub_dir / "trainer_state.json").write_text(
                    json.dumps({"global_step": 240, "max_steps": 240}), encoding="utf-8"
                )
                (sub_dir / "training_heartbeat.json").write_text(
                    json.dumps({"phase": "GRPO", "global_step": 240}), encoding="utf-8"
                )
                return str(root)

            with mock.patch("huggingface_hub.snapshot_download", side_effect=fake_snapshot_download):
                res = mod.try_pull_remote_completed_adapter(
                    FakeApi(),
                    "PandacatAI/clinarc-slm-35b-a3b-v3",
                    "hf_tok",
                    dest_root,
                    remote_subpath=sub,
                    expected_phase="GRPO",
                    min_steps=240,
                )
                self.assertIsNotNone(res)
                assert res is not None
                self.assertEqual(res[1], 240)
                self.assertEqual(res[0], dest_root / "checkpoint-240")
                self.assertTrue((res[0] / "adapter_model.safetensors").exists())

                # Phase mismatch must be rejected cleanly
                wrong_phase = mod.try_pull_remote_completed_adapter(
                    FakeApi(),
                    "PandacatAI/clinarc-slm-35b-a3b-v3",
                    "hf_tok",
                    pathlib.Path(tmp) / "sft_v9",
                    remote_subpath=sub,
                    expected_phase="SFT_V9",
                    min_steps=400,
                )
                self.assertIsNone(wrong_phase)


if __name__ == "__main__":
    unittest.main()
