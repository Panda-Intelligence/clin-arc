# W3+: ClinArc Control-Plane Dashboard (`@cloudflare/kumo` / `kumo-design`)

## Goal
Build the isolated backend Control-Plane operational dashboard inside `cloud-control-plane/` using `@cloudflare/kumo` and Cloudflare's `kumo-design` conventions while upholding Master Plan v004 §9.1 & §9.7 isolation rules.

## Acceptance Criteria
1. Built with `@cloudflare/kumo`, `@phosphor-icons/react`, and Tailwind CSS v4 (`@source` + `@import "@cloudflare/kumo/styles"` before `@import "tailwindcss"`, `#root { isolation: isolate; }`).
2. Strictly adheres to `kumo-design` rules: 14px default content text, sentence-case headings, zero `font-bold`, zero `tracking-*`, zero hover `transition-colors`, concentric border radii, semantic `*-kumo-*` tokens only (no `dark:` classes), non-nested `LayerCard`, and unconditionally rendered `Dialog.Root`.
3. Zero clinical document content, quotes, or local paths ever accepted or displayed; rejected ingress payloads normalize dynamic field names so caller strings never enter admin metrics.
4. Covers EU/UK isolation posture, Stripe subscription + Ed25519 72h offline grace leases, signed Rule Pack manifests, 5-key minimal telemetry counters, and the 9-field Public Corpus License Ledger.
