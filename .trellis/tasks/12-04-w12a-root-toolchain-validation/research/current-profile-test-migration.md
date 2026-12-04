# 当前 ClinArc 界面的测试迁移边界

日期：2026-12-04（Asia/Shanghai）；执行者：Codex。根据隔离候选实际失败与只读源码分析收敛。

## Settings 六项

Compute 已从公共 SETTINGS_GROUPS 导航移除，但 SettingsRoute、openSettingsToCompute 和实际编辑器保留。测试安排阶段用真实内部入口，原保存/取消/异步完成/关闭/脏稿/Back/breadcrumb 断言保留。

原 Compute 导航选中态不再是有效界面断言；改为严格检查既有 data-settings-active-panel=compute，并验证公共 Compute 导航不存在。生产导航不恢复。

## App 搜索性能

当前 ApplicationPresentationHost 不渲染旧 Library owner，Library mock 的 renderCount=1 没有实际调用者。把严格性能覆盖迁至 clinarc-review，在真实 composition 边界使用 React.memo 包装无 props 的 Workbench，以未 memo 的普通 mock 检验该真实边界。

不得给 mock 加 memo 制造绿色结果，也不把零额外渲染改为宽松次数；挂载与 presentation 状态语义保留。该 React 边界不新增业务能力或视觉改版。

## 品牌与 Linux 身份

AppVersionSection 按现有 ClinArc APP 配置显示名称和链接，旧 Open-Science/AIPOCH 预期需迁移；精确 URL、语言路径、数量及动作断言独立保留，不直接调用待测 helper 计算预期。

通用 electron-builder.yml 的 Linux 默认 executableName 回落到 package.name=open-science，与 desktopName=clinarc.desktop 不一致。最小产品修复是明确 linux.executableName=clinarc，保留正确断言，与现有专用配置一致。

隔离代表已确认 backend 输出路径映射和启动时序问题，正由独立 worker 处理；kernel/rollback 代表及 session-package 全文件已通过。用户已选择复用固定上游资源，独立资源字段修复已通过相关目标；本 UI 修复不放宽目录校验、不改真实归档。
