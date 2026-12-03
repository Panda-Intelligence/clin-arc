# ClinArc UK GDPR Privacy & ICO Data Minimisation Notice (Draft)

> **COUNSEL & DPO REVIEW DRAFT — NOT EXECUTED LEGAL ADVICE**: Prepared under UK GDPR and the UK Data Protection Act 2018 for review by UK data protection counsel prior to commercial launch.

## 1. Controller Identity & Local-First Privacy Architecture
**Panda-Intelligence Ltd** (England and Wales, "**ClinArc**", "**we**", "**us**") acts as data controller solely for corporate account administration, seat licensing, and minimal aggregate operational telemetry.

**Zero Clinical Document Transmission**: All Clinical Trial Protocols, Schedules of Assessments (SoA), Informed Consent Forms (ICF), reviewer rationales, QA Review Reports, and encrypted evidence bundles remain **100% on the Customer's local workstation**. ClinArc desktop enforces a fail-closed network egress guard (`ClinArcNetworkEgressGuard`) that blocks transmission of document text, verbatim quotes, study identifiers, and local file paths.

## 2. ICO Field-by-Field Data Minimisation Matrix

| Data Category | Exact Fields Collected | Lawful Basis (UK GDPR Art. 6) | Storage Jurisdiction & Subprocessor | Retention Period |
| :--- | :--- | :--- | :--- | :--- |
| **Corporate Billing** | `customer_id`, `subscription_id`, `status`, `current_period_end` (card PAN handled solely by Stripe) | Art. 6(1)(b) Contract performance & Art. 6(1)(c) UK tax/accounting compliance | UK / EEA (`Stripe Payments UK Ltd` & `Cloudflare D1` UK/EU) | Subscription term + 6 years per HMRC statutory record rules |
| **Seat Activation** | `code_hash_sha256`, `device_fingerprint_sha256` (SHA-256 of random 32-byte local file seed — zero MAC address, username, or hostname), `app_version` | Art. 6(1)(b) Contract seat entitlement | UK / EEA (`Cloudflare D1` UK/EU) | Active subscription term + 90 days |
| **Minimal Telemetry (Optional Sync)** | Strict 5-field bounded token schema (`schemaVersion`, `eventType`, `ruleId`, `status`, `versionId`); all other fields rejected with HTTP 400 at ingress | Art. 6(1)(f) Legitimate interests in rule reliability & security | UK / EEA (`Cloudflare D1` UK/EU) | Aggregated counters only; zero personal identifiers |

## 3. U.S. 28 CFR Part 202 & Cross-Border Personnel Isolation
- ClinArc does not collect, receive, or process patient-level health records, human genomic data, biospecimen identifiers, or bulk U.S. sensitive personal data.
- Production control-plane databases (`clinarc-control-uk`) and R2 signed rule-pack buckets (`clinarc-signed-rule-packs`) are pinned to UK/EEA regions with constant-time bearer authentication (`CONTROL_PLANE_ADMIN_TOKEN`); external engineering contributors operate exclusively on synthetic or machine-verified CC0/CC-BY public fixtures with zero access to production customer endpoints.

## 4. Data Subject Rights & UK ICO Supervisory Authority
Corporate billing contacts may exercise UK GDPR rights of access, rectification, erasure, restriction, and objection by contacting the ClinArc Data Protection contact, and retain the right to lodge a complaint with the **UK Information Commissioner's Office (ICO)**.
