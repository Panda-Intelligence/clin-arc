# ClinArc 开发进展：临床会话隔离与 Admin 登录预览

日期：2026-12-04（Asia/Shanghai）\
项目：`/Users/isaac/workspace/AI/clin-arc`\
分支：`clinarc/w12a-root-toolchain-validation`\
HEAD：`3b526d05c3ee3cb563a7b872b54a7c655c8bcc4e`

## 当前结论

本轮完成了两项实际功能修复：

1. 临床审阅工作台切换会话时，旧来源文档、证据包和异步结果不会串入新会话；会话列表也不会被较早的读取结果覆盖。
2. Admin 预览在合法 HTTPS origin 末尾带斜杠时，可以正确进入 Google/Microsoft 登录链路，并保留严格配置校验。

两项修改均有修复前失败、修复后通过的回归证据，并经过独立复核。最终 Workbench DOM 为 24/24，新 Admin HTTP 回归为 8/8；临床与控制面联合原生测试 123/123、账本测试 1/1、模块登记 1802/1802 均通过。

整体项目仍在开发中：W12A 的新完整仓库结果尚未形成，真实安装包和真实供应商/Cloudflare 验收仍待完成。本轮未提交、推送或部署。

## 一、临床工作台：阻止跨会话串用

### 原问题

A 会话包含 Protocol、SoA 和 ICF，且已经导出过加密证据包。恢复仅包含 Protocol 的 B 会话时，旧实现只更新 B 中存在的角色，A 的 SoA/ICF 路径仍留在输入框。随后重新预检查会把旧文档作为 B 的输入。

此外，上次证据包路径没有清理，验证按钮会优先使用 A 的包；A 的导出、验证、人工审阅或加载结果若迟到，还可能覆盖 B 的界面。

### 当前行为

| 场景 | 修复后的行为 |
| --- | --- |
| B 缺少 SoA/ICF，或历史快照缺少 sources | 对应来源输入完整清空 |
| 开始加载或重新预检查 | 同步使旧快照失效，清理审阅草稿、筛选、锚点、口令、证据包路径及验证结果 |
| React 尚未提交新界面，旧按钮回调触发 | 同步 snapshot ref 阻止发送旧快照操作 |
| 旧 load/run/QA/EDC/verify/disposition 完成或失败 | 按所属会话代次拒绝旧结果和旧错误，不触发后续列表刷新 |
| 同一个 session ID 重新运行 | 仍创建新代次，避免仅凭 ID 接受旧结果 |
| 旧原生文件/目录选择器返回 | 不覆盖新会话路径 |
| 组件卸载后请求完成 | 不再更新投影或刷新会话列表 |
| 当前会话正常审阅、导出和验证 | 原有操作保持可用 |

已经发出的 IPC 不会因此撤销，原请求的后端副作用仍归它自己的 session ID。本轮限制的是旧结果在前端的接收与呈现，没有变更数据库、IPC 数据结构、临床规则或报告格式。

### 独立复核追加的列表修复

初始会话列表读取和后续刷新原先没有统一的请求顺序。初始旧空列表迟到，可能把刚创建的 Resume 入口清掉；同会话两次刷新也可能倒序覆盖。

现在所有列表读取共用递增请求序号，仅最新请求可以更新列表，同时保留卸载与会话代次检查。

### 回归证据

- 首批 15 项回归在原实现上全部失败，覆盖旧角色、旧证据、迟到结果、恢复失败和卸载。
- 增补正常当前操作、同 ID 重跑、同步旧按钮和原生选择器等场景后，22/22 通过。
- 最后两项列表顺序回归在修复前为 22 passed / 2 failed；同一测试文件修复后为 **24/24 passed，无跳过**。
- 最后生产差异仅增加列表序号及两处接收条件；独立 reviewer 确认此前的会话隔离逻辑和 22 项断言均保留。

## 二、Admin：修复 HTTPS origin 尾斜杠

### 原问题

例如配置 `ADMIN_PUBLIC_ORIGIN=https://admin.preview.test/`，旧 HTTP adapter 直接与 `/v1/auth/session` 拼接，生成双斜杠路径。请求落入静态 SPA 页面，返回 HTML 200，登录界面因此无法读取会话或提供登录入口。

### 当前行为

adapter 使用独立的规范化 origin 构造 Request，原始环境配置仍原样交给 OIDC 验证器。

| 配置或操作 | 实际行为 |
| --- | --- |
| 合法 HTTPS origin，有/无根路径尾斜杠 | Session JSON 正常，Google/Microsoft 可进入登录 |
| 带非根路径、query、fragment、凭证或 HTTP 的可解析配置 | Provider 不启用；登录返回 503 OAUTH_NOT_CONFIGURED；私有 overview 返回 401 |
| 未配置 origin，且显式关闭本地免鉴权 | 保持未登录，不启用 preview bypass |
| 成功的签名测试 callback | 303 到规范 origin，两个独立 Set-Cookie 经 Node HTTP 发出 |
| 使用 PORT=0 | 启动日志显示实际分配端口 |

未修改 Provider 端点、授权白名单、cookie/CSRF 策略或服务端身份校验。

### HTTP 测试范围

新增测试真实启动现有 dev-preview.mjs 子进程，通过临时 loopback 端口请求，完成 Google/Microsoft 的 session 读取、302 授权跳转、PKCE 参数、签名 callback、双 Cookie、私有 overview、CSRF logout 和退出后失效检查。

身份供应商响应由测试子进程内的 fixture 提供，使用真实 RSA 签名，生产验签保持执行。任何不符合 fixture 的外部 fetch 均拒绝；没有真实凭证或真实供应商访问。临时目录、迁移副本、端口和进程均由该用例独立创建并清理。

修复前相同 HTTP 测试为 3 passed / 5 failed；修复后 **8/8 passed，无跳过**。该结果证明适配层行为，不等于浏览器真实供应商授权或 Cloudflare 上线验收。

## 三、验证结果及时间边界

固定 Node 24.12.0，全部在远端 Mac 执行。

| 检查 | 结果 |
| --- | --- |
| 最终 Workbench DOM | **24/24**，无跳过；15:16 完成 |
| 新 Admin HTTP 回归 | **8/8**，无跳过 |
| 临床及控制面联合原生 Node | **123/123**，包含新 HTTP 套件 |
| 独立 license ledger | **1/1** |
| 既有 Admin DOM | **26/26** |
| 八语言资源守卫 | **777/777** |
| 原生 Node → Vitest bridge | **24/24**，实际发现并执行新增 Node 文件 |
| 模块登记 | **8 文件，1802/1802** |
| 根项目 typecheck | 通过；最后 UI 修改后 Web typecheck 再次通过 |
| Cloud typecheck / Vite build | 均通过 |
| 全项目 lint | exit 0，**0 errors / 292 prettier warnings** |
| 最后两个 UI 文件 scoped lint | **0 errors / 0 warnings** |
| 消费者生成/检查、ownership、diff-check | 通过 |

首轮联合验证完成于 15:14:31，5 个功能文件前后指纹一致。其 5 文件 Vitest 联合结果为 849 通过，包含当时的 22 项 Workbench 测试。

此后仅 Workbench 及其测试增加列表顺序修复。最终 24 项 DOM 和 scoped lint 于 15:16:36 完成，Web 类型与消费者复验于 **15:19:00** 完成；核心文件指纹再次保持一致。未将早于最后两处 UI 修改的检查冒充为其最终检查。

独立 Admin reviewer 和独立 Desktop reviewer 均已完成复核，没有剩余阻断 finding。全仓库的 fullTestReason 和既有 CI 门槛保留。

## 四、实现与证据入口

本轮生产改动集中在：

- `/Users/isaac/workspace/AI/clin-arc/src/renderer/src/pages/clinarc/ClinArcReviewWorkbench.tsx`
- `/Users/isaac/workspace/AI/clin-arc/cloud-control-plane/scripts/dev-preview.mjs`

新增回归：

- `/Users/isaac/workspace/AI/clin-arc/src/renderer/src/pages/clinarc/ClinArcReviewWorkbench.session.test.tsx`
- `/Users/isaac/workspace/AI/clin-arc/cloud-control-plane/test/dev-preview.node.test.ts`

同步更新了 Admin README、模块 ownership/运行时消费者以及前后端规范。

主要验证记录：

- `/Users/isaac/workspace/AI/clin-arc/.codex/clinarc-functional-admin-oauth/session-boundaries/integration-validation.json`
- `/Users/isaac/workspace/AI/clin-arc/.codex/clinarc-functional-admin-oauth/session-boundaries/desktop-catalog-before.json`
- `/Users/isaac/workspace/AI/clin-arc/.codex/clinarc-functional-admin-oauth/session-boundaries/desktop-catalog-final.json`
- `/Users/isaac/workspace/AI/clin-arc/.codex/clinarc-functional-admin-oauth/session-boundaries/final-followup-validation.json`
- `/Users/isaac/workspace/AI/clin-arc/.codex/clinarc-functional-admin-oauth/admin-preview/final-validation.json`

以上记录包含精确命令、开始/结束时间、日志位置和源码 SHA-256。本轮最终汇总位于：

`/Users/isaac/workspace/AI/clin-arc/.trellis/tasks/12-04-clinarc-functional-admin-oauth/research/session-boundaries-final-verification.json`

## 五、W12A 最新状态与下一阶段

截至 15:19 的只读核对，W12A 仍位于独立工作树：

`/Users/isaac/workspace/AI/clin-arc/.worktree/w12a-validation`

14:44 开始的全量运行因一项 ACP 测试失败，在 14:55 由其负责人中止，记录明确为 partial/interrupted/failing。

后续负责人已完成 A/B 诊断：目标正例没有强持有它要求仍存活的旧授权对象，GC 后生产授权逻辑正确拒绝。最小修复只让该正例持有真实原始 caller，保留原 7 个断言并新增 4 个存活/拒绝观察；没有修改生产授权逻辑或测试时限。其完整 runtime 文件 **989/989** 和相邻负例 **24/24** 已通过。原全量失败的完整栈未收集，A/B 诊断栈不能被写成原全量的栈。

这些结果尚未构成新的无过滤全仓库通过结论，固定整合候选也尚未交付。本轮没有复制变化中的 W12A 文件到主树。

后续顺序：

1. W12A 完成固定候选的完整验证与身份复核。
2. 逐 hunk 整合共享 app-config、启动入口和登记，保留当前临床会话修复、OAuth 和可选资源行为。
3. 对最终合并源码完成全量验证，再进行实际安装包与真实 HTTPS/OAuth/Cloudflare 验收。
4. 在清晰的整合快照上整理提交和 PR。

相关整合及 ACP 证据说明：

- `/Users/isaac/workspace/AI/clin-arc/.trellis/tasks/12-04-clinarc-functional-admin-oauth/research/w12a-integration-notes.md`
- `/Users/isaac/workspace/AI/clin-arc/.trellis/tasks/12-04-clinarc-functional-admin-oauth/research/w12a-acp-live-grant-review.md`
- `/Users/isaac/workspace/AI/clin-arc/.worktree/w12a-validation/.codex/w12a/runtime-late-grant-ab-receipt.md`
