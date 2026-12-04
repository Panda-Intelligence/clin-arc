# W12C：Cloudflare 测试环境验收

日期：2026-12-04（Asia/Shanghai）；执行者：Codex。父任务：12-04-w12-release-readiness。

## 目标与依赖

W12A/W12B 通过后，使用明确的测试账号和独立资源验证真实 Worker、D1、R2、ClinArc Admin 的 Google／Microsoft 登录及桌面配套协议。当前仅建立范围和验收条件，不启动远端写操作。

## 现有事实

cloud-control-plane/wrangler.toml 含占位 D1 ID、无独立 env，R2 使用 eu jurisdiction。本地适配器与预览通过不替代部署证据。启动前须明确测试账号、域名/Worker、D1/R2 身份、区域、密钥配置及资源保留/清理方案。

浏览器登录依赖可访问的 HTTPS 测试域名（`ADMIN_PUBLIC_ORIGIN`）、Google Web 与 Microsoft Entra 应用各自的客户端配置、明确的 Microsoft 租户配置（`MICROSOFT_OAUTH_TENANT_ID`），以及 `ADMIN_OIDC_ALLOWLIST` 中对应的不可变身份。两端分别在身份供应商后台登记该域名下的 `/v1/auth/callback/google` 与 `/v1/auth/callback/microsoft`，客户端密钥通过 Worker secret 配置。

## 要求

- 目标明确后补齐技术设计、顺序、具体可审阅的配置/迁移/部署清单与回滚方案。
- 复用官方工具与既有 Worker，验证绑定类型、运行时兼容、静态资产及 Ed25519 行为。
- 按 `cloud-control-plane/migrations/` 的顺序对独立测试 D1 应用并核对 0001–0007，包括 `0006_admin_oauth.sql` 和 `0007_billing_event_order.sql`。记录迁移历史，验证冷启动持久化、精确激活码席位计数、管理审计、规则发布/下载及 stable/canary 区分。
- 在同一 HTTPS 测试部署上，从 Admin 登录页分别通过 Google、Microsoft 真实授权与回调，验证名单内测试账号进入受保护的概览页，名单外测试身份被拒绝。退出后再次访问受保护接口应返回 401。
- 使用合成订阅/设备验证绑定续租、释放后拒绝、重复及并发条件，协调桌面与 Worker 版本。

## 验收标准

- C-AC1：资源身份、区域和生命周期明确，具体部署变更清单已审阅。
- C-AC2：测试 D1 的迁移历史覆盖 0001–0007，绑定与静态资源检查通过，冷启动后状态保留。
- C-AC3：发布/下载/签名、席位生命周期、审计和续租契约有真实环境证据。Google 与 Microsoft 各有来自真实浏览器的授权、访问控制及退出记录。按供应商仅记录版本、时间、会话场景（名单内／名单外／退出后）、结果和状态码，省略个人身份信息、授权码、令牌、Cookie、密钥和带查询参数的回调地址。
- C-AC4：回滚/恢复操作和资源保留状态有记录，无生产流量、生产计费或临床资料参与。

## 范围边界与待明确项

不部署生产、不公开发布、不触发 CI、不建真实付费订阅。账号/资源身份待前序通过后、本任务完整规划和启动前补齐；验收由本地工具发起，身份供应商要求的交互授权或多因素验证由测试账号持有人在浏览器完成。
