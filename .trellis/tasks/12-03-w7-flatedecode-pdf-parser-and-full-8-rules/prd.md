# W7: Multi-Page FlateDecode PDF Coordinate/Table Parser & Full 8-Category Consistency Rule Pack

## Scope
1. **MVP-1 (Real Multi-Page `/FlateDecode` PDF Text, Cross-Page SoA Table & `bbox` Extraction)**:
   - Decode `/FlateDecode` (and `/ASCIIHexDecode` / `/ObjStm`) compressed PDF streams via Node `zlib.inflateSync` / `zlib.inflateRawSync` with zero AGPL dependencies.
   - Traverse `/Catalog` -> `/Pages` -> `/Kids` in page order and interpret PDF text/graphics operators (`cm`, `q`, `Q`, `BT..ET`, `Tf`, `TL`, `Tm`, `Td`, `TD`, `T*`, `Tj`, `TJ`, `'`, `"`) to compute exact `[xMin, yMin, xMax, yMax]` bounding boxes.
   - Reconstruct spatial multi-column Schedule of Assessments (SoA) tables across page boundaries (stitching repeated-header and headerless continuations) and bind table footnotes.
   - Fail closed (`PARSE_FAILED` `SCANNED_PDF_LOW_TEXT_DENSITY`) on scanned image-only XObject pages when no OCR adapter is attached, and surface `< 0.85` confidence as `PARSE_DEGRADED` (`LOW_OCR_CONFIDENCE`) via `OfflineOcrPageProvider`.
2. **MVP-3 (Full 8-Category Consistency Rule Pack & Clinical Synonym Lexicon)**:
   - Expand `resources/clinarc-rules/core-consistency-v1.json` (`v1.1.0`) and `evaluateConsistencyBundle` to cover all 8 `RuleCategory` types (`CA-PARSE-GATE-001` through `CA-SAMPLE-SIZE-ARMS-008`).
   - Add `clinical-synonyms.ts` normalizing cross-document medical procedure/lab aliases (`12-Lead ECG` / `Electrocardiogram`, `Core Needle Biopsy` / `Fresh Tumor Biopsy`, `PK Blood Draw` / `Pharmacokinetic Blood Sample`, `Complete Blood Count` / `CBC`, `Serum/Urine β-hCG`).
