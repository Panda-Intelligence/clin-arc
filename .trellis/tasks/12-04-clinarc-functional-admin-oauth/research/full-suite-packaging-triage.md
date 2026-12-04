# Full-suite packaging and update triage

记录时间：2026-12-04（Asia/Shanghai）。

仓库：`/Users/isaac/workspace/AI/clin-arc`。

证据：`.codex/clinarc-functional-admin-oauth/full-vitest-final.log`、本目录 `integration-validation.json`、`narrow-branding-application.json`。本文以完整测试结束后的实际失败栈为依据，区分确定原因、已应用的窄修复和待核实事项。

## 全量结果

`proc-4738-441` 于 11:29:04 正常结束，外层记录进程 exit 0；内部 `npm test` exit 1，用时 3268.442 秒。

| 范围 | 通过 | 失败 | 跳过 | 总计 |
| --- | ---: | ---: | ---: | ---: |
| 测试文件 | 3910 | 27 | 88 | 4025 |
| 测试用例 | 147086 | 153 | 4007 | 151246 |

此次全量明确通过 `cloud-control-plane/dashboard/AdminApp.test.tsx` 的 7 项、`ControlPlaneDashboard.test.tsx` 的 5 项和 `test/config/clinarc-node-suites.test.ts` 的 23 个 Node 文件桥接用例（日志第 12321、12475、14039 行）。独立 ClinArc Node 入口在同一验证记录中为 114/114 通过。全局结果不能表述为全绿。

## 实际异常与归因

### 1. Linux desktop 名称契约

`scripts/electron-builder-config.test.ts` 失败用例：`keeps Electron and the installed launcher on the same desktop name`。

实际异常（日志第 17989 行）：

```text
AssertionError: expected 'clinarc' to be 'open-science'
Expected: "open-science"
Received: "clinarc"
```

`package.json.desktopName` 是 `clinarc.desktop`，通用 `electron-builder.yml` 原先没有设置 `linux.executableName`，因而测试回退到内部 package name `open-science`。专用 `electron-builder.clinarc.yml` 已设置 `clinarc`。这些值在本轮窄修复前与 HEAD 一致。

已应用修复：为通用 builder 添加 `linux.executableName: clinarc`；保留原 desktop identity 断言。同步把 Debian launcher 的旧“executableName 必须不存在”断言改为与 `package.desktopName` 去后缀后的严格一致性检查。没有改 Debian 运行 fixture 或跳过其生命周期分支。

配套统一 builder 的文件类型显示文案、macOS 权限提示与 maintainer；对应 builder 测试保留 Windows ProgID、ext、MIME、role 和 NSIS 权限断言，仅更新可见名称预期。appId、schemes、分发文件命名协议和内部资源路径未改变。Linux 安装包实机验收仍是独立发布检查。

### 2. macOS updater 预期地址仍指向旧配置

`src/main/update/electron-updater-strategy.test.ts` 的 `uses an admitted signed macOS patch and preserves ZIP fallback` 在 success、handoff-failure 两个分支失败；invalid-pair 分支通过。

实际异常（日志第 19165 行）：请求确实调用了一次，但完整 URL 不同。

```text
Expected: https://statics.aipoch.com/open-science/app/stable/releases/0.3.0/aipoch-open-science-0.3.0-mac-arm64.zip.from-0.2.0.delta
Received: https://updates.clinarc.local/clinarc/app/stable/releases/0.3.0/aipoch-open-science-0.3.0-mac-arm64.zip.from-0.2.0.delta
```

生产代码使用 `APP.update.manifestUrl` 解析补丁相对地址；HEAD 的 APP 已采用 ClinArc 地址，而测试仍硬编码旧域名。这是已提交品牌配置的旧测试契约遗漏。

已应用修复：测试导入 APP，使用 ``new URL(`${file.url}.from-0.2.0.delta`, APP.update.manifestUrl).href`` 精确校验完整地址；保留调用次数、请求参数以及所有恢复分支断言。未修改 generic updater 行为。`.clinarc.local` 是当前发布占位配置，断言对齐不代表真实更新端点已经部署或可达。

### 3. 根 README 重写移除了 npm staging 的文档契约

`scripts/stage-npm-release.test.ts` 失败用例：`ships grouped MCP entry code, setup docs and dependencies in the npm entry package`。

实际异常（日志第 18020 行）：

```text
AssertionError: expected null not to be null
scripts/stage-npm-release.test.ts:103
expect(configBlock).not.toBeNull()
```

测试在真实 npm package 打包检查后直接读取根 `README.md`，提取完整 `mcpServers` JSON，再与 `defaultMcpServerConfig()` 深比较。HEAD README 中存在该块；本轮以 ClinArc 产品说明替换 README 时删除了它。因此这是本轮文档消费者回归，不能因测试文件未改就归为旧失败。

该项由根代理与文档代理收尾：保留 staging 测试读取路径和严格 JSON 契约，以精简兼容附录恢复所需配置，并说明沿用的 `@aipoch/open-science` / `open-science-*` 接口身份。本次四文件应用没有修改此测试或 README。

### 4. Node runtime staging 被输入边界校验拒绝

`scripts/stage-node-runtime.test.ts` 失败用例：`reuses verified darwin output and repairs stale or corrupt staging`，以及同名 win32 分支。

实际异常（日志第 18005 行）：

```text
Error: npm resolved a build input outside the verified Node archive.
bundleNpm scripts/stage-node-runtime.mjs:132
stageNodeRuntime scripts/stage-node-runtime.mjs:396
scripts/stage-node-runtime.test.ts:239
```

两例均在首次 `stageNodeRuntime(options)` 的 npm/esbuild 打包阶段触发归档输入边界校验，尚未进入后续 reuse/repair 断言。直接输入为 `stage-node-runtime.mjs`、`build/node-runtime.json`、自造临时 archive/npm fixtures 和已安装 esbuild/tar/fflate/undici；没有根 README、APP 或 ClinArc 功能模块依赖。上述直接输入与 package/package-lock 在检查时均无工作区差异。

尚未采集引起拒绝的 `metafile.inputs` 原始路径，不能据此确定是 macOS 临时目录真实路径、其他路径规范化问题还是实际越界输入。需要后续隔离 HEAD 复现并记录该输入，再判断最窄路径修复；不得为了通过测试移除该边界检查。本任务未修改此路径，也未额外启动测试。

### 5. Windows runtime catalog 与应用 CDN 根矛盾

`src/main/notebook/windows-runtime-components.test.ts` 失败用例：`accepts the shipped catalog under the configured CDN root`。

实际异常（日志第 19038 行）：

```text
Error: Invalid Windows runtime component catalog entry.
src/main/notebook/windows-runtime-components.test.ts:62
```

`windows-runtime-components.ts` 根据 `APP.cdnBaseUrl + '/notebook-runtime/'` 检查可执行下载 origin 与路径。HEAD 的 APP 根是 `https://updates.clinarc.local/clinarc`，但 `windows-runtime-catalog.json` 中 Node 24.21.0 和 PowerShell 7.6.5 两个条目的 URL 仍为 `https://statics.aipoch.com/open-science/notebook-runtime/...`。因此真实 catalog 被拒绝，符合当前边界实现。源代码、catalog 与 APP 检查时均无本轮差异。

该项需落实真实发行 CDN 与内容目录后处理；不应放宽下载信任边界，也不能只替换为尚不可用的占位地址后宣称功能已恢复。本次未修改该项。

## 源指纹与四文件应用记录

全量运行记录的 core fingerprint 不同：

- before：`e508e2a965bcdeb7c2d249f9692412a1a08ce57b7bd0fddd75060645c82ee142`
- after：`8e0b64fa1f6085001bc6eb142eae7017f383420ec33c8507d2a342480a2d40ff`

因此原始 runner 输出为 `source_unchanged: false`。应用曾因此暂停。mtime 只显示 `cloud-control-plane/wrangler.toml` 在 10:27:30.729689 写入，晚于 runner 开始 10:27:30.248091 约 0.48 秒；这一线索由根代理独立核验，本文不单凭 mtime 宣称指纹差异已解释。

随后根代理针对已审四文件明确授权应用。每个目标先验证与 scratch 原文 SHA-256 一致，生成候选后再次验证与已审候选 SHA-256 一致，写入前再核对原文。四文件于 11:32:11 应用；scoped `git diff --check` exit 0，前后 source hashes 已记录于 `narrow-branding-application.json`。

本次应用未运行测试。根代理将这三个定向 Vitest 文件与 README staging 消费者统一验证；此前完整测试日志反映修复前状态。
