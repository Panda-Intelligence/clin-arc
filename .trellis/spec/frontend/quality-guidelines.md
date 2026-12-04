# Quality Guidelines

> Mandatory i18n, regulatory wording, and test verification standards.

## Mandatory 8-Locale i18n Rule (`AGENTS.md`)

- Every user-visible string in `src/renderer/` (JSX text, `aria-label`, `placeholder`, `alt`, `hint`, conditional labels) MUST go through `t('English source text')` or `<Trans>`.
- English is the source key; all 8 translated locale files under `src/shared/i18n/locales/` (`de.json`, `es.json`, `fr.json`, `ja.json`, `ko.json`, `ru.json`, `zh-Hans.json`, `zh-Hant.json`) MUST include matching entries with identical `{{placeholder}}` and `<tag>` markers.
- `zh-Hans.json` and `zh-Hant.json` are enforced by character-level script-purity guards (`resources.test.ts`): never copy Simplified characters into `zh-Hant` or Traditional characters into `zh-Hans`.
- Run `npx vitest run src/renderer/src/i18n/resources.test.ts` after any UI copy change.

## 当前界面契约的测试迁移

- 公共导航移除后，保留内部编辑器的单元夹具可使用真实 store intent 建立状态；继续检查保存、取消、关闭、异步完成及 data-settings-active-panel，并明确断言旧公共入口缺席。
- 搜索覆盖等展示隔离应以当前实际渲染的页面为对象。零额外渲染预算在真实 composition 边界实现，测试 mock 保持普通组件；不能给 mock 加 memo 来制造绿色结果。保留 DOM 身份、草稿与 inert/aria-hidden 恢复断言。
- 品牌/链接预期应迁移至当前产品配置，继续独立检查精确路径、语言映射和动作；不能调用待测 helper 计算预期或宽泛匹配绕过差异。

## Mandatory ClinArc Wording Redlines (Master Plan v004)

- Use **"本地方案一致性预审"** (`Local protocol consistency pre-review`), NEVER "隐私预审".
- Use **"QA 审阅报告"** (`QA Review Report`), explicitly non-CSR; NEVER claim CSR generation.
- Use **"可验证的审阅事件记录"** (`Verifiable review event log`), NEVER claim "FDA 21 CFR Part 11 certified" or "immutable WORM".
