# W12A 执行清单

日期：2026-12-04（Asia/Shanghai）；执行者：Codex。

## 启动前

- [x] PRD、design.md、implement.md 及真实 implement/check JSONL 已准备。
- [x] 确认锁文件一致、30 个本地包存在、Node/npm/架构符合本机条件。
- [x] 用户于 2026-12-04 审阅最终计划并明确确认执行，已 start 此子任务。
- [x] 已核对 Git 并从 clinarc-main 建立 clinarc/w12a-root-toolchain-validation 分支。

## 安装与初始检查

- [x] 已创建 .codex/w12a/，安装及检查日志归此目录。
- [x] npm ci 退出 0：1487 个包，补丁、Prisma 6.19.3、Electron/原生准备与包构建完成；日志 install-01.log。
- [x] node scripts/check-prisma-client.mjs；隔离独立安装后再次退出0。
- [x] npm run lint -- --concurrency 4；最后声明/平台fixture源码冻结后完整范围自然exit0（139.582s），最终metadata若变补受影响守卫。
- [x] 最终npm run typecheck；ACP夹具最后修改后原完整入口0（22.392s）；未变的superset脚本消费者额外类型0（7.075s）复用，原TS7016/TS2339失败链保留。
- [ ] npx --no-install vitest run --config scripts/ci/vitest.registration.config.ts。
- [x] npx --no-install vitest run src/renderer/src/i18n/resources.test.ts；新独立环境777/777、exit0。
- [ ] npm test，记录完整数量、失败、跳过与退出码；包含 pretest，不用目标套件替代。

## ClinArc 与接口回归

- [x] npm run clinarc:test；新独立环境63/63、零skip、exit0。
- [x] node --test test/config/clinarc-license-ledger.node.test.ts；1/1、exit0。
- [x] npm run clinarc:audit-offline；zero-egress=true/10artifacts/8rules、exit0。
- [x] npm --prefix cloud-control-plane run typecheck；新独立环境同scope exit0。
- [x] npm --prefix cloud-control-plane test；31/31、零skip、exit0。
- [x] npm --prefix cloud-control-plane run build；Vite exit0。

## 修复与登记

- [x] 根据实际失败定位最小文件集并留据；最新ACP只修真实caller夹具，A/A2GC红→B/新fixture绿，原7matcher保留，989+negative24+ownlint0，production授权未改。
- [x] 稳定源码登记组generate/check均exit0；79/36/20未改，OCR静态新边自动派生到原owner。
- [x] 新源码/测试/登记已tracked后运行ownership，10054/10054、363模块通过。
- [x] 最后源码状态gen/check、ownership10054/10054、fast8文件1802及extra ownership54/JSON格式全部过；2新声明沿原desktop owner/typeinterface登记，无虚假runtime边。完整consumer coverage仍由fresh full覆盖。
- [ ] 新增模块或全局验证配置变化按 docs/testing.md 重跑完整本地 fallback；其他修改按最终影响集复验。

## 完成检查

- [ ] 输出 docs/clinarc/w12a-validation-report.md，映射验收与实际日志，不把未执行项记作通过。
- [ ] git diff --check、最终独立 Trellis 复核、必要规范更新。
- [ ] 检查通过后提交本地工作并记录源码身份，W12B 再依 A 的结果细化。

实现与检查使用 Trellis 子代理。派发以 Active task: 开头，优先原生注入，缺失时读任务 JSONL。命令本地执行，不并发写相同源码、登记数据或共享构建输出。

## 首轮完整失败后的复验计划

- [x] 隔离 Node24 完整模块 full 自然结束并保留 exit1、18文件/59用例失败及完整跳过计数，未冒充通过。
- [x] 仅移除本树两个 owned 依赖链接，原锁完成独立 root/cloud 安装；四份清单/锁 SHA 不变，30个 file: 包、Prisma与原生组件核验通过。
- [x] 五文件当前 UI 测试97/97、三文件更新/品牌测试98通过/8既有skip；定向lint均0，完整文件复验通过。
- [x] SDK 原六例baseline6/6；真实linked-install旧实现红→最小同物理根别名修复→本地单包build0→7/7绿，type/lint0；保留原权限/快照限制。
- [x] backend真实根修复的完整integration/startup30/30通过，保留原source-map与全部locale/worker断言。
- [x] 原 pr-gate sharded 历史夹具单例1/1复验通过，保留权威/PR分离及原策略断言；原Git128未复现，仍需最终full覆盖。
- [x] Pandoc3121、标准任务R4.4.3与独立同构建个人库已实际准备；DOCX3过/native1过1既有skip/kernel175过2既有条件skip，原外部授权撤回完整断言通过，不新增skip。
- [x] OCR producer按package identity稳定排序，direct/shared及versiontie回归通过；真实build0恢复原license hash，整manifest deepEqual原目录；脚本12+真实OCR3=15/15，未改目录/URL/hash。
- [x] process三完整文件152/152、零skip；OTLP仅夹具默认值迁移，两个生命周期文件原样保留15秒且通过；不凭猜测改配置。
- [x] 全部源码/数据冻结，完整lint/typecheck、登记、i18n777、Clinarc63、ledger1、cloud31/type/build、offlineaudit均过；最后独立SOURCE/DATA GATE PASS。
- [ ] 以新候选执行第二轮无路径过滤完整模块full，自然exit0后才能验收；最后完成full-scope独立复核、规范、提交与W12A归档。

## ACP后续完整复验状态

- 14:44:22启动的fresh轮出现ACP leaf失败，保存日志后仅中止核验身份的owned test组；673.205s/CLI-2/wrapper1，清场与源/依赖前后稳定已证明，明确partial而非完整证据。
- 定向GC证明真实caller持有前提缺失；仅runtime.test.ts helper+单leaf修复，所有原断言/production边界保持。最后rootType、图/owner轻量复核与独立SOURCE/DATA gate均过。
- 新冻结全产品183588bytes/SHA21ec889eb7d06ca1059b6124866f0eec1aa2f7bf7f8ff5c5794aa0f48e13eb6e；15:29:08上海启动fresh-live-caller-modulefull-node24，原module fullReason、真实pretest+无过滤vitest，未带GC/retry/scope flags。完整结果待自然结束。

## 初始执行证据（尚非最终验收）

- 共享 root 后来出现另一任务 functional-admin-oauth 的并行实质修改及新测试，两个完整调度均中断，不作为完整通过证据。已从 3b526d05c 与保存的 W12A diff 重建隔离 .worktree/w12a-validation，恢复的源码差异 SHA256 与 274c6d2b8926c221b260c0a78a6d3bcccfb25ea0ed22d02d94f2e762c707d1d8 完全一致；Root 并行改动原样保留，后续仅操作隔离树。

- 根类型检查发现四条测试装配诊断，交独立 worker 修复三个测试及精确的 MJS 声明。
- i18n 初始 773 通过、4 失败，涉及七处 JSX 裸文案和 fr/ko 术语/排版；由前端 worker 修复。
- 已复现 Node 测试被 Vitest 直接收集后报 No test suite found；用真实 Node 子进程桥接并补齐保守登记。
- 现有 ClinArc 62/62、根 ledger 1/1、控制平面 30/30、其类型检查/构建及离线审计已通过。后续按最终实质修改复验，不将当前结果替代最终受影响检查。
