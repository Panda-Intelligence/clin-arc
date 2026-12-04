# 完整测试中的 external renv lock 失败：只读分流

日期：2026-12-04；执行者：Codex（w12a_runtime_artifacts）。

## 当前结论与证据边界

15:29 启动的完整检查仍在自然运行。本记录只分析已输出的第二个失败，不代表完整运行的最终计数或最终栈。未启动任何 Node/R 测试或探针，未安装包，未改源码、运行时、个人库、断言、guard 或 skip 条件。

已观察到的直接失败是缺少此集成测试明确要求的 `renv`：

- `.codex/w12a/fresh-live-caller-modulefull-node24.log:5309`：`Error in utils::packageVersion("renv")`，随后为 `there is no package called ‘renv’`、`Execution halted`。
- 同一日志 `:5316`：`packages/environment/src/external-environment-lock.test.ts (17 tests | 1 failed)`；失败 leaf 为 `serializes a real renv snapshot while base packages remain interpreter-owned`，耗时 1088ms。
- 固定运行时的 `conda-meta` 当前为 120 份 JSON，无 `renv` 项；标准库无 `renv/DESCRIPTION`；个人库仅有原 37 文件的 `glue` 真目录。

这是“已声明前置未齐”的强证据。尚不能把未执行到的快照序列化、包来源或 base 包 ownership 断言判为通过，也不据此排除补齐前置后暴露其他失败。

## 启用条件与实际身份

`packages/environment/src/external-environment-lock.test.ts:141` 明确注明所选 R 必须安装 `renv`、`jsonlite`、`glue`。`:142` 的原 skip 条件只看 `OPEN_SCIENCE_TEST_RSCRIPT`；当前最终环境已设置该变量，所以用例自然启用，不能撤销变量或新增依赖 skip 来制造通过。

当前 full 的身份由 `.codex/w12a/fresh-live-caller-preflight.json` 与 `.codex/w12a/final-engine-receipt.json` 留据：

- Rscript：`.codex/w12a/tools/r44-runtime/runtime/envs/default-r/bin/Rscript`，R 4.4.3、实际 arm64。
- `R_LIBS_USER` 与 `OPEN_SCIENCE_TEST_R_LIBRARY`：`.codex/w12a/tools/r44-personal-library`；PATH 中 R bin 与显式 Rscript 同一 prefix。
- `OPEN_SCIENCE_TEST_R_ENV`、`NODE_OPTIONS` 和 scope 过滤标志未设置。
- 只引用既有实物身份探针，本轮没有另起 R 进程。DESCRIPTION 的 Built 宿主字段不能替代实际架构证据。

## 源码与失败路径

以下三文件均与当前 full 的 12618 项冻结 manifest 对应 SHA 一致，且对 HEAD 无差异：

| 文件 | SHA256 |
| --- | --- |
| `packages/environment/src/external-environment-lock.test.ts` | `26de018758b39163c95a774d51264e87a33ce25cdddbb7620a8db1eb6a87d8a0` |
| `packages/environment/src/environment-lock.ts` | `849ae886e5edf1c1aafd48de9e2bb01c02bd0eb834b713a169a4edc0893bdeb9` |
| `packages/environment/src/index.ts` | `8bfd9f4fd90b7c932694d1f2310b4e74543437619e6de4c8106b5f372594b13d` |

执行路径为：

1. 测试 `:152–158` 用同一 Rscript 读取 jsonlite JSON、R 版本和 glue 版本；`:165–167` 构造 glue 与 `priority: 'base'` 的 stats 清单。
2. 测试 `:170` 调用真实 `captureNotebookEnvironmentLock`；`index.ts:76` 重导出 `environment-lock.ts` 的实现。
3. `environment-lock.ts:1041–1042` 将 external target 分派到 `captureExternal`。
4. `:956–957` 排除 base 包，并将其余已加载包作为 requested；本 fixture 的 requested 是 glue。
5. `:959–972` 先执行 `Rscript --slave -e 'cat(as.character(utils::packageVersion("renv")))'` 取得 installerVersion；这与真实 stderr 精确一致。
6. 此步骤失败后由 `:1031–1032` catch 返回 unavailable；`:983` 的 `renv::snapshot(... packages=c("glue"))` 尚未到达。
7. 测试 `:180–184` 要求 captured/partial；其后的版本、glue、stats 缺席与 lock decoder 原断言 `:189–192` 也尚不能算通过。

目前没有支持修改 production lock 行为、ownership 判断、fixture 断言或 skip 的证据。mock fixture 的 `installerVersion: '1.2.4'` 也不能作为实际 renv 候选版本。

## full 自然结束后的最小计划（尚未执行）

1. 主会话先取得此轮完整栈与退出结果，核对是否与上述 installerVersion 阶段相符；若不同，先按新栈收敛，不预装包。
2. 获得后续授权后，可沿刚使用过的标准 SDK `installPackages`，在相同 task-owned R prefix 补明确的 `r-renv` 测试前置，保留原 R pin、requireConda、dry-run、freeze-installed、后验 identity、下载来源/校验与操作日志。实际版本由候选元数据确定；不改发布 catalog，不混 Brew，不写宿主库。
3. 安装前后逐字节核对原 120 份 metadata、Rscript/libR/jsonlite/glue 与 37 个个人库文件；若需要变更原包，先报实际计划，不能静默接受。新增 renv 的元数据单独留据。
4. 用完全相同的最终环境先执行原精确 leaf，确认原 captured/partial、R/glue 版本、stats 缺席和 decoder 全部断言；再执行该文件完整 17 项。若快照阶段另失败，记录实际新阶段，不改锁/断言/guard 来绕开。
5. 主会话更新环境前置清单、冻结与必要复核后，再决定下一轮统一完整检查。当前运行不能被事后改变环境后的结果覆盖。

工具降级/日志：本轮内部检索使用 code-index，证据通过文件读取和 rg 核对；无网络检索、测试、安装、构建或源文件写入。结构化证据见 `.codex/w12a/external-renv-lock-readonly-analysis.json`。

## full 自然收栈确认（续记）

日期：2026-12-04；执行者：Codex。

完整运行已自然结束。原 raw log `:5905–5927` 的最终栈确认为该文件 `:180`：预期 captured/partial，实际 unavailable；与此前缺少 renv 的 installerVersion 探针路径一致。`:5932–5935` 的总计为 2 failed / 3936 passed / 86 skipped files，2 failed / 147248 passed / 4002 skipped tests。此记录没有用精确目标的栈替代完整运行栈。

主会话已授权工具链沿原 SDK 补齐 task-only renv；当前处于该准备窗口。本代理尚未启动原 leaf、完整 17 项或完整 kernel 177 项；须等工具链明确 BASELINE READY / SDK CLEAR 且主会话放行目标后，再按此顺序运行。所有源码、原断言、skip 与测试预算继续保持。

## renv 准备后的行为验证（续记）

日期：2026-12-04；执行者：Codex。

工具链使用原 SDK 新增实际 `r-renv 1.3.1`，R 4.4.3 保持原样，包总数为 121；原 120 份 metadata、个人库与宿主注册保持。实际版本来自 `baseline-ready-with-renv.json`，没有采用 mock 中的版本。收到明确 BASELINE READY / SDK CLEAR 和主会话目标放行后，三条原目标按默认 reporter 串行自然结束：

| 目标 | 实际结果 | 退出码 | 日志 |
| --- | --- | --- | --- |
| 原 renv 精确 leaf | 1 passed；16 项由 `-t` 未选择 | 0 | `.codex/w12a/postfull-renv-single-default.log` |
| 完整 external environment lock 文件 | 17 passed、零 skip | 0 | `.codex/w12a/postfull-renv-file-default.log` |
| 完整 kernel 文件 | 174 passed、1 failed、2 项原条件 skip | 1 | `.codex/w12a/postfull-renv-kernel-default.log` |

原 captured/partial、R/glue 版本、base stats 缺席与 decoder 断言均通过，缺 renv 的前置问题已解决。kernel 的新失败为 `preserves the R namespace across an in-eval cancel and 50 dispatch cancels`，`:3689` 在 `dispatch cancellation 11` 预期 cancelled / 空 traceback，实际 completed / 空 traceback，文件总时长 103.55s。这个新失败尚未确定原因，不能归因于 renv，也不能将 kernel 记为通过；本代理没有自动重试或改动源码、断言、guard、预算和 skip。

快照后以及完整 kernel 后，121 份包 metadata、37 个个人库文件、7 个 R/native 文件、3 个关键工具和 6 个相关源码文件均完整 SHA 守恒，metadata 与个人库路径集合也未变化。全部本代理 Vitest 命令已自然结束，未见使用该 task R executable 的遗留进程。汇总 `.codex/w12a/postfull-renv-target-results.json` 明确区分过滤单例与两个完整文件，保存 default reporter 实际计数、退出码、日志 SHA 与完整前后哈希。
