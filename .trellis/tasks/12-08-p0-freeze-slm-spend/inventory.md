# SLM artifact and spend inventory

Compiled on 2026-12-08 from references in `training/clinarc-slm/`. "Contains Track A" is inferred from the dataset lineage in the scripts. Fill in the blank columns from the HF, R2 and Hostinger consoles.

## Local enforcement (done 2026-12-08)

- `training/clinarc-slm/FROZEN` plus `freeze_guard.py`. Every training, auto-chain, keepalive and provisioning entry point exits with code 3 while the marker exists: 12 Python entry points and `hostinger_run_qwen4_35b_10h.sh`. A flat copy without the guard module also refuses (exit 1).
- `03_build_sft_fact_ir.py` refuses Track A by ledger status.
- No orchestrator, keepalive, training or inference process was running on this Mac at 2026-12-08.
- Owner confirmed on 2026-12-08: Hostinger GPU instances are shut down, and all HF repositories below are private.

## Hugging Face repositories

All creation code passes `private=True`. Confirm the actual visibility in the console.

| Repo | Type | Contains Track A | Visibility (verified) | Size | Decision |
| --- | --- | --- | --- | --- | --- |
| PandacatAI/clinarc-training-full | dataset | yes (604k CT.gov ingest) | private (owner, 12-08) | | pending counsel |
| PandacatAI/clinarc-training-cleared | dataset | check | private (owner, 12-08) | | |
| PandacatAI/clinarc-slm-4b-v6 | model | yes (trained on Track A) | private (owner, 12-08) | | pending counsel |
| PandacatAI/clinarc-slm-4b-v7 | model | yes | private (owner, 12-08) | | pending counsel |
| PandacatAI/clinarc-slm-4b-v8 | model | yes | private (owner, 12-08) | | pending counsel |
| PandacatAI/clinarc-slm-4b-v9 | model | yes | private (owner, 12-08) | | pending counsel |
| PandacatAI/clinarc-slm-4b-mvp-rc | model | yes | private (owner, 12-08) | | pending counsel |
| PandacatAI/clinarc-slm-35b-a3b-v1 | model (LoRA) | yes | private (owner, 12-08) | | pending counsel |

## Object storage

| Location | Content | Contains Track B sponsor PDFs | Region | Size | Monthly cost |
| --- | --- | --- | --- | --- | --- |
| s3://clinarc-eval-archive-eu/checkpoints/clinarc-35b/ | 35B checkpoints | no | EU | | |
| R2 corpus snapshot (`run_full_corpus_ingest.py`) | Track A/C/D raw corpus | no | | | |
| R2 "isolated bucket" (SLM plan v7) | ~500 sponsor PDFs, eval-only | **yes**, see `12-08-p0-data-rights-reconcile` | | | |

## Compute

| Provider | Usage seen in repo | Instances still running | Spend to date | Recurring |
| --- | --- | --- | --- | --- |
| Hostinger GPU (RTX PRO 6000 96GB) | 35B dual-phase training, 30s pool sniper | none (owner, 12-08) | | |
| Google Colab (T4/A100/H100) | 4B v6–v9, auto-chainers, keepalives | | | |
| Lambda / 8×H100 | planned in README | | | |

## Owner actions (external accounts; not done by the agent)

1. ~~Hostinger: stop GPU instances~~ done 2026-12-08; still check for a reserved or recurring plan.
2. Colab: stop sessions and cancel Pro+/compute-unit auto-renew if not needed.
3. HF visibility confirmed private 2026-12-08. HF sizes and R2 visibility, sizes and costs; fill in the tables above.
4. Record spend to date in the Compute table.
