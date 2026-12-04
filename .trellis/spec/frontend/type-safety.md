# Type Safety

> Type patterns and schema validation across IPC and cloud boundaries.

## Rules

1. **Zod Schema Validation at Every Boundary**:
   - Validate IPC payloads, imported rule packs, Fact IR snapshots, QA review exports, and cloud control-plane telemetry against `src/shared/clinarc/contracts.ts` (`z.object({...}).strict()`).
2. **Strict Cloud Metadata Whitelist**:
   - `MinimalCloudEventPayloadSchema` uses `.strict()` and bounded token patterns (`^[A-Z0-9_.-]{1,64}$`). Free-text fields, document quotes, file paths, and clinical content MUST NEVER cross the cloud boundary.
3. **Explicit Parse & Finding Unions**:
   - Never collapse `ParseStatus` (`PARSED_CLEAN | PARSE_DEGRADED | PARSE_FAILED`) into a boolean `ok`.
   - Never collapse `FindingState` (`CONFLICT | NEEDS_HUMAN_VERIFICATION | INSUFFICIENT_EVIDENCE`) into binary pass/fail.

## 可选产品资源与更新配置

产品公开链接从 `src/shared/app-config.ts` 获取，类型为 `string | undefined`。缺省资源必须渲染静态说明或省略入口，不能把 `undefined`、空 href 或开发域名当作可用链接。locale 与安装路径使用 URL.pathname，query 与 fragment 不能被当作路径拼接。

`UpdateStatus.updatesConfigured === false` 仅限制远端检查/下载；已有本地安装包、查看、揭示、安装与恢复继续遵守原有保护。字段缺失兼容旧 host。用户可见名称采用 `APP.name` 和翻译占位符，诊断 wire 常量只有在明确识别的映射处转换品牌。
