# 构建路径的真实身份

日期：2026-12-04（Asia/Shanghai）；执行者：Codex。

## 1. 范围与触发

打包输入经过 symlink/junction，或 macOS /var 与 /private/var 指向同一目录时，路径映射与验证应基于同一真实根。不要用输出搜索或取消边界检查修复别名造成的假越界。

## 2. 入口

- desktop-package-modules.mjs 的 bundleDist：await realpath(join(directory, 'dist')) 得到一次性构建根。
- build-backend.mjs 的 createBackendBuilder：入口一次 await realpath(root)，后续 esbuild 工作目录、输出与 source map 使用该根；direct 与目录链接入口执行相同原生 locales/worker 验证。
- build-backend.d.mts：root使用原realpath可接受的PathLike，rebuild返回Promise<number>、dispose保留原Promise.all的Promise<void[]>；backend-dependencies.d.mts覆盖全部17个真实导出，输入metafile按实际读取字段分层，不用any抹平边界。
- stage-node-runtime.mjs 的 bundleNpm(runtime)：await realpath(runtime) 得到已验证解包的私有根，再派生 npm-source 与 output。
- scripts/ocr/build.mjs 的第三方 notices：按 package.json 的 package name 标准字典顺序组织区块，版本作同名稳定排序，原实际读取路径与许可证区块原文保持；不能按共享安装的绝对/相对目录前缀排序。
- test-impact SDK 的 dependencyReadRoots：仅从SDK-origin createRequire.resolve.paths取得候选，realpath等于原可信物理node_modules根才接受；详见 [本地验证契约](./local-validation-contracts.md)。不扩大permission/写权限/env-loader/snapshot边界。
- 复用 Node fs/path 与 esbuild；不新增自研路径框架或新 CLI 参数。

## 3. 契约

桌面模块的 esbuild 工作目录、outdir/outbase、来源枚举和结果比较使用同一规范路径。原公共/ambient/incoming 声明保留规则不变，合法外部类型引用不能被粗暴删除。

npm 打包的权威仍是已经验证的私有 archive root。虚拟 stdin 入口与真实模块共享该根，现有输入越界、npm 版本、哈希及外部依赖检查保持；不能将 host npm 或外部 symlink 目标提升为新的可信根。

## 4. 验证矩阵

| 输入 | 结果 |
| --- | --- |
| 同一目录的 direct 或 symlink/junction 路径 | 输出/声明语义一致 |
| OCR依赖位于direct或共享链接安装 | notices包顺序及区块原文一致，不随esbuild输入路径前缀变化 |
| /var 与 /private/var 别名下的已验证 npm stdin | 不因表示差异误拒绝 |
| 真正的绝对、相对或目录 symlink 外部 npm 输入 | 原边界错误，且不发布 version receipt |
| 入口不存在或真实构建失败 | 保留原错误，不搜索其他目录冒充成功 |

## 5. 正常与错误案例

正常：esbuild 规范化来源后，index.js 仍位于预期 dist 根，incoming/public/ambient 声明全部保留。

错误：用词法 /var 根对比物理 /private/var 输入，生成重复 _.._ 路径，或误把受控 stdin 当作归档外源。

## 6. 必要测试

- backend-dependencies.test.ts：direct/junction 两例都实际执行生成 JS，并保留原完整声明/冗余文件删除断言。
- build-backend.integration.test.ts：direct 与 directory-link 两例均保留原 source map 精确映射、CLI/desktop 隔离、原生 locales/worker 与外部 i18next 断言；不调整 expected source 来迁就错误根。
- stage-node-runtime.test.ts：保留原 stage/复用/修复/校验测试，覆盖两种宿主目标与目录别名；真实外部输入仍拒绝、不修改外部文件且不写 receipt。
- 使用项目约定 Node24 执行并记录实际引擎，不从全局 shell 默认版本推断。
- scripts/ocr-publish.test.ts 覆盖direct/shared-symlink布局、带scope包与tesseract.js/tesseract.js-core顺序，真实producer重建必须满足既有发布license哈希；不改catalog或资产地址以迁就不确定排序。
- packages/test-impact/src/analysis.test.ts 通过真实linked-install CLI验证解析图边、不可剪枝标记与poison marker未执行，原六用例不变；不能只用mocked resolver结果证明别名支持。

## 7. 错误与正确方式

错误：删除 verified-archive guard，允许 fallback host npm，或找到某个 index.js 就忽略错误映射。

正确：只在实际 owner 规范化已存在的根一次，将后续映射固定在该身份，保留原验证/类型边界，以别名及真实越界案例证明。
