# ClinArc

ClinArc is a desktop workspace for reviewing consistency across clinical study protocols, schedules of activities (SoA) and informed consent forms (ICF). It links automated findings to their source evidence and records a human reviewer's decisions.

The desktop also has a sponsor study design workspace. It combines public comparator trials, an editable protocol synopsis, a field-level CRF dictionary and an eCOA shortlist into a versioned design report.

Engineering validation includes an installed Apple Silicon workflow and a private Cloudflare staging deployment. Independent clinical validation and live identity-provider acceptance remain open. See the [pilot evidence status](docs/clinarc/pilot-readiness-decision.md).

See the [简体中文 MVP 工程摘要](docs/clinarc/mvp-summary.zh-Hans.md) for implemented workflows, verified behavior and remaining acceptance criteria.

## Review workflow

1. Select the source documents and a separate output folder.
2. Run the consistency pre-check. Findings distinguish conflicts, requests for human verification and insufficient evidence.
3. Review the original text and source locations, then accept, dismiss, defer or resolve a finding with a recorded decision.
4. Export the QA review report and, when required, a passphrase-protected evidence bundle.
5. Use supported SoA facts to prepare a generic EDC draft specification for further review.

The application preserves parse failures and incomplete coverage. A clean parse or an absence of findings is not a substitute for clinical review.

## Capabilities

| Area | Scope |
| --- | --- |
| Document processing | Local ingestion of supported PDF, DOCX and XLSX structures, with explicit degradation and failure states |
| Consistency review | Versioned rules, source anchors, three-state findings and human disposition |
| QA reports | DOCX, XLSX, Markdown, JSON and CSV output; Word and Excel include findings, quotes, recorded source locations and review provenance |
| Evidence | Input hashes, persisted review sessions, a verifiable review-event chain and optional encrypted evidence bundles |
| EDC preparation | Generic draft specifications; vendor adapters require independently verified target compatibility |
| Administration | A separate control-plane dashboard for seats, licensing and rule-pack operations; Google and Microsoft sign-in with explicit administrator authorization |
| Rule updates | Signed rule packs and offline-capable license leases |
| Sponsor design | ClinicalTrials.gov search and import, protocol synopsis, CRF and eCOA design, revision comparison, approval and export |
| Sponsor organizations | Tenant-scoped invitations, viewer and editor roles, study metadata, history, revocation and an owner-visible access audit |

The product's public name is **ClinArc**. Repository URLs, internal package names, file paths and protocol identifiers may retain existing lowercase identifiers for compatibility.

## Local development

Use Node.js 24 and the repository's locked dependencies:

```bash
npm ci
npm run dev
```

See [development and packaging](docs/development-quick-reference.md), [testing](docs/testing.md) and [AGENTS.md](AGENTS.md) for the repository's build, validation and contribution contracts.

Focused ClinArc checks:

```bash
npm run clinarc:test
node --test test/config/clinarc-license-ledger.node.test.ts
npm run clinarc:audit-offline
```

The offline audit exercises a bounded local test process. It does not certify the complete installed application or operating-system network boundary.

Dedicated package commands are available for development acceptance:

```bash
npm run clinarc:pack:mac
npm run clinarc:pack:win
npm run clinarc:pack:linux
```

Each package still needs validation on its target operating system. These commands do not imply that a signed public release is available.

## Sponsor study design

Open **Study design workspace** in the desktop app. Save a revision after selecting comparator evidence. The optional local model ranks public facts, and each accepted statement retains its NCT citation. The sponsor’s private protocol, fields, and suitability notes stay in the desktop archive. The sponsor portal stores organization access, public trial IDs and study phases. See the [sponsor guide](docs/clinarc/sponsor-study-design.md) and [eCOA catalog guide](docs/clinarc/ecoa-catalog.md).

For a gated pilot build, set `CLINARC_EDITION=pilot` and `CLINARC_PILOT_PUBLIC_KEY_PEM` to the staging issuer’s Ed25519 public PEM before running the native package command. The resulting desktop pins `https://app.clinarc.io`. The default development edition opens without a seat.

## Admin dashboard

The control plane is under [cloud-control-plane](cloud-control-plane/README.md). Its guide covers the Google and Microsoft OAuth/OIDC applications, callback URLs, administrator policy, session settings, D1 migrations and local validation.

Provider credentials and administrator identities are deployment configuration. Signing in with a provider does not automatically grant administrator access.

## Evaluation and product boundaries

- [Input/output contracts](docs/clinarc/input-output-contracts.md)
- [Evaluation protocol](docs/clinarc/eval-protocol.md)
- [Synthetic evaluator demonstration](docs/clinarc/w4-blind-eval-report.md)
- [Pilot evidence status](docs/clinarc/pilot-readiness-decision.md)
- [Bounded W11 engineering validation](docs/clinarc/w11-validation-report.md)

Synthetic fixtures are development tools. Their metrics do not establish clinical performance or justify a paid-pilot decision. ClinArc produces QA review support and draft specifications; it does not independently approve study protocols or produce an autonomous clinical study report.

## Upstream attribution and license

ClinArc is derived from [AIPOCH Open-Science](https://github.com/aipoch/open-science). The upstream desktop, runtime and development infrastructure remain credited to their authors and contributors. Existing copyright notices and third-party attributions remain in the repository.

The upstream project describes its research workbench and publication in its [README](https://github.com/aipoch/open-science#readme) and [paper](https://arxiv.org/abs/2610.17110); those research results are not ClinArc clinical-validation results.

This repository retains the [Apache License 2.0](LICENSE). Consult the applicable notices and dependency licenses when redistributing it.

## Compatibility appendix: CLI and MCP

The repository retains the upstream CLI/MCP interface and its existing package, command and server identifiers for compatibility. The public product name remains **ClinArc**. Clinical document review runs in the local desktop workflow; this appendix adds no clinical-review CLI or MCP capabilities.

The default stdio configuration below preserves the existing upstream npm package reference and the configuration used by npm package staging. Merge these entries into an existing client's `mcpServers` object when applicable.

```json
{
  "mcpServers": {
    "open-science-core": {
      "command": "npx",
      "args": ["--yes", "@aipoch/open-science@latest", "mcp", "--group", "core"]
    },
    "open-science-research": {
      "command": "npx",
      "args": ["--yes", "@aipoch/open-science@latest", "mcp", "--group", "research"]
    },
    "open-science-literature": {
      "command": "npx",
      "args": ["--yes", "@aipoch/open-science@latest", "mcp", "--group", "literature"]
    }
  }
}
```

See the retained [CLI/MCP guide](packages/open-science/CLI.md) for local service prerequisites, Windows launchers, profiles and supported upstream capabilities. This configuration does not establish that a ClinArc npm release has been published.
