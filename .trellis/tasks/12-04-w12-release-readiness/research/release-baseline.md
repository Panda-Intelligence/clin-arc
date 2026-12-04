# W12 研究基线

日期：2026-12-04（Asia/Shanghai）；执行者：Codex。以下为规划时本地文件与只读命令的快照，执行后的状态以验证报告为准。

| 事实 | 证据 | 规划影响 |
| --- | --- | --- |
| clinarc-main / 3b526d05c，创建前工作区干净 | git status、git log | W12A 从此交付线建立分支 |
| Node v24.12.0、npm 11.6.2、arm64 | node/npm --version、uname -m、.nvmrc | 使用现有 macOS arm64 工具链 |
| 根依赖未安装，控制平面依赖已存在 | 文件存在性检查 | 先恢复安装再全项目验证 |
| 锁文件 v3，根依赖差异 0，30 个 file: 包清单均存在 | 读取 package.json/package-lock.json 比较 | 首选 npm ci，保留锁定版本 |
| postinstall 含补丁、Prisma、Electron、原生组件及包构建 | package.json:73 | 正常执行生命周期 |
| 保留 typescript-native 与常规 typescript | package.json:59、:300；docs/development-quick-reference.md | 不临时切换编译器掩盖失败 |
| npm test 为完整 Vitest；pretest 检查 Prisma 并构建包 | package.json:23；docs/testing.md:8 | 不把目标套件当完整检查，避免共享输出并发构建 |
| .node.test.ts 使用 node:test；根 Vitest 无该后缀明确排除 | vitest.config.ts:56；cloud-control-plane/test/admin-operations.node.test.ts:1 | 执行时核实 runner 归属，确保 Node 显式覆盖 |
| clinarc:test 只查 src 和 cloud-control-plane | package.json:15 | 另执行 test/config/clinarc-license-ledger.node.test.ts |
| W11 记录 ClinArc 归属尚未登记 | docs/clinarc/w11-validation-report.md；module-impact 检索 | 恢复本地登记检查，不削弱既有影响范围 |
| 打包输出 dist-clinarc，排除 node_modules，无公证/发布 | electron-builder.clinarc.yml:10、:14、:29、:44 | 必须验收实际产物依赖与启动 |
| 未找到现成 ClinArc Playwright spec | e2e 文件名/内容检索 | B 阶段研究并复用 Electron 基础设施 |
| D1 ID 占位，无 env 段，R2 为 eu | cloud-control-plane/wrangler.toml:13；TOML 元数据 | C 阶段先明确测试资源及运行时兼容条件 |

内部检索先尝试 CodeGraph；其索引对新增 ClinArc 文件覆盖有限，并返回部分无关词法匹配。code-index 辅助定位后，以当前 Git 清单、rg 和文件读取作为最终证据。当前无 shrimp-task-manager，使用既有 Trellis 任务树、设计与执行清单。
