#!/usr/bin/env python3
from __future__ import annotations

import importlib.util
import json
import pathlib
import tempfile
import unittest

_SPEC = importlib.util.spec_from_file_location(
    "build_sft", pathlib.Path(__file__).resolve().parent / "03_build_sft_fact_ir.py"
)
build_sft = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(build_sft)


def _write_ledger(tmp: pathlib.Path, entries: list[dict]) -> pathlib.Path:
    path = tmp / "ledger.json"
    path.write_text(json.dumps({"entries": entries}), encoding="utf-8")
    return path


class TestLicenseGate(unittest.TestCase):
    def test_repository_ledger_refuses_pending_ctgov(self) -> None:
        tracks = build_sft.resolve_trainable_tracks(build_sft.DEFAULT_LICENSE_LEDGER)
        self.assertEqual(tracks, {"A": False, "C": True, "D": True})

    def test_missing_ledger_refuses_every_track(self) -> None:
        tracks = build_sft.resolve_trainable_tracks(pathlib.Path("/nonexistent/ledger.json"))
        self.assertFalse(any(tracks.values()))

    def test_ambiguous_or_absent_source_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as d:
            ledger = _write_ledger(pathlib.Path(d), [
                {"source": "UK ISRCTN Registry A", "canTrain": "PERMITTED"},
                {"source": "UK ISRCTN Registry B", "canTrain": "PERMITTED"},
            ])
            self.assertEqual(build_sft.resolve_trainable_tracks(ledger), {"A": False, "C": False, "D": False})

    def test_refused_track_emits_no_samples(self) -> None:
        with tempfile.TemporaryDirectory() as d:
            root = pathlib.Path(d)
            ctgov = root / "corpus" / "track-a-ctgov-json"
            ctgov.mkdir(parents=True)
            row = {"nctId": "NCT00000001", "study": {"protocolSection": {
                "eligibilityModule": {"eligibilityCriteria": "Inclusion: age >= 18 years and ECOG <= 1."},
            }}}
            (ctgov / "train.jsonl").write_text(json.dumps(row) + "\n", encoding="utf-8")
            refused = build_sft.process_split(root / "corpus", root / "out", "train", {"A": False})
            self.assertEqual(refused, 0)
            allowed = build_sft.process_split(root / "corpus", root / "out", "train", {"A": True})
            self.assertGreater(allowed, 0)


if __name__ == "__main__":
    unittest.main()
