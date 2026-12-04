# 2026-12-04 继续开发：真实配置状态与管理员会话恢复

## 授权与现状
用户要求“继续开发”；沿用本任务已有本地修改与验证授权。主树保留上一轮临床规则、证据导出、品牌、Google/Microsoft OIDC 和 Stripe 修复。W12A 在独立 `.worktree/w12a-validation` 持续处理工具链、打包和全量测试；本轮不复制其可变快照，不修改该树，不覆盖其所有权。

## 行为差距与责任边界
1. APP 的官网、文档、下载、社区和更新 manifest 仍是 .local 占位，UI 可点击且后台会发起无效更新检查。shared/app-config 统一把没有真实服务的地址表达为 undefined；renderer 和 Windows 菜单显式呈现缺省态，既有本地安装包与恢复操作保留。
2. UpdateStatus 增加兼容旧状态的可选 updatesConfigured 字段；现有主进程更新 owner 在缺省时不发起远端检查/下载，不打开不存在的网站。所有恢复和安装保护保持，测试使用显式已配置 fixture 覆盖真实更新路径。
3. Admin 跨标签页登录轮换后，旧页面使用旧 CSRF 可导致保存和退出反复失败。仅确定的 INVALID_CSRF 触发清除过期身份与私有内容、重新确认会话；不自动重放写操作，不将普通403权限拒绝当作身份失效。
4. 相关可达页面中剩余的产品文案使用 ClinArc / APP.name，英文源键与八语言同步。

## 文件责任
- Root：shared/app-config.ts、shared/update.ts、首页/onboarding/GeneralPanel、Windows菜单、locale、登记与集成记录。
- UI代理：AppVersionSection、ManualUpdate/use-manual-update、UpdateDialog/RuntimeUpdateDialog及针对性测试。
- Runtime代理：update service/electron strategy/scheduler/mac-sparkle及针对性测试。
- Admin代理：cloud-control-plane的会话请求owner、登录UI及会话轮换测试。

## CLI/MCP与范围
本轮修改桌面资源导航和现有更新接口状态，沿用既有内部/CLI更新通道，不新增临床研究CLI/MCP能力。Admin为现有管理HTTP接口。线上域名、OAuth应用凭据和部署依然使用真实外部配置阶段处理，本轮不会假定其已开通。

## 验证计划
- shared URL缺省、有效HTTPS及locale后缀；未配置UI无href、无远端检查调用；配置后保留可点击资源。
- 后台无source不fetch、不启动更新provider/scheduler；本地ready/apply/recover路径仍可用；配置路径原有完整生命周期断言继续运行。
- Admin rotation导致403 INVALID_CSRF时失效状态清理，普通403维持权限错误，mutation不自动重发，logout恢复。
- 顺序运行项目测试runner的显式Test Impact Set、根类型检查、lint、i18n和登记/消费者检查；共享构建输出不并发。
- 独立复核改动与最后状态，不将本轮专项通过当作W12A全仓库/安装包/真实供应商登录通过。
