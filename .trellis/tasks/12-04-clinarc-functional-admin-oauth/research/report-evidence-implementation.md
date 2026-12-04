# Report evidence and public identity implementation

Task: 12-04-clinarc-functional-admin-oauth\
Date: 2026-12-04 (Asia/Shanghai)

## Scope and agent exposure

Desktop/local report generation and persisted review metadata only; no new CLI/MCP business capability. Public product name is ClinArc. Internal repository/package/storage identifiers remain compatible.

## Changes

- DOCX includes each finding summary, remediation, rule identity, review disposition/rationale/actor/time, quotes, imported source revision, SHA-256 and recorded page/section/table/cell/footnote/bounding-box locators.
- XLSX contains linked QA_Review_Report, Evidence, Input_Documents and Review_Events worksheets. Inline-string cells preserve quotes as literal text, including leading formula characters.
- Legacy and partial provenance remains exportable with explicit NOT_RECORDED fields. Missing evidence is not assigned a fabricated source page.
- Optional sourceEvidence/rulePackVersion/rulePackSha256 fields extend review/shared IPC contracts. Clinical coordinator owns their population and imported revision derivation.
- W4 generator and report now explicitly identify synthetic evaluator fixtures, clinicalValidation=false and paidPilotDecisionSupported=false. Previous paid-pilot GO memo is withdrawn pending actual independent evidence.
- Root README now identifies ClinArc, documents supported workflow and bounded validation, links cloud OAuth setup, and retains upstream Open-Science attribution and Apache license link.

## Focused validation after implementation

1. node --test --test-concurrency=2 src/main/clinarc/export/__tests__/ooxml-evidence.node.test.ts src/main/clinarc/parser/__tests__/file-format-and-ooxml.node.test.ts src/main/clinarc/review/__tests__/review-session-and-export.node.test.ts src/main/clinarc/__tests__/ipc-handlers.node.test.ts\
   Result: 8 tests passed, 0 failed, 0 skipped. ZIP parts are opened and XML parsed; findings, both source quotes, location/version/hash fields, reviewer history, partial/legacy provenance and literal formula-like strings are asserted.
2. Scoped ESLint over exporter, new tests, review owner, shared IPC contract and synthetic evaluator script.\
   Result: exit 0.
3. node scripts/clinarc-blind-eval.mts (regenerates owned W4 demonstration file), then --dry-run after formatting.\
   Result: exit 0; explicit synthetic/non-clinical flags present.

Root integration owns full typechecks, lint, module registration and broader regression. The new export test requires owner registration and Node bridge consumer mapping.

## Independent clinical review observations sent to owner

- Reproduced remaining false conflicts for female vs male and prior-treatment vs treatment-naive threshold prose under the same heading. Recommended conservative proof of simple threshold scope; owner is addressing it.
- Reproduced No / N/A / Not scheduled / Optional SoA cells incorrectly parsed as REQUIRED. Recommended explicit negative/optional/unknown handling before source-backed export.
- Legacy persisted reviewOwner findings retain reviewer/time that old workbench findings dropped. Recommended reading authoritative owner findings for OOXML export so known provenance is preserved.

No project commit, push, external deployment or provider authorization was performed by this agent.

## Final review closure

- Added a fourth report regression using the actual coordinator: restore a legacy session whose UI map lacks reviewer metadata while the review owner retains it, then verify DOCX/XLSX preserve the owner reviewer and timestamp. It failed before the owner-state fix and passes afterward.
- Final report/parser/review/IPC focused run: 11/11 pass, zero failures or skips, including source-backed optional/negative/unknown SoA consumer cases added by the clinical owner.
- Independent F1 population-scope and F2 schedule-cell findings were fixed by the clinical owner. Qualified prose now requires human review; explicit negative cells are excluded, optional cells remain optional, unknown marks degrade and prevent EDC export.
- Fixed an additional original-byte provenance defect in file-format-ingest.ts: binary base64 and BOM-stripped parse payloads no longer determine exported file identity. IR, preview and every evidence anchor use SHA-256 of original raw bytes.
- Real DOCX/XLSX/PDF and BOM TXT/CSV tests verify equality with the immutable source lease and require actual nonempty extracted evidence: 2/2 file-format tests passed after this fix. Scoped ESLint for these two files passed with exit 0.
- OAuth independent review inspected the implemented state/PKCE/nonce/JWKS/issuer/audience/tenant/allowlist/session/CSRF flow and Worker admission. Non-JSON 401 invalidation and bounded logout timeout findings were sent to the cloud owner; final source confirms callback-before-JSON and 15-second abort cleanup. Provider application registration and deployed callback validation were not performed.
- All owned source files frozen for parent final type/lint/module/full test validation. No additional source files beyond the one export test were introduced.
