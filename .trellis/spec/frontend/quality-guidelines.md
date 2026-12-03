# Quality Guidelines

> Mandatory i18n, regulatory wording, and test verification standards.

## Mandatory 8-Locale i18n Rule (`AGENTS.md`)

- Every user-visible string in `src/renderer/` (JSX text, `aria-label`, `placeholder`, `alt`, `hint`, conditional labels) MUST go through `t('English source text')` or `<Trans>`.
- English is the source key; all 8 translated locale files under `src/shared/i18n/locales/` (`de.json`, `es.json`, `fr.json`, `ja.json`, `ko.json`, `ru.json`, `zh-Hans.json`, `zh-Hant.json`) MUST include matching entries with identical `{{placeholder}}` and `<tag>` markers.
- `zh-Hans.json` and `zh-Hant.json` are enforced by character-level script-purity guards (`resources.test.ts`): never copy Simplified characters into `zh-Hant` or Traditional characters into `zh-Hans`.
- Run `npx vitest run src/renderer/src/i18n/resources.test.ts` after any UI copy change.

## Mandatory ClinArc Wording Redlines (Master Plan v004)

- Use **"本地方案一致性预审"** (`Local protocol consistency pre-review`), NEVER "隐私预审".
- Use **"QA 审阅报告"** (`QA Review Report`), explicitly non-CSR; NEVER claim CSR generation.
- Use **"可验证的审阅事件记录"** (`Verifiable review event log`), NEVER claim "FDA 21 CFR Part 11 certified" or "immutable WORM".
