# ClinArc Incremental Benchmark Ledger

| Completed UTC | Tier | Model | Benchmark | Primary Metric | Score | 95% CI | Clean N (Dropped) | p50/p95 Latency | Wall Sec |
| :--- | :--- | :--- | :--- | :--- | ---: | :---: | ---: | ---: | ---: |
| `2026-12-06T18:44:28Z` | `4b_llama_server` | `clinarc-slm-4b-v9-q8_0` | `ifbench` | `prompt_strict_accuracy` | **28.33%** | [23.5%, 33.7%] | 300 (-0) | 10432/86112 ms | 3109.1s |
| `2026-12-06T19:34:06Z` | `4b_llama_server` | `clinarc-slm-4b-v9-q8_0` | `lab_bench` | `accuracy` | **22.22%** | [19.6%, 25.0%] | 909 (-0) | 2297/27732 ms | 2976.4s |
| `2026-12-06T21:11:32Z` | `4b_llama_server` | `clinarc-slm-4b-v9-q8_0` | `clinarc_blind_gate` | `tristate_and_extract_accuracy` | **78.63%** | [76.7%, 80.5%] | 1811 (-0) | 4762/13295 ms | 5843.6s |
