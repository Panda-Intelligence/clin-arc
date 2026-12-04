# W12A 技术设计

日期：2026-12-04（Asia/Shanghai）；执行者：Codex。

## 最小行为缺口与变更边界

当前缺少根工具链产生的全项目检查结果，缺口位于安装生命周期、测试 runner 归属、类型检查和模块登记之间。无需在 UI 增加开关或另建验证器。

首先仅新增验证记录。若检查实际暴露问题，可修改直接负责该问题的 ClinArc 源码/测试、既有包清单、Vitest/TS/ESLint 集成配置或登记数据。每次修改前用失败日志和源码收敛文件集，无证据不预改配置。涉及无关上游架构、原生组件重制或 CI 执行策略时，先记录具体阻塞与修复提案。

## 工具链与执行顺序

使用 Node 24 / npm 11，在 clinarc-main 基础上建立 clinarc/w12a-root-toolchain-validation 分支，运行根目录 npm ci。清单与锁文件目前一致，首轮不更新版本。执行既有 postinstall 的补丁、Prisma、Electron、原生组件和 build:packages；失败按具体阶段诊断，不能跳过生命周期后宣称环境恢复。

先形成完整检查基线，再按最小受影响测试修复。会构建共享 package dist/out 的命令顺序执行，避免 typecheck、pretest 和打包覆盖输出。资源不足时可用既有 OPEN_SCIENCE_TEST_MAX_WORKERS 限制并发，不改变测试集合。

保留 typescript-native 与常规 typescript：前者为项目编译器，后者仍供源码分析/API 工具使用。

## Runner 与登记契约

Vitest 负责完整可移植套件，Node test 负责使用 node:test 的测试。若确认 .node.test.ts 被错误收集，沿用既有 runner 分工修复，并显式运行同一 Node 文件集合；不能用未调查的通配排除隐藏失败。另执行 clinarc:test 未覆盖的根目录 license-ledger Node 测试。

登记沿用 scripts/ci/module-impact 的数据格式，源码 owner、接口与动态消费者证据需一致。先暂存新源码/测试，再执行 ownership 守卫。保留现有 full fallback 和消费者边，所有登记守卫仅本地运行。

## 数据、结果与恢复

使用合成夹具与临时目录。安装通过既有 npm/CDN 流程获取锁定依赖；测试不使用真实临床资料，不调用生产计费或云管理写接口。本任务不新增业务接口，CLI/MCP 无新增 capability。

原始日志保存在 .codex/w12a/，精简可提交证据为 docs/clinarc/w12a-validation-report.md。区分安装失败、产品回归、测试装配问题与未执行项；约定检查实际通过前不完成任务。失败修复小步进行，不删除 W11 数据，不重置分支或覆盖用户配置；仅由具体失败证明需要时调整锁文件并重验。
