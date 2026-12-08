# Instrument selection in ClinArc

Open **Sponsor study design → eCOA selection**. The directory starts with two links to instrument owners (EORTC QLQ-C30 and EuroQol EQ-5D-5L). These references carry an unknown permission status. Unspecified translations, recall periods and completion times are left blank. Open the owner's page for authoritative information or to request permission.

Search by name or measurement concept. Population, BCP 47 language tag and reported permission filters are combined. For example, `en` matches a recorded `en-US` version, while `en-GB` does not. Missing data do not satisfy a filter. A candidate can be shortlisted or excluded with a recorded reason. The reviewer makes and documents the final decision in the project. A catalog's claim does not automatically authorize using the instrument, a translation, electronic implementation or scores.

## Import licensed metadata

Import a local UTF-8 JSON file of at most 512 KiB. Use only metadata your organization is entitled to process. Each project supports up to 150 imported versions. Accepted fields are fixed, short metadata strings. Questionnaire items, response options, scoring instructions and extra fields are rejected. The same instrument ID and version may be imported again with identical metadata. Change the version when a source changes. Save the study revision to retain the local catalog with its evidence and decisions.

Example schema (replace the example source URLs and local rights reference with actual evidence):

```json
{
  "schemaVersion": 1,
  "use": "authorized-instrument-metadata",
  "entries": [
    {
      "id": "ORG-INSTRUMENT-01",
      "version": "2026-12",
      "name": "Example instrument",
      "concept": "Physical function",
      "population": "Adults",
      "languages": ["en-US", "fr"],
      "recall": "",
      "burden": "",
      "sourceUrl": "https://example.org/instruments/example",
      "permissionUrl": "https://example.org/rights",
      "reportedPermission": "metadata",
      "rightsReference": "ORG-RECORD-001"
    }
  ]
}
```

Permission values are `unknown`, `metadata` and `study-use-reported`. The latter two require a rights reference. The catalog preserves the statement's provenance; every newly shortlisted instrument begins with an unverified study-specific permission. Record the authorized languages, territories, modes and conditions with the responsible rights holder before confirming use.

Sources for the two built-in references: [EORTC QLQ-C30](https://qol.eortc.org/questionnaire/eortc-qlq-c30/), [EORTC permission requests](https://qol.eortc.org/form/), [EuroQol EQ-5D-5L](https://euroqol.org/information-and-support/euroqol-instruments/eq-5d-5l/) and [EuroQol registration](https://registration.euroqol.org/).
