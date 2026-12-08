# P1 buyer discovery interviews and design partners

## Goal

Produce Master Plan §8 evidence ① (buyer): who has the problem, how much it costs them, what stops them from adopting a tool, and whether they will supply authorized documents and pay.

## Target segments

1. Medical writers at sponsors and CROs who own Protocol, SoA and ICF authoring and QC.
2. CRO / sponsor QA and document QC leads.
3. ClinOps PMs, DM leads and CRAs, who are downstream consumers of inconsistencies: amendments, site queries, EDC rework.

## Requirements

- R1: Complete 15–20 interviews, with at least 5 in each of segments 1 and 2. UK/EU first, matching the UK entity and the DPA drafts.
- R2: Use the interview guide below. Record notes in `interviews/NN-<segment>.md` without the interviewee's name, only role, org type and size.
- R3: Ask each qualified lead for design-partner status: a 6–8 week unpaid evaluation under DPA, supplying 10–20 de-identified or already-public study document sets, plus SME time to annotate. These sets become the P2 blind corpus.
- R4: Test a pricing hypothesis. Ask for willingness to pay per seat per year and per study, and how a purchase gets approved: budget owner, vendor qualification, CSV/validation needs.
- R5: Write a synthesis (`synthesis.md`) with pain frequency, cost per incident, adoption blockers ranked, segment to prioritize, and a revised pricing hypothesis.

## Interview guide (30 min, problem first; no demo until the last 5 min)

1. Walk me through the last time you checked a protocol against its SoA and ICF. Who did it, how long did it take, and with what tools?
2. In the last 12 months, what inconsistency made it past review? What did it cost (amendment, IRB resubmission, site queries, EDC rebuild, timeline)?
3. How often does that happen per study or per amendment?
4. What does your QC process require from any tool: validation, SOP updates, audit trail, local-only data?
5. Who would approve buying a tool like this, and what budget would it come from?
6. (Demo) Does this output fit your QC report format? What is missing?
7. Would you share 10–20 past document sets under a DPA to test it on? Who would need to approve that?

## Acceptance Criteria

- [ ] ≥ 15 interviews recorded.
- [ ] ≥ 2 design partners with a signed DPA and a document-supply commitment. This is the gate to start P2.
- [ ] `synthesis.md` with a prioritized segment and pricing hypothesis.

## Kill / pivot signals

- Fewer than 1 in 4 interviewees can name a concrete costly incident in the last year → the pain is not acute; reconsider positioning.
- No organization will supply documents even under a DPA → the local-first evaluation path cannot work; consider a services-led CRO model.
