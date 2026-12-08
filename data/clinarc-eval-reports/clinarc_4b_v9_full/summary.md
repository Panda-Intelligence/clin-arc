# ClinArc 4B & 35B Objective Evaluation Report

- **Generated (UTC)**: `2026-12-07T00:05:14Z`
- **Decontamination Blocklist**: `4641` train/val IDs (`sha256=08c3893f58169d46...`)
- **Canary Violations**: `0`

## Headline Benchmark Matrix

| Tier / Model | Benchmark | Primary Metric | Score | 95% CI | Clean N (Dropped) | p50 / p95 Latency |
| :--- | :--- | :--- | ---: | :---: | ---: | ---: |
| `4b_llama_server` (clinarc-slm-4b-v9-q8_0) | `ifbench` | `prompt_strict_accuracy` | **28.33%** | [23.5%, 33.7%] | 300 (-0) | 10432 / 86112 ms |
| `4b_llama_server` (clinarc-slm-4b-v9-q8_0) | `lab_bench` | `accuracy` | **22.22%** | [19.6%, 25.0%] | 909 (-0) | 2297 / 27732 ms |
| `4b_llama_server` (clinarc-slm-4b-v9-q8_0) | `clinarc_blind_gate` | `tristate_and_extract_accuracy` | **78.63%** | [76.7%, 80.5%] | 1811 (-0) | 4762 / 13295 ms |
