# W12A 集成注意事项（2026-12-04 继续开发）

本任务的主工作树与 W12A 隔离树都从 3b526d05c 开始，但修改集合不同。两树尚未共同验证；W12A 的全量结果不能覆盖主树的 OAuth、临床和本轮资源配置修改。不要按整文件复制隔离树到主树。

## 需要合并的明确交叉点

| 文件或区域 | 主树必须保留 | W12A 独立改动 |
| --- | --- | --- |
| src/shared/app-config.ts | getConfiguredProductUrl、可空外链/manifest、URL.pathname 文档路径、ClinArc名称 | runtimeArtifactCdnBaseUrl 与固定真实runtime资源身份 |
| src/main/index.ts | resolveClinArcBundledRulePackPath 的安装资源定位 | 后台准入成功后才构造ClinArc并注册IPC |
| src/renderer/src/pages/settings/AppVersionSection.render.test.tsx | 本轮未配置资源、配置fixture、本地恢复、精确wire品牌投影测试 | 旧品牌和展示契约迁移；避免重复或回退 |
| src/main/update/linux-background-download.test.ts | 当前feed fixture和foreign-origin/query拒绝断言 | 允许feed的旧身份迁移；按具体hunk合并 |
| electron-builder.yml 与配置测试 | ClinArc可见安装文案及内部兼容标识区分 | 工具链/打包验证；不能回退显示名 |
| cloud-control-plane/ | 主树完整OIDC/Stripe/会话恢复及Toast生命周期 | 隔离树的W12A工具链验证不含这些功能 |
| scripts/ci/module-impact/ 与 derived consumers | 主树ClinArc新增源码/Node bridge/Admin DOM及app-config.test登记 | W12A各项新增owner/interface/runtime证据；合并后重新生成并检查 |

## 本轮验证范围

本轮明确覆盖产品资源配置、更新服务/对话框、首页/引导、Admin会话及相应消费者。保持原有fullTestReason、平台门槛与CI完整门禁。W12A仍在处理R运行时与工具链的整体收敛；不会通过删除用例、增加skip、降低reserve或关闭保护来代替完整验证。

合并固定的W12A候选后，应重新执行全项目typecheck、lint与完整npm test，再开展安装包和真实Cloudflare/OAuth部署验收。有关源码指纹、命令与结果，见本任务research下的最终继续开发报告及.codex/clinarc-functional-admin-oauth/continuation/记录。
