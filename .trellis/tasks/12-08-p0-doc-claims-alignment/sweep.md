# Claims sweep (in-repo part, 2026-12-08)

Searched `docs/clinarc/` and `training/clinarc-slm/` for accuracy percentages, "production" and "commercial launch" wording.

| Location | Wording | Disposition |
| --- | --- | --- |
| `docs/clinarc/slm-training-framework-and-plan.md` title | "生产级训练总蓝图" | Changed to "训练蓝图（已冻结的工程研究记录）" |
| same file, §1 table | "100% / 0 FP", "真实长文冲突 3/3" | Kept as history; covered by the evidence-boundary notice at the top |
| same file, §2 "MVP 生产级 RC" / "商业上线签发" | release language | Kept as history under the frozen notice; G1–G4 are reused as P2 targets |
| `training/clinarc-slm/README.md` "Production Ingestion…" heading | internal pipeline name | Covered by the freeze notice at the top |
| `06_train_v6_production.py`, `08_train_4b_v8_full600k.py` docstrings | "Production trainer" | Internal script names; no change |
| `docs/clinarc/eval-protocol.md`, `pilot-readiness-decision.md`, legal drafts | "100% offline", "100% right, title" etc. | Not accuracy claims; no change |

## Remaining (outside the repo, owner action)

- GitHub PR #11 and #22–#27 descriptions ("production roadmap", "enterprise", "all 5 capabilities").
- Any pitch deck, website copy or sales email that cites SLM accuracy.
