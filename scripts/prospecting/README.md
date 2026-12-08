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
