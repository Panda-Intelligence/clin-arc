# ClinArc 本地临床方案解读模型（ClinArc-SLM）训练框架与执行计划（v2.0 · 第一性原理版）

日期：2026-12-04  
状态：Engineering Blueprint v2.0（严格遵守 `docs/clinarc/license-ledger.json` 版权隔离门禁）

## 1. 第一性原理核心结论：先诊断误差，再最小化模型职责

ClinArc 的目标不是通用医学百科，而是**单研究内 `Protocol ↔ SoA ↔ ICF` 跨文档一致性审计**。
1. **砍掉全量 60 万条 CPT**：基座模型已掌握通用临床术语，对 60.4 万条重复度极高的注册摘要做续训 ROI 极低；改为把 CT.gov + ISRCTN + PMC OA 当作**难例挖掘池**，只保留现有规则引擎搞不定的 2%–5% 边界难例（1–3 万条高密度样本）。
2. **模型只做 2 个原子微任务（2k–4k 局部窗口）**：
   - `FactIR-Extractor`：将非标长句/条件脚注抽取为严格 `FactIR` JSON + 原文逐字 `sourceQuote`。
   - `Semantic-Verifier`：仅对确定性引擎无法通过数值/词表直接裁决的 `(左证据, 右证据)` 输出四分类蕴含判定（`ENTAILS` / `CONTRADICTS` / `CONDITIONAL_MISMATCH` / `INSUFFICIENT_EVIDENCE`）。
   - 所有数值比较（`±2d` vs `±3d`、`≥18` vs `>18`、采血量求和）全部交回确定性 `tristate-engine.ts`。
3. **先在真实申办方 PDF 上做误差归因**：区分 `PARSE_ERROR`（版面/跨页 SoA 表格解析失败）、`EXTRACTION_ERROR` 与 `SEMANTIC_ERROR`，避免用文本 LLM 去硬解 PDF 表格解析问题。

## 2. 模型尺寸选型矩阵（按客户硬件与部署形态分级）

| 规格档位 | 推荐基座 | Q4 体积 / 内存占用 | 适用场景与定位 |
| :--- | :--- | :--- | :--- |
| **桌面默认档（主力推荐）** | **4B**（`Qwen3-4B`） | ~2.5 GB / 4–5 GB RAM | **16 GB 内存企业 Windows 笔记本（无独显）与 MacBook 默认内置**；4k 局部窗口下 JSON 与引用精度极稳，单段 < 1 秒 |
| **桌面高配档（可选）** | **8B**（`Qwen3-8B`） | ~5.0 GB / 7–8 GB RAM | 32 GB+ Apple Silicon Mac 或带独显工作站；适合复杂多条件脚注语义对齐 |
| **内网服务器 / 蒸馏教师档** | **14B – 27B / 30B-A3B MoE** | 9–17 GB / 12–24 GB RAM | **严禁作为 16 GB 企业笔记本默认模型（必然 OOM 或 1–2 tok/s 不可用）**；用于离线合成蒸馏教师模型，或部署于药企/CRO 内网 GPU / 64 GB Mac Studio 服务器 |

## 3. 物理隔离的数据架构

- **训练区（商业清权权重唯一来源）**：Track A（CT.gov 结构化 JSON 难例）、Track C（PMC OA 机器校验 `CC0`/`CC BY 4.0` 完整 Study Protocol）、Track D（英国 ISRCTN `CC BY 4.0`/`CC0`）、Track S（ICH M11 三文档合成 + 单点可控矛盾扰动）。
- **仅评测防火墙（`NEVER_IN_WEIGHTS`）**：Track B（抽样 50–500 份 CT.gov 申办方 `Prot_000.pdf` / `ICF_000.pdf` 与 EU CTIS PDF）+ 外部脱敏盲测集，仅用于解析器压测、误差归因与上线门禁验收。

## 4. 三周极简落地路径（跳过 CPT，总 GPU 预算 < $100）

1. **Step 1（Day 1–3，\$0 GPU）**：拉取 20–50 份 Track B 真实申办方 PDF 跑现有本地解析器与 8 类规则，量化 `PARSE_ERROR` / `EXTRACTION_ERROR` / `SEMANTIC_ERROR` 占比；若 `PARSE_ERROR > 50%`，先升级确定性 PDF/SoA 表格解析器。
2. **Step 2（Day 4–7）**：用 `27B/32B` 教师模型 + 确定性规则从 Track A/C/D 挖掘 1–3 万条高密度边界难例，构造 `FactIR-Extractor` 与 `Semantic-Verifier` 训练集（2k–4k 上下文）。
3. **Step 3（Week 2，单卡 H100 < \$80）**：直接对 **`Qwen3-4B`**（及备选 `Qwen3-8B`）执行多任务 SFT + 端到端 GRPO（奖励由 `clinarc_reward_oracle.py` + `tristate-engine.ts` 联合裁决）。
4. **Step 4（Week 3）**：在 Track B 真实申办方留出集与 `scripts/clinarc-run-blind-eval.mjs` 上验证硬门禁（Critical 召回 ≥ 95%、逐字引用精确命中 ≥ 99.5%、`PARSE_DEGRADED` 误放行 = 0.0%、16 GB 笔记本延迟 ≤ 1.5s），达标后量化 GGUF/MLX 并签名交付。
