# ClinArc 本地临床方案解读模型（ClinArc-SLM）v6–v8 训练蓝图（已冻结的工程研究记录）

日期：2026-12-05  
状态：**已冻结（2026-12-08）**。原标题为 Production Readiness Plan，现仅作工程研究记录保留。

> **证据边界**：本文所有准确率、误报率和"真实申办方 PDF 压测"数字均来自内部、未独立标注的样本，不构成临床准确性证据，也不能支撑付费试点或产品上线决策；口径与 [付费试点证据状态](pilot-readiness-decision.md) 的 HOLD 结论一致。合成 W4 数据显示语义歧义仅占剩余错误的 14%，低于 40% 的 SLM 启用门槛，因此 SLM 在产品中保持关闭。只有在真实盲测（`12-08-p2-real-blind-eval`）满足 [评测协议](eval-protocol.md) 第 3 节的条件后，才重新评估是否恢复训练。
>
> **数据权利**：ClinicalTrials.gov 在许可台账中的 `canTrain` 仍为 `PENDING_COUNSEL_REVIEW`。`03_build_sft_fact_ir.py` 现按台账拒绝该轨道，含有 Track A 的既有数据集与模型须待法务结论后再决定是否使用。Track B 申办方 PDF 的来源与授权记录待补齐（`12-08-p0-data-rights-reconcile`）。

## 1. v1–v5 实战演进复盘（已验证的工程铁律）

| 版本 | 核心动作 | 2026 盲测（60条） | 20 份真实申办方 PDF 压测 | 关键发现与修复 |
| :--- | :--- | :--- | :--- | :--- |
| **v1** | 2 规则纯冲突 SFT（`Q4_K_M`） | 100%（单类） | `NO_CONFLICT` 100% 误报、`PARSE_FAILURE` 漂移 | 缺少 `NO_CONFLICT` 正样本必然全误报；4B 必须直出 **`q8_0`** |
| **v2** | 5 规则四态平衡 SFT（`q8_0`） | 100% / 0 FP | 提取 17/17 幻觉（`age \>= 18`、`ast 2`），长文冲突 0/2 | 抓出 CT.gov Markdown 转义污染、正则漏 `\b`、短句 vs 长文漂移 |
| **v3** | Markdown 反转义 + `\b` + 空负样本 + 1.8k 带噪长文 | 100% / 0 FP | **幻觉清零、真实长文冲突 3/3、误报 0/3、延迟 1.17s** | 发现正负提取提示词不一致导致空数组捷径（PR #9 已对齐） |
| **v4** | 扩至全量 8 条核心规则 + PMC JATS 表格 | 100% / 0 FP | Schema 26/26，但新短模板稀释长文冲突（回退 0/3） | 高频短模板会淹没长文难例；`EXTRACT_EMPTY` 比例过高会保守塌缩 |
| **v5** | 在 `v4 ckpt-1000` 上跑 160 条定向长文 GRPO | 运行中 | 运行中（重罚长文漏检 `-5.0` 与偷懒吐 `[]` `-5.0`） | 用可验证奖励直接打破 SFT 保守塌缩，免重训 SFT |

## 2. v6 -> v7 -> v8（MVP 生产级 RC）闭环路线

### Stage v6：8 规则分层均衡 + 回复掩码 SFT + 跨单位等价 + 页眉页脚抗噪（立即可跑）
1. **语料扩容（Colab -> R2 + HF Private）**：
   - Track C（PMC Open Access CC0/CC-BY 完整 Study Protocol XML + `<table-wrap>`）从 `500` 扩至 **`3,000` 篇**；
   - Track A（CT.gov Phase 2/3 干预性试验）扩至 **`50,000` 条**，Track D（英国 ISRCTN）扩至 **`10,000` 条**。
2. **`03_build_sft_fact_ir.py` v6 数据治理（已落地）**：
   - **8 规则分层均衡（`rebalance_split_records`）**：每条规范规则上限 `3,500` 条，防止高频规则淹没 SoA 脚注（`003`）与有创风险（`004`）；
   - **`EXTRACT_EMPTY` 严格封顶 `12%`**：既防无中生有幻觉，又杜绝空数组保守塌缩；
   - **真实 PDF 版面噪音注入（`inject_pdf_layout_noise`）**：50% 样本注入真实跨页页眉/页脚/保密声明/页码（`[PAGE 42] CONFIDENTIAL — Amendment 2`）；
   - **跨单位与临床缩写等价正样本**：内置 `Week N <-> Day 7N`、`Q2W/Q3W/Q4W <-> every 14/21/28 days`、`QD/BID <-> once/twice daily`。
3. **训练算子升级（`06_train_v6_production.py`）**：
   - 启用 **`train_on_responses_only`（纯 Assistant JSON 回复算 loss）**：彻底消除长段英文方案提示词带来的 loss 波动（0.45–0.69），让 100% 梯度聚焦 JSON 字段、原文引用与四态边界；
   - SFT（`1,200` 步，覆盖完整分层集）+ **Stage 2 定向双任务 GRPO（`240` 条）** -> 直出 **`clinarc-slm-4b-v6-q8_0.gguf`**。

### Stage v7：100 份真实申办方 PDF 全 8 规则错题挖掘（Hard-Example Mining）
1. 在 R2 隔离桶的 `500` 份真实申办方 PDF 中抽取 **100 份（涵盖肿瘤、心血管、免疫、罕见病及多页跨页 SoA）** 跑全自动误差归因（严格 `EVAL_ONLY`，绝不把 Track B 原文写入训练集）：
   - 统计每一类失败的**结构模式**（如双栏断行、上下标剂量 `mg/m²`、复杂周期 `C1D1/C1D8/C1D15`、脚注多级引用 `a,b`）。
2. 在 **合法清权 Track C（PMC CC0/CC-BY）与 Track S（合成 ICH M11）** 上定向复刻上述结构难例（`2,000` 条高密度对抗样本），增量微调 + GRPO 产出 **`v7`**。

### Stage v8（MVP Production RC）：端侧确定性引擎联调与商业上线签发
1. **模型与确定性引擎严格分工（架构红线）**：
   - 数值不等式、访视窗加减、采血体积求和 **100% 由 `tristate-engine.ts` 确定性裁决**；
   - `ClinArc-SLM-4B`（`q8_0`，本地 `127.0.0.1:8080` `llama-server`）仅对非结构化长句提取 `FactIR` 锚点并对 `NEEDS_HUMAN_VERIFICATION` 提供带逐字引用的辅助说明，且受 `enforceSlmOutputAuthority()` 硬锁死（**绝不降级 `CONFLICT`、绝不自主放行 `PASS`、引用失配自动 fail-closed**）。
2. **MVP 生产准入六大硬门禁（Release Gate）**：
   - **G1 致命冲突召回率（Fatal Conflict Recall）**：在 30–50 份真实脱敏盲测集（MVP-11）上 **≥ 95.0%**；
   - **G2 干净方案误报率（False Positive Rate）**：同文档无冲突及跨单位等价方案误报 **≤ 5.0%**；
   - **G3 逐字原文引用命中率（Verbatim Grounding）**：非空提取与对比引用 **≥ 99.5%**（未命中由适配器 100% 拦截）；
   - **G4 退化/扫描页零误放行（Degraded Page Gate）**：`PARSE_DEGRADED` 误放行 **= 0**；
   - **G5 端侧性能门禁（16 GB Laptop SLA）**：`q8_0` GGUF 内存常驻 **≤ 5.2 GB**，单条消歧延迟 **≤ 1.8s**，全程 **0 外网/DNS 套接字**；
   - **G6 双轨齐备**：桌面端默认内置 `Qwen3.5-4B` v8（`q8_0`），企业私有集群同步交付同源数据训练的 `Qwen4-35B-A3B`。
