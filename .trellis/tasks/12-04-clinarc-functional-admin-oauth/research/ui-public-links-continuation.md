# ClinArc 公共资源链接与更新界面接续

日期：2026-12-04

## 范围与分工

用户已授权继续开发。本轮修复尚未配置的官网、文档、下载和社区入口被当作可用服务，以及更新界面未区分发布配置缺失的问题。不猜测正式域名，不部署或验证不存在的公开服务。

UI 代理仅修改 AppVersionSection、ManualUpdate、use-manual-update、UpdateDialog、RuntimeUpdateDialog、runtime-update-copy 及对应行为测试。主代理负责共享 APP/UpdateStatus、首页/引导/社区/Windows 菜单、locale catalogs 和模块登记。W12A 在独立工作树继续处理旧产品入口、品牌预期和工具链失败；本轮不复制其可变补丁，不恢复已裁剪的 Compute/Library/film/badge 入口。

## 生产契约

- APP.links.website/docs/discord/x 及 APP.update.downloadPage/manifestUrl 允许为 undefined；无真实配置时不使用占位域名。文档 locale helper 同样返回 string | undefined。
- About 的未配置资源仍可被发现，但展示明确的静态未配置说明，不生成 a/href，不保留可点击视觉状态。有效配置继续使用共享 ExternalTextLink 的外部浏览器和安全属性。
- UpdateStatus.updatesConfigured === false 时禁止发起远端 check/download。缺省字段兼容旧 backend；已验证的本地安装包 reveal、安装和运行时恢复保持可用，不以配置缺失覆盖已有安全状态。
- ManualUpdate 不引导用户点击不存在的下载网站；无本地包和下载网站时明确说明缺口。保留安装说明的返回、Escape、焦点恢复和进行中安装警示。
- 对外文案使用 ClinArc。安装/退出指令中使用 {{appName}} 与 APP.name；内部兼容错误常量不为名称统一而更改。
- 新 renderer 文案全部通过 t()/Trans；翻译增量交主代理统一写入八种 locale，避免覆盖 W12A 改动。

## 验证计划

修改前记录源文件 SHA-256，写入时核对原内容。现有成功路径使用明确的测试下载/文档 URL，保留 locale、链接安全属性、版本、安装状态和交互断言；新增缺省资源/禁止远端动作/保留本地恢复的行为覆盖。所有 npm test -- 显式文件命令由主代理顺序调度，避免与共享 pretest 构建并发。最终记录在最后生产修改后的验证结果，不把静态审阅或 fixture 等同于实际公开服务可用性。

## 已实施与静态检查

- 6 个 production 文件、4 个对应测试文件已完成并冻结；所有远端写入核对修改前 SHA-256，使用项目 Prettier 规则格式化，TypeScript AST 无语法诊断。
- About 保留未配置资源卡并明确说明，去除 href、浏览器跳转及交互视觉状态；已配置链接继续保持 locale 路径与 target/rel。
- updatesConfigured=false 仅禁远端检查、下载及自动下载设置；已有本地安装包操作、安装/运行时恢复与原安全状态继续生效。
- 无下载网站和本地安装包时，安装指南显示明确不可用状态，不推定已发布 DMG/DEB；本地包存在时保留经验证的实际格式说明、揭示位置及返回焦点。
- 只读安装位置中的 Show installation steps 直接打开已有本地说明，不再通过 download 动作间接打开网站。即使没有下载站点或更新包，也保留当前应用拖到 Applications 的明确说明。About 精确识别该既有 wire 错误并显示 ClinArc，其他 backend 诊断原样保留。
- 23 条独立品牌文案转为 {{appName}} + APP.name，八种 locale 的 31-key 增量见 ui-public-links-i18n.json。各 locale 以其已有审定语义为基础核对占位符与内联标签；韩语逐句复核了安装、退出、重试和数据保留语境，以固定的“앱”名词承接助词，避免把依赖收音的固定助词直接接到动态产品名后。该记录只包含增量，未直接改写 catalog。
- 新增 14 项缺省资源/禁远端动作/保留本地安装与恢复的测试；现有成功路径用明确的 *.example fixture，仍独立断言准确品牌、URL、locale、链接安全属性与交互行为。
- 独立只读审阅 main updater 的 4 个生产 diff：远端操作 guard 均在 fetch/provider 调用前；scheduler 无配置不建 timer；本地 hash 校验、reveal、apply、recheck、recover 不因缺少远端源而被整体关闭。此项不代替运行时测试。

本次能力为桌面产品资源展示与既有更新交互的修复，不新增 CLI/MCP 业务能力。

## 待主代理顺序验证

所有测试仍按主代理调度执行，UI 代理没有并发运行 npm test/pretest。建议影响集为 AppVersionSection.render、ManualUpdate、UpdateDialog.render、UpdateDialog.blockers、UpdateDialog.lifecycle、RuntimeUpdateDialog 六个显式测试文件，以及根类型检查、locale guard 和模块登记。

静态结果不代表公开网站/下载/更新服务已上线或可访问，不代表全量测试已通过。

## 第一轮联合验证回执

主代理顺序运行的 product-resources 日志记录 1726 passed / 10 failed / 25 skipped；所有功能 UI 与主进程更新用例通过，失败均在 i18n resources guard（19 条韩语动态助词、1 个俄语审定 source key 迁移、8-locale 中同一个旧孤儿 key）。本记录已给出 18 条本代理韩语修订和 1 条 root 韩语建议，不削弱 guard；俄语审定 fixture 应同步迁移 key 与期望值中的品牌占位符。最终资源守卫与代码验证结果由主代理复跑后记录。
