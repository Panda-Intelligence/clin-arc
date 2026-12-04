# ClinArc 启动准入与本地状态

日期：2026-12-04（Asia/Shanghai）；执行者：Codex。

## 1. 范围与触发

修改 Electron 启动、ClinArc 本地状态构造或 IPC 注册时使用。创建许可/会话目录属于业务状态获取，不能发生在后台身份与配置准入尚未完成时。

## 2. 入口与字段

- startDesktop(): Promise<void> 负责初次启动顺序。
- ClinArcMainCoordinator({ sessionIndexDir: string }) 使用 join(profilePath, 'clinarc-sessions')。
- registerClinArcIpcHandlers(handle, coordinator, dialogs) 注册已有桌面业务接口；业务 payload/通道形状不因本修复改变。
- connectDesktopRuntimeForStartup 成功后，沿用既有 startup-client cleanup 和 quit 处理。

## 3. 契约

顺序为：后台启动/身份连接准入成功 → 安装既有清理责任 → 处理启动中 quit 的早退 → 构造 ClinArc 本地状态并注册 IPC → 后续普通启动发布。

ClinArc 初始化只放在一次性初始准入路径，不放进可重放的 publishStartup 或 recovery.activate。其本地文件/许可状态不另行依赖普通业务 DB 的完成信号。

## 4. 验证矩阵

| 状态 | 构造与注册 |
| --- | --- |
| 启动/连接未决 | 均为 0 次 |
| 后台拒绝准入 | 均为 0 次，保留原拒绝原因 |
| 成功连接且继续启动 | 均恰好 1 次，先构造后注册 |
| 已准入但本地 I/O 构造失败 | 不注册，沿既有清理路径关闭相应后端责任，报告原错误并退出 |

## 5. 正常与错误案例

正常：合法 profile 经准入后创建本地目录，随后 Renderer 可访问现有 ClinArc IPC。

错误：在注册一般窗口控制时提前 new Coordinator，导致无效/未准入 profile 的 mkdir 错误掩盖后台身份拒绝。

## 6. 必要测试

index-startup-failure.test.ts 通过可观测业务边界分别验证未决/拒绝为 0、成功为 1、原始 I/O 错误保留及 cleanup-before-exit。业务模块的实际文件行为由既有 ClinArc Node 集成套件负责，不能用单元 mock 代替它们。

## 7. 错误与正确方式

错误：只 mock 掉业务目录写入却保留错误启动顺序，或吞掉 I/O 错误获得绿色用例。

正确：在实际生命周期 owner 移动原初始化块，保留接口、一次性注册、清理责任与错误传播，并用顺序断言防止回退。
