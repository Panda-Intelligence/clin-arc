# ClinArc UK GDPR Article 28 Data Processing & Technical Security Annex (Draft)

> **COUNSEL REVIEW DRAFT — NOT EXECUTED LEGAL ADVICE**: Technical and Organisational Measures (TOMs) & Article 28 UK GDPR schedule template for enterprise clinical trial sponsors and CROs.

## 1. Scope of Processing
Because ClinArc executes clinical document parsing, consistency evaluation, human review dispositioning, and QA report export **exclusively on Customer-controlled workstations**, Panda-Intelligence Ltd ("**Provider**") does **not** act as a processor of clinical trial participant personal data or study-protocol confidential text. To the limited extent corporate administrator identities, login/session metadata or billing contact identifiers are processed in connection with administration and seat licensing, Provider implements the UK GDPR Article 28 safeguards below.

## 2. Technical and Organisational Security Measures (TOMs)
1. **Immutable Read-Only Source Ingestion (`ImmutableInputAuthority`)**: Source Protocol, SoA, and ICF files are opened strictly read-only (`0444` / `O_RDONLY` verified with pre/post `SHA-256` digests), and output directories are enforced to be physically disjoint from source document folders.
2. **Integrated Network Policy (`ClinArcNetworkEgressGuard`)**: The integrated seat/rule client validates outbound destinations and rejects sensitive payload patterns. OpenTelemetry content capture defaults to `0`; the current implementation does not establish an immutable setting across every inherited runtime configuration. Full installed-desktop and child-process network isolation remains a W12B acceptance requirement and must be verified before stronger contractual assurances are adopted.
3. **Authenticated Local Evidence Encryption**: Exported evidence bundles (`ClinArc_Evidence_Bundle.enc.json`) use `scrypt` (`N=16384, r=8, p=1`) passphrase key derivation with `AES-256-GCM` authenticated encryption and an append-only `SHA-256` hash-chained review event log.
4. **Cryptographic Supply-Chain & Lease Signing**: All offline 72-hour seat leases and rule-pack updates (`core-consistency-*.json`) are signed with pinned `Ed25519` keys and verified prior to execution on the desktop client.
5. **Subprocessor Schedule (UK/EEA Pinned)**:
   - **Cloudflare, Inc. (UK/EU Jurisdiction Binding)**: Hosts isolated D1 control-plane metadata (`clinarc-control-uk`) and R2 signed rule-pack artifacts (`clinarc-signed-rule-packs`).
   - **Stripe Payments UK Ltd**: Processes B2B subscription payments and VAT invoicing.

## Administrator Authentication and Sessions

The Admin dashboard uses server-side Google/Microsoft OIDC authorization code flow with PKCE, one-time state and nonce validation, signature/issuer/audience validation, and an explicit administrator allowlist. Authentication does not grant access to an unlisted account. Microsoft identities are scoped to the configured tenant (or explicitly configured consumer tenant).

ClinArc issues a separate opaque, revocable session using a Secure, HttpOnly, SameSite cookie. The database contains only its token hash; state-changing browser requests require both the configured Origin and a matching CSRF token. Identity-provider access, refresh and ID tokens are not persisted. Existing service bearer tokens remain an automation interface and are not stored in the browser.

Administrator identity, display name, transaction/session metadata and pseudonymous audit identity are control-plane data. Authentication-provider processing and deployment-specific retention/region commitments require separate review; these are not clinical document uploads. The implementation and physical deletion boundaries are described in the privacy notice and the control-plane setup guide.
