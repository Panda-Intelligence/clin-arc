# PRD: W3 — Minimal Cloudflare Control Plane (License, Stripe, Rule Delivery, Public Data)

## Goal & User Value

Provide a physically isolated, minimal **Cloudflare Control Plane** (`Workers + D1 + R2`) that handles license issuance/verification, Stripe subscription/invoice billing events, signed software/rule-pack distribution, and License-Ledger-cleared public data aggregation — while guaranteeing that **customer documents, excerpts, paths, and free-text review records never touch the cloud** (Master Plan v004 §6.4, §9.1–§9.3, §9.7).

## Confirmed Facts

- Master Plan §9.1 & §9.7 establish two strictly separated cloud responsibilities:
  1. **Minimal Control Plane**: license check, billing events (Stripe), app updates, and versioned rule-pack delivery — transmitting **only schema-whitelisted minimal metadata** (`eventType`, `ruleId`, `status`, `versionId`), zero document body, zero quotes, zero file paths, and zero free-text strings.
  2. **Public Data Aggregation**: indexing public reference sources (`ClinicalTrials.gov`, `CDISC` public metadata, etc.) strictly cleared by the §5.3 License Ledger, completely isolated from customer local review workflows.
- Master Plan §9.7 documents two platform-specific operational boundaries that must not be misstated:
  - **D1**: supports point-in-time Time Travel and configurable data residency (`locationHint` / jurisdiction), which must be explicitly configured rather than assumed on by default.
  - **R2**: bucket lock is NOT equivalent to irrevocable regulatory WORM because administrators can still modify or remove lock policies.
- Master Plan §6.4 requires classifying every cloud-retained field (account email, IP, device token, review event metadata) under UK ICO anonymization vs. pseudonymization rules.

## Requirements

- **REQ-W3B-1 (License Lease & Stripe Billing Sync)**: Implement Cloudflare Workers endpoints + D1 tables for UK Stripe webhook ingestion (idempotent event ledger), seat/license issuance, and signed offline-capable license verification tokens consumed by the `ClinArc` desktop client.
- **REQ-W3B-2 (Strict Whitelist Minimal Event Intake)**: Accept only `MinimalCloudEventPayload` (`z.strictObject` from `w1-contracts-license-compliance`: `eventType`, `ruleId`, `status`, `versionId`, plus bounded license/session token) — rejecting any payload containing unrecognized fields, dynamic filenames, paths, patient/study identifiers, or prose strings.
- **REQ-W3B-3 (Signed Rule-Pack Delivery & Isolated Public Data Store)**: Serve signed versioned rule packs from R2 and store License-Ledger-approved public reference datasets in a dedicated R2 prefix / D1 schema logically and physically isolated from customer license/billing records; explicitly configure D1 jurisdiction (`weur`/`eeur` UK/EU) and document R2 retention limits without WORM claims.

## Ordering & Dependencies

- **Upstream**: Requires `12-03-w1-contracts-license-compliance` (`MinimalCloudEventPayload`, License Ledger, and §6.4 ICO field audit). Runs in parallel with `12-03-w3-human-review-qa-report-export`.
- **Downstream Consumers**: Consumed by `ClinArc` desktop opt-in license activation and rule-pack update checks.

## Acceptance Criteria

- **AC-W3B-1**: Stripe webhook handler processes `checkout.session.completed`, `invoice.paid`, and `customer.subscription.updated/deleted` idempotently in local Miniflare/Vitest tests and issues verifiable `Ed25519`-signed license leases.
- **AC-W3B-2**: Fuzz & negative-boundary tests confirm any payload carrying extra keys, path separators (`/` or `\`), or strings outside the whitelist enum/ID pattern fails with HTTP 400/422 before touching D1/R2.
- **AC-W3B-3**: `wrangler.toml` explicitly pins D1 jurisdiction/residency settings, separates public-data bindings from control-plane tables, and keeps TypeScript compilation isolated from Electron's root `tsconfig.node.json`.

## Out of Scope

- Storing customer "verifiable review event records" with free-text reasons or document excerpts in the cloud (those stay in the local encrypted Evidence Bundle per §9.1–§9.3).
- Hosting `Qwen3-8B` inference on Cloudflare Workers AI (§9.8 explicitly ruled out).
