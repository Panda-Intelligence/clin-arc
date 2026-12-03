# ClinArc Software Subscription Terms of Service (England & Wales B2B Draft)

> **COUNSEL REVIEW DRAFT — NOT EXECUTED LEGAL ADVICE**: This template is prepared for review and finalisation by qualified English commercial/technology legal counsel prior to commercial customer execution.

## 1. Parties, Scope and B2B Status
1.1 These Subscription Terms of Service ("**Terms**") govern business-to-business access to and use of the **ClinArc** desktop software application and associated seat licensing services provided by **Panda-Intelligence Ltd** (registered in England and Wales, "**Provider**") to the subscribing corporate, academic, CRO, or clinical trial sponsor entity ("**Customer**").
1.2 Customer warrants that it enters into these Terms wholly in the course of its business, research, or institutional operations and not as a consumer within the meaning of the Consumer Rights Act 2015.

## 2. Nature of Software & Non-SaMD / Non-GxP Positioning
2.1 **Local Authoring-Stage Pre-Review Tool**: ClinArc provides local, deterministic document consistency pre-review ("*Local Protocol Consistency Pre-Review*") across study authoring drafts (such as Clinical Trial Protocols, Schedules of Assessments, and Informed Consent Forms) and generates human-reviewed "*QA Review Reports*", "*Verifiable Review Event Logs*", and unverified EDC draft specifications.
2.2 **Not a Medical Device (Non-SaMD)**: ClinArc operates strictly on study-level authoring documents prior to study lock. It does not ingest patient-identifiable clinical records, diagnose, prevent, monitor, treat, or alleviate disease, or compute individual patient eligibility or dosing. ClinArc is **not** a Medical Device or Software as a Medical Device under the UK Medical Devices Regulations 2002, EU Regulation (EU) 2017/745, or Section 201(h) of the U.S. Federal Food, Drug, and Cosmetic Act.
2.3 **No Regulatory Certification Claim & Mandatory Human Review**: ClinArc outputs are tri-state review aids (`CONFLICT`, `NEEDS_HUMAN_VERIFICATION`, `INSUFFICIENT_EVIDENCE`) subject to mandatory review and disposition by Customer's qualified clinical, medical writing, biostatistical, and quality assurance personnel. Provider makes no representation that ClinArc constitutes certification under FDA 21 CFR Part 11 or EU EudraLex Volume 4 Annex 11, nor that local cryptographic hash chains substitute for validated GxP electronic TMF or write-once-read-many archival hardware. Customer retains sole responsibility for final clinical trial documents, ethics/REC/IRB submissions, and regulatory filings.

## 3. Seat Licensing, 72-Hour Offline Grace & Read-Only Degradation
3.1 **Per-Seat Activation**: Each subscription grants Customer a non-exclusive, non-transferable right to activate ClinArc on up to the contracted number of workstation seats (`maxSeats`) using Provider-issued seat activation codes (`CLINARC-ACT-*`).
3.2 **72-Hour Offline Grace Window**: Activated workstations receive an Ed25519-signed license lease permitting full local operation without network connectivity for up to seventy-two (72) hours beyond the current lease validation timestamp.
3.3 **Post-Expiry Read-Only Access**: Upon subscription cancellation or expiry of the 72-hour offline grace window without renewal, ClinArc transitions into read-only review mode: Customer retains unrestricted local access to inspect previously saved review sessions and verify encrypted evidence bundles on disk, while initiation of new pre-check runs is suspended until lease renewal.

## 4. Intellectual Property & Strict Customer Document Ownership
4.1 **Customer Clinical Documents**: Customer retains 100% right, title, and interest in all Protocols, Schedules of Assessments, Informed Consent Forms, QA Review Reports, and EDC draft specifications processed or exported locally. Provider acquires zero licence to upload, inspect, redistribute, or train machine-learning weights on Customer's clinical documents.
4.2 **Provider IP & Rule Packs**: Provider retains all intellectual property rights in the ClinArc desktop software, deterministic Rule DSL engine, and Ed25519-signed rule packs.

## 5. Fees, Billing and Taxes
5.1 Subscription fees are billed in advance per billing period via Stripe and are exclusive of UK Value Added Tax (VAT) or applicable sales taxes.

## 6. Warranties and Disclaimers
6.1 Provider warrants that ClinArc will perform materially in accordance with its published technical documentation during an active subscription term.
6.2 Save as expressly stated in Clause 6.1 and to the maximum extent permitted by English law, all implied warranties, conditions, or terms (including satisfactory quality or fitness for a particular regulatory submission under the Sale of Goods Act 1979 or Supply of Goods and Services Act 1982) are excluded. In particular, Provider does not warrant that deterministic pre-review will detect every clinical, scientific, or typographical inconsistency in Customer documents, especially where source pages are flagged `PARSE_DEGRADED` or `PARSE_FAILED`.

## 7. Limitation of Liability (Calibrated to UCTA 1977)
7.1 **Non-Excludable Liabilities**: Nothing in these Terms limits or excludes either party's liability for:
  - (a) death or personal injury caused by its negligence (per Section 2(1) of the Unfair Contract Terms Act 1977);
  - (b) fraud or fraudulent misrepresentation; or
  - (c) any other liability that cannot lawfully be excluded or limited under the laws of England and Wales.
7.2 **Excluded Categories of Loss**: Subject to Clause 7.1, neither party shall be liable to the other (whether in contract, tort including negligence, breach of statutory duty, or otherwise) for: (i) loss of profits, revenue, or anticipated savings; (ii) clinical trial recruitment delay, protocol amendment costs, or regulatory submission deferral; (iii) loss of goodwill; or (iv) any indirect or consequential loss.
7.3 **Aggregate Liability Cap**: Subject to Clauses 7.1 and 7.2, Provider's total aggregate liability arising out of or in connection with these Terms in any twelve (12) month contract year shall not exceed **100% of the total subscription fees paid by Customer to Provider in the twelve (12) months immediately preceding the event giving rise to the claim**.
7.4 **Insurance Alignment**: Provider shall maintain Technology Errors & Omissions (Professional Indemnity) and Cyber Liability insurance with reputable UK insurers at commercially reasonable limits aligned with the risk profile of local-first B2B QA tooling.

## 8. Governing Law and Jurisdiction
8.1 These Terms and any dispute or claim (including non-contractual disputes or claims) arising out of or in connection with them shall be governed by and construed in accordance with the **laws of England and Wales**.
8.2 Each party irrevocably agrees that the **courts of England and Wales in London** shall have exclusive jurisdiction to settle any dispute or claim arising out of or in connection with these Terms.
