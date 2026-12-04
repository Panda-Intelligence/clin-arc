# ClinArc 产品资源配置与更新行为

日期：2026-12-04（Asia/Shanghai）。

## 当前默认状态

官网、文档、社区、下载安装页和应用更新 manifest 的真实服务地址尚未配置。共享配置会将现有 `.local` 开发占位、空值、非 HTTPS 地址和带凭据的地址解析为 `undefined`。界面明确显示缺省状态，不将这些值呈现为可点击资源。

此判断仅确认产品配置是否存在并符合约定；配置了 HTTPS 地址并不等于该服务已部署或已验证可访问。真实服务、Google/Microsoft 应用注册和 Cloudflare 部署需要按各自的部署流程验收。

## 配置入口

产品身份与外链由 `src/shared/app-config.ts` 统一管理，主进程和 renderer 使用同一配置。

| 配置 | 含义 | 缺省行为 |
| --- | --- | --- |
| `APP.name` | 用户可见产品名称，固定 ClinArc | 标题、引导页、安装与恢复说明使用相同名称 |
| `APP.links.website` | 官网 | 首页/引导页显示普通品牌文字 |
| `APP.links.docs` | 文档根路径 | 帮助与在线安装说明显示未配置状态 |
| `APP.links.discord` / `APP.links.x` | 社区链接 | 不显示不存在的社区入口 |
| `APP.update.downloadPage` | 手动下载安装页 | 不生成下载链接；仍可打开已有本地安装包及本地说明 |
| `APP.update.manifestUrl` | 应用更新 manifest | 不启动远端检查、release notes 获取或新下载 |

发布时将配置入口中的开发占位替换为真实 HTTPS 地址，保留 `getConfiguredProductUrl`。不要通过绕过缺省判断把占位服务标成可用。更新 feed 与打包发布渠道、来源校验和实际制品必须一致；本轮没有把应用更新站点当作 Notebook 运行时制品地址来迁移。固定上游 runtime 资源及其签名/hash 由独立 W12A 工作处理。

文档 locale 路径只追加到 URL 的 pathname；query 参数保留。手动安装页面使用 `guides/installation/` 路径与 `manual-update` fragment。没有文档站点时，不构造带 `undefined` 的路径。

## 更新状态契约

主进程在初始、恢复和广播状态中补充 `UpdateStatus.updatesConfigured`：

- `false`：当前构建没有远端更新源，禁止远端检查/下载，scheduler 不创建检查计时器；这不是网络故障，也不能显示为已检查且是最新版本。
- `true`：使用现有更新策略与所有完整性/来源/签名/安装门槛。
- 字段缺失：兼容旧 host 的状态快照，renderer 不凭缺失字段自行阻断旧接口。

本地安装与远端发现相互独立。即使没有更新网站，已有安装包仍可通过原有验证后查看、揭示、安装；运行时恢复、占用检查和安全退出也继续可用。只读磁盘的现有错误 wire 值保持兼容，renderer 将它精确投影为 ClinArc 的安装说明；其他诊断文本继续保持原义。

## 管理员会话边界

Google/Microsoft OAuth 的环境变量、allowlist 和回调路径见 `cloud-control-plane/README.md`。

另一个标签页登录导致会话轮换时，旧页面的精确 `403 INVALID_CSRF` 响应会清空旧身份/私有视图并重新确认当前会话。修改操作不会自动重发。旧请求的身份回调、完成提示和后续读取只在其所属的会话代次有效；退出、到期与重新确认均清除旧会话的提示和草稿。普通权限拒绝仍按普通 403 处理。

以上是现有桌面导航、更新接口和内部管理界面的行为修正，没有新增临床研究 CLI/MCP 能力，也不构成真实供应商登录、安装包或线上部署验收。
