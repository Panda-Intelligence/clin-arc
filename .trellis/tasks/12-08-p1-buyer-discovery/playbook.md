# 客户发现操作手册（2026-12-08）

## 一、怎么判断"会不会有人买"

口头说"有意思""有需要"不算证据。判断有没有人买，要看对方愿意付出多少**成本**：时间、数据、内部资源、钱。按承诺强度从低到高排：

| 级别 | 信号 | 怎么验证（每一步都要提一个具体请求） |
| --- | --- | --- |
| 0 | 口头兴趣 | 不计入 |
| 1 | 能说出最近一次具体的不一致事故，以及它造成的代价 | 访谈中追问：哪个研究、哪份文件、导致了什么（修订、IRB 重审、中心质疑、EDC 返工）、花了多少人天 |
| 2 | 愿意再投入时间 | 请对方约第二次会议，并拉上一位同事（QA 或 ClinOps）一起参加 |
| 3 | 愿意给数据 | 在 DPA 框架下提供 10–20 套历史文档或已公开的文档 |
| 4 | 愿意走采购流程 | 对方主动发来供应商安全问卷，或把你介绍给预算负责人 |
| 5 | 书面承诺 | 签 LOI 或付费试点，写明价格 |
| 6 | 付款 | 收到钱 |

**8 周后的判断门槛**（写进 P3 决策）：
- ≥ 20 次有效访谈；
- 其中 ≥ 8 人达到级别 1（痛点真实、发生频繁）；
- ≥ 3 家达到级别 3（给数据），这些数据就是 P2 盲测的语料；
- ≥ 1 家达到级别 5，并且有具体价格。

如果访谈满 10 次、达到级别 1 的人还不到 3 个，说明痛点不够强。这时不要继续堆功能，应先换细分人群或换切入点。

## 二、去哪里找潜在客户（具体操作）

### 1. 先锁定目标客户画像（ICP），按 K 型分化由窄到宽

制药与生命科学行业正在出现明显的 **K 型分化**：上臂是手握 III 期渠道与制造、面临专利悬崖的 Big Pharma 及其核心 CRO；下臂是 10–80 人精干科学家团队、拿到融资准备首次把管线推入 Phase 1–2 的 **AI-Native / Lean Biotech**；夹在中间的传统中型药企决策慢且预算僵化，**第一阶段应刻意避开**。

1. **最优先：Lean / AI-Native Biotech**（10–200 人，即将或正在开展 Phase 1–2）。
   - 团队把核心精力放在早期分子发现，缺乏庞大的传统医学写作与内部文档 QC 部门（常为 1–2 人或外包）。
   - 决策链极短，且临床时间线直接决定下一轮融资或 Big Pharma BD/并购估值；一次由文档不一致引发的方案修订（Tufts CSDD 2016 数据：Phase II 中位直接成本约 \$141,000）对现金流与里程碑极痛。
2. **独立医学写作者和小型写作咨询公司**。
   - 自己就是付费人，决策最快，且单次研究人工核对通常耗时 1.5–3 天/轮（£700–1,350/轮，£2–7k/研究）。
   - 适合作为第一批设计伙伴，验证产品体验并通过其服务多家 Biotech 形成口碑扩散。
3. **服务 K 型上臂的中大型 CRO 医学写作 / QA / ClinOps 团队**。
   - 单家合同体量大（Enterprise £25k–75k/年），但安全与采购周期长，放在第二阶段通过 **£4,000（6–8 周单研究）付费试点** 切入。

地域上先做英国和欧盟，因为 UK 主体、DPA 草稿和 GDPR 边界都已经按这个准备。

### 2. 用公开注册数据找"此刻正在写方案"的公司

这一步可以复用仓库里已有的抓取能力（只用公开的元数据）。

- **ClinicalTrials.gov、ISRCTN、EU CTR**：筛出过去 6–12 个月内新注册 Phase 1–2 干预性试验、在册试验少于 5 项的申办方。这些就是正在写方案的小公司。
- **修订频率**：在 CT.gov 的 record history 里看试验记录的变更次数。修订多的申办方，通常文档一致性问题也更多，是高优先级。
- 输出一张表：公司、国家、试验编号、阶段、注册日期、修订次数。从中挑出前 100 家。

### 3. 找到具体的人

- **LinkedIn**（Sales Navigator 试用期就够用）：在上面那张公司表里，搜以下职位：
  - Medical Writer
  - Clinical Document QC
  - Clinical Operations Manager / Lead
  - Head of Clinical Development
  - Regulatory Writer
- **社群和协会**：
  - EMWA（European Medical Writers Association）和它的 Freelance Directory
  - AMWA
  - DIA 的医学写作和临床运营社群
  - LinkedIn 上的医学写作相关群组
- **会议**：EMWA 春季和秋季会议、DIA Europe、BIO-Europe。会议上的海报作者和讲者都是精准对象。

### 4. 用"免费一致性检查"打开门

这是最有效的一招。

- 对目标公司**已在 CT.gov 公开上传的** Protocol 和 ICF，在本机跑一次 ClinArc。台账显示 CT.gov 的 `canProcess=PERMITTED`；只在本地处理，不上传到第三方。
- 挑 2–3 条有原文引用、确实成立的发现，写一页简报，附在第一封私信里。
- 注意：
  - 只用公开文档；
  - 措辞要谦逊，比如"我们在公开版本中注意到两处可能需要核对的地方"，不要说"你们的方案有错"；
  - 发之前自己逐条人工核对，绝不发误报。

### 5. 对外 Pitch 与外联话术（"无聊但刚需的合规基建"定位）

**核心定位（遵守合规红线：定位为本地离线 QC 辅助与人审闭环工具，不宣称替代合规验证系统或彻底杜绝方案修订）**
- **一句话 Pitch（面向 Lean / AI-Native Biotech）**：AI 让前端管线推进速度提升了一个量级，但进入临床后仍然卡在手工核对 Protocol、SoA 与 ICF 一致性上。ClinArc 是完全在本地离线运行的确定性方案预审工作台，几分钟内带原文页码定位跨文档冲突并生成人审留痕与 EDC 草案，不上传任何机密文档，帮精干团队把方案 QC 质量拉齐到大药企标准。
- **ROI 价值锚点**：单次研究按 £1,950 计，不及一次 Phase II 方案实质性修订中位直接成本（\$141k）的 2%，也不及外包医学写作者 3–5 轮手工交叉核对（£2k–7k）的下限；且“文件不出本机”直接大幅缩短安全与采购审查周期。

**外联模板 A（公开文档破冰 · 英文，面向 Lean Biotech / Head of ClinOps）**

> Subject: 2 possible inconsistencies in the public ABC-123 protocol
>
> Hi {name}, I'm building ClinArc — an offline, local-first QC workbench that cross-checks protocols, schedules of activities, and consent forms without documents ever leaving your laptop. I ran it on the public ABC-123 documents on ClinicalTrials.gov and noticed two places that may be worth a look (attached, with exact page quotes). Not pitching anything yet — I'm trying to learn how lean clinical teams handle cross-document QC before IRB/ethics submission. Would you have 20 minutes in the next two weeks?

**外联模板 B（面向独立 Medical Writer / 小型写作咨询，强调省时与留痕）**

> Subject: Cutting manual Protocol/SoA/ICF cross-check hours (local-first tool)
>
> Hi {name}, I noticed you support Phase 1–2 protocol and ICF writing. I'm building a local desktop QC assistant (runs 100% offline, deterministic rules + human sign-off log) to catch visit-window, sample-size, and invasive-procedure mismatches across Protocol, SoA, and ICF before client handoff. I'd love 15 minutes to learn which cross-checks eat the most hours in your current workflow — happy to share early access if useful.

用中文联系时按同样结构：先给具体公开发现或明确场景，表明不硬推销、本地零上传，请求 15–20 分钟交流。

### 6. 漏斗预期与节奏

- 每周发出 40 条高度定制的私信，4 周共 150–160 条；
- 回复率按 10–15% 估算，约 20 次访谈；
- 预期从中得到 3–5 家设计伙伴。
- 每周五回顾一次：更新 CRM 表，把每家公司标到最高达到的级别（0–6），并调整下周的外联对象。

### 7. 记录：一张 CRM 表就够

列：公司、联系人角色、来源、首次联系日期、最高承诺级别、痛点原话、事故代价、愿付价格、下一步请求、下次跟进日期。

不要记录对方个人敏感信息。访谈笔记按 PRD 的要求，只写角色和机构类型。

## 三、定价试探

- 访谈最后 5 分钟再问价格，用三个锚点（与 `docs/clinarc/pricing-research.md` 对齐）：
  - 按席位/年（Individual £690/年，Team £1,490/席/年）
  - 按研究/次（Per-study pass £1,950/研究）
  - 付费试点 / 企业版（Paid Pilot £4,000 / 6–8 周可全额抵扣年费；Enterprise / CRO £25k–75k/年）
- 价值锚点：用对方自己说出的"一次修订或伦理质疑返工的代价"。行业参考：Tufts CSDD 2016 年研究报告，一次实质性方案修订的中位直接成本在 Phase II 约 \$141,000，Phase III 约 \$535,000（注意：仅用于对照文档不一致带来的返工成本，绝不宣称 ClinArc 能消除所有方案修订）。
- 问"在什么价格你会觉得太贵、不考虑"，以及"在什么价格你会怀疑它的质量"，得出一个可接受的价格区间。

## 四、本周就能做的三件事

1. 从 CT.gov 和 ISRCTN 拉出近 12 个月新注册的 Phase 1–2 小申办方名单（优先标记 AI-Native / Lean Biotech），挑前 100 家。
2. 在其中挑 5 家有公开 Protocol 和 ICF 的，用 ClinArc 本地跑出简报，人工逐条核对无误报后发出第一批私信。
3. 加入 EMWA 社群，报名下一次 EMWA 会议或网络研讨会。
