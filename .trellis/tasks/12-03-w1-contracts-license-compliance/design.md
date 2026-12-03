# Technical Design: W1 — Contracts, License Ledger, and Compliance Readiness Board

## 1. Module Placement & Boundaries

- **Shared Contracts (`src/shared/clinarc/` or `packages/clinarc-contracts/`)**:
  - Use repository-installed `zod` (`^4.6.6` in root `package.json`) so both Node main process (`src/main/`), React renderer (`src/renderer/`), and the isolated cloud control plane can import pure, browser-safe schemas without Node native dependencies.
  - Keep `MinimalCloudEventPayload` defined with `z.strictObject({...})` and bounded enum/regex tokens (`^[A-Z0-9_.-]{1,64}$`) so arbitrary prose or paths are structurally unrepresentable.
- **License Ledger & Sample Manifests (`docs/clinarc/` + `test/fixtures/clinarc/`)**:
  - Store machine-readable ledger at `docs/clinarc/license-ledger.json` validated by a Vitest config test (`test/config/clinarc-license-ledger.test.ts`), following `docs/development-quick-reference.md` ("Put configuration regression tests in `test/config/`").
  - Separate `canEvaluateLocally: boolean` from `canUseForModelTraining: boolean` and `canRedistributeInRepo: boolean`. Any sample lacking redistribution permission is referenced by SHA-256 + local staging script rather than committed raw into git.
- **Compliance Readiness Board (`docs/clinarc/compliance-readiness-board.md`)**:
  - Enumerate every cloud-persisted column (account email, IP, device fingerprint, timestamps, event codes) and classify each under UK GDPR / ICO guidance (personal data vs. pseudonymized vs. anonymous aggregate), plus explicit SaMD copy guardrails ("本地方案一致性预审", "QA 审阅报告", "可验证的审阅事件记录").

## 2. Key Schemas

- `FindingStateSchema = z.enum(['CONFLICT', 'NEEDS_HUMAN_VERIFICATION', 'INSUFFICIENT_EVIDENCE'])`
- `ParseStatusSchema = z.enum(['PARSED_CLEAN', 'PARSE_DEGRADED', 'PARSE_FAILED'])`
- `TimepointExpressionSchema`: explicitly separates `anchorEvent` (e.g. `FIRST_DOSE`, `RANDOMIZATION`, `SCREENING`), `direction` (`BEFORE`, `AFTER`, `AT`), `nominalOffset`, `windowLower`, `windowUpper`, and `unit` (`HOURS`, `DAYS`, `WEEKS`) to address Master Plan §4.1③ (`Day 1 ± 2 days` vs `within 48 hours before dosing`).

## 3. Compatibility & Rollback

- Purely additive types, documentation, and `test/config/` checks; zero changes to existing `open-science` runtime paths or Prisma tables. Safe instant rollback via `git revert`.
