# Node 测试与模块登记边界

日期：2026-12-04（Asia/Shanghai）；执行者：Codex；证据来自 W12A 登记子代理的当前源码研究。

- scripts/ci/module-test-impact.mjs 将模块 testFiles 交给 Vitest；其中约 285 行明确不将 node:test 套件作为直接 portable evidence。
- 当前有 20 个以 .node.test.ts 结尾的跟踪测试。它们需要在真实 Node runner 中执行；src/main/runtime-network-node.test.ts 是既有 Vitest 测试，不能被同一排除规则误伤。
- 桥接采用 test/config/clinarc-node-suites.test.ts，复用 scripts/ci/module-graph/consumer-coverage.test.ts:51 的真实 Node 子进程方式及 scripts/native-components.test.ts 的退出状态断言，不新增测试调度框架。
- 只对已确认的 Node 后缀建立 Vitest 直接收集边界，桥接执行真实套件集合并校验结果；保留显式 Node 回归与根 license-ledger 测试。
- 模块数据采用保守 clinarc_check_track，保留完整验证 fullTestReason，不将桥接视作精细选择性覆盖证明。运行时数据将每个 Node 测试目标关联至实际加载它的 Vitest bridge，保留旧边和原 owner。
- 工具链子代理负责 bridge、根配置与实际检查；登记子代理仅负责模块/消费者数据。主会话维护证据、规范和最终集成，不并发写相同文件或共享构建产物。

这属于已批准 W12A 的 runner/登记集成修复，不改变 ClinArc 业务、CLI/MCP 或续租契约。具体测试结果仍需安装完成后执行，当前未声明通过。
