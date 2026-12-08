# P1 trim non-ClinArc upstream capabilities

## Goal

Shrink the shipped surface to what ClinArc needs. This lowers maintenance load, attack surface and the effort of answering customer security questionnaires.

## Requirements

- R1: Inventory inherited Open-Science capabilities: bundled skills (`resources/skills/` such as alphafold2, esmfold2, evo2, scvi-tools and ligandmpnn), notebook/R/Python runtimes, remote compute and CLI/MCP groups. Classify each as **needed by the ClinArc workflow**, **needed by the build or tests only**, or **unused**.
- R2: For **unused** items, prefer excluding them from the ClinArc product profile and package (`electron-builder.clinarc.yml`) over deleting source, so upstream merges stay cheap.
- R3: Record the before and after installer size, the bundled-runtime list and the outbound-capable components.
- R4: Record the CLI/MCP boundary per AGENTS.md for anything removed from ClinArc exposure.

## Acceptance Criteria

- [ ] Inventory table with a classification and rationale for each item.
- [ ] The ClinArc package excludes unused capabilities; W12B acceptance still passes.
- [ ] Size and attack-surface delta recorded.

## Notes

- Do this after W12A merges to avoid conflicts with the validation snapshot.
