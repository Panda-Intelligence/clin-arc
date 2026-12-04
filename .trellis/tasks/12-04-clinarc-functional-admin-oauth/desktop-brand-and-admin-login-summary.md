# ClinArc 开发摘要｜桌面品牌与管理员登录

2026-12-04，上海时间。项目为 `/Users/isaac/workspace/AI/clin-arc`，工作分支为 `clinarc/w12a-root-toolchain-validation`。本轮修改保存在该工作树。

## 可用的功能

- **Google 与 Microsoft 管理员登录。** 在 ClinArc Admin 选择供应商，经过授权后回到同一个后台。刷新页面可继续使用当前会话，退出后访问私有概览会得到 401。只有名单内的稳定账号标识可获取管理员权限。
- **两个标签页同时登录。** 已复现并修复旧回调清除新登录事务的问题。旧请求回得晚，或者已经开始与供应商交换授权码时再开新标签，后发起的登录均可继续。事务在 D1 中原子地单次消费，新的登录写入新的短时 Cookie，旧值最多十分钟自然过期。已消费的事务不能再次建立会话。
- **ClinArc 桌面产品名。** 已修正首次引导、桌面窗口和托盘、安装和退出提示、设置、工作区、Web 远程界面和 PDF 批注作者。首次进入时直接介绍方案、访视活动表和知情同意书的审阅用途。启动异常的反馈草稿现在指向 ClinArc 自己的 GitHub 仓库，用户仍可在提交前审阅和编辑。历史错误只在已知识别条件下转换名称。
- **审阅期间使用全局搜索。** 打开、关闭搜索弹层时，临床工作台保留同一页面实例和未提交的草稿。测试同时检查了搜索打开时背景工作台的不可交互状态。
- **历史数据兼容。** 旧的本地目录、格式、命令和外部服务注册名仍按原标识查找。资料迁移对话框显示实际目标目录，避免把已经存在的文件夹误称为 ClinArc。

## 验证范围

| 验证 | 结果与边界 |
| --- | --- |
| 真实 macOS Electron | 最终源码构建后，4 个端到端场景全部通过。覆盖新用户、旧目录、自定义目录、已有研究数据但没有 `dataRoot` 的升级用户。验证了引导、应用名、窗口标题、重启及历史项目保留。 |
| 真实 Chrome 与本地 HTTPS | 8 个场景全部通过。实际浏览器执行授权跳转、处理 Cookie、刷新和退出。测试供应商通过本地 RSA 签名响应驱动生产回调代码，包含两个方向的双标签和延迟回调。 |
| 控制面身份验证 | OIDC 与 Node HTTP 预览 34/34，Google、Microsoft 各有三种旧回调延迟的回归，覆盖登录成功、名单拒绝、换取令牌失败。临床与控制面联合原生检查 131/131，计数有重叠。 |
| Cloudflare 本地运行时 | Wrangler 4.171.0 成功执行部署前打包。隔离的本地 D1 经 0001–0007 迁移，workerd 通过健康端点、静态首页、会话、私有概览 401 和两个供应商的 302 跳转检查。 |
| 桌面功能与语言 | 23 个测试文件的联合检查通过 1,468 项，其中包括 8 种语言的 777 项守卫。设置范围 628 项、工作区等业务范围 1,623 项、数据库启动与迁移 117 项分别通过。最后修改欢迎页后，引导和语言资源的 808 项检查、4 项真实桌面场景以及 Web 类型复验全部通过。 |
| Windows 安装文案 | 项目锁定的 electron-builder 配置下，5 个针对安装、升级和卸载文案的用例修复前失败、修复后通过。完整相关套件 44 项通过，36 项受平台条件限制跳过。 |
| 类型、构建、登记 | 桌面、Cloud 类型检查和构建通过，模块登记 1,802/1,802，消费者索引生成、检查和差异检查通过。全项目 lint 为 0 错误、293 条格式警告。 |

## 发布前还缺什么

1. **整合候选。** 独立 W12A 工作树之前一次完整测试为 147,248 通过、2 失败、4,002 跳过。两项失败均已有定向复验。后续发现的 R 内核取消问题已修复，新候选的内核文件 176 通过、2 项既有跳过，协议测试 24/24。截至 18:25，独立候选的类型、离线检查、lint 和模块登记已有通过记录，修复后的全仓通过结果与主树整合后结果仍待取得。
2. **实际安装包。** 已验证源码构建的 macOS Electron；安装 DMG 后的资源路径、签名状态、实际安装与升级，仍属于安装包验收。Windows 实际安装／卸载也待目标平台验收。另有一个已知兼容项：恢复 Windows 在线更新前，需要验证旧安装包与 ClinArc 安装包在 ProductName 检查中的识别方式。
3. **真实身份供应商与 staging。** 仓库模板中 D1 ID 仍为占位值。真实验收需要独立测试 Worker 的 HTTPS 域名、实际 D1/R2 绑定、Google 和 Microsoft 登记的精确回调，以及名单内／外测试身份。凭据应在提供方或部署环境的秘密配置中管理。现有 W12C 验收计划已覆盖七项迁移、两种真实账号授权、名单拒绝和退出后 401。

当前交付位于本地工作树，含暂存和未暂存改动，尚未提交、推送或部署。

## 仓库内可复查记录

以下以 `/Users/isaac/workspace/AI/clin-arc` 为根目录。

| 内容 | 路径 |
| --- | --- |
| 最终浏览器操作、状态码和源码指纹 | `.codex/clinarc-functional-admin-oauth/browser-callback/browser-final.json` |
| 本地 Workers 运行时、迁移和打包指纹 | `.codex/clinarc-functional-admin-oauth/cloudflare-local/workerd-final.json` |
| 最终桌面构建、实机路径与截图 | `.codex/clinarc-functional-admin-oauth/desktop-electron-acceptance/desktop-acceptance-summary.json` |
| 桌面、语言和模块登记复验 | `.codex/clinarc-functional-admin-oauth/renderer-public-brand/final-followup.json` |
| 根项目与 Cloud 类型、全项目 lint 日志 | `.codex/clinarc-functional-admin-oauth/renderer-public-brand/integrated-result.json` |
| 原生 UI、Windows 安装器与数据库提示 | `.codex/clinarc-functional-admin-oauth/{native-desktop-copy,windows-installer-copy,database-brand}/` |
| 辅助复核与外部验收要求 | `.trellis/tasks/12-04-w12c-cloudflare-staging-validation/prd.md` |
