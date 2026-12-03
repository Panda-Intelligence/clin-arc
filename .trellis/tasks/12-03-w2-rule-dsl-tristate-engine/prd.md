# PRD: W2 — Versioned Rule DSL and Tri-State Consistency Check Engine

## Goal & User Value

Compare anchored clinical facts across `Protocol`, `SoA`, and `ICF` using a deterministic, versioned **Rule DSL + Rule Pack** to surface actionable consistency findings classified strictly into **Conflict / Needs Human Verification / Insufficient Evidence** — giving clinical reviewers explainable, reproducible checks with exact source quotes and zero unattributed LLM guesswork (Master Plan v004 §2, §3, §4.1③, §7 W2, §9.2–§9.4).

## Confirmed Facts

- Master Plan §9.2 & §9.4 require a **self-developed Rule DSL + versioned rule pack** where rule versions are pinned, auditable, and rollbackable without silently altering historical review conclusions.
- Master Plan §4.1③ mandates that checks account for anchor events, time directions (`Day 1 ± 2 days` vs `within 48 hours before dosing`), units, and conditional procedures, recording outputs in **tri-state form** rather than an undifferentiated "finding count".
- Small language models (`Qwen3-8B`) are **disabled by default in the initial MVP** (§9.2: "首发默认不接入"), reserved behind an explicit optional semantic-disambiguation interface for post-baseline verification.

## Requirements

- **REQ-W2B-1 (Deterministic Versioned Rule DSL)**: Define a declarative, JSON/YAML-serializable and schema-validated Rule DSL with semantic version pinning (`rulePackId`, `rulePackVersion`, `sha256`, per-rule `ruleId` and `severity`) so historical sessions retain the exact rule pack version used at execution time.
- **REQ-W2B-2 (Core Protocol / SoA / ICF Consistency Rule Pack v1)**: Ship initial rules covering:
  1. Document version / effective-date mismatch across Protocol cover, running headers, SoA, and ICF;
  2. Visit schedule & timepoint window mismatch (comparing normalized `anchorEvent + direction + offset + tolerance + unit` between Protocol text and SoA columns);
  3. Procedure presence & conditionality mismatch (SoA marks mandatory `X` vs. Protocol text states conditional/optional or omits, and vice versa);
  4. ICF participant impact alignment (visit count, total duration, invasive procedures/blood-draw disclosures in SoA/Protocol vs. ICF);
  5. Inclusion/exclusion & endpoint numeric threshold/unit/operator consistency across Synopsis and Body sections.
- **REQ-W2B-3 (Strict Tri-State Semantics & Evidence Binding)**:
  - Emit `CONFLICT` **only** when both sides parsed cleanly (`PARSED_CLEAN`), share a matched entity/anchor, and deterministically contradict;
  - Emit `NEEDS_HUMAN_VERIFICATION` when anchors differ in reference frame (e.g. `pre-dose hours` vs. `Study Day`), conditional footnotes apply, or lexical matching is ambiguous;
  - Emit `INSUFFICIENT_EVIDENCE` when a required target section is missing or upstream `ParseDiagnostic` flagged `PARSE_DEGRADED` / `PARSE_FAILED`.
  - Every finding must attach dual-side (or single-side missing) verbatim quotes, page/cell locators, document version tokens, and deterministic rationale templates.
- **REQ-W2B-4 (Optional Post-Baseline Disambiguator Interface & Dev Error Ledger)**: Provide a clean plug-in interface (`SemanticDisambiguatorPort`, default `NoopDisambiguator`) for future SLM routing on `NEEDS_HUMAN_VERIFICATION` candidates, and produce an automated FP/FN diagnostic ledger on the `dev` sample set (§7 W2 gate).

## Ordering & Dependencies

- **Upstream**: Requires `12-03-w1-contracts-license-compliance` and `12-03-w2-document-parser-fact-ir`.
- **Downstream Consumers**: Feeds `12-03-w3-human-review-qa-report-export` and `12-03-w4-blind-eval-and-conditional-slm`.

## Acceptance Criteria

- **AC-W2B-1**: Identical input snapshots + identical `rulePackVersion` produce byte-identical `ConsistencyFinding[]` outputs across repeated runs; upgrading a rule pack never mutates stored historical run results.
- **AC-W2B-2**: Unit & fixture tests verify that `Day 1 ± 2 days` vs `within 48 hours before dosing`, footnote-conditional procedures, and `PARSE_DEGRADED` cells never emit false-certainty `CONFLICT` states (routing cleanly to `NEEDS_HUMAN_VERIFICATION` or `INSUFFICIENT_EVIDENCE`).
- **AC-W2B-3**: Dev-set evaluation script outputs a structured error report breaking down TP, FP, FN, and tri-state distribution per rule ID to pass the Week 2 gate.

## Out of Scope

- Bundling or requiring a local SLM runtime to execute Rule Pack v1.
- Patient-level EDC edit checks or lab range reconciliation (§3 deferred).
