# R工具链身份与授权夹具复盘

日期：2026-12-04（Asia/Shanghai）；执行者：Codex。

## 1. 根因类别

R问题属于B（跨层契约）与E（隐含假设）：父进程能加载包不代表managed子进程能加载；相同R版本号不代表同一libR；个人库不能承担撤回后仍需存在的协议基线。ACP夹具另属D/E：测试声称旧授权仍live，却只保存纯TurnContext，没有保留真实调用凭据载体。

## 2. 为什么前面的修复不充分

1. 将声明R包装入任务R_LIBS_USER后，production仍按设计清除宿主R_LIBS*并使用managed库；缺包未解决。补的是测试managed前置，没有放宽生产过滤。
2. managed库补齐后，Brew编译的jsonlite被默认Framework R加载。两者同为4.6但libR不同；同一plain toJSON在Brew退出0、Framework SIGSEGV，无guard也能复现，故没有修改guard。
3. 显式选择匹配R后原20例全过，但现有参数自然启用个人库撤回例。撤回后解释器基线缺jsonlite，不能靠保留授权凑绿。
4. 标准R4.4 bundle补足基线；其原包集缺lattice，通过原SDK精确pin/dry-run/freeze-installed仅新增一包，119份原包metadata逐字节保留。
5. DESCRIPTION Built的x86是交叉构建宿主元数据，实际file/lipo、R.version与conda-meta均arm64。没有据单个字段改发布manifest。
6. ACP原样单例通过不能证明修好。最初vi.spyOn诊断会保存request/返回值而意外保活，明确作废；普通wrapper的A/A2只存WeakRef/ID才在GC后稳定复现拒绝，B持真实旧request全部原断言通过。最终只补真实caller夹具，不把生产弱索引改强。

## 3. 已落实的预防机制

| 优先级 | 机制 | 已完成动作 |
| --- | --- | --- |
| P0 | 工具身份 | 每命令固定Node/Pandoc/R，记录Rscript、R.home、native libR及实际架构；同时固定PATH与显式测试R参数 |
| P0 | 环境前置 | 空R_LIBS*基线真实加载jsonlite/ggplot2/lattice并输出PNG/TIFF；个人库仅同runtime glue真实目录 |
| P0 | 原安装契约 | 固定bundle大小/SHA与逐包MD5、标准provisionR/offline、原installPackages pin/dry-run/freeze/identity，不自研wrapper |
| P0 | 生命周期测试 | 保留旧turn当时真实已发送request至晚结果/stop验证结束，finally释放；原7断言保留，新增4个存活/拒绝观测 |
| P1 | 可区分诊断 | GC对照A不持强引用，B只持真实caller；记录意外observer保活的无效probe，不混入结论 |
| P1 | 精确类型 | MJS完整1+17声明、原Node全include+实际消费者无emit检查，保留原TS7016/TS2339失败链 |

## 4. 系统性边界

同类问题还见于Node模块的逻辑/物理路径别名、构建根/源映射与OCR按依赖路径输出许可证次序。本轮均在实际owner修复身份与排序，保留校验/声明/原测试；没有增加全局fallback或修改授权生命周期。

任务准备应先区分SDK接受的storageRoot和runtimeRoot；包安装使用storageRoot/runtime约定。第一次直接runtime布局的已验证cache保留，后续按原lock离线materialize到正确布局，没有第二次下载Rpack或修改API。

## 5. 知识落地与证据

- 已更新backend/local-validation-contracts.md与build-path-identity.md的R身份、基线、类型声明及真实caller契约。
- 本项目没有src/templates/markdown/spec，未新建模板维护面；规范随本任务最终工作提交，不提前标记整体验收。
- 原始证据位于.codex/w12a/r-runtime-identity-contrast.json、kernel-r-external-observer-v2.jsonl、r44-runtime/evidence/baseline-ready.json、r44-personal-library-preparation.json、runtime-late-grant-ab-receipt.md、runtime-late-grant-final-source-identity.json。
- R目标最终175通过/2既有条件skip；ACP修复后runtime989及negative24通过。完整全局验证尚须新候选从头自然成功，前轮partial不可替代。
