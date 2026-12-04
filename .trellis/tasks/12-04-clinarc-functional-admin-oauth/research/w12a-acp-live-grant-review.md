# W12A ACP 正例的旧 grant 存活前提（只读复核）

日期：2026-12-04，Asia/Shanghai。

## 当前结果与边界

fresh-r44 全量于 14:44 启动，因 src/main/acp/runtime.test.ts 中 “lets a late result use a live older grant while a session stop still targets the newer user turn” 失败，由其外部 owner 在 14:55 中止。此轮是 interrupted / partial / failing，不能作为全量通过证据。本复核未修改 W12A、测试夹具或生产源码，也没有重复执行其测试。

## 静态代码证据

- 该 leaf 调用 sendUser(old)，等待 enqueueRun 完成，再调用 sendUser(new)。
- sendUser 返回 TurnContext（身份/祖先等），该正例没有强持有旧 NotebookExecutionIntent。
- execution-intent 的 currentIntents 只强持有当前 grant，origins/scopes 为 WeakRef；bind(new) 替换旧的强引用。
- local-rpc-server 的 issueSessionConnection 会撤销旧 Agent capability。
- runtime-prompt-composition 的 resolveBackgroundResultGrant 在不能解析到 live old grant 时拒绝旧结果，这是既有授权语义。

关键位置（相对项目根目录）：

- src/main/acp/runtime.test.ts：setup约35535，leaf约36116。
- src/main/notebook/execution-intent.ts：current/origin/scope管理与解析。
- src/main/notebook/local-rpc-server.ts：issueSessionConnection。
- src/main/acp/runtime-prompt-composition.ts：resolveBackgroundResultGrant。

## 判断和最小建议

“live older grant”是该正例必须明确建立的前提。仅有旧 turn ID 不保证旧执行意图跨 await 存活。建议在这个正例中捕获原 grant，并在 waitForDelivery 之后再次读取/断言同一对象，确保正例的强存活条件；原 stop/current/new-turn/recovery 断言全部保留。

不应让所有 sendUser 永久强持有全部 grants，那会掩盖不存在 live grant 的负例；也不应改变生产 WeakRef、放宽授权、增加 timeout 或删除断言。

本轮未获得该 full 的完整 FAIL 堆栈，因此以上是明确的夹具前提缺口与待验证根因，不能宣称已通过实测确认 GC 就是该次失败原因。由现有 W12A owner 按原时限复现、验证其最小修复并完成新的无过滤全量结果。

## 相关证据

- .worktree/w12a-validation/.codex/w12a/fresh-r44-modulefull-node24.result.json
- .worktree/w12a-validation/.codex/w12a/fresh-r44-modulefull-node24.log
- .worktree/w12a-validation/docs/clinarc/w12a-validation-report.md


## 后续证据更新（15:19 只读核对）

已读取独立 W12A 的 .codex/w12a/runtime-late-grant-ab-receipt.md。其负责人完成真实 A/A2（不持有 caller、GC 后拒绝）与 B（持有原始 caller、全部原断言通过）诊断，并修复唯一测试文件；原 7 个 matcher 的内容和顺序保留，新增 4 个实际存活/拒绝观察。生产授权文件、时限与 skip 未改变。

修复后的完整 runtime.test.ts 989/989 和相邻负例 24/24 通过，单文件 lint 0/0。该证据验证了测试所需的强存活前提；没有把定向 A/B 的栈当作未收集到的原全量失败栈。

此前 fresh full 仍为 interrupted/partial/failing，新的完整候选尚未交付。上述变更仅在独立工作树，本任务没有复制其文件到 root。
