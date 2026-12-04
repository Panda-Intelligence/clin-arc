# 全量测试：ACP / Artifact provenance 与 startup 失败归因

日期：2026-12-04（Asia/Shanghai）\
任务：`.trellis/tasks/12-04-clinarc-functional-admin-oauth`\
仓库：`/Users/isaac/workspace/AI/clin-arc`\
分支：`clinarc/w12a-root-toolchain-validation`\
HEAD：`3b526d05c3ee3cb563a7b872b54a7c655c8bcc4e`

## 结论

ACP 与 Artifact provenance 的 40 项失败中，**34 项的最终日志直接包含 disk-reserve 拒绝信息**：provenance 全部 29 项、ACP 5 项。其余 ACP 6 项表现为 4 个 ACP Internal error、1 个 HTTP 413 和 1 个 artifact 事件缺失；源码显示它们经过相同写入/发布路径，因此符合共同资源检查拒绝后的传播结果，但日志丢失了逐项底层 cause，不能将这 6 项也标记为已逐项直接证实。

Startup 的 15 项分为：**2 项旧品牌断言**；**9 项直接记录既有 fixture 路径 mkdir ENOENT**；**4 项是启动中断后的调用缺失断言，源码支持其与相同 fixture 路径有关，但日志没有单列底层 cause**。没有发现新增 bundled rule-pack 路径引起文件读取失败的日志证据。

本次为只读诊断，没有修改源码、fixture、预算、运行参数，没有启动测试或构建。仅新增本研究文档。

## 本次全量结果与证据边界

完整日志：`.codex/clinarc-functional-admin-oauth/full-vitest-final.log`

- 日志 SHA-256：`0973d88611249299e9bebe3794ad9a519e08502a3683a9f8946d87e9d31d2aec`
- 日志总行数：25,978。
- Test Files：27 failed / 3,910 passed / 88 skipped，总计 4,025。
- Tests：153 failed / 147,086 passed / 4,007 skipped，总计 151,246。
- 日志开始时间：10:34:40；总耗时 3,258.98 秒（约 54 分 19 秒）。
- 本文覆盖 ACP 11、provenance 29、startup 15，共 55 个失败，不能代表其余失败均已归因。
- Root 后续通过完整 hash 重构确认：本次全量前后功能源码未变；曾观察到的合并指纹差异仅为 `wrangler.toml` 去掉一个末尾换行。此项是 root 的独立核验结果。
- 未执行干净 HEAD 对照测试；下面的“基线路径”指 HEAD 中已有同一源码行为，不等于声称已完成基线运行复现。

## 一、Artifact 写入拒绝的首个实际异常

### Provenance 第一项

日志 18,312–18,326：

```text
rolls back PDF binding and Version promotion during publication, then retries the same bytes

ResourceBudgetExceededError:
Local resource disk-reserve budget exceeded:
2147483683 bytes exceeds 1979064320 bytes.

assertDiskReserve
  src/main/bounded-file-io.ts:387:11
runPendingFileTransaction
  src/main/artifacts/pending-file-transaction.ts:128:7
ArtifactPublicationOwner.withPendingFileWriteLock
  src/main/artifacts/publication-owner.ts:342:14
createPdfTransactionFixture
  src/main/artifacts/provenance-repository.test.ts:104:3
test body
  src/main/artifacts/provenance-repository.test.ts:123:9
```

这项失败发生在 fixture 写入 pending PDF 的阶段，尚未进入该测试要验证的 PDF binding / Version promotion 事务回滚逻辑。没有日志证据表明首项失败是 SQLite 原子性、PDF 转换或重试实现发生回归。

### ACP 第一项

日志 18,763–18,775：

```text
attributes app-side artifact writes to the calling session while another turn is in flight

ResourceBudgetExceededError:
Local resource disk-reserve budget exceeded:
2147483654 bytes exceeds 1845850112 bytes.

assertDiskReserve
  src/main/bounded-file-io.ts:387:11
runPendingFileTransaction
  src/main/artifacts/pending-file-transaction.ts:128:7
ArtifactPublicationOwner.withPendingFileWriteLock
  src/main/artifacts/publication-owner.ts:342:14
```

它与 provenance 首项在同一预算检查处失败，源头不是 ACP 调度 timeout。

### 数值与 cause 的准确含义

`src/main/resource-budget-policy.ts:1–15` 把 `diskReserveBytes` 固定为 `2 * 1024 * 1024 * 1024`，即 2 GiB。`src/main/bounded-file-io.ts:380–388` 计算：

```ts
const requiredBytes = writeBytes + reserveBytes
if (availableBytes < requiredBytes) {
  throw new ResourceBudgetExceededError('disk-reserve', requiredBytes, availableBytes)
}
```

第一项的 required=2,147,483,683 是 **2 GiB reserve + 35 字节文件**，不是这份 PDF 大于 2 GiB，也不是程序已写入 2 GiB。异常消息中的两个数分别是“需要满足的预算”和“传入检查的有效 available 值”。

34 项直接证据的 required 范围是 2,147,483,652–2,147,549,378 字节；有效 available 范围是 1,789,874,176–2,086,100,992 字节（约 1.667–1.943 GiB）。单项耗时大部分为毫秒到数秒，不存在一批统一撞 timeout 上限的证据。

### available 值的两条来源

| 抛错路径 | available 数值来源 | 能证明什么 |
|---|---|---|
| `pending-file-transaction.ts:128–132` | `availableBytes(directory)`；`storage/usage.ts:226–228` 直接返回 `(await statfs(targetPath)).bavail * bsize` | 失败当时，对该 pending 目录所在文件系统的 statfs 采样低于 reserve+文件大小 |
| `write-budget-owner.ts:157–169` | 默认调用相同 `availableBytes(storageRoot)`，随后扣除 `outstandingPhysicalBytes` | 该检查使用的是扣除并发 outstanding reservations 后的有效额度，不应把日志数值无条件当成磁盘原始 free bytes |

write owner 为新文件预留两份内容加 64 KiB metadata；这解释了约 2,147,549,xxx 的 required 值。它有 `getAvailableBytes` 注入点，但所检查的两个失败套件中没有该注入或 `statfs` / `availableBytes` mock。Vitest 的三个全局 setup（dotenv、jsdom polyfill、i18n）也没有重写该采样函数。pending-file-transaction 的首个失败路径没有 resource envelope 或缓存中间层。

**不能据此宣称当前 Mac 磁盘空间不足。**Root 在 11:32:47 另测仓库路径 `shutil.disk_usage(repo).free = 34,035,261,440` 字节（约 31.7 GiB）。这是全量结束后的另一时间点、另一目标路径观测；它与测试期 statfs / reservation 数值不是同一次采样。日志没有记录当时挂载标识、空间占用者、并发大文件生命周期，也没有记录原始 statfs 和 reservation 的完整拆分，故不能证明历史额度变化是由某个特定测试、清理动作或系统进程造成。

### ACP 包装与后续断言

- 日志 18,792–18,807：`mcp-server.ts:280–283` 把非成功 RPC 的 `payload.error` 重新抛为普通 Error；该条仍完整保留 disk-reserve 文本，归入 34 项直接证据。
- 日志 18,846–18,863：RPC 预期 200，实际 413。`notebook/local-rpc-server.ts:3454–3475` 将 `ResourceBudgetExceededError` 映射为 413；用例只有很短的 `accepted RPC bytes` 内容。该响应符合预算拒绝，但日志未保留 response body，不能只凭 413 逐项证明其 dimension。
- 日志 18,809–18,828：两组共 4 项最终为 `RequestError: Internal error`。Fake agent 的 `runtime.test.ts:492–500` 会 await `onPrompt`；相应用例在 onPrompt 中执行真实 Artifact 写入（Notebook delivery 约 22,228 行、pending-before-stop 26,563 行、Task-runner 27,177 行）。ACP SDK 将内部异常包装后，最终栈只剩 jsonrpc 接收路径。
- 日志 18,882–18,908：预期 artifact event，实际空数组。`runtime.test.ts:27321–27333` 在人为抛出 agent failure 前先 await pending 写入；若写入先拒绝，就不会生成期待的 pending artifact。测试仅断言 prompt rejects，导致底层错误被吞掉并表现为后续事件断言失败。

最后 6 项是上述源码支持的归因推断，不是伪造缺失 cause。最窄确认需要在之后有条件时保存 RPC 原始错误/当时 statfs，单独复现一个代表性传播用例；本次没有重测。

## 二、与 HEAD / 本轮源码的关系

按 `tsconfig.node.json` 使用 TypeScript 模块解析做只读依赖遍历：

| 测试入口 | 可达仓库文件数 | 与当时 `git diff HEAD` 已修改文件交集 |
|---|---:|---:|
| `src/main/acp/runtime.test.ts` | 1,542 | 0 |
| `src/main/artifacts/provenance-repository.test.ts` | 520 | 0 |

`acp`、`artifacts`、`managed-file-versions`、`storage`、`database`、主应用 `immutable-input-authority.ts`、`safe-file-publisher-native` 的 diff 均为空。预算 policy、usage statfs 实现与 HEAD 相同。本轮 ClinArc 自有 immutable input 模块和上述主应用模块是不同文件。

Vitest 配置的本轮改动仅排除 ClinArc/cloud/test-config 的独立 Node runner 文件，避免重复收集；没有调整这些套件的 worker、isolation 或 timeout。静态遍历不等同于排除所有外部资源竞争，但能排除这 40 项通过静态 import 执行本轮 ClinArc 功能修改的路径。

相关 passing suites 也支持“特定资源检查拒绝”而非整个 Artifact 实现不可用：repository 60/60、IPC 52/52、version-file-operator 54/54、provenance-write-contract 26/26、provenance-lifecycle-contract 18/18。

## 三、Startup 15 项：原路径与新增路径

### 2 项：品牌预期过时

日志 18,098–18,167 的两项：

1. `displays inventory details without persisting them or initializing the profile`
2. `releases credential preflight and exits without yielding or initializing the profile after recovery failure`

错误对比明确为 dialog title 期望 `Open-Science`、实际 `ClinArc`，且第二参数仍包含所要求的诊断内容。这是用户要求统一品牌后的测试契约未更新，直接与本轮显示名称修改相关；不是规则包路径或 OAuth 错误。

### 13 项：既有 fake profile 路径相关

首项实际错误见日志 18,039–18,042：

```text
["ClinArc",
 "ENOENT: no such file or directory, mkdir '/test/profile/clinarc-sessions/license'"]
```

| 用例组 | 数量 | 证据 |
|---|---:|---|
| headless startup | 1 | 日志直接显示 mkdir ENOENT；最终断言位置 test:281 |
| mac-keychain / windows-dpapi preflight | 2 | 共享失败块直接显示同一 mkdir ENOENT；test:320 |
| disconnected quit，三个平台 | 3 | 共享失败块 report.error 为同一 mkdir ENOENT；test:492 |
| cached package progress，三个场景 | 3 | 共享失败块 report.error 为同一 mkdir ENOENT；test:778 |
| attach-retry blocked page | 1 | 后续 handlers.size=0；test:535；未单列底层 cause |
| normal relaunch | 1 | lifecycle 未调用；test:596；未单列底层 cause |
| cold import preparation | 1 | createMainWindow 未调用；test:644；未单列底层 cause |
| early import failure window | 1 | createMainWindow 未调用；test:696；未单列底层 cause |

其中 9 项直接证实，4 项是共享初始化链支持的推断。它们不应全部被记为新 rulePackPath 回归。

### 原路径已经存在于 HEAD

- Fixture 的 `index-startup-failure.test.ts:117–120` 固定 `resolveElectronProfile()='/test/profile'`；该测试文件与 HEAD 字节相同。
- HEAD `src/main/index.ts:742` 已调用：
  `new ClinArcMainCoordinator({sessionIndexDir: join(profilePath, 'clinarc-sessions')})`。
- Coordinator 当前 constructor 127–138 行与 HEAD 的等价逻辑会默认构造 `DesktopLicenseAndRuleUpdater`，传入 `join(sessionIndexDir, 'license')`。
- `desktop-license-and-rule-updater.ts:129` 构造时执行 `mkdirSync(storageDir,{recursive:true})`；该文件与 HEAD 字节相同。

因此真正失败的路径是已有 fixture 的真实文件系统副作用：测试伪造 profileRoot，但没有隔离 ClinArc coordinator/license writer。根目录 `/test` 不是这个测试创建并拥有的真实临时目录。

### 新规则包路径没有触发这些构造失败

当前 `src/main/index.ts:746–752` 新增传入 `resolveClinArcBundledRulePackPath({isPackaged,resourcesPath,appPath})`，而 fixture 的 `app.getAppPath()='/test/app'`。

然而 updater constructor 只保存 `bundledRulePackPath` 字符串，首次读规则文件在 `getStatus():167–170` 的 `readFileSync(activePackPath,'utf8')`。这些失败先发生在 constructor 的 mkdir。整份最终日志没有 `/test/app/resources/clinarc` 路径命中。不能据此判断新规则文件读取在其他测试场景必然成功，但本次 15 项没有它作为失败源的证据。

## 四、最窄处理建议（尚未执行）

1. Artifact 类失败先按“运行时 disk-reserve 拒绝”记录。后续若需要确认，采样**同一 test temporary root 所在文件系统**的 statfs 与 outstanding reservations，在满足默认 reserve 的条件下仅复现首个 PDF fixture 测试、一个 ACP 传播场景。当前 31.7 GiB 仓库 free 观测已经不支持不加核验就要求清盘；没有必要重跑全量或自动删除任何目录。
2. 若确需让逻辑 fixture 不依赖宿主瞬时资源，可在测试边界注入稳定 available capacity，同时保留专门的低空间/并发 reservation 测试。不要为了这次失败降低或移除生产 2 GiB reserve，也不要用增加 timeout 掩盖。
3. Startup 先更新两项品牌断言为 ClinArc。对 profile 路径问题，测试应明确拥有真实临时 profile 目录，或在这个主入口启动 fixture 中隔离 ClinArc 的持久化依赖；选择由主入口 owner 决定。不要修改生产 fallback 到 cwd，也不要仅为测试创建根目录 `/test`。
4. 保持 34+6、2+9+4 的证据分级；尚未逐项重现的 case 不能标为已恢复绿色。

## 附录 A：40 项失败索引

行号指向上述 SHA-256 固定的完整日志；连续 FAIL 标题共享后一个错误块时，表中明确标为间接。

| 套件 | 日志行 | 用例 | 证据等级 |
|---|---:|---|---|
| Provenance | 18312 | rolls back PDF binding and Version promotion during publication, then retries the same bytes | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18328 | rolls back PDF binding and Version promotion during staging recovery, then retries the same bytes | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18344 | reconstructs unindexed PDF authority atomically (binding rejected: false) | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18360 | reconstructs unindexed PDF authority atomically (binding rejected: true) | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18376 | preserves a directory that gains Version authority after cleanup planning | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18392 | serializes same-session writes so concurrent calls cannot exceed the turn budget | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18407 | counts durable bytes across runs in the same Session | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18422 | releases a write reservation after a successful Version write | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18437 | keeps immutable bytes while same-session same-name saves advance one lineage | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18452 | retains exact pending ownership when a long filename is published through a case alias | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18467 | selects the exact pending filename when multiple files share one normalized name | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18482 | rejects ambiguous normalized pending filenames when none exactly matches | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18497 | publishes app-generated compatibility bytes and an immutable Version together | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18514 | does not deadlock app-generated and RPC Version writes for the same pending file | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18529 | persists a trusted molecule receipt including a full multilingual image prompt | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18546 | persists a trusted image-model receipt including a full multilingual image prompt | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18563 | ignores Connector producer claims attached to the ordinary Artifact create request | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18578 | links a verified Upload Version as an input to a Connector-generated Artifact Version | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18595 | fails closed when a Connector claims an unverifiable Upload Version input | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18611 | resolves finalized native Versions in first-occurrence request order without paths | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18628 | returns the original Version for an exact write-operation retry (response projection failed: false) | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18643 | returns the original Version for an exact write-operation retry (response projection failed: true) | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18658 | keeps a Version in staging when a durable file barrier fails | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18673 | recovers a renamed staging Version after the parent directory barrier fails | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18688 | publishes compatibility routing before advancing SQLite from staging to pending | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18703 | rejects new Versions while the origin Session is being deleted | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18718 | validates the declared producer and freezes the branch execution prefix | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18733 | rejects an omitted Notebook producer when mtime is the only association | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| Provenance | 18748 | bounds execution evidence while retaining the producer run | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| ACP | 18763 | attributes app-side artifact writes to the calling session while another turn is in flight | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| ACP | 18777 | appends referenced artifacts as content blocks by file type | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| ACP | 18792 | resolves a bare-filename artifact write against the final-session notebook dir despite the alias | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| ACP | 18809 | settles Notebook artifact delivery within the durable user turn (recover) | 间接：ACP RequestError / 与下一项共享错误块 |
| ACP | 18810 | settles Notebook artifact delivery within the durable user turn (published) | 间接：ACP RequestError / 与下一项共享错误块 |
| ACP | 18819 | emits an artifact event with pending files before a prompt stops | 间接：ACP RequestError / 与下一项共享错误块 |
| ACP | 18820 | finalizes a Task-runner Artifact against its durable Runtime Segment | 间接：ACP RequestError / 与下一项共享错误块 |
| ACP | 18829 | drains an accepted app-side Artifact write before freezing the claim and marker | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| ACP | 18846 | drains an authorized Artifact RPC write before freezing the claim and marker | 间接：HTTP 413，需保留原始 RPC error 才能逐项确认 |
| ACP | 18865 | finalizes an Artifact after a restored branch supplies ancestor-only provenance context | 直接：disk-reserve（含被断言/RPC 包装的消息） |
| ACP | 18882 | emits an artifact event for pending files even when the prompt fails | 间接：预期 artifact 事件为空 |

## 附录 B：检查时关键文件身份

以下是诊断期间读取的文件哈希。未写入这些文件。

| 文件 | 与 HEAD 字节相同 | SHA-256 |
|---|---|---|
| `src/main/bounded-file-io.ts` | 是 | `c21143cf9feec2a66605d347c32d15b097e904c8993f240b6e93565746a74f85` |
| `src/main/artifacts/pending-file-transaction.ts` | 是 | `9904abffe79e43e05b59f3fcb18e51b1b449288d10e8ab87bce27342c6c3b7de` |
| `src/main/artifacts/write-budget-owner.ts` | 是 | `7bd94267fc605f0e09407e4ef2966a42cd16d6c1f824bbfc542d650c2086972d` |
| `src/main/acp/runtime.test.ts` | 是 | `c425e7b49874c018ff90a28a2aa87dc60b54d6f6c438100e39eb40cdfecaf0dd` |
| `src/main/artifacts/provenance-repository.test.ts` | 是 | `012a5e985d081aefde4b3eac3dd4377909e3ab0522451d0304fc34c622f6d3a6` |
| `src/main/index-startup-failure.test.ts` | 是 | `e0c1b30253850eeb805fc3be167963b553756407707e1b94ffd78a1b7fc9e10e` |
| `src/main/index.ts` | 否（本轮主入口改动） | `b12ad34a11f5b2b9e68d327c160ad2fa88cf1d85c8cf7f2378d62f9ea8df12b8` |
| `src/main/clinarc/license/desktop-license-and-rule-updater.ts` | 是 | `f8539a18eabebf6c680460c1b78119e7512f6d35e15a0b23f0f53fd7d3be4564` |

另：`src/main/storage/usage.ts` SHA-256 为 `8ed10fade3eb2732d807eca2fef7f5811e1f7e034d6d5fd7352b6590c1595ef3`，与 HEAD 字节相同；`resource-budget-policy.ts` 也与 HEAD 相同。


## 补充观测：首个 Artifact 用例的必要窄复测（11:37:45）

本节补充在上述只读分析之后由 root 执行的一次窄复测；本文作者没有另外启动测试。证据为同目录的 `postfix-project-runner-validation.json` 及 `.codex/clinarc-functional-admin-oauth/artifact-budget-isolated-probe.log`。

root 执行：

```sh
npm test -- --maxWorkers=1 src/main/artifacts/provenance-repository.test.ts -t 'rolls back PDF binding and Version promotion during publication'
```

结果：**exit 0，1 passed，66 skipped**。开始时间 2026-12-04 11:37:45（Asia/Shanghai），Vitest duration 2.42 秒，外层命令记录 3.526 秒。通过的是原全量日志中首个报 disk-reserve 的 `rolls back PDF binding and Version promotion during publication, then retries the same bytes`。66 个 skipped 来自 `-t` 标题筛选，不能计作执行通过。

此次没有为该复测修改源码或预算。验证记录所覆盖的 80 个文件，其 `source_hashes_before` / `source_hashes_after` 一致，`changed_during_validation=[]`。记录中的磁盘采样如下；这些 before/after 包围同一记录中的验证批次（其中还包括项目消费者测试），不是失败时刻的采样：

| 位置 | 批次 before（字节） | 批次 after（字节） |
|---|---:|---:|
| repo | 31,640,367,104 | 31,467,196,416 |
| tmp | 31,640,358,912 | 31,467,196,416 |

验证记录结束时间为 11:37:47.762827；after 的 repo / tmp 均为 31,467,196,416 字节（约 29.31 GiB）。

**结论限定：**只确认首个 provenance 代表用例在当前资源条件下、不更改源码或预算可以通过。这支持将其全量失败归因为当次运行的 disk-reserve 拒绝，而非该事务回滚逻辑必然失败；不能据此识别此前额度降低的具体来源，也不能证明原全量期间的所有并发条件已被重现。

原全量结果（153 failed / 147,086 passed / 4,007 skipped）保持原样；其余 39 个 ACP/provenance 失败未由这次命令执行，6 项间接归因也没有升级为直接证据。前文建议中的“首个 PDF fixture 窄确认”现已完成，不需要重复该首例；这次没有执行 ACP 传播场景复测，不能把 40 项全部标记为通过。
