# ClinArc commercial validation plan (8 weeks)

## Goal

Move effort from SLM training to the two missing Master Plan §8 evidences, buyer evidence (①) and commercial evidence (⑥). Close the delivery gaps, then make an evidence-backed paid-pilot decision by 2027-02-02.

## Background (review of 2026-12-08)

- The paid pilot has been on HOLD since 2026-12-04 (`docs/clinarc/pilot-readiness-decision.md`). No independent clinical evaluation exists.
- The repo holds no buyer evidence: no interviews, LOIs, design partners or pricing validation.
- After the HOLD, about 28 commits on 12-05 and 12-06 went into 4B/35B SLM training and GPU provisioning. That contradicts the SLM trigger in `eval-protocol.md` §3: the synthetic semantic-ambiguity share is 14%, below the 40% threshold.
- Track A training data (ClinicalTrials.gov) was used while its ledger status is `PENDING_COUNSEL_REVIEW`. Track B sponsor PDFs have no provenance record.
- W12A is still in progress; W12B and W12C are still in planning.

## Phases and child tasks

| Phase | Weeks | Child task | Gate to next phase |
| --- | --- | --- | --- |
| P0 Stop the bleeding | W0 (this week) | `12-08-p0-freeze-slm-spend`, `12-08-p0-data-rights-reconcile`, `12-08-p0-doc-claims-alignment` | Spend frozen; no training track runs without `canTrain=PERMITTED`; docs consistent with HOLD |
| P1 Demand + closeout | W1–W3 | `12-08-p1-buyer-discovery`, `12-08-p1-engineering-closeout`, `12-08-p1-upstream-scope-trim` | ≥ 2 design partners with signed DPA and authorized documents; W12B installer accepted |
| P2 Real evaluation | W3–W6 | `12-08-p2-real-blind-eval` | Frozen results for 30–50 studies with reviewer-time data |
| P3 Decision | W6–W8 | `12-08-p3-paid-pilot-decision` | GO / NO-GO recorded against the pre-registered criteria |

## Constraints

- No new clinical business capability is in scope. The work is validation, evidence and focus.
- The SLM stays disabled in product until P2 meets the eval-protocol trigger.
- All claims follow `pilot-readiness-decision.md`: synthetic or internal metrics are never presented as clinical accuracy.

## Acceptance Criteria

- [ ] Every child task is archived with its acceptance evidence, or blocked with a recorded reason.
- [ ] The P3 decision record cites P1 buyer evidence and P2 evaluation results.
