# ClinArc Paid-Pilot Evidence Status

Updated: 2026-12-04.

## Decision: HOLD pending independent clinical and delivery validation

The previous **GO FOR SCOPED PAID PILOT V1** decision is withdrawn. It relied on a report generated from preconstructed expected/actual states rather than an independent evaluation of clinical documents. That report is now explicitly an evaluator demonstration.

This correction does not discard the implemented local review workflow. It changes what the available evidence can support. Engineering tests and synthetic demonstrations remain useful for development; they do not establish clinical accuracy or customer readiness.

## Evidence checkpoints

| Area | Current evidence and remaining requirement |
| --- | --- |
| Clinical accuracy | The 36-case W4 report demonstrates evaluator arithmetic only. The external corpus runner invokes the document pipeline, but its built-in five-case demo is also synthetic. A licensed, independently annotated corpus and its frozen run results are required. |
| Error attribution and SLM | The W4 error proportions are fixture values, not observed clinical error rates. Keep SLM disabled until actual evaluation supports a separate decision about model use and source rights. |
| Local input authority and network behavior | Focused coordinator tests exercise local input and export boundaries. Whole-installation Electron, inherited backend and process-level network behavior require W12B evidence. A product-profile value or isolated guard test is not whole-runtime verification. |
| Data and software rights | The license ledger records source and dependency decisions. Evaluation, training and redistribution permissions must be assessed for the actual corpus and intended use; a passing ledger check is not a legal clearance. |
| EDC exports | Generic output is a draft specification. Vendor integrations require target-specific, verifiable acceptance; receipt-shaped strings and status labels alone do not establish production compatibility. |
| Delivery and administration | Installed resource paths, complete review reports, identity authorization, billing event recovery and Cloudflare staging must be validated on the implementation intended for the pilot. |
| Product and legal claims | Copy checks can detect disallowed wording. They do not establish regulatory status, compliance certification or readiness of the UK entity's contracts and controls. |

## Intended first-pilot scope

- Local Protocol / SoA / ICF consistency pre-review with explicit parse limitations.
- Human disposition and independently reviewable QA reports with source quotes, locators and version identities.
- Generic EDC draft specifications containing supported source facts.
- Defined license and administration behavior.

## Evidence needed for a new decision

1. Freeze authorized input files, independent study-family partitions, SME annotations, parser/rule versions and exact run results before scoring.
2. Report definite conflicts, requests for human verification, false positives and missed findings separately; include parse failures and uncovered regions.
3. Measure reviewer effort and complete report-delivery time as well as automated finding metrics.
4. Verify the actual installed desktop workflow and the real staging control plane, with failures and untested boundaries recorded.
5. Review the resulting scope and evidence with the responsible clinical reviewer before making a new paid-pilot decision.

Autonomous CSR authoring, patient-level EDC/Lab/PV reconciliation, unverified vendor production imports, and FDA 21 CFR Part 11 / WORM certification claims are outside this scope.

Related records: [W4 evaluator demonstration](w4-blind-eval-report.md), [evaluation protocol](eval-protocol.md), [W11 bounded engineering validation](w11-validation-report.md).
