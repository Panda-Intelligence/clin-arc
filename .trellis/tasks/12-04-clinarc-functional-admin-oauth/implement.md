# 执行计划

- [x] 读取仓库规则、最新工作树和已审阅缺陷。
- [x] 用户已明确要求解决功能并新增 Google/MS OAuth，本地实现授权已提供。
- [x] 创建需求、设计和实现计划；保留并行 W12A 工作。
- [x] 临床功能实现及聚焦回归。
- [x] 控制面 OAuth、登录 UI、计费修复及聚焦回归。
- [x] 完整 OOXML 证据、原始文件摘要、品牌和评测纠偏。
- [x] 桌面资源路径／集成；登记新增源码、测试与消费者。
- [x] 联合 Node 114/114、Cloud Node 66/66、Admin DOM 12/12、Cloud typecheck/build、根 typecheck 和 lint、登记 1802/1802。
- [x] 全项目 npm test 已结束并保存原始失败结果；指纹差异已精确重建为 Wrangler 末尾换行，功能源码未变。
- [x] 最后品牌／README 兼容补丁应用后，114/114 Node、6 文件 150 passed/8 平台 skipped、全项目类型和模块消费者／owner 检查通过；逐文件指纹无变化。
- [x] 按实际 FAIL 栈记录全量问题；首个 disk-reserve 反例独立复测通过。
- [ ] W12A／发布任务继续解决剩余全量失败及真实发行资源配置；本任务未把专项通过标为全仓库通过。
- [x] 独立复核最终修改，更新后端规范、实施报告和外部配置边界。
- [ ] 按任务边界处理提交／归档；现有分支包含并行 W12A 修改，未混合提交。

测试影响：ClinArc 原生 Node 套件、cloud-control-plane Node/DOM、桌面集成消费者、报告内容解压、OIDC 完整请求链路、真实 SQLite 事务和安装资源定位。根模块 clinarc_check_track 保守门禁保持不变。共享构建输出顺序执行。

验证记录见 research/integration-validation.json、research/cloud-auth-validation.json，说明见 implementation-report.md。当前分支含其他会话未提交工作，本任务不重置其修改。真实 OAuth/Cloudflare 和完整安装包／全局网络边界验收仍是部署阶段工作，不以自动化夹具代替。

## 2026-12-04 继续开发：资源缺省与管理员会话

- [x] 官网、文档、社区、下载页和更新 manifest 统一为可选的已配置资源；补 URL query/hash 回归。
- [x] main updater/scheduler 和 renderer 明确处理未配置更新源，保留已有本地安装与恢复路径。
- [x] 首页、引导、设置、安装/恢复文案使用 ClinArc；同步八种 locale 和资源守卫。
- [x] Admin INVALID_CSRF 会话确认、退出状态、请求代次、私有通知清理及旧 expiry timer 修复；没有自动重放写操作。
- [x] 独立复核并修复发现的会话竞态和文档 URL 拼接问题。
- [x] 桌面 57 文件 1737 passed / 25 既有平台 skipped；根 typecheck 通过。
- [x] 模块登记 1802/1802、消费者与 ownership 检查通过。
- [x] 最终 Cloud Node 66/66、DOM 26/26、typecheck/build 通过，最终源码指纹稳定。
- [x] 全项目 lint exit 0（0 errors / 292 prettier warnings）；最终 Admin scoped lint 0/0。
- [x] 完成资源配置文档、W12A 精确整合记录和本轮报告。
- [ ] 整合 W12A 最终候选并完成合并后的全量、真实安装包与真实 OAuth/Cloudflare 验收。

本轮结果见 development-continuation-report.md 和 research/continuation-final-verification.json。保留上一轮验证历史；任务仍在进行，未提交、推送或部署。

## 2026-12-04 继续开发：临床会话边界与 Admin HTTP 预览

- [x] 新快照完整替换来源角色，清空旧 bundle/口令/草稿/验证和锚点。
- [x] 同步 snapshot ref 与会话代次拦截旧按钮、迟到成功/失败及卸载后的读取。
- [x] 独立复核发现并修复初始/后续会话列表乱序；最终 24/24 DOM，原 15 项先红，新 2 项另有先红后绿证据。
- [x] Admin preview 对合法尾斜杠配置正确路由，原始配置继续严格校验；真实 HTTP 回归 8/8，两个供应商的签名 callback、双 Cookie 和 logout 通过。
- [x] 新增测试和动态消费者已登记，既有 fullTestReason 保留。
- [x] 联合原生 Node 123/123、ledger 1/1、Admin DOM 26/26、i18n 777/777、Node bridge 24/24、登记 1802/1802 通过。
- [x] 根/Cloud 类型与 Cloud build 通过；global lint 0 errors / 292 格式 warnings；最后 UI 修改后 scoped lint 0/0、Web 类型、消费者与 diff-check 再次通过。
- [x] Admin 与 Desktop 独立复核完成，无剩余阻断 finding；源码指纹一致，规范与最终报告已更新。
- [ ] W12A 提供新的完整通过候选后整合，再完成合并后 full、真实安装包与真实 OAuth/Cloudflare 验收。

详细结果见 session-boundaries-report.md 和 research/session-boundaries-final-verification.json。W12A 的 ACP 正例已经完成定向修复验证，但此前中断的 full 仍不计为全量通过。任务继续 in_progress，保留现有混合工作树，未提交、推送或部署。
