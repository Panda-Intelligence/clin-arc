# Implementation Plan: W4 — SME Blind Evaluation Harness and Conditional Qwen3-8B LoRA / Inference Spike

## Ordered Checklist

1. [ ] Create `docs/clinarc/eval-protocol.md` and `scripts/clinarc-blind-eval.mjs` enforcing `dev` vs. `blind-eval` study-family separation, SME blind sheet generation (30–50 findings), and Precision/Recall + time-saved calculation.
2. [ ] Execute Stage 2 SME blind evaluation on the deterministic Check-Track prototype (`NoopDisambiguator` baseline) and classify every FP/FN into parser, rule, or semantic bottleneck buckets.
3. [ ] **Conditional Gate Check (§3, §4.1②, §4.2)**:
   - If `SEMANTIC_DISAMBIGUATION` is NOT a primary bottleneck (or `canTrain: true` pairs are not ready), skip Check-Track LoRA integration and keep SLM disabled for Paid Pilot v1.
   - If gated in (or for the 10–20 synthetic-pair Stage-1 Generative feasibility probe), run `scripts/colab/clinarc_lora_feasibility.py` on Colab T4/L4 and conduct blind SME comparison against the zero-shot base model.
4. [ ] If local/self-hosted SLM is gated in, wire `src/main/clinarc/slm/disambiguator-adapter.ts` (`llama.cpp` / `vLLM`) and re-run device memory/latency benchmarks (`scripts/performance/clinarc-device-baseline.mjs`).
5. [ ] Produce the Week 4 **Paid-Pilot Go/No-Go & Boundary Memo** (`docs/clinarc/pilot-readiness-decision.md`) summarizing the 6 Master Plan §8 evidences, committed scope, explicit exclusions, and support cost per customer.

## Validation Commands

```bash
node scripts/clinarc-blind-eval.mjs --dry-run
npx vitest run src/main/clinarc/
npm run typecheck
npm run lint
```
