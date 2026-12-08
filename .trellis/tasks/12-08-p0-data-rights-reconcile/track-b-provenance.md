# Track B sponsor PDF provenance record

One row per batch. A batch with any blank in the first five columns after 2026-12-15 must be quarantined (no access) and scheduled for deletion. Record the deletion in the last section.

| Batch | Count | Origin (URL, registry, or supplying organization) | Legal basis / agreement (reference) | Personal data present? | Storage location | Retention / delete by | Permitted uses |
| --- | --- | --- | --- | --- | --- | --- | --- |
| (SLM plan v7 "500 sponsor PDFs") | ~500 | | | | R2 isolated bucket (name?) | | eval only |
| (SLM plan v1–v5 "20 sponsor PDFs") | 20 | | | | | | |

## Questions to answer per batch

1. If the PDFs came from a public registry (for example CT.gov document attachments, CTIS or EU CTR), which registry, and what do its terms say about download, storage and machine processing? CTIS is `canTrain=PROHIBITED` and `canRedistribute=PROHIBITED` in the ledger.
2. If an organization supplied them, is there a signed agreement (DPA, NDA, evaluation license), and does it allow automated processing and retention?
3. Do any of the PDFs contain investigator names, signatures, site contacts or other personal data? If so, what is the UK GDPR lawful basis?
4. Who has had access, and is that access logged?

## Counsel questions: ClinicalTrials.gov (ledger `canTrain=PENDING_COUNSEL_REVIEW`)

1. Can study-record text, which includes sponsor-authored descriptions, be used to train a commercial model?
2. Can a model trained on it be distributed inside a desktop product?
3. Are attribution or notice duties required?
4. Does the answer differ for attached protocol PDFs versus structured registry fields?

## Deletion / quarantine log

| Date | Batch | Action | By | Evidence |
| --- | --- | --- | --- | --- |
