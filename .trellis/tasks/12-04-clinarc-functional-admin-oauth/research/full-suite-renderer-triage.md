# 全量测试中的 renderer 失败归因

日期：2026-12-04\
任务：`.trellis/tasks/12-04-clinarc-functional-admin-oauth`\
仓库：`/Users/isaac/workspace/AI/clin-arc`

## 范围与结论

本记录覆盖主任务指定的 10 个 renderer 测试文件中的 **43 个失败**，不是全量测试所有失败的统计。

只读排查发现，这 43 项均能对应到 HEAD 已有的品牌切换或非 MVP 功能裁剪与旧测试预期不一致。当前没有证据将这些失败归因于本轮临床规则、SoA/EDC、报告导出、原始文件哈希或 Admin OAuth 改动。

本次 renderer 排查仅读取日志、测试、生产源码和 Git 历史；没有修改相关生产源码、测试或配置，也没有重跑测试。该排查仅更新本文。另获授权的 README MCP 兼容附录修复独立记录于 `.codex/clinarc-functional-admin-oauth/readme-mcp-compat-fix.json`，不属于本文统计的 43 个 renderer 失败。

**最终堆栈核对：**初版文档在全量测试尚未结束时完成静态定位；全量结束后，已逐项读取本记录对应的 43 个 `FAIL` 标题、异常和源码落点，全部与原归因一致。下文同时记录当前工作区的实际失败堆栈、源码和 HEAD 比较证据。

**证据限制：**没有执行独立 HEAD 基线复现，也没有重跑这些 renderer 测试。当前工作区失败栈与 HEAD 相同源码相互印证，不等于完成了完整的基线行为验证；本记录不能用作全量测试通过证明。日志记录的是 README 兼容附录修复前的那次完整运行。

## 证据

- 全量运行日志：`.codex/clinarc-functional-admin-oauth/full-vitest-final.log`。
- 已读取已有提交 `21a36a454` 的相关 diff。其主题为 `feat(clinarc): rebrand Open-Science to ClinArc, prune non-MVP surfaces, and initialize Trellis task tree`；diff 明确删除 Compute 导航、Library 路由、sidebar ResearchVideoDialog/回调和 GitHubStarBadge。
- 后续已有提交 `6d4859e7f` 接入 ClinArc Review Workbench。
- 相关生产入口与 HEAD 相同；本记录所列测试除 SettingsPage 文件中的 W12A 清理外，均与 HEAD 相同。
- `SettingsPage.render.test.tsx` 在本任务开始前已被 W12A 修改。其与 HEAD 的差异仅为删除未使用的 `StrictMode` import 和 `settingsSection` helper；没有修改这 6 个失败用例。
- 本轮未新建 worktree、未执行基线测试。现有源码与 HEAD 一致、已有裁剪提交及已读取的最终失败堆栈共同支持归因；仍需在后续任务修复产品契约后进行对应行为验证。

## 失败分类

以下文件路径均相对于仓库根目录。

| 类别 | 测试文件 | 失败数 | 最终堆栈与源码定位 |
| --- | --- | ---: | --- |
| 旧品牌与旧资源地址预期 | `src/renderer/src/pages/settings/AppVersionSection.render.test.tsx` | 18 | 仍硬编码 Open-Science、© 2026 AIPOCH、AIPOCH 文档/下载地址及原 GitHub 仓库。组件实际消费 ClinArc 的共享 APP 配置。 |
| 旧品牌预期 | `src/renderer/src/pages/settings/StoragePanel.render.test.tsx` | 1 | 期待 Open-Science manages this folder；DataRootWarning 实际通过 APP.name 插入 ClinArc。 |
| 旧品牌预期 | `src/renderer/src/pages/onboarding/LocationStep.render.test.tsx` | 1 | 同一 DataRootWarning 仍被断言为 Open-Science。 |
| 旧品牌预期 | `src/renderer/src/components/components-i18n.render.test.tsx` | 1 | 中文提示的插值仍期待 Open-Science；产品名实际为 ClinArc。 |
| 旧仓库地址预期 | `src/renderer/src/pages/workspace/error-report.test.ts` | 1 | 期待 /aipoch/open-science/issues/new；当前配置指向 ClinArc 仓库。 |
| 已裁剪入口与旧 UI 预期 | `src/renderer/src/pages/settings/SettingsPage.render.test.tsx` | 6 | SETTINGS_GROUPS 已删除 Compute 导航；6 个用例仍通过 navButton('Compute')!.click() 进入表单，查不到该按钮。 |
| 已裁剪入口与旧 UI 预期 | `src/renderer/src/pages/workspace/WorkspacePage.compute-entry.test.tsx` | 12 | Sidebar 已移除 Compute 按钮；公共 renderPage 辅助函数仍查询并返回该按钮，后续 capability、拒绝处理和持久化就绪断言无法到达。 |
| 已裁剪路由与旧 UI 预期 | `src/renderer/src/App.test.tsx` | 1 | 测试设置 view='library' 并期待 Literature 渲染计数为 1；ApplicationPresentationHost 当前只有 home、clinarc-review 和 Workspace 分支，Literature 计数保持 0。 |
| 已裁剪入口与旧 UI 预期 | `src/renderer/src/pages/workspace/WorkspaceSidebar.session-gestures.test.tsx` | 1 | Sidebar 的 Research film 回调及对话框已删除；测试仍尝试点击 research-explanation 并期待 drawer 关闭及对话框出现。 |
| 已裁剪 UI 与旧结构预期 | `src/renderer/src/pages/workspace/workspace-components.test.tsx` | 1 | 仍要求 GitHubStarBadge 的 workspace 变体；该 UI 已删除。 |
| **合计** | **10 个文件** | **43** | **22 个旧品牌/资源地址预期，21 个旧产品入口/路由/结构预期。** |


## 最终 FAIL 堆栈核对

已核对的 43 个最终失败落点与上述分类一致，未出现需要改判为本轮临床功能或 OAuth 回归的堆栈。以下源码位置来自完整日志，均为本次失败时的测试版本。

| 测试文件 | 数量 | 实际异常或断言落点 |
| --- | ---: | --- |
| `App.test.tsx` | 1 | 第 969 行：`expected +0 to be 1`，Literature 组件没有被当前路由挂载。 |
| `components-i18n.render.test.tsx` | 1 | 第 83 行：实际中文提示含 ClinArc，断言仍要求 Open-Science。 |
| `LocationStep.render.test.tsx` | 1 | 第 110 行：旧 `Open-Science manages this folder` 文案匹配失败。 |
| `AppVersionSection.render.test.tsx` | 18 | 第 48、60、72、111、144、163、351 行：旧产品名、版权、仓库与 AIPOCH 资源地址预期和当前 ClinArc 配置不匹配；第 144 行包含 9 种 locale，第 351 行包含 4 种更新状态。 |
| `SettingsPage.render.test.tsx` | 6 | 第 4832 行的 4 个参数化用例，以及第 5100、5147 行：`Cannot read properties of undefined (reading 'click')`，均停在 `navButton('Compute')!.click()`。 |
| `StoragePanel.render.test.tsx` | 1 | 第 936 行：旧 `Open-Science manages this folder` 文案匹配失败。 |
| `WorkspacePage.compute-entry.test.tsx` | 12 | 均停在公共 `renderPage` 第 174 行：`Unable to find an accessible element with the role "button" and name "Compute"`。 |
| `WorkspaceSidebar.session-gestures.test.tsx` | 1 | 第 156 行：尝试调用已裁剪的 Research film 入口后，sidebar `inert` 断言为 `expected false to be true`。 |
| `error-report.test.ts` | 1 | 第 87 行：实际 `/Panda-Intelligence/clin-arc/issues/new` 与旧 `/aipoch/open-science/issues/new` 不匹配。 |
| `workspace-components.test.tsx` | 1 | 第 68 行：仍要求源码含 `<GitHubStarBadge variant="workspace" />`。 |

核心生产证据：

- `src/shared/app-config.ts`：ClinArc 名称、版权、仓库及资源地址。
- `src/renderer/src/components/DataRootWarning.tsx`：通过 APP.name 插值提示。
- `src/renderer/src/pages/settings/AppVersionSection.tsx`：展示 APP 名称、版权及资源链接。
- `src/renderer/src/pages/settings/SettingsPage.tsx`：SETTINGS_GROUPS 中无 Compute 入口，底层表单代码仍保留。
- `src/renderer/src/ApplicationPresentationHost.tsx`：当前 home / clinarc-review / Workspace 路由分支。
- `src/renderer/src/pages/workspace/WorkspaceSidebar.tsx`：Compute、Research film、GitHubStarBadge 已裁剪。
- `src/renderer/src/pages/workspace/session-action-menu.ts`：缺少 onOpenResearchFilm 时隐藏 research-explanation 动作。

日志中同时出现 React act 环境告警。最终堆栈已给出上述具体按钮查询、字符串与结构断言落点，不应仅凭 act 告警另行归因。

## 独立的真实发布配置缺口

`src/shared/app-config.ts` 保留以下占位配置：

- `https://clinarc.local/docs/`
- `https://clinarc.local/download`
- `https://updates.clinarc.local/clinarc/...`

`AppVersionSection.tsx` 正在将文档和下载地址展示为可点击资源入口。更新配置也保留了占位 manifest 地址。

这属于 HEAD 已有的发布配置缺口。此次没有验证这些地址可达，也没有配置、部署或验证公开的文档、下载与更新服务。**把测试期望改为引用同一个 APP 常量，不能证明对应服务可用。**

后续应在 W12A / 发布任务中明确接续：

1. 使用已确认的产品资源配置，并验证目标与产品承诺一致。
2. 对尚未配置的资源提供明确的未配置或不可用状态，避免将占位地址当作可用服务。
3. 保留链接参数、安全属性、翻译及未配置状态的行为验证；配置一致性检查与真实服务可用性验证应分别记录。

本任务未扩大范围修改这些 UI 或配置。

## 未接线的网络防护 descriptor

`src/main/clinarc/product-profile.ts` 的 `describeHostNetworkPosture` 返回过以下文案：

> 当前运行在应用级本地离线拦截模式（Chromium + Node 双层出站守卫）；如需内核级阻断可启用企业防火墙或 WFP 策略。

对 `src`、`test`、`cloud-control-plane` 的引用搜索只发现该函数的定义，以及 `src/main/clinarc/clinarc-network-isolation.node.test.ts` 中的导入和调用。没有找到 renderer、IPC 或运行时消费者。

因此当前应将其记录为**未接线 descriptor**。该返回值不构成全局网络防护已接线、实际启用或已验证的证据；也未发现该字符串被当前对外 UI 展示。此次没有修改该描述或网络实现。后续接线与实机验证由发布相关任务明确追踪。

## 最窄后续处理原则

不通过删除断言或跳过套件掩盖产品边界不一致。

- 品牌测试更新为明确的 ClinArc 产品契约，同时保留版本、翻译插值、许可证、跳转参数与安全属性断言。外部资源地址需另行解决真实配置问题。
- 对有意裁剪的入口，增加入口不存在且不会触发相关动作的产品边界断言。仍需保留的底层 Compute、导航保护或能力检查，由明确的组件/控制器契约覆盖；避免使用已不存在的 UI 入口启动测试。
- App 的全局搜索用例应覆盖当前 ClinArc 工作台及页面渲染行为，并明确旧路由的产品策略。
- 结构测试继续验证页面私有组件边界，同时明确当前产品不展示已裁剪的 upstream badge。

以上是后续任务建议，不是本轮已经实施或验证的变更。

## 与本轮核心功能证据分开记录

本轮临床规则、SoA/EDC 导出、报告证据与审阅溯源、原始文件字节哈希以及 Google/Microsoft Admin OAuth 的聚焦行为验证，由主任务的独立测试日志与验收记录提供证据。

上述核心功能验证不能被这份 renderer 静态归因替代，也不能用来宣称全量 npm test 已通过。反之，本记录中的旧产品预期失败不应在没有具体调用链或失败栈证据的情况下被标记为本轮核心功能回归。

全量测试最终结果、环境问题、旧产品测试契约整理与发布配置缺口，由 W12A / 发布任务接续并明确关闭。
