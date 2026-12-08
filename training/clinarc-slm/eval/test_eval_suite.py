#!/usr/bin/env python3
"""Unit & end-to-end tests for ClinArc 4B/35B Objective Evaluation Pipeline."""

from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
import unittest

THIS_DIR = Path(__file__).resolve().parent
REPO_ROOT = THIS_DIR.parents[2]
if str(THIS_DIR.parent) not in sys.path:
    sys.path.insert(0, str(THIS_DIR.parent))

from eval.benchmarks import (  # noqa: E402
    grade_ifbench,
    grade_lab_bench,
    grade_longhealth,
    grade_medhallu,
    grade_trial_panorama,
    load_ifbench_samples,
    load_lab_bench_samples,
    load_longhealth_samples,
    load_medhallu_samples,
    load_trial_panorama_samples,
)
from eval.decontaminate import (  # noqa: E402
    DecontaminationFilter,
    build_clinarc_decontamination_filter,
)
from eval.endpoint_client import strip_thinking_trace  # noqa: E402
from eval.run_eval_suite import (  # noqa: E402
    build_arg_parser,
    build_smoke_fixtures,
    make_smoke_oracle_transport,
    run_suite,
)


class ClinArcEvalSuiteTests(unittest.TestCase):
    def test_real_repo_decontamination_blocks_train_and_spares_unseen(self) -> None:
        if (REPO_ROOT / "data/clinarc-sft/sft_train.jsonl").exists():
            decon = build_clinarc_decontamination_filter(repo_root=REPO_ROOT)
        else:
            with tempfile.TemporaryDirectory() as td:
                sft_dir = Path(td) / "data" / "clinarc-sft"
                sft_dir.mkdir(parents=True, exist_ok=True)
                rows = [{"studyId": "NCT04505254"}] + [
                    {"studyId": f"NCT0000{i:04d}"} for i in range(1, 125)
                ]
                (sft_dir / "sft_train.jsonl").write_text(
                    "\n".join(json.dumps(r) for r in rows) + "\n",
                    encoding="utf-8",
                )
                decon = build_clinarc_decontamination_filter(repo_root=Path(td))
        self.assertGreater(len(decon.blocked_ids), 100)
        self.assertEqual(decon.canary_hits_in_training, [])
        is_contam, reasons = decon.check_record({"nct_id": "NCT04505254", "prompt": "Test"})
        self.assertTrue(is_contam)
        self.assertIn("id_overlap:NCT04505254", reasons)

        clean_contam, _ = decon.check_record({"nct_id": "NCT99999999", "prompt": "Unseen 2026 trial"})
        self.assertFalse(clean_contam)

    def test_strip_thinking_trace(self) -> None:
        raw = "<think>\nLet me check the protocol.\n</think>\nFinal Answer: B"
        self.assertEqual(strip_thinking_trace(raw), "Final Answer: B")

    def test_trial_panorama_decontamination_and_grading(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            fixtures = build_smoke_fixtures(Path(td), contaminated_nct="NCT04505254")
            decon = DecontaminationFilter(blocked_ids={"NCT04505254"})
            samples, stats = load_trial_panorama_samples(
                decon=decon, local_jsonl=fixtures["trial_panorama"]
            )
            self.assertEqual(stats.raw_loaded, 3)
            self.assertEqual(stats.contaminated_dropped, 1)
            self.assertEqual(stats.evaluated_count, 2)

            responses = {
                samples[0].sample_id: "Final Answer: A",
                samples[1].sample_id: '{"sample_size": 220}',
            }
            metrics = grade_trial_panorama(samples, responses)
            self.assertEqual(metrics["primary_score"], 1.0)

    def test_longhealth_labbench_medhallu_ifbench_graders(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            fixtures = build_smoke_fixtures(Path(td))
            decon = DecontaminationFilter()

            lh_samples, _ = load_longhealth_samples(data_path=fixtures["longhealth"])
            # 3 base questions + 2 Task-3 abstention items (q_idx==0 for patient_01 and patient_02)
            self.assertEqual(len(lh_samples), 5)
            lh_resp = {s.sample_id: f"Final Answer: {s.gold['letter']}" for s in lh_samples}
            lh_metrics = grade_longhealth(lh_samples, lh_resp)
            self.assertEqual(lh_metrics["primary_score"], 1.0)
            self.assertEqual(lh_metrics["subtasks"]["task3_missing_evidence_abstention"], 1.0)

            mh_samples, _ = load_medhallu_samples(decon=decon, local_jsonl=fixtures["medhallu"])
            self.assertEqual(len(mh_samples), 2)
            mh_resp = {
                mh_samples[0].sample_id: '{"verdict": "SUPPORTED"}',
                mh_samples[1].sample_id: '{"verdict": "HALLUCINATED"}',
            }
            mh_metrics = grade_medhallu(mh_samples, mh_resp)
            self.assertEqual(mh_metrics["primary_score"], 1.0)
            self.assertEqual(mh_metrics["false_pass_rate"], 0.0)

            lb_samples, _ = load_lab_bench_samples(decon=decon, local_jsonl=fixtures["lab_bench"])
            lb_resp = {
                lb_samples[0].sample_id: f"Final Answer: {lb_samples[0].gold['letter']}",
                lb_samples[1].sample_id: f"Final Answer: {lb_samples[1].gold['abstain_letter']}",
            }
            lb_metrics = grade_lab_bench(lb_samples, lb_resp)
            self.assertEqual(lb_metrics["primary_score"], 0.5)
            self.assertEqual(lb_metrics["precision"], 1.0)
            self.assertEqual(lb_metrics["coverage"], 0.5)

            if_samples, _ = load_ifbench_samples(local_jsonl=fixtures["ifbench"])
            if_resp = {
                if_samples[0].sample_id: '{"phase": "2", "blinded": false}',
                if_samples[1].sample_id: "clinical safety monitoring protects study participants.",
            }
            if_metrics = grade_ifbench(if_samples, if_resp)
            self.assertEqual(if_metrics["primary_score"], 1.0)

    def test_end_to_end_smoke_and_checkpoint_resume(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            out_dir = Path(td) / "report"
            call_counter = {"count": 0}
            base_transport = make_smoke_oracle_transport()

            def counting_transport(cfg, messages, max_tokens, temp, stop):  # type: ignore[no-untyped-def]
                call_counter["count"] += 1
                return base_transport(cfg, messages, max_tokens, temp, stop)

            parser = build_arg_parser()
            args = parser.parse_args(
                [
                    "--repo-root",
                    str(REPO_ROOT),
                    "--out-dir",
                    str(out_dir),
                    "--tier",
                    "both",
                    "--offline-smoke",
                ]
            )
            report1 = run_suite(args, custom_transport=counting_transport)
            first_calls = call_counter["count"]
            self.assertGreater(first_calls, 10)
            self.assertTrue((out_dir / "summary.json").exists())
            self.assertTrue((out_dir / "summary.md").exists())

            for tier_key in ("4b_llama_server", "35b_vllm"):
                for bname, b_out in report1["tiers"][tier_key]["benchmarks"].items():
                    self.assertEqual(
                        b_out["metrics"]["primary_score"],
                        1.0,
                        f"Expected 1.0 on {tier_key}/{bname}, got {b_out['metrics']}",
                    )

            # Re-run on the exact same out_dir -> must resume 100% from JSONL checkpoints (0 new HTTP calls)
            report2 = run_suite(args, custom_transport=counting_transport)
            self.assertEqual(call_counter["count"], first_calls)
            self.assertEqual(
                report2["tiers"]["4b_llama_server"]["benchmarks"]["longhealth"]["performance"]["newly_inferred"],
                0,
            )


if __name__ == "__main__":
    unittest.main()
