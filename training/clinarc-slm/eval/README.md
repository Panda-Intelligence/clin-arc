# ClinArc 4B (`llama-server`) & 35B (`vLLM`) Objective Evaluation Pipeline

Automated, checkpoint-resumable, zero-leakage evaluation harness covering clinical trials, long-document clinical QA, medical hallucination safety, biomedical research protocols, and general instruction-following constraints.

## Directory Layout

- `decontaminate.py` — Scans ClinArc `train` + `val` corpora (`track-a-ctgov-json`, `track-c-pmc-oa-cleared`, `track-d-isrctn-cleared`, and `data/clinarc-sft/sft_{train,val}.jsonl`) to build a SHA-256 audited registry blocklist (`NCT`, `ISRCTN`, `PMC`, `PMID`, `DOI`) while leaving `blind-test` unblocked.
- `endpoint_client.py` — Unified OpenAI-compatible `/v1/chat/completions` client supporting `llama-server` (4B `q8_0` GGUF) and `vLLM` (35B `FP8`), `<think>` trace stripping, `enable_thinking: false` template injection, exponential backoff, and per-sample JSONL checkpoint resumption.
- `benchmarks.py` — Loaders and deterministic verifiers for:
  1. **LongHealth** (`kbressem/LongHealth`): Task 1 extraction, Task 1 negation, and Task 3 controlled missing-evidence abstention (`Final Answer: F`).
  2. **MedHallu** (`UTAustin-AIHealth/MedHallu`): Balanced factual vs. hallucinated pairs, reporting overall F1, `hard_f1`, `false_pass_rate`, and `not_sure_rate`.
  3. **LAB-Bench** (`futurehouse/lab-bench`): `LitQA2`, `TableQA`, `ProtocolQA`, `SuppQA`, and `DbQA` with official `accuracy`, `precision`, and `coverage` metrics.
  4. **IFBench** (`allenai/IFBench` / Google `IFEval`): Deterministic format/length/schema adherence gate to detect post-training catastrophic forgetting.
  5. **TrialPanorama** (`TrialPanorama/TrialPanorama-benchmark`): Clinical trial screening & design tasks with mandatory pre-inference `NCT`/`ISRCTN`/`PMC` decontamination.
- `run_eval_suite.py` — Master orchestrator producing `summary.json` (with Wilson 95% CIs and p50/p95 latency), `summary.md`, `decontamination_manifest.json`, and baseline A/B delta tables.
- `run_4b_and_35b_eval.sh` — Turnkey CLI launcher (`smoke` | `decon-only` | `4b` | `35b` | `both`).
- `test_eval_suite.py` — Unit and offline end-to-end checkpoint resumption test suite.

## Quick Start

### 1. Run Unit Tests & Zero-GPU Smoke Validation

```bash
python3 training/clinarc-slm/eval/test_eval_suite.py
./training/clinarc-slm/eval/run_4b_and_35b_eval.sh smoke
```

### 2. Audit Training Corpus Decontamination Manifest

```bash
./training/clinarc-slm/eval/run_4b_and_35b_eval.sh decon-only
```

### 3. Evaluate ClinArc 4B (`q8_0` GGUF on `llama-server`)

Start `llama-server` locally with a 16k+ context window (without external GBNF grammar constraints when running public benchmarks):

```bash
llama-server \
  -m ./models/clinarc-slm-4b-v9-q8_0.gguf \
  --port 8080 -c 16384 --parallel 2 -ngl 99 --no-webui
```

Run the 4B evaluation suite:

```bash
LLAMA_PORT=8080 LLAMA_MODEL=auto \
  ./training/clinarc-slm/eval/run_4b_and_35b_eval.sh 4b
```

### 4. Evaluate ClinArc 35B (`Qwen4-35B-A3B` FP8 on `vLLM`) & Compare vs. Base

Expose `vLLM` (locally or via SSH local port-forward from the Hostinger `RTX PRO 6000` node on port `8000`):

```bash
VLLM_PORT=8000 VLLM_MODEL=PandacatAI/clinarc-slm-35b-a3b-v1 \
  COMPARE_REPORT=data/clinarc-eval-reports/base_run/summary.json \
  ./training/clinarc-slm/eval/run_4b_and_35b_eval.sh both
```

Interrupted runs can be resumed by passing the same `OUT_DIR=...`; completed `sample_id` entries in `predictions/<tier>/<benchmark>.jsonl` are reused automatically.
