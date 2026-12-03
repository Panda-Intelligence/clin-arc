# ClinArc UK GDPR Article 28 Data Processing & Technical Security Annex (Draft)

> **COUNSEL REVIEW DRAFT — NOT EXECUTED LEGAL ADVICE**: Technical and Organisational Measures (TOMs) & Article 28 UK GDPR schedule template for enterprise clinical trial sponsors and CROs.

## 1. Scope of Processing
Because ClinArc executes clinical document parsing, consistency evaluation, human review dispositioning, and QA report export **exclusively on Customer-controlled workstations**, Panda-Intelligence Ltd ("**Provider**") does **not** act as a processor of clinical trial participant personal data or study-protocol confidential text. To the limited extent corporate administrator or billing contact identifiers are processed in connection with seat licensing, Provider implements the UK GDPR Article 28 safeguards below.

## 2. Technical and Organisational Security Measures (TOMs)
1. **Immutable Read-Only Source Ingestion (`ImmutableInputAuthority`)**: Source Protocol, SoA, and ICF files are opened strictly read-only (`0444` / `O_RDONLY` verified with pre/post `SHA-256` digests), and output directories are enforced to be physically disjoint from source document folders.
2. **Default-Offline Network Egress Guard (`ClinArcNetworkEgressGuard`)**: All outbound calls during pre-review are blocked by default; seat lease refresh and signed rule-pack downloads are restricted to HTTPS endpoints with payload inspection blocking local path or quote egress, and OpenTelemetry content capture flags are locked to `0`.
3. **Authenticated Local Evidence Encryption**: Exported evidence bundles (`ClinArc_Evidence_Bundle.enc.json`) use `scrypt` (`N=16384, r=8, p=1`) passphrase key derivation with `AES-256-GCM` authenticated encryption and an append-only `SHA-256` hash-chained review event log.
4. **Cryptographic Supply-Chain & Lease Signing**: All offline 72-hour seat leases and rule-pack updates (`core-consistency-*.json`) are signed with pinned `Ed25519` keys and verified prior to execution on the desktop client.
5. **Subprocessor Schedule (UK/EEA Pinned)**:
   - **Cloudflare, Inc. (UK/EU Jurisdiction Binding)**: Hosts isolated D1 control-plane metadata (`clinarc-control-uk`) and R2 signed rule-pack artifacts (`clinarc-signed-rule-packs`).
   - **Stripe Payments UK Ltd**: Processes B2B subscription payments and VAT invoicing.
