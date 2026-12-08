# Design

Use the existing workbench, IPC and source evidence contracts. Keep each revision separate and protect private working state. The build embeds an explicit demo or pilot policy, including a public verification key and a designated issuer for paid seats. The independent evaluator consumes frozen manifests and distinct findings. The sponsor workspace persists research decisions and versions separately from clinical file parsing. Reuse the public registry contracts and represent unavailable evidence explicitly. Only authorized public evidence may be fetched online.

Existing desktop capabilities remain local. The batch evaluator is an offline operational CLI. No new public CLI/MCP clinical interface is introduced.

## Grok review extension
Merge current main into the MVP feature branch before reviewing. Pilot accounts extend existing sponsor org/member sessions with an explicit manual-entitlement mapping and immutable 30-day cap. Existing service/OIDC authentication and CSRF apply to training writes. Lead intake accepts only bounded business contact fields, requires server-validated Turnstile plus exact allowed origins, persists idempotent receipts in D1, and exposes an authenticated operator inbox. New migrations are additive: 0010 lead intake and 0011 pilot accounts. No new clinical CLI/MCP surface; these are business operations HTTP APIs. Website corrections live in a separate review branch/PR and do not trigger a live deployment. Signing, actual OAuth, production DNS and independent clinical evaluation remain evidence gates.
