# 运行时资源来源决策

日期：2026-12-04（Asia/Shanghai）；执行者：Codex。

用户已明确选择“复用既有固定上游资源（推荐）”。分离固定运行时 artifact 来源与 ClinArc 应用更新地址，保留真实 archive URL、哈希、严格校验和默认联网约束；不部署或发布新资产。

## 已复现事实

- 完整可移植测试已出现 Windows runtime 目录校验失败；代表用例在单 worker 下仍失败，发生于构造阶段，尚未进入安装/probe 主体。
- src/main/notebook/windows-runtime-components.ts:52 用 APP.cdnBaseUrl 派生组件目录根，62–87 行验证 origin 与路径前缀。
- src/shared/app-config.ts:9 的 ClinArc CDN 为 https://updates.clinarc.local/clinarc。
- src/main/notebook/windows-runtime-catalog.json 的两个固定 release 仍引用 https://statics.aipoch.com/open-science/notebook-runtime，带有版本、实际大小及完整文件哈希。
- 上述文件均不在 W12A 产品差异中；此为首次恢复完整工具链后发现的既有资源来源不一致，不是并发超时。
- windows-runtime-components.test.ts 直接验证真实 shipped catalog 与配置一致。不能仅 mock 掉该不变量来声称完整通过。

## 可审阅的选择

1. 继续复用既有固定上游运行时资源，将其资源命名空间与 ClinArc 应用更新服务身份分离。保持真实 catalog URL/哈希、严格校验和现有 ClinArc 联网约束，不部署、不发布新资产。修复需覆盖资源根的单一权威、真实目录不变量和消费者测试。
2. 仅使用 ClinArc 自有运行时资源。需先有真实资源地址与发布/验证证据；不能将现有 URL 改成占位域名后把检查记为通过。在这些资料具备前，该完整验收项保留阻塞。

模拟 release 夹具可以改善独立单元测试，但不替代真实资源契约验证。现已交由独立实现子代理在隔离工作区进行最小资源身份修复；其他验证与失败调查继续。
