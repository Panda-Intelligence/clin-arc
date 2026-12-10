# ClinArc 系统性医学常识与临床试验训练数据集完备规划（4B / 35B）

- **分支**：`clinarc/biomed-commonsense-and-datasets`
- **日期**：2026-12-08
- **适用范围**：ClinArc 确定性规则引擎（`tristate-engine.ts`）+ 端侧 `4B` 专精模型 + 企业级 `35B-A3B` 推理模型的下一代训练与评测数据准备。
- **合规前提**：严格遵守 [`docs/clinarc/license-ledger.json`](./license-ledger.json) 与 [`docs/clinarc/eval-protocol.md`](./eval-protocol.md) 红线——所有进入商业模型权重（SFT / GRPO）的数据源必须具备明确可商用开源许可（MIT / Apache-2.0 / CC0 / CC BY 4.0 / 美国联邦公有领域）；任何非商用或未完成法务清权的数据源严格隔离为 `EVAL_ONLY` 或 `PROHIBITED`。

---

## 1. 背景与核心问题

在真实申办方公开文档（Curis `NCT02674750` 与 Rovi `NCT03160521`）离线预检中，暴露出仅靠零星规则或纯文本匹配无法解决的系统性短板：

1. **基础生理与解剖常识缺失**：例如生物男性无法妊娠/哺乳、全子宫切除或双侧卵巢切除女性属于非育龄潜能（non-WOCBP）；男性屏障避孕的临床语义是**伴侣暴露防护**而非男性妊娠风险，应结合药物是否具备生殖毒性/致畸性区分安全级与文档一致性级。
2. **临床数值上下文混淆**：把科学依据中的预后评分（如 DLBCL IPI 评分 `age > 60`）或 CTCAE 3/4 级毒性停药阈值（`platelets < 50,000/µL`）误拿来与基线入组标准（`age ≥ 18`、`platelets ≥ 75,000/µL`）做冲突比对。
3. **临床试验设计角色混淆**：把总样本量（`N = 200`）、单组样本量（`50`）、期中分析样本量（`25`）以及背景段引用的既往 II 期研究（2 臂 `PRISMA-2`）误判为当前研究的冲突。
4. **单位换算与方向词盲区**：未内置实验室等价单位（`/µL ↔ ×10⁹/L`）、ICF 通俗体积换算（`teaspoon/tablespoon ↔ mL`）以及方向反转检测（`at least 7 days` vs `up to 7 days`）。

**解决原则**：不打零星补丁，而是通过 **“机器可读生物医学本体（确定性不变量层） + 完备商业清权医学/临床试验语料（4B/35B 训练层） + 独立常识红队门禁（评测层）”** 系统性构建底座。

---

## 2. 系统性数据集与本体全景矩阵（商业清权分级）

### Track M1：生物医学本体与权威结构化知识库（确定性不变量 + 合成对抗样本源头）

| 数据源 | 权威链接 | 规模与覆盖 | 许可协议 | 商业训练资格 | 在 ClinArc 中的系统性用途 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **OBO Foundry 核心本体（UBERON / MONDO / HPO / MAxO）** | [obofoundry.org](https://obofoundry.org/) | UBERON 解剖结构、MONDO 17,000+ 疾病、HPO 人类表型、MAxO 医学操作 | **CC BY 4.0** | `PERMITTED`（需署名） | 系统编译性别/解剖约束（如子宫/卵巢/前列腺与性别绑定）、疾病-操作映射，取代零星手写词表 |
| **NCI CTCAE v6.0 (2025) & v5.0** | [NCI CTEP CTCAE](https://dctd.cancer.gov/research/ctep-trials/for-sites/adverse-events) | 完整 Grade 1–5 实验室与临床不良事件分级表（ANC/PLT/Hb/Cr/ALT/AST/QTc 等） | **U.S. Federal Public Domain** | `PERMITTED`（注：不捆绑 MedDRA 专有编码提交件） | 系统区分**基线入组阈值** vs **复治/CTCAE 毒性停药减量阈值**，消除全实验室指标误报 |
| **OpenFDA & DailyMed SPL** | [open.fda.gov](https://open.fda.gov/)（已在台账清权） | 数万种 FDA 批准药品说明书（含 Section 8.1–8.3 妊娠/哺乳/男女生殖潜能、禁忌症、PK 半衰期） | **CC0 1.0 / Public Domain** | `PERMITTED`（已在 `license-ledger.json` 清权） | 判定药物是否具备生殖毒性/致畸性及洗脱期要求，区分男性避孕条款的安全级 vs 文案一致级 |
| **PrimeKG / PrimeKG-Plus (Harvard MIMS)** | [PrimeKG GitHub](https://github.com/mims-harvard/primekg) / [KG-Registry](https://kghub.org/kg-registry/resource/primekg/primekg.html) | 17,080 疾病、100k+ 节点、4M+ 边（29 种关系：适应症、禁忌症、表型、解剖、药物） | **CC0 1.0**（Dataverse）/ **CC BY 4.0**（PrimeKG-Plus） | `PERMITTED_WITH_FILTER`（过滤第三方受限文本字段如 DrugBank 描述，仅用开放关系与 OpenFDA 描述） | 支撑 35B 多跳药理/适应症/禁忌症推理与常识反事实样本生成 |

### Track M2：临床试验结构化与逻辑推理语料（直接对齐 ClinArc 核心任务）

| 数据源 | 权威链接 | 规模与覆盖 | 许可协议 | 商业训练资格 | 在 ClinArc 中的系统性用途 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TrialPanorama (`Dataset` & `database`)** | [TrialPanorama/Dataset](https://huggingface.co/datasets/TrialPanorama/Dataset) / [TrialPanorama-database](https://huggingface.co/datasets/TrialPanorama/TrialPanorama-database) | 源自 160 万+ 全球临床试验记录，关联生物医学本体，含试验设计推理、入排与干预臂对齐指令对 | **Apache-2.0** | `PERMITTED` | 4B/35B 临床试验设计逻辑、样本量/臂数角色识别与跨字段推理的主力语料 |
| **NLI4CT / NLI4CT-P (SemEval-2024 Task 2)** | [ACL Anthology](https://aclanthology.org/2024.semeval-1.271/) / [presencesw/nli4ct](https://huggingface.co/datasets/presencesw/nli4ct) | 临床试验报告的蕴含/矛盾推理与反事实扰动（覆盖入排数值、不良事件、臂数对比） | **CC BY 4.0**（ACL 出版物；需核验上游 CTR 子集归属） | `PERMITTED_AFTER_PROVENANCE_CHECK`（立即可用于 `EVAL`） | 训练与评测 4B/35B 的**临床数值边界与反事实冲突识别**，直接防快捷方式学习 |
| **PMC OA Study Protocols（已有 Track C）** | 见 `scripts/clinarc-fetch-training-corpus.mjs` | 机器验证 CC0 / CC BY 4.0 的完整 JATS XML 临床研究方案与 `<table-wrap>` SoA | **CC0 1.0 / CC BY 4.0** | `PERMITTED`（已在台账清权） | 长文档跨章节核查（Synopsis vs 正文 vs 内嵌 SoA）与真实结构化表格解析 |
| **UK ISRCTN Registry（已有 Track D）** | 见 `scripts/clinarc-fetch-training-corpus.mjs` | 英国及欧洲临床试验注册库全量结构化 XML（已去 PII） | **CC BY 4.0 / CC0** | `PERMITTED`（已在台账清权） | 补齐 UK/EU 临床试验术语、入排标准与伦理表述分布 |
| **SPIRIT 2025 Checklist** | [CASRAI SPIRIT 2025](https://casrai.org/guides/spirit-2025-checklist-writing-a-clinical-trial-protocol) | 临床试验方案标准章节条目清单（CSV/JSON） | **CC BY 4.0** | `PERMITTED` | 用于方案章节自动分类（区分背景/科学依据 vs 入排标准 vs 统计分析 vs 安全性） |

### Track M3：系统性基础医学常识与临床推理题库（补齐 4B/35B 通用医学底座）

| 数据源 | 权威链接 | 规模与覆盖 | 许可协议 | 商业训练资格 | 在 ClinArc 中的系统性用途 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **MedQA（USMLE EN + 简/繁中文）** | [jind11/MedQA](https://github.com/jind11/MedQA) / [Kaggle MIT JSON](https://www.kaggle.com/datasets/evidence/medqa-usmle-qa-json-only) | 61,097 题（英文 USMLE 12,723 + 简中 34,251 + 繁中 14,123），系统覆盖解剖、生理、妇产、药理、病理、内外科 | **MIT** | `PERMITTED` | 系统补齐基础医学常识（性别/生殖/药理/检验正常值/病理机制），防止常识性幻觉 |
| **PubMedQA (`qiaojin/PubMedQA`)** | [qiaojin/PubMedQA](https://huggingface.co/datasets/qiaojin/PubMedQA) | 1k 专家精标（PQA-L）+ 211.3k 人工规则构造（PQA-A）+ 61.2k 无标注 | **MIT** | `PERMITTED` | 强化循证文献阅读与 `Yes / No / Maybe`（对应 ClinArc 三态）严格证据归因 |
| **MedMCQA** | [openlifescienceai/medmcqa](https://huggingface.co/datasets/openlifescienceai/medmcqa) | 194k 题，覆盖 21 个医学学科与 2.4k 主题 | **HF 卡片未明示商业许可** | `PENDING_COUNSEL_REVIEW` | 仅在法务确认原题库授权后考虑纳入；在此之前不进入商用权重 |
| **FreedomIntelligence/medical-o1-reasoning-SFT** | [medical-o1-reasoning-SFT](https://huggingface.co/datasets/FreedomIntelligence/medical-o1-reasoning-SFT) | 10k–100k 中英医学 CoT 推理样本 | **Apache-2.0**（但上游含 GPT-4o 生成轨迹） | `COUNSEL_CHECK_PROVENANCE` | 若坚持严格 clean-room 政策则仅作格式参考，改用开源教师模型 + 确定性验证器重生成推理轨迹 |

### Track X：严格禁训 / 仅限评测清单（合规红线）

- **BioASQ**（[jmhb/BioASQ](https://huggingface.co/datasets/jmhb/BioASQ)）：明确限定非商用，商业用途需书面许可 → **`EVAL_ONLY` / 禁训**。
- **ClinicalTrials.gov 申办方上传 PDF（Track B）**：`PENDING_COUNSEL_REVIEW` → **仅限本地解析与规则评测，严禁入训**。
- **EU CTIS & CDISC 专有词表**：`PROHIBITED` / `REQUIRES_WRITTEN_LICENSE` → **严禁入训与捆绑**。

---

## 3. 从原始数据到 ClinArc 能力的 3 条工程转化流水线

**核心原则：不把原始选择题直接硬灌进模型，而是按“确定性不变量编译 + 反事实临床任务转化 + 4B/35B 分层配比”三条流水线加工。**

### 流水线 A：本体 → 确定性医学常识不变量库（先治本）
从 `UBERON` + `MONDO` + `NCI CTCAE v6.0` + `OpenFDA SPL` 自动编译 `resources/clinarc-rules/biomedical-invariants-v1.json`，驱动 `src/main/clinarc/rules/biomedical-invariants.ts`：
1. **解剖与性别约束表**：自动生成男性专属/女性专属器官与妊娠/哺乳状态互斥矩阵。
2. **CTCAE v6.0 实验室分级表**：自动生成 ANC、Platelets、Hemoglobin、Creatinine、Bilirubin、ALT/AST、QTcF 的 Grade 1–5 数值区间，供 `CA-ELIGIBILITY-005` 自动识别“毒性停药/复治阈值”而非“入组冲突”。
3. **药品生殖毒性与洗脱期索引（OpenFDA SPL Section 8.1–8.3）**：自动标注药物是否存在致畸/基因毒性/精液暴露警示，用于校准男性避孕条款的风险定级。
4. **单位换算与方向词不变量**：内置 `/µL ↔ ×10⁹/L`、`teaspoon (5 mL) / tablespoon (15 mL)`、`at least (≥) ↔ up to (≤)` 确定性比对器。

### 流水线 B：本体 + 试验库 → 高密度医学常识 SFT / GRPO 任务合成
利用 `Track M1–M3` 合法清权数据，构造 4 类针对 ClinArc 痛点的结构化训练任务（全部要求输出可校验 JSON + 原文逐字引用）：
1. **医学常识合理性判别（Commonsense Plausibility）**：给定方案/ICF 片段，判断是否存在违背基础解剖/生理/药理常识的错误（如男性受试者安排 β-hCG、全子宫切除未豁免妊娠检测、孕期禁忌药未列排除标准）。
2. **上下文作用域消歧（Scope Disambiguation）**：区分 `ELIGIBILITY`、`RETREATMENT`、`DOSE_MODIFICATION`、`PROGNOSTIC_SCORE`、`BACKGROUND_PRIOR_STUDY`、`INTERIM_ANALYSIS`、`PER_ARM_N` vs `TOTAL_N`，专门消灭今天在 Curis / Rovi 看到的全部假阳性。
3. **跨文档反事实 NLI（基于 TrialPanorama + NLI4CT 范式 + PMC OA）**：成对构造“仅反转 1 个方向词 / 1 个单位 / 1 个豁免短语 / 1 个伴侣避孕窗口”的难负例与难正例。
4. **可验证奖励 GRPO（Verifiable Commonsense Reward）**：在 GRPO 阶段接入确定性 `biomedical-invariants` 校验器——凡违背基础生理常识（如将男性标记为妊娠风险）或跨作用域误报冲突的采样，直接给予强负奖励（`-5.0`）。

### 流水线 C：4B 与 35B 分层数据配比规划

| 数据配比维度 | ClinArc-SLM-4B（端侧轻量化专精） | ClinArc-35B-A3B（企业级深度审阅） |
| :--- | :--- | :--- |
| **定位** | 16 GB 笔记本本地运行，专注 FactIR 抽取、作用域消歧、常识门控与短上下文核查 | 私有集群/工作站运行，专注全篇长文档跨章推理、复杂药理/设计审查与合规解释 |
| **Track M2 临床试验核心任务（TrialPanorama + PMC OA + ISRCTN + 反事实 NLI）** | **55%**（高密度结构化输出，防短模板稀释） | **45%**（加入 32k–128k 全篇方案跨章对照样本） |
| **流水线 B 医学常识与作用域对抗样本（本体 + CTCAE + OpenFDA 合成）** | **25%**（严守常识底线与零假阳性） | **20%**（叠加多跳药理/禁忌症/生殖毒性推理） |
| **Track M3 基础医学底座（MedQA MIT + PubMedQA MIT）** | **10%**（精选解剖/生理/药理/妇产/检验子集，避免通用题海稀释 JSON 格式） | **25%**（全量循证推理 + 复杂病例与临床研究解读） |
| **格式指令与负样本保底（`EXTRACT_EMPTY` ≤ 12% + 版面噪音注入）** | **10%**（确保 Schema ≥ 99% 与零空数组塌缩） | **10%**（长上下文抗噪与严格原文引用） |

---

## 4. 分阶段实施计划与退出门禁

### Phase 0：许可台账更新与清权自动化（Day 1–2）
- [ ] 在 `docs/clinarc/license-ledger.json` 中正式登记 Track M1–M3 新增数据源的许可证据与 `canTrain` 状态（待人工审批后合并）。
- [ ] 扩展许可门禁脚本，在数据构建入口强制拒绝任何非 `PERMITTED` 轨道。

### Phase 1：确定性引擎本体化与 4 个真实 PDF 缺陷修复（Week 1，高 ROI 先行）
- [ ] 编写本体离线编译脚本 `scripts/build-biomedical-invariants.mjs`（支持从 OBO Foundry / CTCAE v6.0 / OpenFDA SPL 生成 `resources/clinarc-rules/biomedical-invariants-v1.json`）。
- [ ] 新增 `src/main/clinarc/rules/biomedical-invariants.ts`，并在 `clinical-synonyms.ts` 与 `tristate-engine.ts` 中加入：
  1. 性别/解剖/生殖常识不变量门控；
  2. `CA-ELIGIBILITY-005` 章节与上下文作用域过滤（剥离 Scientific Rationale 预后评分与 CTCAE 毒性减量表）；
  3. `CA-SAMPLE-SIZE-ARMS-008` 角色区分（Total N vs Per-Arm N vs Interim N vs 既往研究）；
  4. 非 SoA 表格过滤（TOC / 缩略语 / 避孕表）与 Protocol 内嵌 SoA 自动识别；
  5. 单位换算（`/µL ↔ ×10⁹/L`、`tsp/tbsp ↔ mL`）与方向词反转（`at least` vs `up to`）。
- [ ] 新增 `src/main/clinarc/rules/biomedical-commonsense.node.test.ts`，固化 Curis/Rovi 真实模式及基础医学常识回归用例。

### Phase 2：系统性数据集抓取、清洗与防泄漏切分（Week 2）
- [ ] 编写可断点续传脚本 `scripts/clinarc-fetch-biomed-datasets.mjs`，按许可轨道隔离拉取：
  - `data/clinarc-corpus/track-m1-ontologies/`（UBERON / MONDO / HPO / CTCAE v6.0 / OpenFDA SPL 子集）
  - `data/clinarc-corpus/track-m2-trialpanorama/`（TrialPanorama Apache-2.0）
  - `data/clinarc-corpus/track-m3-medqa-pubmedqa/`（MedQA MIT + PubMedQA MIT）
- [ ] 实施严格防泄漏切分：按 `NCT ID` + `Sponsor Family` + `Disease Family` + `Year (>=2026 为盲测)` 四维隔离，并对 MedQA/PubMedQA 严格保留官方 `test` split 不参与任何 SFT/GRPO。

### Phase 3：4B / 35B 分层数据打包与常识红队盲测集（Week 3–4）
- [ ] 扩展 `03_build_sft_fact_ir.py` 输出两套版本化训练包：`clinarc-sft-4b-v10` 与 `clinarc-sft-35b-v2`（配套 `train_on_responses_only` 与 GRPO 可验证常识奖励）。
- [ ] 构建独立 **Biomed-Commonsense Red-Team 盲测集（≥ 200 条）**，覆盖：
  - 性别/生殖生理常识（含男性无法妊娠、手术绝育豁免、伴侣暴露分级）
  - CTCAE 毒性分级 vs 基线入组区分
  - 既往研究 vs 当前研究、总 N vs 单组/期中 N 区分
  - 实验室单位等价与 ICF 勺数换算、方向词反转
- [ ] 退出门禁（与 `eval-protocol.md` 对齐）：
  - **医学常识硬违背率 = 0%**（如对男性报妊娠风险、将等价单位误判冲突）；
  - **真实申办方 PDF 假阳性率显著下降**（Curis / Rovi 历史 5 条假阳性 `CONFLICT` 全部清零，真实跨文档不一致项 100% 保留）；
  - 在启动新一轮 4B/35B 全量 GPU 训练前，须先通过 Phase 1 确定性引擎基线与 `12-08-p2-real-blind-eval` 真实盲测门槛评估。
