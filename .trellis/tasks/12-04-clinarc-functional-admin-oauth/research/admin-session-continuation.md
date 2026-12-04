# Admin OAuth 会话轮换恢复

日期：2026-12-04（Asia/Shanghai）。任务：12-04-clinarc-functional-admin-oauth。
执行范围：主工作树 /Users/isaac/workspace/AI/clin-arc；不修改隔离 W12A。

## 已确认缺口

另一个标签页重新登录时，服务端 callback 创建新 cookie/CSRF 并删除旧会话。旧标签仍保留旧身份与 CSRF；使用新 cookie 的写请求和 logout 会得到 403 INVALID_CSRF。当前客户端只对 401 清除私有状态，因而旧标签不能自行恢复，并可能显示与当前 cookie 不一致的管理员身份。

## 最窄修复

1. 共享请求 helper 只把 HTTP 403 且 API error 精确等于 INVALID_CSRF 识别为会话失配；普通 403、非 JSON 403 保持原错误语义，401 保持已有失效处理。
2. AdminApp 收到失配立即清空私有视图和身份，重新读取 /v1/auth/session。用实例代次重建 dashboard，防止 React 批处理保留旧快照、对话框、一次性代码或草稿。
3. 新会话确认后显示当前账户及明确提示，由用户再次发起原操作；任何 mutation（包括 logout）均不自动重发。确认失败保持清空，提供已有 Retry。
4. Logout 采用同一失配恢复；确认 204 才声明退出，401 清除已失效私有状态，网络失败保留“退出未确认”提示。
5. 用请求代次拒绝过时会话读取结果；不新增 focus/visibility 轮询，不变更服务端验证、OAuth provider、权限或数据模型。

## 文件与验证

- Owner：cloud-control-plane/dashboard/admin-client.ts、AdminApp.tsx、ControlPlaneDashboard.tsx。
- DOM：AdminApp.test.tsx 覆盖失配期间清空、切换身份/CSRF、显式重试、普通 403 与 logout 恢复。
- Node：admin-oidc.node.test.ts 用真实签名 fixture/SQLite 验证两次登录轮换、旧会话撤销与新 cookie + 旧 CSRF 的拒绝。
- 文档：cloud-control-plane/README.md 记录恢复与不自动重发契约。
- 编辑前核对所读内容 SHA-256；保留已有 OAuth/临床/品牌变更，不改登记、locale 或其他 root 文件。
- 小批验证：固定项目 Node 24；目标 Node 套件、两个现有 dashboard DOM 套件、cloud noEmit typecheck、受影响文件 lint 与 diff check。此次不运行 build、完整 suite、部署或真实 provider 登录。完整集成由主协调管理。
- 每次实质改动后复验相应目标；将实际命令/退出码/计数补充于本记录。

## 当前状态

已实施并冻结；本轮只读审查继续由主协调安排。未修改 OIDC/Worker 服务端逻辑、登记或 locale。

## 实施结果与最终验证

- 精确识别 HTTP 403 + INVALID_CSRF；普通/非 JSON 403 不触发会话重确认。
- 清空旧会话后读取当前 session，以实例代次重建 dashboard。请求代次阻止已失效异步读回填；确认失败保持私有状态清空。
- 原写操作及 logout 均不自动重发；当前账户确认后须显式再操作。Logout 的 401 清除私有状态；只有 204 视为确认退出。退出进行中禁用新写操作。
- 现有 Google/Microsoft 服务端验证未变。新增真实签名/SQLite 回归证明会话 cookie 轮换与旧 CSRF 拒绝。
- 没有使用 focus/visibility 轮询。

以下命令显式固定 /Users/isaac/.nvm/versions/node/v24.12.0/bin 在 PATH 开头。DOM 使用已安装的 Vitest 运行现有目标配置；按主协调避免共享构建输出的要求，不调用带 pretest 构建的 npm test，也不将此目标验证称作完整项目检查。

| 行为 | 命令（cwd） | 结果 |
| --- | --- | --- |
| OIDC Google/MS、轮换/CSRF契约 | node --test test/admin-oidc.node.test.ts（cloud-control-plane） | 18/18，零跳过，exit 0 |
| Admin DOM与既有snapshot流程 | node node_modules/vitest/vitest.mjs run cloud-control-plane/dashboard/AdminApp.test.tsx cloud-control-plane/dashboard/ControlPlaneDashboard.test.tsx --maxWorkers=1（root） | 2文件、19/19，零跳过，exit 0 |
| Cloud严格类型 | npm --prefix cloud-control-plane run typecheck（root） | tsc --noEmit，exit 0 |
| 最终受影响5个TS文件lint | node node_modules/eslint/bin/eslint.js --format json <五个文件>（root） | 0 errors、0 warnings，exit 0 |
| 最终差异空白检查 | git diff --check -- <本轮六个cloud文件>（root） | exit 0 |

业务检查在最后业务修改后完成。随后只格式化 AdminApp.tsx、AdminApp.test.tsx、admin-oidc.node.test.ts；格式前后 TypeScript 语义 AST 一致（忽略无语义的括号包装/位置），最终 lint 与 diff-check 再验通过。

原始记录：
- .codex/clinarc-functional-admin-oauth/admin-session-20261204-133418-results.json
- .codex/clinarc-functional-admin-oauth/admin-session-checks-20261204-133530-results.json
- .codex/clinarc-functional-admin-oauth/admin-session-final-20261204-1340-results.json

未运行 build、完整 suite、部署或真实供应商授权；该范围保持由后续集成/环境验收处理。

### 首次冻结身份（并发补充前）

冻结时间：2026-12-04T13:40:05.435843+08:00

| 文件 | SHA-256 |
| --- | --- |
| cloud-control-plane/dashboard/admin-client.ts | e3356d0102e8ad734e7855f2f808eec4e9f76039a1185178e184096219524b6c |
| cloud-control-plane/dashboard/AdminApp.tsx | ad1002cb5aeac2dfc275171521ef89158fb7466af73046d6ea13b633fe96dead |
| cloud-control-plane/dashboard/ControlPlaneDashboard.tsx | a770ec9d1360fb5ff4a09a1ed0a68acfe8202f87ff927ae0171fe7e65d33da37 |
| cloud-control-plane/dashboard/AdminApp.test.tsx | 6c941fc4e1d9ad8f95b1db56128aa704a1da02034c6f291aab0f54ec17972ebf |
| cloud-control-plane/test/admin-oidc.node.test.ts | a82024a4716208b0ecf963beb803fde38b5a52c94f1e89c97c052bc98cfae503 |
| cloud-control-plane/README.md | 0891a469cb6cfc49c33985d05d313159fb801b0c3cfdd294174d0776233a6b94 |
| cloud-control-plane/dashboard/ControlPlaneDashboard.test.tsx | 42e4f3e3d8c595b9e234c44eda8749aab3aa7332126a8db2edd9138feb692caf |
| cloud-control-plane/src/admin-oidc.ts | 4c83b226b79bb92c0d928240ed04ec3ba38e2e3b7b1ce15fa2358b62866c7808 |
| cloud-control-plane/src/worker.ts | 131bf97838a885cbab215b36ae36bc284e7b73fcff01662e1533496ac3c178dc |

## 独立复核后的并发补充（13:43 起）

独立 reviewer 指出两项须复现的跨会话问题：旧 dashboard 的 GET 迟到 401 可经全局回调取消新会话确认；外层 Toasty 保留旧私有通知，过期后 mutation 成功仍可能 add/refresh。此处重新打开上述最窄 Admin 范围，先以 deferred-response 和到期回归复现，再给回调/副作用加入请求所属实例代次，并将 Toasty 生命周期归属当前会话。暂停其它 UI 审查，不改变服务端权限、普通 403 或不自动重发契约。

## 并发补充完成与最终冻结

独立复核的两类问题已确认：新增的五个 deferred/expiry 回归在修复前全部失败，见 .codex/clinarc-functional-admin-oauth/admin-session-race-red.log。修复后另外补充“重确认刚开始、React 尚未卸载旧 dashboard”的迟到 401 时机。

最终实现：
- AdminApp 的 sessionRequestId 在退出、到期和重确认开始时同步推进；子组件的 isSessionCurrent 绑定已确认的 sessionVersion。
- Dashboard captureRequest 同时检查父会话代次、自己的挂载 epoch。Overview 另检查 requestId，认证 callback 在共享 helper 执行时也受同一有效性判断。
- 四类 mutation 的成功、错误、finally 都验证所属代次；旧实例不能展示成功通知、写私有状态或继续刷新。
- Logout 的异步响应也绑定发起时的代次，旧响应不能覆盖新的恢复状态。
- Toasty 从 main.tsx 的全局层移到 AdminApp 的已认证会话内，并以 sessionVersion 为 key；现有私有通知在退出、过期或轮换时删除。
- API、OIDC provider 验证和普通 403 语义未变；没有自动重发业务写入。

所有最后业务修改与格式调整完成后：
- 两个完整 DOM 文件：25/25，零跳过（AdminApp 20、ControlPlaneDashboard 5），exit 0。
- npm --prefix cloud-control-plane run typecheck：exit 0。
- 6 个受影响 TS 文件 ESLint：零错误、零警告，exit 0。
- 7 个 cloud 文件 git diff --check：exit 0。
- Google/Microsoft Node 18/18 证据保持；服务端源码未改，测试最后只发生已经核对 AST 等价的格式修改。主协调另安排整体 cloud 验证。
- 主入口 main.tsx 因通知所有权变更纳入本轮实际文件集。
- 最终原始命令/日志/退出码及文件指纹：.codex/clinarc-functional-admin-oauth/admin-session-race-final-results.json。
- 已将冻结文件交给独立 runtime reviewer 只读复核；此后不再编辑 cloud 源码。

### 最终冻结身份

时间：2026-12-04T13:51:50.341000+08:00

| 文件 | SHA-256 |
| --- | --- |
| cloud-control-plane/dashboard/admin-client.ts | e3356d0102e8ad734e7855f2f808eec4e9f76039a1185178e184096219524b6c |
| cloud-control-plane/dashboard/AdminApp.tsx | f6d5841be9e93b3ba251caf19625d7bd2b05ca2fa0b0f1a7993b7abe7c703eac |
| cloud-control-plane/dashboard/ControlPlaneDashboard.tsx | 4660e4a254009b3039fdd58be895270ae4b5adf0331dbb215ef6e1173541f3af |
| cloud-control-plane/dashboard/main.tsx | c0159c1b4eeb2562f3f1c7eb7ce2a5034e8471efb5d7a5f0cea2527a1b2b8209 |
| cloud-control-plane/dashboard/AdminApp.test.tsx | 0863d017b9b4f5d84862a630a8f4a2cfb013e9216ce7eb729a12c421d4c6bd1b |
| cloud-control-plane/test/admin-oidc.node.test.ts | a82024a4716208b0ecf963beb803fde38b5a52c94f1e89c97c052bc98cfae503 |
| cloud-control-plane/README.md | 67db741cf9249231140d1933a47cce8bf3f621f3522f60a34fe83f04f918e5a9 |
| cloud-control-plane/src/admin-oidc.ts | 4c83b226b79bb92c0d928240ed04ec3ba38e2e3b7b1ce15fa2358b62866c7808 |
| cloud-control-plane/src/worker.ts | 131bf97838a885cbab215b36ae36bc284e7b73fcff01662e1533496ac3c178dc |

## 最后独立复核：旧到期计时器

Reviewer 发现旧 session 的 setTimeout 还直接调用 expireSession，可能在 recover 已同步推进 generation、React 尚未执行 cleanup 时使新读取失效。按主协调授权，仅为到期 effect 捕获 requestId 并在触发时检查当前代次；新增在 recovery fetch 开始时同步推进旧 deadline 的回归。其它 cloud 源码保持冻结，随后重跑完整两个 DOM 目标、cloud noEmit 和局部 lint。

### 旧到期计时器补充结果（最新冻结）

新增 regression 在修复前真实失败：recovery fetch 起始同步推进旧 deadline 后，新会话身份无法显示。证据：admin-session-timer-red.log。

本次最后修复仅修改 AdminApp expiry effect，捕获其 requestId，并在定时器触发时确认仍是当前代次再调用 expireSession；新增对应 DOM 用例。其它 cloud 业务源保持上一轮冻结版本。

最后源码及格式修改后，两个完整 DOM 文件 26/26（AdminApp 21、Dashboard 5），零跳过；cloud noEmit exit 0；6文件 ESLint 零错误零警告；7文件 diff-check exit 0。命令和原始证据：.codex/clinarc-functional-admin-oauth/admin-session-timer-final-results.json。Google/MS Node契约证据保持，服务端源码未改。

最新验证时间：2026-12-04T13:59:30.722927+08:00

| 文件 | SHA-256 |
| --- | --- |
| cloud-control-plane/dashboard/admin-client.ts | e3356d0102e8ad734e7855f2f808eec4e9f76039a1185178e184096219524b6c |
| cloud-control-plane/dashboard/AdminApp.tsx | 8fe10b211b6cfd8c032d9460adc2714a3a480d26e9d09d7c0e7ba85cf3325e91 |
| cloud-control-plane/dashboard/ControlPlaneDashboard.tsx | 4660e4a254009b3039fdd58be895270ae4b5adf0331dbb215ef6e1173541f3af |
| cloud-control-plane/dashboard/main.tsx | c0159c1b4eeb2562f3f1c7eb7ce2a5034e8471efb5d7a5f0cea2527a1b2b8209 |
| cloud-control-plane/dashboard/AdminApp.test.tsx | 342ccc04ce2c4a2ee10cd921b1b492767f0b6b4b20e57c67f83e559f1bc2d3ea |
| cloud-control-plane/test/admin-oidc.node.test.ts | a82024a4716208b0ecf963beb803fde38b5a52c94f1e89c97c052bc98cfae503 |
| cloud-control-plane/README.md | 67db741cf9249231140d1933a47cce8bf3f621f3522f60a34fe83f04f918e5a9 |
| cloud-control-plane/src/admin-oidc.ts | 4c83b226b79bb92c0d928240ed04ec3ba38e2e3b7b1ce15fa2358b62866c7808 |
| cloud-control-plane/src/worker.ts | 131bf97838a885cbab215b36ae36bc284e7b73fcff01662e1533496ac3c178dc |
