# ClinArc 持续开发总结

日期：2026-12-04（Asia/Shanghai）

项目：`/Users/isaac/workspace/AI/clin-arc`\
分支：`clinarc/w12a-root-toolchain-validation`\
当前 HEAD：`3b526d05c3ee3cb563a7b872b54a7c655c8bcc4e`

## 当前结论

本轮已实现并验证公开资源缺省处理、远端更新开关、本地安装恢复、ClinArc 对外文案，以及 Google/Microsoft Admin 登录后的会话切换与过期恢复。桌面专项、控制面后端与界面测试、类型检查、控制面生产构建和模块登记检查均通过。

当前工作树仍包含前一轮临床功能、OAuth、计费修复及其他会话的改动。本轮没有提交、推送或部署。全仓库测试和实际发行验收仍未完成，任务继续保持 in_progress。

## 一、产品资源和更新功能

### 修复的实际问题

官网、文档、社区、下载页和更新 manifest 之前使用开发占位地址，界面仍会产生可点击入口，后台也可能发起无效更新请求。现在统一通过共享配置判断资源是否已配置；空值、无效地址、非 HTTPS、带凭证地址和本地开发地址不对外呈现为可用资源。

| 场景 | 当前行为 |
| --- | --- |
| 官网未配置 | 首页和引导页显示 ClinArc 品牌文字 |
| 文档或下载页未配置 | About 保留说明，明确提示尚未配置；Windows 帮助菜单相应入口禁用 |
| 社区未配置 | 不生成不可用的社区链接 |
| 更新 manifest 未配置 | 不发起远端检查、新下载或 release notes 获取，不启动自动检查定时器 |
| 已有经过验证的本地安装包 | 仍可查看位置、安装和恢复 |
| 从只读磁盘运行 | 可以直接打开本地安装说明，显示移动到 Applications 后重新打开的步骤 |
| 旧版本 host 没有新增状态字段 | 保持既有接口兼容 |

`UpdateStatus.updatesConfigured` 是可选字段：明确为 false 时关闭远端更新操作；缺失时兼容旧 host。已有包的 hash、来源、签名及安装占用检查继续执行。

文档 URL 使用 pathname 拼接语言和安装路径，保留 query；安装说明使用 manual-update fragment。已补充带 query/hash 的回归，避免配置真实文档站后出现错误路径。

HTTPS 配置校验仅说明地址符合配置约定，不表示站点已经部署或可访问。目前仍需提供真实发布资源。

## 二、Google / Microsoft Admin 会话

前一轮已经接入 Google 和 Microsoft 的服务器端 OIDC 登录。本轮修复重点是登录后的真实使用状态：

| 问题 | 修复结果 |
| --- | --- |
| 另一标签页重新登录后，旧页继续使用旧 CSRF | 精确识别 403 INVALID_CSRF，清空旧身份和私有视图，重新确认当前会话 |
| 普通权限拒绝被误认为会话轮换 | 普通 403、非 JSON 403 保留原错误语义 |
| 恢复会话时重复执行之前的保存/退出操作 | 恢复不自动重发写操作，管理员需明确再次操作 |
| 旧请求迟到，清掉新会话或写入旧结果 | 父会话代次、组件生命周期和请求代次共同校验；过时响应不更新状态、不显示结果、不触发后续刷新 |
| 旧会话通知、草稿或一次性结果残留 | 会话切换、到期和退出时重建私有界面及通知容器 |
| 旧过期计时器在恢复期间触发 | 计时器先核对所属会话代次，不能取消新的会话确认 |
| 退出请求失败却显示已退出 | 仅 204 视为确认退出；401 清除失效会话，其他失败保留明确可重试状态 |

服务器仍按不可变身份白名单授予管理员权限，浏览器会话沿用 HttpOnly cookie 与 CSRF 保护。本轮未扩大授权范围。

独立复核发现并修复了迟到鉴权回调、跨会话通知、旧 expiry timer 三类竞态。新增测试均覆盖具体失败场景；最后的 timer 回归在修复前失败，修复后通过。

真实 Google/Microsoft 授权页面、企业租户和 Cloudflare 环境尚未联调。本轮后端测试使用真实 RSA 签名的合成 OIDC 响应和 SQLite-backed D1，不能替代真实供应商验收。

## 三、ClinArc 命名与语言资源

首页、引导页、设置页、更新、安装与恢复提示继续统一使用 `APP.name = ClinArc`。品牌文案使用 `{{appName}}` 插值，并同步八种语言资源。

修复了韩语动态品牌后助词问题，更新俄语审定 fixture，清理失去消费者的旧翻译 key。资源守卫保持原强度。内部兼容 wire 值继续通过准确映射显示为 ClinArc，其他后端诊断保留原始含义。

本轮同步调整了相关 E2E 品牌选择器；未运行实际 Electron/Playwright E2E。

## 四、本轮验证

所有命令在远端 Mac 的项目根目录运行，固定 Node 24.12.0；没有修改系统默认 Node。

| 验证范围 | 实际结果 |
| --- | --- |
| 桌面共享配置、main/update 全目录及相关 UI/本地化 | 57 个测试文件；1,737 通过、25 按既有平台条件跳过、0 失败 |
| 根项目 typecheck | 通过，exit 0 |
| Cloud Node 后端测试 | 66/66 通过，无跳过 |
| Admin DOM | 26/26 通过，无跳过；AdminApp 21，Dashboard 5 |
| Cloud typecheck | 通过，exit 0 |
| Cloud Vite 生产构建 | 通过，exit 0 |
| 模块消费者生成/检查与 ownership 审计 | 通过 |
| 模块登记测试 | 8 文件，1,802/1,802 通过 |
| 全项目 lint | exit 0；0 errors、292 warnings，均为 prettier/prettier 格式提示 |
| 最后一次 Admin 修改后的 6 文件 ESLint | 0 errors、0 warnings |
| git diff --check | 通过 |

桌面专项于 13:53 完成；登记测试于 13:56 完成；最终控制面后端、类型、构建和 DOM 联合验证于 14:01 完成；全项目 lint 于 14:02 完成。

桌面测试前后记录了 2,631 个文件的 SHA-256，运行期间无变化，交付复核也与记录一致。控制面最后一次联合验证使用最终 timer 修复后的源码，9 个核心文件的前后指纹一致。详细交付复核结果另存于本任务 research/continuation-final-verification.json。

全项目 lint 执行期间发生过最后两处 Admin timer 修正，因此同时保留修改后的独立 scoped lint 和最终 Cloud 验证记录；不把早于修改的局部结果当作最终结果。

### 证据位置

项目日志目录：

`/Users/isaac/workspace/AI/clin-arc/.codex/clinarc-functional-admin-oauth/continuation`

- `product-resources-final.json`：精确命令与前后源码指纹。
- `product-resources-final-summary.json`：57 文件与测试结果汇总。
- `product-resources-final-vitest.json`：完整 Vitest 原始结果。
- `typecheck.json`、`lint.json`：根检查结果及日志路径。
- `registration-validation.json`：登记和消费者检查命令、结果。
- `cloud-validation.json`：最终四步控制面验证与指纹。
- `cloud-node.log`、`cloud-dom.log`、`cloud-typecheck.log`、`cloud-build.log`：具体输出。

Admin 最后修正后的独立验证：

`/Users/isaac/workspace/AI/clin-arc/.codex/clinarc-functional-admin-oauth/admin-session-timer-final-results.json`

## 五、关键实现和配置入口

| 用途 | 文件 |
| --- | --- |
| 产品名称、资源配置和 URL 构造 | `/Users/isaac/workspace/AI/clin-arc/src/shared/app-config.ts` |
| 远端更新能力状态 | `/Users/isaac/workspace/AI/clin-arc/src/shared/update.ts` |
| 更新主流程 | `/Users/isaac/workspace/AI/clin-arc/src/main/update/service.ts` |
| Electron 更新策略 | `/Users/isaac/workspace/AI/clin-arc/src/main/update/electron-updater-strategy.ts` |
| Admin 身份和会话边界 | `/Users/isaac/workspace/AI/clin-arc/cloud-control-plane/dashboard/AdminApp.tsx` |
| Admin 请求与旧结果处理 | `/Users/isaac/workspace/AI/clin-arc/cloud-control-plane/dashboard/ControlPlaneDashboard.tsx` |
| OAuth 配置、白名单、回调路径 | `/Users/isaac/workspace/AI/clin-arc/cloud-control-plane/README.md` |
| 公开资源及更新约定 | `/Users/isaac/workspace/AI/clin-arc/docs/clinarc/product-resource-configuration.md` |

OAuth 正式配置需要实际的 ADMIN_PUBLIC_ORIGIN、Google/Microsoft client ID 和 secret、Microsoft tenant、不可变身份 allowlist，以及已应用迁移的 D1。Google 和 Microsoft 的回调分别为 `/v1/auth/callback/google`、`/v1/auth/callback/microsoft`。凭证应通过既有部署配置机制提供。

## 六、后续开发顺序与整合边界

1. 整合独立 W12A 工具链修复，然后对最终合并源码运行全量仓库测试。W12A 位于独立工作树，尚未完成最终全量验收；本轮没有复制其变化中的文件。上一轮主树全量结果仍有 153 个失败测试，本轮专项通过不能将其改记为全仓库通过。
2. 逐项整合共享文件，尤其是 app-config 的可选产品 URL 与运行时制品地址、main/index 的安装资源路径与启动顺序、Linux 下载 fixture、模块消费者登记。整合要保留双方行为，不能整文件覆盖。
3. 完成真实安装包验证，覆盖安装资源、离线临床流程、启动、更新和恢复。当前测试结果未替代实际安装包验收。
4. 配置真实 HTTPS Admin 环境并完成 Google/Microsoft 登录、白名单拒绝、跨标签页切换、退出和会话到期联调，再验证正式更新服务。
5. 在明确的整合快照上整理提交。当前工作树存在多轮和并行修改，尚未形成提交或 PR。

详细整合记录：

`/Users/isaac/workspace/AI/clin-arc/.trellis/tasks/12-04-clinarc-functional-admin-oauth/research/w12a-integration-notes.md`

本轮实施报告：

`/Users/isaac/workspace/AI/clin-arc/.trellis/tasks/12-04-clinarc-functional-admin-oauth/development-continuation-report.md`
