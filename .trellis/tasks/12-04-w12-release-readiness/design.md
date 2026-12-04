# W12 分阶段验收设计

日期：2026-12-04（Asia/Shanghai）；执行者：Codex。

父任务管理交付要求、子任务依赖与最终证据汇总；实际安装、修复、构建和验证归子任务。父任务保持 planning，不作为实现目标启动。

验收链：锁定工具链 → 本地检查 → macOS 安装包与真实桌面流程 → Cloudflare 测试环境与配套桌面续租。各环节通过条件独立，不能相互替代。

复用 Node 24、npm 锁文件、既有 postinstall、build:packages、ESLint、双 TypeScript 编译器、Vitest、Node test 与模块归属检查。桌面阶段复用 electron-vite、electron-builder.clinarc.yml 和既有 Playwright/Electron 基础设施；云端阶段复用既有 Worker、五个顺序迁移及 D1/R2 协议。

每个子任务输出标明日期、执行者、源码提交、环境、命令、退出码、断言结果及限制的验证报告。父任务以子任务报告和独立复核作为关闭依据，不将旧提交检查或适配器结果当作最新安装包/云端证据。

这是内部开发与交付验收，不新增业务接口或外部 Agent 能力，不修改 research CLI/MCP 注册表。Cloudflare 当前无独立环境，D1 ID 仍为占位；云端子任务在测试目标明确后补齐设计、具体变更与回滚方案。macOS 当前为 arm64，其他平台不纳入本轮实际安装包通过声明。
