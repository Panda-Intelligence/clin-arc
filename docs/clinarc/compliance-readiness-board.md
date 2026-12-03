# ClinArc Compliance Readiness Board (Master Plan v004 §6)

## §6.1 U.S. 28 CFR Part 202 (DOJ Bulk Sensitive Data Rule) & BIOSECURE Readiness
- Zero patient-level biospecimen, genomic, or bulk U.S. personal health data is ingested in the Check-Track MVP (document-level Protocol / SoA / ICF pre-review only).
- UK corporate entity (`Panda-Intelligence`) maintains zero covered-person access to customer-local clinical trial documents via local-first execution.

## §6.2 UK GDPR / EU GDPR Cross-Border Transfer & Personnel Boundary
- Customer study documents remain on the customer's local workstation by default.
- Control-plane D1 database pinned to UK/EEA jurisdiction; any external engineering contractors operate solely on synthetic/CC0/CC-BY fixtures with zero access to customer production endpoints.

## §6.3 FDA / MHRA Non-SaMD Copy Redlines
- ClinArc reviews study design document consistency prior to authoring lock; it never diagnoses, treats, or computes patient-specific dosing/eligibility decisions.
- Automated `validateClinArcCopyCompliance` test blocks prohibited SaMD, CSR-generation, WORM, and Part 11 certification claims.

## §6.4 ICO Field-by-Field Data Minimization Matrix
- Billing (`Stripe`): `customer_id`, `subscription_id`, `status`, `current_period_end` (no card PAN stored).
- Telemetry (`MinimalCloudEventPayload`): 5 strict bounded code fields (`schemaVersion`, `eventType`, `ruleId`, `status`, `versionId`), zero PII or study identifiers.

## §6.5 UK UCTA 1977 Liability Cap & PI/Cyber Insurance Checklist
- Terms explicitly frame outputs as human-verified QA review assistance ("本地方案一致性预审 / QA 审阅报告"), maintaining clear UCTA reasonableness with E&O / Tech PI insurance alignment prior to commercial pilot.
