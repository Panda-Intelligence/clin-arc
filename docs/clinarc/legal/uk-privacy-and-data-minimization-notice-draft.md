# ClinArc UK GDPR Privacy & ICO Data Minimisation Notice (Draft)

> **COUNSEL & DPO REVIEW DRAFT — NOT EXECUTED LEGAL ADVICE**: Prepared under UK GDPR and the UK Data Protection Act 2018 for review by UK data protection counsel prior to commercial launch.

## 1. Controller Identity & Local-First Privacy Architecture
**Panda-Intelligence Ltd** (England and Wales, "**ClinArc**", "**we**", "**us**") acts as data controller solely for corporate account administration (including administrator authentication), seat licensing, and minimal aggregate operational telemetry.

**Local clinical processing — implementation and acceptance boundary**: Clinical Trial Protocols, Schedules of Assessments (SoA), Informed Consent Forms (ICF), reviewer rationales, QA reports and evidence bundles are processed by the local review workflow. The control-plane telemetry API rejects clinical text and local paths. `ClinArcNetworkEgressGuard` currently protects integrated clients; complete installed-desktop and child-process egress isolation remains an acceptance requirement. This draft does not certify that every inherited runtime path has been isolated.

## 2. ICO Field-by-Field Data Minimisation Matrix

| Data Category | Exact Fields Collected | Lawful Basis (UK GDPR Art. 6) | Storage Jurisdiction & Subprocessor | Retention Period |
| :--- | :--- | :--- | :--- | :--- |
| **Corporate Billing** | `customer_id`, `subscription_id`, `status`, `current_period_end` (card PAN handled solely by Stripe) | Art. 6(1)(b) Contract performance & Art. 6(1)(c) UK tax/accounting compliance | UK / EEA (`Stripe Payments UK Ltd` & `Cloudflare D1` UK/EU) | Subscription term + 6 years per HMRC statutory record rules |
| **Seat Activation** | `code_hash_sha256`, `device_fingerprint_sha256` (SHA-256 of random 32-byte local file seed — zero MAC address, username, or hostname), `app_version` | Art. 6(1)(b) Contract seat entitlement | UK / EEA (`Cloudflare D1` UK/EU) | Active subscription term + 90 days |
| **Minimal Telemetry (Optional Sync)** | Strict 5-field bounded token schema (`schemaVersion`, `eventType`, `ruleId`, `status`, `versionId`); all other fields rejected with HTTP 400 at ingress | Art. 6(1)(f) Legitimate interests in rule reliability & security | UK / EEA (`Cloudflare D1` UK/EU) | Aggregated counters only; zero personal identifiers |

### Administrator sign-in and session metadata
Google or Microsoft OIDC sign-in processes the selected identity provider, immutable subject (or Microsoft tenant/object ID), and display name. ClinArc stores only that authorized identity, a hash of its own opaque session token, a CSRF token, and session timestamps in D1. Provider access, refresh and ID tokens are not persisted. Audit entries use a provider-qualified digest of the administrator identity.

Login transactions contain a hashed state, nonce and PKCE verifier and expire after 10 minutes. Sessions expire after at most one hour (or the ID-token expiry, whichever is earlier) and are revoked on logout. Expired transaction/session rows are removed during subsequent login cleanup; deployment operations must establish a separate cleanup schedule if a bounded physical deletion deadline is required.

Google and Microsoft are external identity providers. Their processing locations, administrator notices and the applicable legal basis must be confirmed for the chosen provider account and deployment; this document does not assert that their entire authentication flow is restricted to UK/EEA infrastructure.

## 3. U.S. 28 CFR Part 202 & Cross-Border Personnel Isolation
- ClinArc does not collect, receive, or process patient-level health records, human genomic data, biospecimen identifiers, or bulk U.S. sensitive personal data.
- Production control-plane databases (`clinarc-control-uk`) and R2 signed rule-pack buckets (`clinarc-signed-rule-packs`) are pinned to UK/EEA regions with server-verified Google/Microsoft OIDC and explicit administrator allowlists, plus constant-time bearer authentication (`CONTROL_PLANE_ADMIN_TOKEN`) for service automation; external engineering contributors operate exclusively on synthetic or machine-verified CC0/CC-BY public fixtures with zero access to production customer endpoints.

## 4. Data Subject Rights & UK ICO Supervisory Authority
Corporate billing contacts may exercise UK GDPR rights of access, rectification, erasure, restriction, and objection by contacting the ClinArc Data Protection contact, and retain the right to lodge a complaint with the **UK Information Commissioner's Office (ICO)**.
