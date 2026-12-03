# PRD: W3 — Pluggable EDC Draft Spec Exporter and Sandbox-Gated Adapter Slot

## Goal & User Value

Provide a safe, honest handoff from reviewed Protocol/SoA facts to downstream EDC study-build teams via a **Generic CSV/Excel Draft Specification ("规格草稿/候选配置")** and an isolated **EDC Adapter Plugin Interface** (`Medidata Rave ALS` / `Veeva Extended ODM`) governed by a strict **3-tier verification gate** — preventing unverified compatibility claims across vendor versions and sponsor standards (Master Plan v004 §3, §7 W3, §8②⑤, §9.5–§9.6).

## Confirmed Facts

- Master Plan §3 & §9.6 explicitly withdraw any blanket promise of "simultaneous one-click Rave ALS + Veeva ODM import":
  - **Medidata Rave (Architect ALS)**: Official documentation distinguishes Architect `.als` exports from generic `.xlsx` exports; not all Rave versions or sponsor global libraries accept an arbitrary `.xlsx` layout.
  - **Veeva Vault EDC (ODM)**: Official documentation marks standard ODM import as legacy since `19R3` (Dec 2019) in favor of Veeva Extended ODM, with restrictions such as initial-casebook-only import on newer studies; "conforms to CDISC ODM 1.3.2" does NOT imply "imports cleanly into a current Veeva study".
- Master Plan §7 W3 & §9.6 establish a hard rule: **each vendor adapter is an independent plugin that never shares verification status with another vendor; without Tier-3 verification in a legally authorized target sandbox, Week 3 skips vendor adapter claims and labels outputs strictly as "规格草稿/候选配置"**.

## Requirements

- **REQ-W3C-1 (Default Generic CSV/Excel Draft Specification)**: Export reviewed `Protocol / SoA` visit schedules, forms/procedures, units, conditional footnotes, and source page/cell anchors into a clean, human-auditable **Generic CSV/Excel Draft Specification** explicitly watermarked and titled as **"规格草稿 / 候选配置（供数据管理与建库人员人工核对，未经目标 EDC 沙箱导入验证）"**.
- **REQ-W3C-2 (Isolated EDC Adapter Plugin Slot & 3-Tier Verification Ledger)**:
  - Define `EdcAdapterPlugin` interface attached to the local engine (`src/main/clinarc/edc-adapters/`) where each plugin (`rave-als`, `veeva-extended-odm`) declares its independent `VerificationBadge`:
    - `TIER_1_STRUCTURAL`: schema/sheet/XML structure check passed;
    - `TIER_2_SME_SEMANTIC`: visits, forms, data types, codelists, and edit-check semantics confirmed by DM SME;
    - `TIER_3_SANDBOX_VERIFIED`: round-trip imported, tested, and re-exported in an authorized target EDC version + customer library sandbox (recording exact vendor version, standard library version, and license/sandbox authorization ID per §5.3 & §9.6).
  - UI and exported file headers MUST dynamically reflect the exact verified tier and target version, forbidding "production-ready build" labels unless `TIER_3_SANDBOX_VERIFIED` is recorded for that exact target.
- **REQ-W3C-3 (Conditional Single-Adapter Validation)**: Implement Tier-1 structural builders/parsers for Rave ALS `.xlsx` or Veeva Extended ODM **only behind the plugin boundary**, and run Tier-3 validation in Week 3 **if and only if** an authorized sandbox is recorded in the License Ledger; otherwise exit cleanly after shipping REQ-W3C-1 + REQ-W3C-2.

## Ordering & Dependencies

- **Upstream**: Requires `12-03-w1-contracts-license-compliance` (License/Sandbox Ledger) and `12-03-w2-document-parser-fact-ir` (`AnchoredClinicalFact` SoA/visit IR).
- **Downstream Consumers**: Feeds §8⑤ Delivery Evidence if an authorized EDC partner sandbox is present.

## Acceptance Criteria

- **AC-W3C-1**: Generic CSV/Excel Draft Specification exports cleanly to an isolated output folder with 100% traceability back to Protocol/SoA page/cell anchors and carries mandatory draft watermark/labeling.
- **AC-W3C-2**: Architecture & unit tests prove `rave-als` and `veeva-extended-odm` plugins have isolated state, cannot mark `TIER_3_SANDBOX_VERIFIED` without a valid sandbox authorization receipt + target version string, and never share verification state.
- **AC-W3C-3**: If no authorized sandbox entry exists in `docs/clinarc/license-ledger.json`, vendor export options either remain hidden behind feature gate or display explicit "Unverified Draft — No Authorized Target Sandbox" status.

## Out of Scope

- Claiming universal Medidata Rave or Veeva Vault EDC import compatibility without a concrete target sandbox receipt.
