# ClinArc 功能修复与 Admin OAuth 实施记录

日期：2026-12-04（Asia/Shanghai）
工作区：`/Users/isaac/workspace/AI/clin-arc`
分支：`clinarc/w12a-root-toolchain-validation`
检查基准 HEAD：`3b526d05c3ee3cb563a7b872b54a7c655c8bcc4e`
任务：`.trellis/tasks/12-04-clinarc-functional-admin-oauth`

## 结论

本轮已完成临床规则、EDC 草稿、报告证据、原始文件身份、安装资源路径、Stripe 事件处理及后台 Google / Microsoft OIDC 登录的代码实现。关键对外入口统一使用 **ClinArc**。用户原有 W12A 工作得到保留，改动留在当前工作树，没有创建提交、推送或部署。

真实 Google / Microsoft 账号登录尚未在部署环境完成验收。当前通过的是完整请求链路、真实 RSA 签名的合成身份响应、SQLite-backed D1、后台 DOM 和本地构建检查，不能等同于真实 provider consent 或线上 Cloudflare 验收。

## 1. 临床规则

- 同一明确纳入范围的资格阈值按照区间求交，正常的 `Age >= 18 years` 与 `Age <= 65 years` 不再报确定冲突。
- 真正的空交集、严格边界仍能发现，例如 `Age > 18` 与 `Age <= 18`。
- 年龄月／年单位支持等价换算。
- 不同 cohort、文档版本、章节、未知单位、解析降级或带未结构化人群限定的条件进入人工核实，不凭关键词相似度宣称确定冲突。
- 回归包含男女及既往治疗／初治等不同人群的反例。

主要实现：`src/main/clinarc/rules/tristate-engine.ts`、`src/main/clinarc/parser/document-parser.ts`。

## 2. SoA 与 EDC 草稿

- 缺失、空白、无可提取排程或解析降级的 SoA 阻止导出。
- 不再自动补造 Screening、Day -14、Day 1、窗口 0、P1 引文或 “Performed” 字段。
- 未知日期、窗口、repeating 和 CRF 字段保持空值；没有来源题目／类型时，`Fields.csv` 仅输出表头。
- `No`、`N/A`、`Not scheduled` 等否定单元格不排入计划；`Optional` 保留可选语义；未知标记产生 `UNRECOGNIZED_SCHEDULE_CELL` 并阻止 EDC 草稿输出。
- 小时正确换算为天，保留单侧窗口和原始时间表达；同一访视出现互相矛盾的时间或条件性时停止导出。
- 来源标识包含实际文档、导入修订、页码、表格、单元格和 fact。
- 厂商导出仍为 experimental draft。调用方提供的 receipt 不能解锁 Tier 3 或生产声明。
- Veeva XML 正确转义，摘要对应实际导出字节。

主要实现：`src/main/clinarc/edc/edc-draft-and-adapters.ts`。

## 3. 报告和原始文件身份

DOCX 现在保留问题、修复建议、规则版本／摘要、人工裁决、审阅人／时间、原文引文和来源定位。XLSX 包含以下四张表：

| 工作表 | 内容 |
| --- | --- |
| QA_Review_Report | 问题、裁决、建议和规则 |
| Evidence | 原文引文和来源定位 |
| Input_Documents | 导入文档、修订和摘要 |
| Review_Events | 人工审阅事件 |

以 `=` 等符号开头的引文按文本存储。旧会话缺失证据标为 `NOT_RECORDED`，不补造；旧工作台投影遗漏审阅元数据时，从权威 review owner 恢复。

文件身份以原始字节 SHA-256 为准。修复了对二进制 base64／去 BOM 文本计算摘要导致的不一致；输入 lease、IR、预览、证据 anchor 和输入清单现在一致。导入修订使用 `sha256:<原始摘要>`，不再统一写成 `v1.0`。

主要实现：`src/main/clinarc/export/ooxml-qa-report-exporter.ts`、`src/main/clinarc/parser/file-format-ingest.ts`、`src/main/clinarc/ipc-handlers.ts`。

## 4. Google / Microsoft 管理员登录

已实现：

- `/v1/auth/login/google`、`/v1/auth/login/microsoft`
- `/v1/auth/callback/google`、`/v1/auth/callback/microsoft`
- `/v1/auth/session`、`/v1/auth/logout`
- 后台登录选择、未配置提示、管理员身份、退出入口、401 和过期后的界面清理。

服务端采用 authorization code + PKCE，校验签名、issuer、audience、expiry 和 nonce，D1 原子消费一次性登录 state。

第三方身份登录与管理员权限分开判断：

| Provider | 授权身份 |
| --- | --- |
| Google | 不可变 `sub` |
| Microsoft | 固定 tenant 下的 `tid` + `oid` |

只有 `ADMIN_OIDC_ALLOWLIST` 明确允许的身份才能进入后台，email 和显示名不授予权限。Microsoft 支持配置一个 Entra tenant，或显式配置 `consumers` 支持个人账号；当前部署不接受任意 tenant，也不以 `common` / `organizations` 扩大信任范围。

会话使用可撤销的 opaque token、Secure / HttpOnly / SameSite=Lax Cookie；D1 保存 token 哈希、必要身份、CSRF 和有效期，不持久化 provider access / ID / refresh token。会话最长一小时并受 ID token 有效期限制，每次请求复核 allowlist 和 provider 配置。Cookie 管理操作需要 Origin 和 CSRF 校验。原有 bearer token 自动化 API 保持可用。

主要实现：`cloud-control-plane/src/admin-oidc.ts`、`cloud-control-plane/src/worker.ts`、`cloud-control-plane/dashboard/AdminApp.tsx`。

### 启用真实登录

完整操作说明：`cloud-control-plane/README.md`。

需要配置：

1. 实际 HTTPS 的 `ADMIN_PUBLIC_ORIGIN`。
2. Google Web application 的 client ID / secret。
3. Microsoft Web application 的 client ID / secret / tenant。
4. 基于已验证不可变身份的 `ADMIN_OIDC_ALLOWLIST`。
5. D1 应用新增的 `0006_admin_oauth.sql` 和 `0007_billing_event_order.sql`。
6. 现有签名与存储配置，以及 billing 所需的 `STRIPE_WEBHOOK_SECRET`。

回调地址：

```text
https://<后台域名>/v1/auth/callback/google
https://<后台域名>/v1/auth/callback/microsoft
```

凭据放入部署环境的 secret 配置，不写入仓库。实际 provider consent、域名回调、线上会话与 Cloudflare D1/R2 仍需部署环境验收。

## 5. Stripe

- 缺失／空 webhook secret 拒绝处理；先验签再解析标准 `data.object`。
- 支持 subscription created / updated / deleted / paused / resumed。
- Checkout / invoice 明确忽略，不凭不完整事件猜测许可证。
- D1 将事件去重和订阅变更放入同一 batch；真实 SQLite 故障注入验证事务回滚和重试。
- 重复和较旧事件不能覆盖当前状态。
- 同秒冲突保守采用 canceled > past_due > active/trialing；同级状态选较短期限。
- item-level period 只有在 `has_more=false` 的完整列表下才计算。
- 支持多个 v1 签名轮换；请求体限制为 256 KiB。
- Stripe paused 等无 entitlement 状态映射到内部 canceled，是许可证状态归一化，不表示 Stripe 对象被删除。

主要实现：`cloud-control-plane/src/stripe-events.ts`、`cloud-control-plane/src/d1-r2-storage.ts`。

## 6. 品牌、打包路径与评测声明

关键入口均为 **ClinArc**：根 README、后台浏览器标题、登录页、控制台、Electron product profile、共享应用名称、专用安装包配置及 Word / Excel / Markdown / JSON / CSV 报告。最后补丁同时补齐通用 builder 的 macOS 系统权限提示、文件关联显示名称，并将 Linux executable 与 desktopName 对齐。

内部目录 `clin-arc`、GitHub slug、协议和数据标识按兼容要求保留。

规则资源在安装态从 `process.resourcesPath/clinarc-rules` 定位，在开发态从 app path 定位。新增在仓库外 cwd 启动真实子进程的回归，验证协调器能加载规则包。

W4 的合成评测输出已标记 `clinicalValidation=false`、`paidPilotDecisionSupported=false`。旧付费试点 GO 结论撤回，等待独立 SME 的真实文档评测。

## 7. 验证与独立审查

临床、云端和报告的检查在功能源码冻结后执行；全量检查的起始状态及源码指纹记录在 JSON 中。最后的品牌、打包和 README 兼容补丁另行执行定向回归。云端专项结果与 114 项联合 Node 结果存在包含关系，不应相加为独立覆盖数量。全量检查未通过时，不将专项通过描述为全仓库验证通过。

| 行为／范围 | 命令或项目检查 | 结果 |
| --- | --- | --- |
| 临床规则、解析、原始字节身份、EDC、报告、IPC、打包路径、云端 API 与桌面消费者 | `node --test --test-concurrency=2 <23 个 Node 测试文件>`，完整参数见 JSON | 114/114 通过，0 跳过 |
| OAuth、Stripe、D1 与桌面 HTTP 消费者 | 6 个 cloud Node suite + desktop Worker client suite | 66/66 通过 |
| 登录、退出、过期、401、Cookie / CSRF 和后台界面 | `node node_modules/vitest/vitest.mjs run --maxWorkers=2 cloud-control-plane/dashboard/AdminApp.test.tsx cloud-control-plane/dashboard/ControlPlaneDashboard.test.tsx` | 12/12 通过 |
| 云端类型 | `node cloud-control-plane/node_modules/typescript/bin/tsc --noEmit -p cloud-control-plane/tsconfig.json` | 通过 |
| 后台生产构建 | 在 cloud-control-plane 执行 `npm run build` | 通过 |
| 全项目类型 | `npm run typecheck` | 通过 |
| 全项目 lint | `npm run lint` | 退出 0；0 error、293 个 Prettier 格式 warning |
| 模块来源、消费者和 owner | generate/check module consumers + ownership audit | 通过 |
| 独立模块登记关卡 | `npx --no-install vitest run --config scripts/ci/vitest.registration.config.ts` | 1,802/1,802 通过 |
| 全项目测试（最后兼容性补丁前） | `OPEN_SCIENCE_TEST_MAX_WORKERS=4 npm test` | 未通过：147,086 项通过、153 项失败、4,007 项跳过；27 个测试文件失败，exit 1 |
| 最后品牌、Linux 启动身份、updater URL 和 README/npm 文档契约 | `npm test -- --maxWorkers=2` + 四个兼容性测试文件及两个后台界面文件，完整参数见补充 JSON | 6 个文件通过；150 项通过、0 失败、8 项 Linux 专用检查在 macOS 跳过 |
| 工作树和暂存区格式 | `git diff --check`、`git diff --cached --check` | 通过 |

全项目 lint 的 293 个 warning 全部为 Prettier 格式要求；主要新增核心实现未出现 warning。当前 dirty 文件中有 225 条、未修改文件中有 68 条。上述 dirty 文件在本轮开始时已存在并行 W12A 修改，未把这些格式提示全部归因为本轮新增，也未用自动格式化覆盖并行工作。

独立审查已闭环的反例包括：不同人群阈值误报、SoA 否定／可选单元格、旧审阅元数据、原始字节哈希、非 JSON 401、退出超时、Stripe paused/resumed、不完整 items 和同秒冲突顺序。

模块注册沿用 `clinarc_check_track`，新增源码／测试均有 owner，原生 Node suites 通过现有真实 Node bridge 进入 Vitest。跨 IPC、共享类型和 Worker/desktop 的消费者进入联合验证；保留仓库全量验证要求，没有以聚焦测试代替全量检查。

初始验证批次的合并源码指纹不同，已精确重建为 `cloud-control-plane/wrangler.toml` 少了一个末尾换行：向当前文件追加一个换行后，完整指纹即等于原始 before 值。功能代码没有变化，详见 `research/source-fingerprint-reconciliation.json`。

最后补丁后重新执行 114 项 Node 回归、6 个定向 Vitest 文件、全项目 typecheck、消费者与 owner 检查；逐文件 before/after SHA-256 完全一致，`changed_during_validation=[]`。初次直接调用 Vitest 时继承了指向 Bun 二进制的 `npm_execpath`，导致 npm-pack 消费者执行环境错误；改用项目规定的 `npm test -- <paths>` 后，未改源码即全部通过，原始失败与正确 runner 的结果均保留。

另仅复测了一个此前因 disk-reserve 拒绝的 PDF publication 用例：1 项通过，66 项因明确筛选跳过。运行前后同时采样 repo / temporary root 的可用空间；该观测只覆盖选定反例，不代表其余 39 项已经复测通过。

机器可读证据：

- `research/integration-validation.json`
- `research/cloud-auth-validation.json`
- `research/postfix-validation.json`
- `research/postfix-project-runner-validation.json`
- `research/source-fingerprint-reconciliation.json`
- `research/full-suite-failure-summary.json`
- `research/full-suite-runtime-triage.md`
- `research/full-suite-packaging-triage.md`
- `research/full-suite-renderer-triage.md`
- `research/report-evidence-implementation.md`
- 本机完整日志：`/Users/isaac/workspace/AI/clin-arc/.codex/clinarc-functional-admin-oauth/`

### 全量回归发现及处置

- **本轮 README 消费者回归**：品牌说明重写删除了 npm staging 检查使用的完整 MCP JSON。恢复精简兼容附录，保留完整配置与 defaultMcpServerConfig() 的严格比较，没有删除或跳过测试。
- **品牌和启动配置**：补齐通用 builder 的 macOS 权限提示与文件关联显示名；Linux executable 与 clinarc.desktop 对齐；updater 测试保留完整 URL 和调用参数检查，改为使用当前配置构造预期。
- **既有 renderer 预期不一致**：43 个已定位失败对应此前品牌切换或 Compute / Library / Research film / GitHub badge 裁剪与旧测试预期冲突。已有独立文档列出 HEAD 对比证据；静态归因不等同于在 clean HEAD 上重跑复现。
- **发布资源配置**：文档、下载、更新仍存在 *.clinarc.local 占位地址；Windows runtime catalog 与配置的 CDN 根也不一致。没有放宽可执行下载的 origin/path/摘要验证来让测试变绿。
- **其他全量失败**：ACP/provenance 的 40 项中，34 项有 disk-reserve 拒绝的直接日志，6 项是同写入路径传播/后续断言的推断；首个 publication 反例在最终窄复测中通过。Startup 15 项中有 2 项旧品牌断言、9 项既有 `/test/profile/...` mkdir 异常和 4 项后续调用缺失。另有 R `jsonlite` 缺失、Node runtime staging 对 archive 边界的拒绝、DOCX helper、backend 构建等尚待分别处理的全局检查失败。未改这些保护性边界或把它们整体标为已解决。

详细分类见 `research/full-suite-renderer-triage.md` 及 `research/full-suite-failure-summary.json`。全量原始失败数量保留为当次运行的结果；已被最后定向回归解决的条目单独记录，不篡改原始结果。

## 8. 尚未覆盖的发布条件

1. **真实 OAuth / Cloudflare 验收**：尚未注册或配置真实 provider 应用、线上回调、D1/R2 和真实支付。
2. **完整安装包和网络边界**：本轮修复了规则资源定位，但没有完成所有 Electron/backend 通道的全局网络隔离接线与操作系统流量验证；仍属于 W12B 的独立验收范围。文档已去掉未经证明的全运行时离线保证。
3. **临床质量**：自动化回归说明已知行为符合预期，不能证明跨适应证临床准确率；仍需真实、独立的 SME 评测。
4. **厂商生产兼容性**：目前为实验性 EDC draft，尚未获得厂商生产导入认证。
5. **全量与发行配置**：根仓库仍需解决已有失败，并落实真实文档、下载、更新和 Windows runtime CDN 配置。专项通过不能解除全量 CI 或发布验收门槛。
6. **交付状态**：源码留在本地工作树；并行 W12A 变更未重置或混合提交。正式提交需按任务边界核对已有暂存与重叠文件。

## 9. 新增工程契约

`.trellis/spec/backend/clinical-review-and-admin-identity.md` 已记录区间、SoA、来源身份、报告、OIDC、会话、Stripe 事务与验证边界，后续开发应延续这些约束。
