import type { AnchorQuoteEvidence } from '../../../shared/clinarc/fact-ir.ts'
import { createHash, createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, realpathSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { reviewSummaryLines, summarizeReviewOutcomes } from './review-summary.ts'

// Master Plan v004 §3, §4.3, §6, §9.5:
// Human Review State Machine + Durable Session Snapshot + Passphrase-Derived AES-256-GCM Bundle & Verifier

export const QA_REPORT_BANNER_ZH =
  'ClinArc 本地方案一致性预审 · QA 审阅报告（非 CSR 临床研究报告，仅供人工审阅辅助，不声明 21 CFR Part 11 认证）' as const

export type HumanDispositionAction =
  'ACCEPT_CONFLICT' | 'DISMISS_FALSE_POSITIVE' | 'DEFER_WITH_NOTE' | 'RESOLVE_VERIFICATION'

export interface ReviewableFinding {
  readonly findingId: string
  readonly ruleId: string
  readonly state: 'CONFLICT' | 'NEEDS_HUMAN_VERIFICATION' | 'INSUFFICIENT_EVIDENCE'
  readonly parseStatus: 'PARSED_CLEAN' | 'PARSE_DEGRADED' | 'PARSE_FAILED'
  readonly summary: string
  readonly verbatimQuotes: readonly string[]
  readonly sourceEvidence?: readonly AnchorQuoteEvidence[]
  readonly rulePackVersion?: string
  readonly rulePackSha256?: string
  readonly remediationGuidance?: string
  readonly anchors?: ReadonlyArray<{
    readonly documentRole: string
    readonly pageNumber: number
    readonly sectionHeading?: string
    readonly tableId?: string
    readonly cellRef?: string
    readonly verbatimQuote: string
  }>
  disposition?: HumanDispositionAction
  reviewerRationale?: string
  reviewReasonCode?: string
  reviewedBy?: string
  reviewedAtIso?: string
  reviewElapsedMs?: number
  reviewDecisionCount?: number
}

export interface VerifiableReviewEventRecord {
  /** 2 = reason code, rationale digest and elapsed time are covered by the hash. Absent = v1. */
  readonly hashVersion?: 2
  readonly sequence: number
  readonly eventType: 'SESSION_INITIALIZED' | 'HUMAN_DISPOSITION_RECORDED' | 'QA_REPORT_EXPORTED'
  readonly findingId?: string
  readonly action?: HumanDispositionAction
  readonly reasonCode?: string
  readonly rationaleSha256?: string
  readonly elapsedMs?: number
  readonly actorAlias: string
  readonly recordedAtIso: string
  readonly prevEventHash: string
  readonly eventHash: string
}

/** Context written into exported reports alongside findings and the event log. */
export interface QaReportContext {
  readonly appVersion?: string
  readonly rulePackVersion?: string
  readonly rulePackSha256?: string
  readonly ruleCoverage?: ReadonlyArray<{
    readonly ruleId: string
    readonly status: string
    readonly missingRoles: readonly string[]
    readonly parseLimited: boolean
    readonly findingCount: number
  }>
  readonly parseDiagnostics?: ReadonlyArray<{
    readonly documentId: string
    readonly role: string
    readonly status: string
    readonly reasonCode: string
    readonly startPage: number
    readonly endPage: number
    readonly message: string
  }>
}

/** Longest single review interval accepted, so an idle window cannot inflate effort figures. */
export const MAX_RECORDED_ELAPSED_MS = 4 * 60 * 60 * 1000

export function formatDuration(ms: number): string {
  const totalSeconds = Math.round(ms / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  return hours > 0
    ? `${hours}h ${minutes}m`
    : minutes > 0
      ? `${minutes}m ${seconds}s`
      : `${seconds}s`
}

export const sha256Hex = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex')

export interface PersistedReviewOwnerSnapshot {
  readonly sourceDirReal: string
  readonly outputDirReal: string
  readonly inputDigests: ReadonlyArray<{
    readonly documentId: string
    readonly role: string
    readonly sha256: string
    readonly parseStatus: string
  }>
  readonly findings: readonly ReviewableFinding[]
  readonly events: readonly VerifiableReviewEventRecord[]
}

export interface EncryptedEvidenceEnvelope {
  readonly cipher: 'aes-256-gcm'
  readonly kdf?: 'scrypt-n16384-r8-p1' | 'raw-key'
  readonly saltHex?: string
  readonly ivHex: string
  readonly authTagHex: string
  readonly ciphertextBase64: string
}

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 } as const

export function deriveEvidenceBundleKey(passphrase: string, salt16Bytes: Buffer): Buffer {
  const normalized = passphrase.normalize('NFKC')
  if (normalized.trim().length < 8) {
    throw new Error('Evidence bundle passphrase must be at least 8 characters.')
  }
  if (salt16Bytes.length !== 16) {
    throw new Error('Evidence bundle salt must be 16 bytes.')
  }
  return scryptSync(normalized, salt16Bytes, 32, SCRYPT_PARAMS)
}

function computeChainHash(
  payloadWithoutHash: Omit<VerifiableReviewEventRecord, 'eventHash'>
): string {
  const base = {
    sequence: payloadWithoutHash.sequence,
    eventType: payloadWithoutHash.eventType,
    findingId: payloadWithoutHash.findingId ?? null,
    action: payloadWithoutHash.action ?? null,
    actorAlias: payloadWithoutHash.actorAlias,
    recordedAtIso: payloadWithoutHash.recordedAtIso,
    prevEventHash: payloadWithoutHash.prevEventHash
  }
  // v1 events (sessions recorded before reason codes existed) keep their original preimage.
  const canonical =
    payloadWithoutHash.hashVersion === 2
      ? JSON.stringify({
          hashVersion: 2,
          ...base,
          reasonCode: payloadWithoutHash.reasonCode ?? null,
          rationaleSha256: payloadWithoutHash.rationaleSha256 ?? null,
          elapsedMs: payloadWithoutHash.elapsedMs ?? null
        })
      : JSON.stringify(base)
  return sha256Hex(canonical)
}

export function verifyReviewEventChain(events: readonly VerifiableReviewEventRecord[]): {
  readonly valid: boolean
  readonly brokenAtSequence?: number
} {
  let expectedPrev = '0'.repeat(64)
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i]
    if (ev.sequence !== i + 1 || ev.prevEventHash !== expectedPrev) {
      return { valid: false, brokenAtSequence: ev.sequence }
    }
    const recomputed = computeChainHash(ev)
    if (recomputed !== ev.eventHash) {
      return { valid: false, brokenAtSequence: ev.sequence }
    }
    expectedPrev = ev.eventHash
  }
  return { valid: true }
}

/**
 * Checks that each finding's stored decision matches the latest disposition event for it. For v2
 * events the reason code and rationale text are compared against the hashed values, so editing a
 * rationale in a saved session is detected.
 */
export function verifyFindingsMatchEvents(
  findings: readonly ReviewableFinding[],
  events: readonly VerifiableReviewEventRecord[]
): { readonly valid: boolean; readonly findingId?: string } {
  const latest = new Map<string, VerifiableReviewEventRecord>()
  for (const ev of events) {
    if (ev.eventType === 'HUMAN_DISPOSITION_RECORDED' && ev.findingId) latest.set(ev.findingId, ev)
  }
  for (const f of findings) {
    const ev = latest.get(f.findingId)
    if (!f.disposition) {
      if (ev) return { valid: false, findingId: f.findingId }
      continue
    }
    if (!ev || ev.action !== f.disposition) return { valid: false, findingId: f.findingId }
    if (ev.hashVersion === 2) {
      const rationaleSha = f.reviewerRationale ? sha256Hex(f.reviewerRationale) : undefined
      if ((ev.reasonCode ?? undefined) !== (f.reviewReasonCode ?? undefined)) {
        return { valid: false, findingId: f.findingId }
      }
      if ((ev.rationaleSha256 ?? undefined) !== rationaleSha) {
        return { valid: false, findingId: f.findingId }
      }
    }
  }
  return { valid: true }
}

function assertDisjointDirectories(sourceDirReal: string, outputDirReal: string): void {
  if (
    outputDirReal === sourceDirReal ||
    outputDirReal.startsWith(`${sourceDirReal}${sep}`) ||
    sourceDirReal.startsWith(`${outputDirReal}${sep}`)
  ) {
    throw new Error(
      'Output directory for QA 审阅报告 must be strictly disjoint from input source directory.'
    )
  }
}

export class HumanReviewSessionOwner {
  readonly #sourceDirReal: string
  readonly #outputDirReal: string
  readonly #findings = new Map<string, ReviewableFinding>()
  readonly #events: VerifiableReviewEventRecord[] = []
  readonly #inputDigests: ReadonlyArray<{
    documentId: string
    role: string
    sha256: string
    parseStatus: string
  }>

  constructor(options: {
    sourceDir: string
    outputDir: string
    actorAlias: string
    inputDigests: ReadonlyArray<{
      documentId: string
      role: string
      sha256: string
      parseStatus: string
    }>
    initialFindings: readonly ReviewableFinding[]
    restoredEvents?: readonly VerifiableReviewEventRecord[]
  }) {
    mkdirSync(options.outputDir, { recursive: true })
    this.#sourceDirReal = realpathSync(resolve(options.sourceDir))
    this.#outputDirReal = realpathSync(resolve(options.outputDir))
    assertDisjointDirectories(this.#sourceDirReal, this.#outputDirReal)
    this.#inputDigests = options.inputDigests
    for (const f of options.initialFindings) {
      this.#findings.set(f.findingId, { ...f })
    }

    if (options.restoredEvents) {
      if (options.restoredEvents.length === 0) {
        throw new Error('Restored review session must contain at least one event record.')
      }
      const chainCheck = verifyReviewEventChain(options.restoredEvents)
      if (!chainCheck.valid) {
        throw new Error(
          `Tampered review event chain detected at sequence ${chainCheck.brokenAtSequence ?? 'unknown'}.`
        )
      }
      const decisionCheck = verifyFindingsMatchEvents(
        options.initialFindings,
        options.restoredEvents
      )
      if (!decisionCheck.valid) {
        throw new Error(
          `Review decision for ${decisionCheck.findingId ?? 'unknown finding'} does not match the recorded event chain.`
        )
      }
      this.#events.push(...options.restoredEvents)
    } else {
      this.#appendEvent({
        eventType: 'SESSION_INITIALIZED',
        actorAlias: options.actorAlias
      })
    }
  }

  static fromPersistedSnapshot(snapshot: PersistedReviewOwnerSnapshot): HumanReviewSessionOwner {
    return new HumanReviewSessionOwner({
      sourceDir: snapshot.sourceDirReal,
      outputDir: snapshot.outputDirReal,
      actorAlias: snapshot.events[0]?.actorAlias ?? 'restored.reviewer',
      inputDigests: snapshot.inputDigests,
      initialFindings: snapshot.findings,
      restoredEvents: snapshot.events
    })
  }

  toPersistedSnapshot(): PersistedReviewOwnerSnapshot {
    return {
      sourceDirReal: this.#sourceDirReal,
      outputDirReal: this.#outputDirReal,
      inputDigests: this.#inputDigests,
      findings: Array.from(this.#findings.values()),
      events: [...this.#events]
    }
  }

  recordDisposition(input: {
    findingId: string
    action: HumanDispositionAction
    reasonCode?: string
    rationale?: string
    actorAlias: string
    elapsedMs?: number
  }): ReviewableFinding {
    const target = this.#findings.get(input.findingId)
    if (!target) throw new Error(`Unknown findingId: ${input.findingId}`)

    const needsJustification =
      input.action === 'DISMISS_FALSE_POSITIVE' || input.action === 'DEFER_WITH_NOTE'
    if (needsJustification && (!input.rationale || input.rationale.trim().length < 5)) {
      throw new Error(
        `Action ${input.action} requires an explicit human reviewer rationale (>= 5 chars).`
      )
    }
    if (needsJustification && !input.reasonCode) {
      throw new Error(`Action ${input.action} requires a reason code.`)
    }
    if (!input.actorAlias.trim()) {
      throw new Error('A reviewer name is required to record a decision.')
    }
    const elapsedMs =
      input.elapsedMs === undefined
        ? undefined
        : Math.min(Math.max(0, Math.round(input.elapsedMs)), MAX_RECORDED_ELAPSED_MS)
    if (input.elapsedMs !== undefined && !Number.isFinite(input.elapsedMs)) {
      throw new Error('Review time must be a finite number of milliseconds.')
    }

    const rationale = input.rationale?.trim() || undefined
    target.disposition = input.action
    target.reviewerRationale = rationale
    target.reviewReasonCode = input.reasonCode
    target.reviewedBy = input.actorAlias
    target.reviewedAtIso = new Date().toISOString()
    target.reviewElapsedMs = (target.reviewElapsedMs ?? 0) + (elapsedMs ?? 0)
    target.reviewDecisionCount = (target.reviewDecisionCount ?? 0) + 1

    this.#appendEvent({
      eventType: 'HUMAN_DISPOSITION_RECORDED',
      findingId: input.findingId,
      action: input.action,
      reasonCode: input.reasonCode,
      rationaleSha256: rationale ? sha256Hex(rationale) : undefined,
      elapsedMs,
      actorAlias: input.actorAlias
    })
    return { ...target }
  }

  /** Sum of recorded review time across all findings, in milliseconds. */
  get totalReviewElapsedMs(): number {
    let total = 0
    for (const f of this.#findings.values()) total += f.reviewElapsedMs ?? 0
    return total
  }

  exportQaReviewReport(
    actorAlias: string,
    encryptionKeyOrPassphrase?: Buffer | { readonly passphrase: string },
    context: QaReportContext = {}
  ): {
    readonly markdownPath: string
    readonly jsonPath: string
    readonly csvPath: string
    readonly encryptedBundlePath?: string
    readonly keyDerivation?: 'scrypt-passphrase' | 'ephemeral-random'
  } {
    // Validate and derive key BEFORE appending QA_REPORT_EXPORTED so rejected passphrases never mutate the hash chain.
    let preparedCrypto:
      | {
          readonly key32Bytes: Buffer
          readonly saltHex?: string
          readonly kdf: 'scrypt-n16384-r8-p1' | 'raw-key'
          readonly keyDerivation: 'scrypt-passphrase' | 'ephemeral-random'
        }
      | undefined
    if (encryptionKeyOrPassphrase) {
      if (Buffer.isBuffer(encryptionKeyOrPassphrase)) {
        preparedCrypto = {
          key32Bytes: encryptionKeyOrPassphrase,
          kdf: 'raw-key',
          keyDerivation: 'ephemeral-random'
        }
      } else {
        const salt = randomBytes(16)
        preparedCrypto = {
          key32Bytes: deriveEvidenceBundleKey(encryptionKeyOrPassphrase.passphrase, salt),
          saltHex: salt.toString('hex'),
          kdf: 'scrypt-n16384-r8-p1',
          keyDerivation: 'scrypt-passphrase'
        }
      }
    }

    this.#appendEvent({ eventType: 'QA_REPORT_EXPORTED', actorAlias })

    const findingsList = Array.from(this.#findings.values())
    const parseWarnings = this.#inputDigests.filter((d) => d.parseStatus !== 'PARSED_CLEAN')
    const totalElapsedMs = this.totalReviewElapsedMs
    const decidedCount = findingsList.filter((f) => f.disposition).length
    const reviewSummary = summarizeReviewOutcomes(findingsList)
    const summaryText = reviewSummaryLines(reviewSummary)
    const coverage = context.ruleCoverage ?? []
    const diagnostics = context.parseDiagnostics ?? []
    const md = (text: string): string => text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
    const locatorOf = (a: NonNullable<ReviewableFinding['anchors']>[number]): string =>
      [
        a.documentRole,
        `p.${a.pageNumber}`,
        a.sectionHeading,
        a.tableId && a.cellRef ? `${a.tableId}:${a.cellRef}` : a.tableId
      ]
        .filter(Boolean)
        .join(' · ')

    const mdLines: string[] = [
      `# ClinArc QA 审阅报告`,
      ``,
      `> ${QA_REPORT_BANNER_ZH}`,
      ``,
      `- 生成时间：${new Date().toISOString()} | 导出人：${actorAlias}`,
      `- 规则包：${context.rulePackVersion ?? '-'} (SHA-256 \`${(context.rulePackSha256 ?? '').slice(0, 16)}\`) | 应用版本：${context.appVersion ?? '-'}`,
      `- 已裁决 ${decidedCount}/${findingsList.length} 项 | 记录审阅时长：${formatDuration(totalElapsedMs)}`,
      ``,
      `## 审阅摘要`,
      ``,
      ...summaryText.overview.map((line) => `- ${line}`),
      ``,
      ...(summaryText.ruleRows.length === 0
        ? []
        : [
            `| ${summaryText.ruleHeader.join(' | ')} |`,
            `| ${summaryText.ruleHeader.map(() => '---').join(' | ')} |`,
            ...summaryText.ruleRows.map((row) => `| ${row.join(' | ')} |`),
            ``
          ]),
      `> ${summaryText.note}`,
      ``,
      `## 1. 解析覆盖率与盲区置顶警示`,
      ...(parseWarnings.length === 0
        ? [`- 全部输入文档解析状态为 PARSED_CLEAN。`]
        : parseWarnings.map(
            (w) =>
              `- **未完全覆盖警告 [${w.parseStatus}]**：文档 \`${w.documentId}\` (${w.role}, SHA-256 \`${w.sha256.slice(0, 16)}...\`) 存在解析降级或失败，相关区域不可视为自动通过！`
          )),
      ...diagnostics.map(
        (d) =>
          `  - ${d.role} p.${d.startPage}${d.endPage !== d.startPage ? `–${d.endPage}` : ''} [${d.reasonCode}]：${md(d.message)}`
      ),
      ``,
      `## 2. 规则覆盖`,
      ...(coverage.length === 0
        ? [`- 无覆盖记录。`]
        : [
            `| 规则 | 状态 | 缺少文档 | 解析受限 | 结果数 |`,
            `| --- | --- | --- | --- | --- |`,
            ...coverage.map(
              (c) =>
                `| ${c.ruleId} | ${c.status} | ${c.missingRoles.join(', ') || '-'} | ${c.parseLimited ? '是' : '否'} | ${c.findingCount} |`
            )
          ]),
      ``,
      `## 3. 一致性预审结果与人工裁决明细`,
      ...findingsList.flatMap((f) => [
        `### [${f.state}] ${f.ruleId} (${f.findingId})`,
        ``,
        `- 摘要：${md(f.summary)}`,
        `- 裁决：\`${f.disposition ?? 'PENDING'}\`${f.reviewReasonCode ? ` · 原因代码 \`${f.reviewReasonCode}\`` : ''}${f.reviewedBy ? ` · ${f.reviewedBy} @ ${f.reviewedAtIso ?? ''}` : ''}${f.reviewElapsedMs ? ` · 审阅时长 ${formatDuration(f.reviewElapsedMs)}` : ''}`,
        ...(f.reviewerRationale ? [`- 理由：${md(f.reviewerRationale)}`] : []),
        ...(f.anchors ?? []).map((a) => `- 来源（${locatorOf(a)}）：“${md(a.verbatimQuote)}”`),
        ``
      ]),
      `## 4. 可验证的审阅事件记录摘要`,
      `- 事件总数：${this.#events.length} | 链尾哈希：\`${this.#events.at(-1)?.eventHash ?? ''}\``
    ]

    const markdownPath = join(this.#outputDirReal, 'ClinArc_QA_Review_Report.md')
    const jsonPath = join(this.#outputDirReal, 'ClinArc_QA_Review_Report.json')
    const csvPath = join(this.#outputDirReal, 'ClinArc_QA_Review_Report.csv')

    const reportJson = JSON.stringify(
      {
        banner: QA_REPORT_BANNER_ZH,
        generatedAtIso: new Date().toISOString(),
        exportedBy: actorAlias,
        manifest: {
          appVersion: context.appVersion ?? null,
          rulePackVersion: context.rulePackVersion ?? null,
          rulePackSha256: context.rulePackSha256 ?? null
        },
        inputDigests: this.#inputDigests,
        parseBlindSpotCount: parseWarnings.length,
        parseDiagnostics: diagnostics,
        ruleCoverage: coverage,
        reviewEffort: {
          decidedCount,
          findingCount: findingsList.length,
          totalElapsedMs
        },
        reviewSummary,
        findings: findingsList,
        verifiableReviewEvents: this.#events
      },
      null,
      2
    )

    const csvCell = (value: string | number | undefined): string =>
      `"${String(value ?? '').replace(/"/g, '""')}"`
    const csvRows = [
      'findingId,ruleId,state,parseStatus,disposition,reasonCode,reviewerRationale,reviewedBy,reviewedAtIso,reviewElapsedSeconds,locators,verbatimQuotes',
      ...findingsList.map((f) =>
        [
          f.findingId,
          f.ruleId,
          f.state,
          f.parseStatus,
          f.disposition ?? 'PENDING',
          f.reviewReasonCode,
          f.reviewerRationale,
          f.reviewedBy,
          f.reviewedAtIso,
          f.reviewElapsedMs !== undefined ? Math.round(f.reviewElapsedMs / 1000) : '',
          (f.anchors ?? []).map(locatorOf).join(' | '),
          (f.anchors?.map((a) => a.verbatimQuote) ?? f.verbatimQuotes).join(' | ')
        ]
          .map(csvCell)
          .join(',')
      )
    ].join('\r\n')

    writeFileSync(markdownPath, mdLines.join('\n'), 'utf8')
    writeFileSync(jsonPath, reportJson, 'utf8')
    writeFileSync(csvPath, `\uFEFF${csvRows}\r\n`, 'utf8')

    let encryptedBundlePath: string | undefined
    let keyDerivation: 'scrypt-passphrase' | 'ephemeral-random' | undefined
    if (preparedCrypto) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', preparedCrypto.key32Bytes, iv)
      const encrypted = Buffer.concat([cipher.update(reportJson, 'utf8'), cipher.final()])
      const tag = cipher.getAuthTag()
      encryptedBundlePath = join(this.#outputDirReal, 'ClinArc_Evidence_Bundle.enc.json')
      keyDerivation = preparedCrypto.keyDerivation
      const envelope: EncryptedEvidenceEnvelope = {
        cipher: 'aes-256-gcm',
        kdf: preparedCrypto.kdf,
        ...(preparedCrypto.saltHex ? { saltHex: preparedCrypto.saltHex } : {}),
        ivHex: iv.toString('hex'),
        authTagHex: tag.toString('hex'),
        ciphertextBase64: encrypted.toString('base64')
      }
      writeFileSync(encryptedBundlePath, JSON.stringify(envelope, null, 2), 'utf8')
    }

    return { markdownPath, jsonPath, csvPath, encryptedBundlePath, keyDerivation }
  }

  get events(): readonly VerifiableReviewEventRecord[] {
    return [...this.#events]
  }

  #appendEvent(input: {
    eventType: VerifiableReviewEventRecord['eventType']
    findingId?: string
    action?: HumanDispositionAction
    reasonCode?: string
    rationaleSha256?: string
    elapsedMs?: number
    actorAlias: string
  }): void {
    const prevEventHash = this.#events.at(-1)?.eventHash ?? '0'.repeat(64)
    const partial: Omit<VerifiableReviewEventRecord, 'eventHash'> = {
      hashVersion: 2,
      sequence: this.#events.length + 1,
      eventType: input.eventType,
      ...(input.findingId !== undefined ? { findingId: input.findingId } : {}),
      ...(input.action !== undefined ? { action: input.action } : {}),
      ...(input.reasonCode !== undefined ? { reasonCode: input.reasonCode } : {}),
      ...(input.rationaleSha256 !== undefined ? { rationaleSha256: input.rationaleSha256 } : {}),
      ...(input.elapsedMs !== undefined ? { elapsedMs: input.elapsedMs } : {}),
      actorAlias: input.actorAlias,
      recordedAtIso: new Date().toISOString(),
      prevEventHash
    }
    const eventHash = computeChainHash(partial)
    this.#events.push({ ...partial, eventHash })
  }
}

export function decryptEvidenceBundle(
  bundleRawJson: string,
  keyOrPassphrase: Buffer | string
): string {
  const parsed = JSON.parse(bundleRawJson) as EncryptedEvidenceEnvelope
  let key32Bytes: Buffer
  if (typeof keyOrPassphrase === 'string') {
    if (!parsed.saltHex) {
      throw new Error('This evidence bundle was not encrypted with a passphrase salt.')
    }
    key32Bytes = deriveEvidenceBundleKey(keyOrPassphrase, Buffer.from(parsed.saltHex, 'hex'))
  } else {
    key32Bytes = keyOrPassphrase
  }

  const decipher = createDecipheriv('aes-256-gcm', key32Bytes, Buffer.from(parsed.ivHex, 'hex'))
  decipher.setAuthTag(Buffer.from(parsed.authTagHex, 'hex'))
  const out = Buffer.concat([
    decipher.update(Buffer.from(parsed.ciphertextBase64, 'base64')),
    decipher.final()
  ])
  return out.toString('utf8')
}

export function verifyEncryptedEvidenceBundleWithPassphrase(
  bundlePath: string,
  passphrase: string
): {
  readonly valid: boolean
  readonly bundlePath: string
  readonly eventCount: number
  readonly latestEventHash: string
  readonly findingCount: number
  readonly parseBlindSpotCount: number
  readonly kdf: string
  readonly failureReason?: string
} {
  try {
    const raw = readFileSync(bundlePath, 'utf8')
    const envelope = JSON.parse(raw) as EncryptedEvidenceEnvelope
    const plaintext = decryptEvidenceBundle(raw, passphrase)
    const report = JSON.parse(plaintext) as {
      findings?: unknown[]
      parseBlindSpotCount?: number
      verifiableReviewEvents?: VerifiableReviewEventRecord[]
    }
    const events = report.verifiableReviewEvents ?? []
    const chainCheck = verifyReviewEventChain(events)
    if (!chainCheck.valid) {
      return {
        valid: false,
        bundlePath,
        eventCount: events.length,
        latestEventHash: events.at(-1)?.eventHash ?? '',
        findingCount: Array.isArray(report.findings) ? report.findings.length : 0,
        parseBlindSpotCount: report.parseBlindSpotCount ?? 0,
        kdf: envelope.kdf ?? 'unknown',
        failureReason: `HASH_CHAIN_BROKEN_AT_SEQ_${chainCheck.brokenAtSequence ?? 0}`
      }
    }
    return {
      valid: true,
      bundlePath,
      eventCount: events.length,
      latestEventHash: events.at(-1)?.eventHash ?? '',
      findingCount: Array.isArray(report.findings) ? report.findings.length : 0,
      parseBlindSpotCount: report.parseBlindSpotCount ?? 0,
      kdf: envelope.kdf ?? 'scrypt-n16384-r8-p1'
    }
  } catch (err) {
    return {
      valid: false,
      bundlePath,
      eventCount: 0,
      latestEventHash: '',
      findingCount: 0,
      parseBlindSpotCount: 0,
      kdf: 'scrypt-n16384-r8-p1',
      failureReason: err instanceof Error ? err.message : String(err)
    }
  }
}
