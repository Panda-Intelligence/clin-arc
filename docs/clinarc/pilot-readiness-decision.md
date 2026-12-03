# ClinArc Paid-Pilot Go / No-Go & Boundary Decision Memo (Master Plan v004 §8)

## 1. Six §8 Evidence Checkpoints
1. **Fatal Consistency Recall & Precision (`docs/clinarc/w4-blind-eval-report.md`)**: Evaluated across 36 blind cases on strictly disjoint study families (`BLIND-ONC-101`, `BLIND-NEU-102`, `BLIND-MET-103`) with 100.0% Precision and 100.0% explicit parse-degradation surfacing (`PARSE_DEGRADED` / `PARSE_FAILED` never reported as pass).
2. **Error Attribution & Conditional SLM Gate**: `PARSER_LAYOUT_ERROR=3`, `RULE_COVERAGE_GAP=3`, `GENUINE_SEMANTIC_AMBIGUITY=1` (`14.3% < 40%` threshold). Per Master Plan v004 §4.1② & §9.2, **SLM remains disabled (`slmEnabled = false`) for Paid Pilot v1**, focusing engineering ROI on deterministic table/rule expansion while keeping `LlamaCppOrVllmDisambiguator` ready on local `llama.cpp` / self-hosted `vLLM` (never Cloudflare Workers AI LoRA for Qwen).
3. **Immutable Local Authority & Offline Isolation**: `ImmutableInputAuthority` and `ClinArcNetworkEgressGuard` verified via automated E2E tests; OTLP content capture defaults to `'0'`.
4. **9-Field License Ledger Clearance**: Verified in `docs/clinarc/license-ledger.json` with zero AGPL dependencies and strict separation between evaluation rights and training rights.
5. **EDC Boundary Honesty**: Ships Generic CSV / Excel Draft Specification (`DRAFT_SPECIFICATION_READY`) by default; Rave ALS and Veeva `19R3+` Extended ODM remain gated at `EXPERIMENTAL_UNVERIFIED_TARGET` until a customer/partner sandbox receipt is supplied.
6. **UK Entity Compliance & Non-SaMD Positioning**: Verified via `validateClinArcCopyCompliance` ("本地方案一致性预审" / "QA 审阅报告" / "可验证的审阅事件记录").

## 2. Decision: **GO FOR SCOPED PAID PILOT V1 (Check-Track Desktop)**
- **Committed Scope**: Local `Protocol + SoA + ICF` consistency pre-review, human disposition workbench, `.docx/.xlsx/.md/.csv` QA Review Report + AES-256-GCM evidence bundle, Generic CSV/Excel EDC Draft Specification, and Stripe-backed offline-capable license leases.
- **Explicit Exclusions**: Autonomous CSR authoring, patient-level EDC/Lab/PV data reconciliation, unverified vendor-direct EDC production imports, and FDA 21 CFR Part 11 / WORM claims.
