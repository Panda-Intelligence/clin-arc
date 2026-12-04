# ClinArc 本地验证与测试登记

日期：2026-12-04（Asia/Shanghai）；执行者：Codex。完整测试语义与登记政策仍以 docs/testing.md 为准。

## 1. 范围与触发

修改 ClinArc 工具链、测试 runner、源码/测试归属或跨 Node/渲染器边界时，使用本规范。验证在本地执行，不能以旧提交、源代码 SSR 或适配器结果替代当前安装包、浏览器和真实云端证据。

## 2. 命令与入口

- 根目录 npm ci 保留锁定依赖与既有 postinstall；正常安装包含补丁、Prisma、Electron、原生组件和 build:packages。
- npm run lint、npm run typecheck、npm test 是完整本地入口；npm test 保持完整可移植 Vitest 语义。
- npm run clinarc:test 运行 src 和 cloud-control-plane 内的原生 Node 套件；另运行 node --test test/config/clinarc-license-ledger.node.test.ts。
- test/config/clinarc-node-suites.test.ts 使用真实 Node 子进程将原生套件结果接入 Vitest 和模块选择，不新增独立调度框架。
- 模块检查沿用 npx vitest run --config scripts/ci/vitest.registration.config.ts、audit-module-ownership.mjs、generate:module-consumers 与 check:module-consumers。

## 3. 契约

- 原生入口按精确 .node.test.ts 后缀及 ClinArc 的三个现有前缀发现；src/main/runtime-network-node.test.ts 仍是 Vitest，不能按名称含 node 就排除。
- 桥接必须发现非空套件，用 process.execPath 执行 Node，并校验无启动错误、无终止信号、退出 0 及非零真实测试/通过计数。失败保留原始 stdout/stderr。
- Node 入口是 ownerPaths 与必要的接口/运行时加载目标，不直接写入模块的 Vitest testFiles。testFiles 登记真实 Vitest bridge 和真实 DOM 行为测试。
- runtime-consumer 数据方向为实际加载目标 → 加载它的测试；保留既有边。新源文件暂存后再审计，避免 git ls-files 遗漏未跟踪文件。
- clinarc_check_track 保持保守 fullTestReason，不把子进程桥接当作精细选择性覆盖证明。Windows 源信号保留必要的既有 overlay 精确路径。
- 两个原生 MJS CLI 只豁免无法使用的 TypeScript 返回类型语法规则，其他 lint 与所有 TS 文件返回类型要求保持生效。
- OPEN_SCIENCE_TEST_MAX_WORKERS 可约束并发，不改变完整测试集合。会写共享 dist/out 的准备命令按顺序执行。
- 固定每个验证进程的 Node24 PATH，不能从全局 shell 的默认版本推断实际引擎。任务级 Pandoc/R 等已声明前提应单独准备、记录来源与版本，不修改系统工具或用新增跳过掩盖缺失依赖。
- R managed kernel会清除宿主R_LIBS*，外层R_LIBS_USER不等于managed库已配置。kernel测试沿既有OPEN_SCIENCE_TEST_R_LIBRARY显式前置，通过rLibraryDir在临时managed prefix内链接声明包；保持managed mode/生产过滤/原安装、写入及进程断言，不能改外部解释器模式绕过。
- R原生包必须与实际R安装一致，同为4.6等版本号不足以证明可混用。记录Rscript绝对路径、R.home、DESCRIPTION的Built与动态libR链接；Framework/Brew独立构建混用已能在无guard的plain toJSON重现SIGSEGV。测试用已有OPEN_SCIENCE_TEST_RSCRIPT显式选择与任务库匹配的Rscript及同目录R，未设置仍保留原默认查找，不修改全局R。该变量自然激活的external个人库授权/撤回例也必须执行，不能为绿恢复跳过。
- R协议需要的jsonlite必须在解释器标准基线库中可用；个人库授权撤回后仍应正常启动新内核。使用原固定bundle与原provisionR/checksum/seed/offline流程准备任务基线，个人库从同构建包复制到独立真实目录。补测试所需lattice等前置走原installPackages/pin/dry-run/freeze-installed/后验identity，不保留个人库grant或修改生产过滤来掩盖基线缺包。Built中的build-host可能与目标不同，实际file/lipo、R.version平台与conda-meta共同确定目标架构。
- MJS构建helper被TypeScript消费者使用时，补精确.d.mts契约并覆盖真实全部导出；按实际读取的esbuild字段建立Pick/Partial结构，不要求未读取的bytes/kind，也不以any或通配declare module消除TS7016。额外检查配置extends原Node配置、保留全部include再加入实际脚本消费者，沿用原native编译器。
- 新构建声明沿原MJS的module登记ownerPaths及必要type interfacePaths；已有owner测试证据不重复分类，不为类型声明伪造runtime加载边。NodeJS.Platform夹具索引应诚实缩窄，未支持平台明确失败，不cast或新增skip。
- 授权存活夹具必须持有真实凭据载体，仅有TurnContext或scope ID不足以证明live。使用withNotebookUserOperation当时实际发送的AcpPromptRequest，保留到晚结果/新turn stop断言结束并在finally释放；不能terminal后重铸旧grant、延长授权或把生产WeakRef索引改强。stop/恢复后同旧凭据仍应拒绝。GC诊断的A只存WeakRef/ID，vi.spyOn调用/返回历史会意外保活，不得当作有效A证据。
- 工作区使用共享安装时，先验证 file: 包导出实际指向的源码与 dist 身份。若候选包需要独立构建，可仅移除本工作区确认持有的依赖目录链接并按原锁完整安装；不得删除被其他任务共享的真实目录。安装窗口中暂停所有依赖读取者。
- test-impact SDK 子进程的依赖读取范围可接受 SDK 模块来源经标准 createRequire 解析的逻辑路径，但仅限 realpath 等于既有可信物理依赖根的目录；不从被分析目标/cwd派生新可信根，不扩大写权限或继承loader/env。用真实linked-install CLI先红后绿，保留图边、不可剪枝标记与poison marker未执行等原断言。
- OTLP 内容、请求、工具输入/输出及本地诊断五个开关均默认关闭。测试按真实配置来源显式 opt-in，保留默认不捕获及不写状态文件的反断言；不能为通过旧夹具重新开启默认值。

## 4. 验证与错误矩阵

| 条件 | 结果 |
| --- | --- |
| 安装/生命周期失败 | 保留失败阶段，不能用 ignore-scripts 冒充恢复完成 |
| Node 入口被 Vitest 直接收集为零测试 | 修正 runner 归属并保留真实 Node 执行，不删除测试 |
| 子进程启动失败、超时、被信号终止或非零退出 | 桥接失败并输出原始证据 |
| 空套件或零真实通过计数 | 桥接失败，不视为验证成功 |
| 未登记源码或新动态消费者 | 登记检查失败，补真实数据，不改守卫 |
| 全局验证配置/新增模块变化 | 按 docs/testing.md 执行完整本地 fallback |
| 相同R版本号、不同libR构建的原生包混用 | 先独立序列化/实际binary对照，统一解释器与包身份，不改guard |
| 个人库撤回后解释器标准库缺jsonlite | 目标失败；补任务基线而非保留授权 |
| 额外脚本类型检查出现TS7016 | 补精确声明并复验全部实际消费者，不关strict |
| 新声明无正确原owner/type interface | 补additive登记与真实类型证据，不改分类器/伪造runtime边 |
| 旧turn仅剩弱索引且调用方未持真实凭据 | GC后按既有边界拒绝；若用例声称live，应修真实caller前提而非生产授权 |
| 平台/外部环境门槛导致既有跳过 | 报告具体范围和计数，不新增跳过掩盖回归 |

## 5. 正常、基本与错误案例

- 正常：修改规则引擎后，原生测试经 bridge 被模块检查执行，根完整 Vitest 也真实执行它们。
- 基本：i18n 守卫仍独立运行，八语言条目从实际英文源键维护；删除无实际 UI 引用的保留常量时同步清理孤立词条。
- 错误：把 .node.test.ts 直接登记成 Vitest 证据，看到 Node 日志输出就忽略 Vitest 的 No test suite found。
- 错误：为消除 lint 把所有 TS 文件的返回类型规则关闭，或把全部带 node 的文件排除。

## 6. 必要测试与断言

- test/config/vitest.config.test.ts：真实 discovery 收集 bridge 和原有 runtime-network-node.test.ts，排除已确认的 ClinArc Node 原生入口。
- test/config/clinarc-node-suites.test.ts：每个被发现的 Node 套件都执行真实子进程，并检查错误、信号、状态和计数。
- cloud-control-plane/dashboard/ControlPlaneDashboard.test.tsx：初始加载、显式新凭据连接、过期响应和失败恢复的真实 DOM 状态，不强行点击 disabled 按钮制造假场景。
- 模块登记/归属/消费者守卫：owner 唯一、接口与运行时边完整、Windows 路由信号覆盖；不替代实际 Windows 打包或 UI 验收。
- ESLint API 正反例：MJS 可导出无 TS 注解的函数；unused 仍失败；TS 缺返回类型仍失败。
- kernel-executor.test.ts：完整真实R内核、安装/写/进程限制与个人库授权→撤回→新child/只读root移除原断言；空R_LIBS*基线也须能加载jsonlite。
- scripts/build-backend.integration.test.ts与backend-dependencies.test.ts：额外native无emit检查保留原Node全部include；验证真实1+17个MJS导出与精简metafile夹具。原matcher/fixture不为类型声明改写。
- src/main/acp/runtime.test.ts：晚旧授权/新turn stop用例保留原行为断言，受控GC前后持原真实request、stop后仍拒绝；完整989与原过期/无origin/当前拒绝/恢复负向保持。单例正常通过不能替代可区分GC证据或最终无过滤full。

## 7. 错误与正确方式

错误：排除原生文件后不再运行它们，或通过关断言、弱化 policy 达成绿色结果。

正确：Vitest → 标准 Node 子进程 → 原入口真实断言，将退出状态和输出交给父测试验证；所有新文件、接口和加载边有真实登记，最后一次实质修改后执行约定检查并独立复核。
