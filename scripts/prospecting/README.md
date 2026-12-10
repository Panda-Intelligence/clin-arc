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

This downloads the trial's public Protocol and ICF from ClinicalTrials.gov, runs ClinArc locally (including offline OCR of scanned pages; `--no-ocr` skips it), and writes the QA report under `../clinarc-samples/<NCT>/report/`. Process locally only and do not redistribute the PDFs.

The JSON printed on the console lists every `CONFLICT` and `NEEDS_HUMAN_VERIFICATION` finding with its location under `toCheck`. Check each one in the source PDF before using a report in outreach.

### What 20 public protocols showed (2026-12-08)

The run covered 20 industry Phase 2–3 trials with a public Protocol and ICF. The list is in the real-document quality PR.

- **Schedules:** with offline OCR (2026-12-10), all 8 rules run on 18 of the 20; before OCR, 15. OCR made two scanned SoAs readable (Janssen, NeoImmuneTech), along with a scanned ICF (AbbVie NCT03033511) and an ICF drawn as vector outlines (Moderna NCT04649151). The remaining 2: an SoA that marks scheduled visits by shading cells with no X glyph (AbbVie NCT03675308), and a protocol whose text uses Type3 glyph fonts (Spruce NCT05370521). Both are reported as unreadable, not as clean.
- **Findings:** 0 `CONFLICT` and 42 `NEEDS_HUMAN_VERIFICATION` (more pages are readable now). Each one checked in the source PDF so far was explained by a part, cohort, population or period the rule could not see, and none has been confirmed as a real inconsistency.
- **Document choice:** when a trial posts a consent addendum next to the main ICF, the script uses the main ICF.
- **What this means for outreach:** published protocols are final documents, so they rarely contain the cross-document errors ClinArc looks for. A sample report from a public trial shows what ClinArc reads (the reconstructed schedule, bound footnotes, the checks it ran) but will usually not show a real error. Do not present its leads as errors. Draft documents are where errors live, so ask prospects for a draft (under NDA) or a redacted past amendment.

## Demo report on a fictional study

```bash
node scripts/prospecting/demo-report.mjs --out ../clinarc-demo
```

Runs ClinArc on the fictional ARC-DEMO-01 study in `docs/clinarc/demo-study/`, which has six planted inconsistencies. This is the report to attach to first messages. See [the outreach kit](../../docs/clinarc/outreach-kit.md).
