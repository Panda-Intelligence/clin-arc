# ClinArc

ClinArc is a desktop app that checks clinical study documents against each other: the protocol, the schedule of activities (SoA) and the informed consent form (ICF). It links each finding to the source text and records the reviewer's decision, reason and review time in a tamper-evident log.

**Status:** engineering validation is in progress. Clinical accuracy has not been established on an independent corpus. The [pilot evidence status](docs/clinarc/pilot-readiness-decision.md) records the current decision.

## Review workflow

1. On first run, set the reviewer name that appears on decisions and reports.
2. Choose the documents and an output folder outside the source folder. Files are opened read-only and never leave the computer.
3. Run the pre-check. Each finding is a **conflict**, **needs verification** or **insufficient evidence**. The **Rule coverage** tab shows which rules could not run because a document was missing, and parse warnings flag pages that could not be read.
4. Review each finding next to the cited source text. Confirm, mark verified, dismiss or defer it, with a reason and a note where required. Active review time is recorded per finding.
5. Export the QA review report (Word, Excel, Markdown, JSON, CSV). Optionally add a passphrase to also write an encrypted evidence bundle, which can be verified later.
6. Optionally export a generic EDC draft (visits and forms) from the SoA.

Sessions are saved, encrypted with a key held by the operating system, and can be resumed or deleted from the start screen.

## Capabilities

| Area           | Scope                                                                                                                                                                                                                                                                                                                                        |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Documents      | PDF, DOCX, XLSX, CSV, TSV, Markdown and text. A file that cannot be parsed is reported as such instead of stopping the run.                                                                                                                                                                                                                  |
| Rules          | 8 versioned rules with tri-state results, source anchors and per-rule coverage                                                                                                                                                                                                                                                               |
| Review         | Decisions with structured reasons, notes and active review time, covered by a SHA-256 event chain                                                                                                                                                                                                                                            |
| Reports        | DOCX, XLSX, Markdown, JSON, CSV with quotes, locations, decisions, coverage and parse diagnostics                                                                                                                                                                                                                                            |
| Evidence       | Input hashes, encrypted session state, passphrase-encrypted evidence bundles with a verifier                                                                                                                                                                                                                                                 |
| EDC            | Generic draft specification; not a vendor import file                                                                                                                                                                                                                                                                                        |
| Study design   | Sponsor study-design workspace: ClinicalTrials.gov comparator search and import with inclusion reasons, NCT-cited public evidence summaries (local model only), protocol summary, CRF dictionary and eCOA candidates, revision comparison, and export of approved designs. See [sponsor study design](docs/clinarc/sponsor-study-design.md). |
| Licensing      | Evaluation builds run without a seat. Licensed builds enforce seats with Ed25519-signed leases, a 72-hour offline grace period, background renewal and signed rule-pack updates against a pinned key.                                                                                                                                        |
| Administration | Separate Cloudflare control plane and dashboard in [`cloud-control-plane/`](cloud-control-plane/README.md)                                                                                                                                                                                                                                   |

## Development

```bash
npm ci
npm run dev
npm run check
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for checks, packaging, and the evaluation and licensed build modes, and [AGENTS.md](AGENTS.md) for repository rules.

## Evaluation and product boundaries

- [Input/output contracts](docs/clinarc/input-output-contracts.md)
- [Evaluation protocol](docs/clinarc/eval-protocol.md)
- [Synthetic evaluator demonstration](docs/clinarc/w4-blind-eval-report.md)
- [Pilot evidence status](docs/clinarc/pilot-readiness-decision.md)

Synthetic fixtures are development tools; their metrics do not establish clinical performance. ClinArc produces QA review support and draft specifications. It does not approve protocols or write clinical study reports.

## Attribution and license

ClinArc began as a fork of [AIPOCH Open-Science](https://github.com/aipoch/open-science) (Apache-2.0). The upstream research workbench has been removed from this repository; the original copyright notices and the license remain.
