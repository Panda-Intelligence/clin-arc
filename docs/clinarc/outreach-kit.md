# ClinArc outreach kit

> **Catch Protocol, SoA & ICF contradictions before every amendment and submission, on your own computer.**

This kit is for the first 20 conversations. The goal is not to close sales by email. It is to get a prospect to run ClinArc on one of their own draft documents, and then to ask for a paid commitment. Record each step in the prospect CSV (`highestCommitmentLevel`, see the buyer-discovery task).

## What to offer

**Lead with the amendment.** Each amendment changes the Protocol, and the SoA and ICF have to follow. That is when contradictions creep in and when a team already has a cross-check round on its calendar. Ask which study is amending next and time the check for it.

**Lead with a check of the prospect's own draft.** Published protocols are final, approved documents and rarely contain cross-document errors. On 20 public industry protocols ClinArc raised no confirmed inconsistency (see `scripts/prospecting/README.md`). Drafts and amendments in progress are where the errors are.

Two ways to run it, both keeping the promise that documents stay on the prospect's computer:

1. **Guided session (preferred).** 30–45 minutes on a video call. The prospect installs the evaluation build and runs it on a current draft Protocol, SoA and ICF while you talk them through the findings. You never receive the documents.
2. **They run it alone.** Send the evaluation build and a one-page guide. Book a 20-minute follow-up to go through the report they exported.

Do not offer to receive and process a prospect's documents yourself unless your lawyer has approved the NDA and data-handling terms for it. That would change what "locally" means.

**To show before they have a draft ready,** use the fictional demo study (below). Say clearly that it is fictional and that the errors were planted.

## The demo study

`docs/clinarc/demo-study/` holds a fictional Phase 2 study (ARC-DEMO-01) with a Protocol, an SoA and an ICF. Six inconsistencies were planted, one or two per rule family:

| Planted inconsistency                                                       | Where                     | ClinArc result                    |
| --------------------------------------------------------------------------- | ------------------------- | --------------------------------- |
| Visit 3 window ±2 days in the Protocol, ±3 days in the SoA                  | Protocol §8 vs SoA header | CONFLICT, CA-VISIT-WINDOW-002     |
| Skin punch biopsy scheduled at Day 1 and Week 8, never mentioned in the ICF | SoA vs ICF                | CONFLICT, CA-ICF-INVASIVE-004     |
| ECG "at Screening, Day 1 and End of Treatment" (3) vs 4 SoA columns         | Protocol §8 vs SoA        | CONFLICT, CA-SOA-BODY-FREQ-006    |
| SoA has 6 visits, ICF says "a total of 5 clinic visits"                     | SoA vs ICF                | CONFLICT, CA-ICF-BURDEN-007       |
| Total blood volume 150 mL in the Protocol, 95 mL in the ICF                 | Protocol §8 vs ICF        | CONFLICT, CA-ICF-BURDEN-007       |
| 120 participants in the synopsis, 90 in the statistics section              | Protocol §1 vs §10        | CONFLICT, CA-SAMPLE-SIZE-ARMS-008 |

Nothing else is raised. A test (`src/main/clinarc/__tests__/demo-study.node.test.ts`) keeps it that way.

Build the report:

```bash
node scripts/prospecting/demo-report.mjs --out ../clinarc-demo
```

The DOCX/XLSX/JSON report under `../clinarc-demo/` can be attached to emails. For a live demo, load the three files from `docs/clinarc/demo-study/` in the app.

## Who to contact

From `../clinarc-prospects/prospects.csv` (built by `ctgov-prospects.mjs`), take the top 30 small sponsors with active Phase 1–2 trials. In each, look for the person who owns protocol and ICF quality:

- Head / Director of Clinical Operations
- Medical Writing lead, or a freelance medical writer the sponsor uses
- Clinical Project Manager on a trial that is about to amend

Also contact small CROs and medical-writing consultancies. They review many studies a year and buy per study.

Record the work role only, not personal data beyond what the prospect CSV allows.

## Messages

Keep them short and in plain English. Never claim regulatory status (see "What not to say").

### 1. Cold email, sponsor

> **Subject:** Cross-check before the next [trial or programme] amendment
>
> Hi [first name],
>
> I'm building ClinArc, a desktop tool that cross-checks a Protocol, its Schedule of Activities and the ICF for contradictions: visit windows, procedures missing from the ICF, visit counts and blood volumes, sample sizes. It runs on your own computer; documents are not uploaded anywhere.
>
> I'm looking for a few clinical operations and medical writing teams to try it on an amendment they are preparing. It takes about 30 minutes on a call, and you keep the report, which also summarises what your reviewers confirmed or dismissed. Attached is an example on a fictional study with planted errors, so you can see what it reports.
>
> Would a slot in the next two weeks work?
>
> [name]
> ClinArc · support@clinarc.io

### 2. LinkedIn connection note (under 300 characters)

> Hi [first name], I'm building ClinArc: it catches Protocol, SoA and ICF contradictions on your own computer, nothing uploaded. Looking for a few clin-ops / med-writing teams to try it on their next amendment. Open to a 30-min look?

### 3. Follow-up (one week later, once only)

> Hi [first name], following up on the Protocol/SoA/ICF cross-check. If a draft isn't ready now, is there an amendment coming up in the next quarter? I'd be glad to time it for that.

### 4. Freelance medical writer

> Hi [first name], you probably do the Protocol ↔ SoA ↔ ICF consistency pass by hand. ClinArc does a first pass on your own machine and points to the exact cells and sentences that disagree. It's £69/month after a 14-day trial. Would you try it on your next QC round and tell me what it misses?

## Discovery call (20 minutes, before or after the demo)

Ask, don't pitch:

1. "Walk me through the last time a Protocol, SoA or ICF went out with an inconsistency. How was it found, and what did it cost?"
2. "Who does the cross-check today, how long does a round take, and how many rounds per study?"
3. "What tools do you use for it now?" (Word compare, Excel, PerfectIt, nothing)
4. "If ClinArc found two real issues in your current draft, what would happen next? Who would need to approve buying it?"
5. "What would it have to catch for you to pay for it?"

Write down the numbers (hours per round, rounds per study, cost of the last amendment). They feed the pricing check.

## Asking for commitment

After a guided session that found something real, ask for one of these, in this order. The QA report opens with a review summary (findings confirmed, dismissed and deferred, by rule), so the buyer can forward it as evidence of what the check found.

1. **Paid pilot:** £4,000 for 6–8 weeks, one study, up to 5 people, credited against an annual licence.
2. **Per-study pass:** £1,950 for one study for 12 months, covering every amendment and submission round in that time.
3. **Annual Team licence** at the founding-customer price (30% off for 24 months, in exchange for a case study).

A meeting, a "send me more info" or a compliment is not a buying signal. Money, a signed pilot or an introduction to the budget holder is.

## What not to say

- Do not describe ClinArc as Part 11 compliant or validated, as a medical device, or as writing CSRs.
- Do not say it "prevents amendments". Say it helps find document inconsistencies before review.
- Do not present findings from a public protocol as the sponsor's errors.
- Do not imply that you have seen or processed their documents.
