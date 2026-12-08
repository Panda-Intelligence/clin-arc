# P3 paid pilot GO/NO-GO decision

## Goal

Replace the 2026-12-04 HOLD with a decision based on buyer and evaluation evidence, then complete only the delivery work that a GO requires.

## Decision criteria (pre-registered 2026-12-08)

GO for a scoped paid pilot requires **all** of the following:

1. P2 meets its targets: recall ≥ 95%, false-positive rate ≤ 5%, zero silent degraded pages, reviewer time reduced by ≥ 30%.
2. At least one design partner agrees in writing to a paid pilot at a stated price.
3. Counsel signs off on the UK ToS, DPA and privacy notice (`docs/clinarc/legal/*-draft.md`). The compliance board §6.1–§6.5 has written sign-off.
4. E&O / Tech PI and cyber insurance are bound.

NO-GO / pivot options to evaluate if the criteria fail:

- Recall shortfall driven mainly by parsing → narrow scope to the single best-performing check (for example SoA ↔ Protocol body) and re-run P2.
- Demand weak but documents available → services-led QC offering for CROs using ClinArc internally.
- No partner will share documents → stop the local-first product track.

## Requirements after GO

- R1: Execute `12-04-w12c-cloudflare-staging-validation`: Worker, D1 migrations, R2, licensing lease.
- R2: Signed and notarized installer for the pilot customer's OS; update feed configured (`docs/clinarc/product-resource-configuration.md`).
- R3: Write the pilot SOW with scope, success metrics taken from P2, support terms and price.

## Acceptance Criteria

- [ ] `pilot-readiness-decision.md` updated with the decision and its evidence links.
- [ ] If GO: W12C report, a signed installer and a signed SOW.
