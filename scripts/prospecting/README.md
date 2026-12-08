# Prospect list from ClinicalTrials.gov

`ctgov-prospects.mjs` builds a ranked CSV of industry sponsors with Phase 1–2 interventional trials first posted in the last 12 months that have a site in the UK, EU, EEA or Switzerland. These sponsors are writing protocols now.

```bash
node scripts/prospecting/ctgov-prospects.mjs --out ../clinarc-prospects/prospects.csv
```

It uses public registry metadata only: sponsor, trial IDs, phase, dates, countries, and whether a protocol or ICF is posted. Keep the output outside the repository; it becomes your outreach CRM once you fill in the contact columns.

## Ranking

The score adds:

- **Recent trials:** up to +3.
- **Actively recruiting:** +2.
- **A public protocol and ICF from any of the sponsor's trials:** +3.
- **Sponsor size:**
  - ≤ 5 trials in total: +3
  - ≤ 20 trials: +1
  - ≤ 100 trials: −2
  - more than 100: −6

Small sponsors decide quickly and rarely have document QC tooling.

## What the first run showed (2026-12-08)

- 3,826 qualifying trials, 249 sponsors, 121 of them with five or fewer trials in total.
- Only 488 industry sponsors in the whole registry have ever posted both a protocol and an ICF, and among the ranked small sponsors only 2 have. A free check on a prospect's own public documents is therefore rarely possible. For small biotechs, attach a sample QA report built from a public protocol in the same therapeutic area. Reserve own-document checks for the few `conciergeReady` sponsors.

## Columns filled in during outreach

`contactRole`, `channel`, `firstContactDate`, `highestCommitmentLevel` (0–6, see the buyer-discovery playbook), `nextAsk`, `notes`. Do not record personal data beyond a work role.

## Sample QA report from a public trial

```bash
node scripts/prospecting/sample-report.mjs NCT03033511 --out ../clinarc-samples
```

This downloads the trial's public Protocol and ICF from ClinicalTrials.gov, runs ClinArc locally, and writes the QA report under `../clinarc-samples/<NCT>/report/`. Process locally only and do not redistribute the PDFs.

**Do not send these reports to prospects yet.** Five public industry protocols were run on 2026-12-08 (NCT03033511, NCT03160521, NCT02674750, NCT04315298, NCT03675308). Every protocol came out `PARSE_FAILED` or `PARSE_DEGRADED`, 5 of 8 rules never ran, and the conflicts that were checked by hand were false positives (for example, total enrolment vs a subgroup in the same sentence). The causes, and the parser and rule work to fix them, are tracked in the real-document quality task. Re-run this list after each fix. Use the reports for outreach only once every finding you send has been checked by hand and holds up.
