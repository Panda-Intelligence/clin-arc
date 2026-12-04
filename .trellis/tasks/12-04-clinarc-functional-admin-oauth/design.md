# 设计

## 责任分工
- 临床功能：rules、EDC、coordinator 和对应原生测试；删除无来源 fallback；按语义区间判断相容性。
- 控制面：同源 Worker OIDC authorization-code + PKCE，Google 和 Microsoft 固定供应商端点/受约束 issuer，JWT/JWKS 验证、state/nonce 和管理员授权；安全 cookie 会话；保留明确的服务 token 自动化通道；dashboard 展示登录/退出及身份，不存储供应商 token。计费使用标准 Stripe Event 适配和 D1 事务。
- 报告与文案：从现有 finding/IR 提取原文和定位，输出完整 OOXML；统一外部显示，合成评测纠偏。
- 集成：桌面启动显式传入安装资源路径，品牌从既有配置集中读取；必要范围内收紧运行时配置，不将测试守卫当作操作系统隔离证明。

## 并行工作边界
cloud-control-plane 由 OAuth 代理独占；rules/EDC/ipc-handlers 由临床代理独占；export 和评测文档由报告代理独占；主进程启动、资源定位、登记和集成由主代理负责。跨边界变更先协调。所有写入核对原内容。

## 兼容与数据
不改变已发布内部 IPC/channel、仓库路径或安装存储标识来追求名称统一。新增数据库结构使用新的 migration，不改历史迁移。已有本地凭据和 W12A 修改保留。

## 验证
负例优先：年龄正常边界、无 SoA、错误厂商收据、报告来源、空 webhook secret、真实 envelope 和写失败重试、OAuth 配置缺失/未授权/篡改/过期/错误 audience/issuer/state/nonce/CSRF。真实 Provider 登录与部署状态分开记录。
