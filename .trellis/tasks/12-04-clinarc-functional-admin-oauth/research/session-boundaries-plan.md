# 2026-12-04 继续开发：临床会话边界与 Admin 预览路由

## 授权和目标

用户继续要求开发，沿用本任务现有 F1–F7 授权和 in_progress 状态。上轮资源配置、更新与 Admin 会话修复保持。当前 W12A 在独立工作树进行完整测试；不修改其源码或依赖，也不并发启动另一完整套件。

## 已确认的功能差距

1. 临床 Workbench 应用新快照时仅覆盖新快照有的角色，导致 A 的 SoA/ICF 路径残留到缺少该角色的 B；上次加密证据包路径也未清理，验证会优先选 A 的包。在快照边界完整替换角色路径，清理旧结果/草稿/证据包；以会话代次屏蔽 A 的迟到 load/export/verify/disposition 响应。行为归属 renderer 会话控制，不改变 backend IPC 数据模型或报告签名。
2. Admin HTTP 预览把 ADMIN_PUBLIC_ORIGIN 与请求路径直接相加；合法尾斜杠配置形成 //v1/auth/session，落入 SPA 响应，登录入口失效。只在 adapter 构造请求地址时采用规范化 origin；原环境配置仍由服务器严格验证，无效 path/query/hash 不能被洗成有效登录配置。

## 文件责任

- desktop_next_function：src/renderer/src/pages/clinarc/ClinArcReviewWorkbench.tsx 与新 ClinArcReviewWorkbench.session.test.tsx；测试完整身份切换与迟到结果，不增加新临床能力。
- admin_next_function：cloud-control-plane/scripts/dev-preview.mjs、新 cloud-control-plane/test/dev-preview.node.test.ts、cloud-control-plane/README.md 的相应说明；真实 loopback HTTP 子进程，合成配置，不访问真实身份供应商。
- root：新增文件登记、衍生消费者、验证整合、任务记录与规范更新。
- w12a_current_state：只读检查外部 W12A 全量运行和候选；任何整合须使用已冻结且已完成验收的身份，逐 hunk 保留主树 OAuth、临床与可选资源改动。

## CLI/MCP 边界

本轮修正桌面已有会话状态和内部 Admin 开发 HTTP adapter，不新增研究 CLI/MCP 或外部业务接口。用户可见流程沿用已有入口和文案。

## 验证

- 优先构建能在修复前复现的 DOM/Node 回归；再在修复后验证相同行为。
- Desktop：A含SoA导出后切B无SoA、会话恢复/失败、旧导出和验证结果迟到不得串入新会话；确认重新检查的实际IPC参数和验证包路径。
- Admin：合法 origin 尾斜杠/无尾斜杠、非法 origin 拒绝、真实 Node HTTP 适配层的 JSON/redirect/cookie传递。
- 子代理只跑自有聚焦测试，不运行共享 package/build 或完整仓库套件；根代理最后按影响集合顺序执行 Node/DOM、类型、lint、模块登记与消费者检查。
- 全量、真实安装包及真实 Google/Microsoft/Cloudflare 状态继续单独记录，不以聚焦验证替代。

## 回滚和兼容

写入前核对原内容，保留工作树已有修改；不重置分支、不覆盖并行文件，不变更数据库迁移、认证授权策略或已有完整测试门禁。
