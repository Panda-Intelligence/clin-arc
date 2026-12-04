# W12A 本地工具链与验证报告

日期：2026-12-04（Asia/Shanghai）；执行者：Codex。

## 当前状态

此前完整无过滤运行自然退出1（147248通过/2失败/4002条件跳过），所有源码/依赖前后稳定。两项失败已分别完整23与17复验通过；R取消丢帧以最小生产修复和确定性回归闭环，内核178与协议24通过。最后统一检查及独立SOURCE/DATA gate均通过，188524bytes候选已于18:28:06（Asia/Shanghai）实际从头运行完整检查。仍须取得自然成功及后验身份/最后审查，当前尚未提交或归档。

## 验证对象与工具链

- 基线：3b526d05c，原本地 clinarc-main。
- 唯一工作区：.worktree/w12a-validation；分支 clinarc/w12a-isolated-validation。
- 当前冻结产品快照：188524bytes，SHA256 24d050a39f2f6eece559eddad9e6cc766c0fd2583928e93570e91bbb72dc8ba1，包含resources并排除docs/.trellis/.codex。相对已完成full的183588bytes/21ec889e快照，只startup恢复测试、Rloop与kernel回归三diff块增加4936bytes，其余产品源完全相同。
- 共享 Root 的 functional-admin-oauth 并行改动保持原处，没有纳入本候选。

root/cloud 依赖均按原锁完整 npm ci，分别1487/155包，自然退出0；四份 manifest/lock SHA未变。10项补丁、Prisma6.19.3、Electron/原生组件及本地包准备完成。两个 node_modules 为隔离真实目录，30个 file: 包和编译 exports 均指向本树；原共享目录没有删除。Prisma、原生缓存与5个实际原生文件的原有签名验证通过。

所有最终命令固定 Node24.12.0/npm11.6.2、Pandoc3.12.1及任务 R4.4.3；系统默认 Node、Brew/Framework R和全局 R库未修改。最终 PATH 顺序为 Node24、Pandoc、任务R prefix/bin、原PATH；python3仍为 /opt/homebrew/bin/python3 3.14.4。

R prefix为 .codex/w12a/tools/r44-runtime/runtime/envs/default-r，个人库为 .codex/w12a/tools/r44-personal-library。设置现有 OPEN_SCIENCE_TEST_RSCRIPT、OPEN_SCIENCE_TEST_R_LIBRARY、R_LIBS_USER 到这套一致身份；OPEN_SCIENCE_TEST_R_ENV未设置。原固定 R bundle 经既有 SDK 的大小/SHA、逐包MD5、seed与离线materialize校验，未改发布 manifest。补 lattice 使用原 installPackages 的精确R pin、dry-run、freeze-installed、后验identity；只新增一个包，原119份包记录逐字节不变，宿主Conda注册SHA不变。任务R及原生包实际均arm64；DESCRIPTION Built的x86仅为交叉构建宿主元数据。

工具链、包来源与个人库37个文件的实物证据见 final-engine-receipt.json、r44-runtime/evidence/baseline-ready.json、r44-personal-library-preparation.json。

## 改动与行为

- ClinArc原生 Node 套件经真实子进程 bridge 接入 Vitest，校验退出状态和真实非零计数；普通 runtime-network-node.test.ts继续由Vitest收集。模块保持保守 fullTestReason。
- ClinArc登记为79 owner/36接口/20 Node加载关系；原362个模块和112条运行时关系保留。两份新增构建声明归原desktop_composition，owner272→274、接口65→67，不虚构类型的runtime边、不改分类器或CI工作流。
- 控制平面严格类型、readonly夹具及审计声明修复；Dashboard在真实异步完成时更新状态，保留显式新凭据连接、错误恢复、pending及过期响应隔离。
- Workbench七处文案、参数与复数覆盖八语言，法语/韩语按术语守卫修正；真实composition层memo保留DOM身份、草稿和渲染隔离。当前UI测试通过现存入口验证，不恢复退役的Compute/Film公共入口。
- 固定运行时制品与ClinArc应用更新来源分开：runtimeArtifactCdnBaseUrl复用原固定上游，应用更新仍保持ClinArc配置。Python/R保留显式参数、环境变量、默认的优先级；Windows不继承该覆写，四份原发布metadata字节不变。
- ClinArc构造与IPC注册移到后台准入、清理责任和quit早退之后；成功恰好一次，拒绝/未决不构造，I/O失败保留原清理路径。
- 桌面模块、Node私有根及backend构建统一真实路径；原声明保留、source map、locale/worker、归档版本/哈希与真实越界拒绝断言保持。SDK只补标准resolver找到且realpath等于原物理依赖根的逻辑别名，权限、只读、loader/env及snapshot约束不变。
- OCR按package identity稳定排序原许可证区块，真实重建精确恢复原发布manifest及全部16资产摘要。未修改catalog/归档URL/发布哈希。
- 两份构建MJS声明精确描述1+17个既有导出，复用esbuild字段；rebuild为Promise<number>、dispose为Promise<void[]>。平台夹具诚实缩窄，原断言不变。OTLP测试按已有默认关闭行为显式opt-in，并校正文档，未改变生产默认值。

## 最后源码的检查

### 根完整类型检查

R帧及其最后测试修改后，最终环境下 npm run typecheck退出0，23.958秒，包含原prepare:packages及Node/sandbox/Web。证据post-rframe-final-typecheck.log/result.json；旧ACP后的22.392秒检查保留历史。

### 构建脚本消费者额外类型检查

额外配置保留原Node全部include，并加入build-backend integration与backend-dependencies两个实际消费者，最终退出0，7.075秒。原TS7016、扩展TS2339失败证据保留；修复是精确声明与平台缩窄，没有关闭strict、any/cast或忽略诊断。证据 post-r44-final-review-script-consumers-typecheck.log/result.json。

| 行为 | 入口或证据 | 实际结果 |
| --- | --- | --- |
| 完整lint | npm run lint -- --concurrency 4 | 最后R帧候选退出0；0错误、936项既有格式警告，144.222秒 |
| 独立语言守卫 | resources.test.ts | 777/777 |
| ClinArc原生回归 | npm run clinarc:test | 63/63，零跳过 |
| 根license ledger | node --test test/config/clinarc-license-ledger.node.test.ts | 1/1 |
| 离线处理审计 | npm run clinarc:audit-offline | 最后R资源修改后复验0；zero-egress=true，10 artifacts/8 rules |
| 控制平面 | typecheck / npm test / Vite build | 均退出0；31/31，零跳过 |
| 当前UI五文件 | isolated-ui-profile-migration-independent-node24.log | 97/97，定向lint0 |
| Linux/Deb/macOS更新三文件 | postfull-update-summary.json | 98通过、8项既有Linux-only跳过，定向lint0 |
| OTLP/溯源/executeControl三完整文件 | postfull-process-* | 152/152，零跳过；原15秒时限/数据规模保持 |
| ACP晚旧授权生命周期夹具 | runtime-late-grant-ab-receipt.md与fixed-full-runtime日志 | 原7断言保持、新增4个真实观察；GC先红后绿，runtime989/989与negative24/24零跳过，ownlint0 |
| backend integration/startup | review-postfull-targets.log | 30/30；原matcher/fixture与source-map等断言保留 |
| SDK链接安装 | sdk-linked-install-proof.json | 原6例baseline通过；真实新例先红后绿，最终7/7，build/type/lint0 |
| OCR构建及真实集成 | ocr-producer-tests等日志 | 15/15，零跳过；16资产与原catalog完全一致 |
| DOCX/native前置 | runtime-prerequisites-targets.log | DOCX3通过；native1通过/1既有平台跳过 |
| R/Python内核完整文件 | r-frame-capture-final-receipt.md | 新增帧头边界回归后176通过/0失败/2原skip，共178；协议24/24，原50压力及namespace/child保持 |
| 消费者与归属 | final04-declarations-summary.json | gen/check0；mandatory10054/10054、363模块 |
| 登记/准入/metadata格式 | 同上 | 1802+54项通过；唯一变更JSON Prettier0 |
| 独立源码/数据审查 | review-freshfull-source-data-gate.json及后续声明复核 | 无未解决finding，允许进入fresh full |

同一行为的已通过完整文件或入口不无故重复。上述目标检查仍不能替代最后候选的无过滤完整测试。

## R根因与覆盖

最初R20项失败先因宿主jsonlite缺失；任务库准备后又暴露双R安装混用：Brew构建包被Framework R加载。相同plain toJSON在Brew成功、Framework SIGSEGV，独立探针未加载生产guard。测试改用现有显式Rscript参数并配对同目录R，原20项全部通过。

该参数自然启用原个人库集成测试。撤回授权后宿主R缺少baseline jsonlite，真实新进程退出1；没有靠保留权限或跳过测试处理。改用上述标准任务R baseline与独立个人库后，原load、只读授权、撤回后FALSE、新child和只读root移除断言全部通过。原kernel/guard/test AST及37个glue文件前后稳定。

内核剩余两项跳过原因为缺少显式TEST_R_ENV的外部Conda保护场景，以及本机darwin上的Windows REPL取消场景，未新增跳过。之前两项full瞬时超时在完整文件原时限下复验通过，未修改分池/时限；最终full仍须实际覆盖。

补renv后的取消压力验证揭示另一个真实私有帧问题：R已消费header但尚未缓存完整body时SIGINT可unwind，后续响应ID实际拼成旧正文加probe UUID。Node正确拒绝并按原2秒回退，namespace因旧进程终止丢失。修复仅用既有base::suspendInterrupts包住完整header/body至state$current_req缓存；用户eval、Node grace/probe/严格ID/cleanup及原帧格式都不变。

新增header-read/body-unread marker回归在原实现确定红。最初候选仍红来自新fixture的Sys.sleep经官方R_SelectEx主动开中断，真实mask诊断与官方源码相互印证；仅新header用同0.5秒计算等待保持mask，原decoded暂停/条件/anchor/断言保留。修正fixture原实现红→候选两情形绿→完全未改的in-eval+50/namespace42/同child压力绿→完整178及协议24通过；不重绑旧child钩子、不延长grace或削减循环。独立源码/协议审查无finding，源R9160686/testaee19348与R121/个人37/native7/6工具前后稳定。

## 完整测试记录

首轮隔离完整调度已自然结束：OPEN_SCIENCE_TEST_MAX_WORKERS=4 npm run test:module -- clinarc_check_track，真实pretest与无路径过滤npm test。退出1，3918文件通过/18失败/88跳过；147181用例通过/59失败/4007跳过，3699.33秒。该轮source/deps前后稳定，历史产品差异为123608 bytes/SHA50fb77aef80631fca7de8fdcb5c3e01e66b4fa5555b878d8a1faa446bbd18468，日志final-isolated-modulefull-node24及result/summary。

该候选同一完整入口于2026-12-04 14:44:22（Asia/Shanghai）实际启动。rawlog为.codex/w12a/fresh-r44-modulefull-node24.log，result为同名.result.json；已实际确认Mode: full、complete Vitest suite(no path filter)、pretest后无路径vitest run。四并发、筛选环境均未设置，源码/12618项内容manifest、锁/包/native/R120条metadata/个人库37文件前置身份已保存。

运行中src/main/acp/runtime.test.ts报告989例中的1例失败，名称为lets a late result use a live older grant while a session stop still targets the newer user turn，耗时1657毫秒。为尽快精确复现，仅向核验身份/cwd/PGID的本任务测试组发送SIGINT，保留wrapper收尾；interruption receipt为fresh-r44-interruption.json。CLI实际-2、wrapper1，673.205秒；全链清场和source/deps前后稳定均已证明，派生receipt明确partial/failing，原自动误分类另存raw。该轮没有取得完整聚合或详细断言栈，不能称完成全量、不能把后续定向探针栈伪作原full的栈。

中断当时相关源码尚未修改，旧grant存活只是待验证假说。随后A/A2普通wrapper+受控GC稳定复现旧grant被回收和原断言拒绝，B仅持真实旧request时所有原断言通过；首次vi.spyOn意外保活probe作废。最小修复只让测试helper可选捕获当时真实发送的request，并由该leaf持有至晚结果/stop/恢复验证结束，finally释放。原7 matcher保留，新增4个实际生命周期观察，生产授权/WeakRef/超时/skip均未改。修复后正常leaf、无diagnostic retainer的GC、完整989及negative24全通过，源码独立复核通过。

该候选于2026-12-04 15:29:08（Asia/Shanghai）实际启动同一完整入口，16:20:29自然结束。rawlog为.codex/w12a/fresh-live-caller-modulefull-node24.log，result为同名前缀.result.json。183588 bytes源码、12618项manifest、全部deps/锁/compiled/native/R120meta/个人库37文件前后均稳定，NODE_OPTIONS和五项scope flag未设置；真实pretest后无路径vitest run。CLI1/wrapper1、非partial；Vitest3068.65秒、wrapper3080.908秒。文件2失败/3936通过/86跳过（4024），用例2失败/147248通过/4002跳过（151252），不作为通过证据。

该full当时的启动恢复栈为test247 await recover→installation availability→verification-process146无法确认process tree已停止、保留临时文件；该生产拒绝符合既有清理边界。单测begin已固定空inventory，recover遗漏同等合成输入而调用真实外部扫描。后续仅沿同文件既有occupancy端口为此leaf固定空清单，保留真实SQLite三租约、双availability、清单、票据/marker和原6matcher，并新增两次盘点调用断言；production cleanup/验证器/时限/skip未改。原leaf隔离baseline通过只记未重现，修复后完整23/23、三原guard145通过/6既有skip及ownlint0，证据startup-recovery-inventory-receipt.md；独立预审通过。

该full当时R锁expected captured/partial收到unavailable，与raw的packageVersion("renv")缺包完全对应，尚未到达983 snapshot，不能据该失败轮宣称ownership已验证。测试自然激活并明确要求renv/jsonlite/glue。完整轮清场后按原SDK补task-only renv，真实dry-run及事务只新增r-renv1.3.1/r44hb5b23e3_0/osx-arm64、UNLINK=[]，原r-base精确pin/freeze/后验identity、old120包/个人37文件保持，无CRAN fallback或升级。随后原精准leaf和完整17/17实际通过，captured/partial、base stats缺席及decode等原断言已真正执行；证据postfull-renv-target-results.json/after-snapshot.json。再发现的内核取消丢帧亦已完成修复后178=176/0/2与协议24验证，前述R根因节完整记载，尚须新全局full。

共享Root较早两轮以130中断，不计为本候选完整通过。

## 最后候选的完整运行（进行中）

2026-12-04 18:28:06（Asia/Shanghai）已实际启动唯一final-rframe-modulefull-node24，命令仍为npm run test:module -- clinarc_check_track，Node24.12.0、maxWorkers4。rawlog=.codex/w12a/final-rframe-modulefull-node24.log，result为同名前缀.result.json。

实际Mode:full、原保守fullReason、pretest（Prisma/package准备）后无路径vitest run已确认。启动前source188524bytes/24d050a3、12618项content manifest SHA0c7dce1c9a4840c8be68df14fe2bf7c190384ab4e81a95249bca2733e7c39c54、全部compiled/锁/native/R121/个人37和engine-v2逐项一致，无untracked产品；scope/NODE_OPTIONS/诊断GC/retry/新增skip均未带入。

本轮尚在运行，退出码/最终计数/后验身份及最后整体验收待实际结果，当前不预填通过；原自然失败、partial和诊断日志均保留。

## CLI/MCP与覆盖边界

本轮是内部构建、测试和既有Desktop/控制平面集成修复，没有新增外部Agent业务能力或CLI命令；没有新增capability registry名称、MCP组或业务入口。

本机为macOS arm64。确实下载并校验了固定R bundle与micromamba；这不代表Windows/Node/PowerShell等所有远端资产及平台原生执行均已验收。实际Electron安装包、真实Cloudflare环境及临床SME接受度仍不在本次本地检查结论内，分别保留在W12B/W12C等后续范围。共享Root预览由另一任务使用，本报告不将其当前状态当作此隔离候选的证明。
