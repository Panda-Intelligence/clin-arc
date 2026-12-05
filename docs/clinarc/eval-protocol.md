# ClinArc blind evaluation

The internal evaluation CLI processes an operator-approved local corpus through the clinical desktop coordinator. Its JSON and Markdown reports are local review artifacts. A small synthetic run exercises the pipeline and score arithmetic. Clinical acceptance requires independent annotations, authorized source files, a frozen candidate and review of the resulting cases.

## Prepare a formal run

1. Assign de-identified case IDs and stable study-family IDs. Put all revisions of a study family in the same partition. Use a separate directory per case, e.g. `corpus/STUDY-001/{protocol.pdf,soa.xlsx,icf.pdf,ground-truth.json}`. Use a separate output root. The evaluator accepts at most one input per document role in each case.
2. Obtain explicit permission for the intended evaluation of each file. The ledger must include its named source with `canProcess: PERMITTED`, with the family in `fixturePartitions.blindEval` and outside `fixturePartitions.dev`. Have the responsible reviewer check actual permission records and retain them separately. The manifest stores reference IDs; a digest or a free-text reference cannot establish rights, independence or clinical quality on its own.
3. Have two independent reviewers annotate each study and reconcile differences before running the candidate. Freeze all actionable findings and known unreadable regions, including negative cases. The clinician assigns an ID and rule to each finding and records one or more anchors. Unknown rule IDs are accepted as gold and measured as misses. Missing source files, duplicate roles, unlisted study folders, unlisted clinical files and changed input bytes cause admission to fail.
4. Record evaluation scope and a matched expert time study where available. Keep the unassisted and assisted start/stop definitions equivalent, including manual investigation, report delivery and failure recovery. Avoid reusing knowledge of the same case across arms. Only paired timings with comparable review quality contribute to the median.
5. From the final candidate, use `node scripts/clinarc-run-blind-eval.mjs --print-pipeline-sha256` to obtain the ClinArc implementation and lockfile fingerprint. Separately record the build commit, OS and installed toolchain. Use full SHA-256 digests of the actual bytes for the ledger, rule JSON, input files and finalized annotations. The corpus owner independently publishes the approved manifest digest before the run.

Example annotation layout for a mixed study with a definite conflict and an unreadable ICF:

```json
{
  "caseId": "STUDY-001",
  "studyFamily": "PARTNER-ONC-A",
  "findings": [
    {
      "id": "ecg-frequency",
      "ruleId": "CA-SOA-BODY-FREQ-006",
      "state": "CONFLICT",
      "anchors": [
        { "role": "PROTOCOL", "pageNumber": 12, "quote": "at four study visits" },
        { "role": "SOA", "pageNumber": 1, "cellRef": "R1C2" }
      ]
    }
  ],
  "blindSpots": [{ "role": "ICF" }]
}
```

Use an empty findings array on an exhaustive negative case. Actionable states are `CONFLICT` and `NEEDS_HUMAN_VERIFICATION`. An anchor identifies a document role, a positive page number and either a cell or a verbatim quote. Use distinct anchors when multiple findings share a rule. A short expert-specified `summaryContains` qualifier can distinguish separate concepts at the same location. Ambiguous many-to-one gold identities are rejected for adjudication. A blind region may be a whole document, page, cell or quoted span. A document-level parse warning counts only for a whole-document gold region. Localized gold regions require matching localized evidence.

The corpus root must contain `corpus-manifest.json`, conforming to the following layout. The illustrative digest placeholders stand for complete lowercase 64-character SHA-256 values. Include a source record for **every** gold anchor role and input, including the SoA and ICF in the preceding example.

```json
{
  "schemaVersion": 1,
  "purpose": "FROZEN_CORPUS_EVALUATION",
  "ledgerSha256": "<approved ledger digest>",
  "rulePackSha256": "<rule JSON digest>",
  "pipelineSha256": "<implementation fingerprint>",
  "cases": [
    {
      "caseId": "STUDY-001",
      "studyFamily": "PARTNER-ONC-A",
      "therapeuticArea": "Oncology",
      "language": "en",
      "templateFamily": "Partner A protocol v3",
      "reviewerAliases": ["SME-1", "SME-2"],
      "annotationEvidenceRef": "ADJ-001",
      "groundTruthSha256": "<ground-truth.json digest>",
      "reviewTiming": { "manualMinutes": 90, "assistedMinutes": 75, "qualityAccepted": true },
      "sources": [
        {
          "role": "PROTOCOL",
          "filename": "protocol.pdf",
          "sha256": "<digest>",
          "ledgerSource": "Partner A study files",
          "rightsEvidenceRef": "PERM-001"
        },
        {
          "role": "SOA",
          "filename": "soa.xlsx",
          "sha256": "<digest>",
          "ledgerSource": "Partner A study files",
          "rightsEvidenceRef": "PERM-001"
        },
        {
          "role": "ICF",
          "filename": "icf.pdf",
          "sha256": "<digest>",
          "ledgerSource": "Partner A study files",
          "rightsEvidenceRef": "PERM-002"
        }
      ]
    }
  ]
}
```

From the candidate checkout on Node 24:

```sh
npm run clinarc:blind-eval -- --corpus-dir /path/to/corpus --out-dir /path/to/reports \
  --ledger /path/to/approved-ledger.json --manifest-sha256 "$APPROVED_MANIFEST_SHA256"
npm run clinarc:blind-eval -- --demo --out-dir /path/to/demo-reports
```

Each run creates a fresh private run directory and leaves previous reports untouched. The CLI prints the actual report paths. The demo uses generated documents, annotations and its own synthetic ledger and manifest. File, ledger and report contents stay with the operator. Reports contain clinical evidence and deserve the same handling as the supplied documents.

## Read the scores

- Each gold finding is matched by its rule and **all** source anchors. A prediction at the wrong location remains an extra alert; the unmatched gold remains missed. Multiple predictions for the same gold count the first emitted match and count subsequent alerts as extra. All predictions, including insufficient-evidence findings, remain in the JSON audit.
- Inspect TP, FP and FN separately for definite conflict, human verification and any actionable alert. A definite gold conflict downgraded to a human-verification prompt is a false negative for definite conflict recall and a hit only in the broader actionable-alert measure. The legacy JSON keys `fatalConflictRecall` and `precision` now reflect the strict conflict class. Empty denominators are JSON `null` and Markdown `N/A`.
- Coverage compares independently annotated blind regions with the actual surfaced evidence. Read its numerator and denominator alongside observed parser warnings. Unreadable source regions and confirmed conflicts in other regions can coexist. A missed gold blind spot yields CLI exit code 2. A successful command means execution and blind-region guard passed; it does not express a clinical release verdict.
- Review counts by therapeutic area, template family and language. Report case, unique family and gold-finding counts distinctly. Thirty cases provide a starting point; related findings and cases cannot be treated as independent evidence for new populations. Inspect raw counts and measurement uncertainty before stating accuracy. Report paired review times and the number of comparable observations.
- Residual errors remain unadjudicated until reviewed. The runner never infers semantic ambiguity from the presence of a false positive and never authorizes model training from the evaluation corpus or unrelated ledger entries. Keep SLM disabled until a separately reviewed decision verifies error causes and actual training permissions.
