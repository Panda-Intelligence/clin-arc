# 运行时制品与应用更新来源

日期：2026-12-04（Asia/Shanghai）；执行者：Codex。用户已明确选择复用既有固定上游运行时资源。

## 1. 范围与触发

修改产品更新服务、运行时软件制品来源或 Notebook 环境包配置时使用本契约。ClinArc 应用身份与固定软件制品发布身份分别维护，不能用全局品牌替换改写真实归档地址。

## 2. 字段与函数

- APP.cdnBaseUrl：ClinArc 应用更新服务，当前为 https://updates.clinarc.local/clinarc。
- APP.runtimeArtifactCdnBaseUrl：固定制品来源 https://statics.aipoch.com/open-science。
- DEFAULT_RUNTIME_CDN_BASE：Python/R 资源默认来源，派生自 runtimeArtifactCdnBaseUrl。
- resolveRuntimeCdnBase(override?: string): string：保留显式参数、OPEN_SCIENCE_ENV_CDN_BASE、固定默认的优先顺序，并去除末尾斜杠。
- Windows componentCdnRoot：由 runtimeArtifactCdnBaseUrl 加 /notebook-runtime/ 派生。

## 3. 契约

- 应用更新/网站/GitHub 链接保持 ClinArc 配置，不跟随运行时制品来源回退。
- Windows 可执行组件只接受固定制品根，不能继承 Python/R 环境包的显式或环境覆写。
- Python/R 保留已有显式参数 > 环境变量 > 固定默认的解析语义。
- Windows 目录的 HTTPS、origin、路径前缀、SHA-256、大小、文件集合等现有约束保持，不放宽验证。
- 下载与准备仍由既有显式准入状态机触发。修改资源身份不新增自动下载、临床资料传输或其他联网许可。
- windows-runtime-catalog.json、node-runtime.json、native-components.json、native-components-lock.json 的发布内容在本修复中不变，不伪造 ClinArc 新资产地址或发布记录。

## 4. 验证矩阵

| 条件 | 结果 |
| --- | --- |
| 已固定的真实 Windows catalog 地址位于制品根且字段有效 | 目录验证通过 |
| 地址位于应用更新根而非可执行制品根 | 拒绝，保留既有 invalid catalog 错误 |
| Python/R 有显式来源参数 | 该值优先于环境与默认 |
| 仅设置 OPEN_SCIENCE_ENV_CDN_BASE | Python/R 使用其值，Windows 不继承 |
| 缺少显式/env 覆写 | Python/R 使用固定制品来源 |
| 只有元数据/模拟测试通过 | 不声称实际远端下载或 Windows 原生执行已验证 |

## 5. 正常、基本与错误案例

- 正常：应用更新服务迁移时，已发布的 Node/PowerShell 归档仍按原 URL/哈希验证。
- 基本：Python/R 私有镜像覆写仍可使用；Windows 原生组件保持固定权威来源。
- 错误：将真实 catalog 的 URL 改成未发布的 .local 地址，或者 mock 掉真实 shipped-catalog 不变量来获得绿色结果。

## 6. 必要测试

- windows-runtime-components.test.ts：遍历真实 catalog，并验证应用更新域名不能作为组件来源。
- environment-resources.test.ts：默认来源、显式/env 优先级及斜杠处理。
- windows-runtime-manager.test.ts：默认目录可构造，选择/准备/失败/取消行为保持。
- network-sandbox-owner.test.ts：保留显式准备、下载准入及既有平台条件，不因改地址绕过这些断言。
- 发布元数据与基线逐字节比较；类型检查及相关 lint 通过。

## 7. 错误与正确方式

错误：APP.cdnBaseUrl 同时充当产品更新入口和所有历史软件制品的权威根。

正确：用独立固定 runtimeArtifactCdnBaseUrl 复用已发布的软件，应用更新地址独立维护；原校验、下载准入、覆写边界和发布数据保持。
