import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync, realpathSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'

// Master Plan v004 §3, §4.3, §6, §9.5:
// Human Review State Machine + Hash-Chained Verifiable Review Event Log + Non-CSR QA Review Report Exporter

export const QA_REPORT_BANNER_ZH =
  'ClinArc 本地方案一致性预审 · QA 审阅报告（非 CSR 临床研究报告，仅供人工审阅辅助，不声明 21 CFR Part 11 认证）' as const

export type HumanDispositionAction =
  | 'ACCEPT_CONFLICT'
  | 'DISMISS_FALSE_POSITIVE'
  | 'DEFER_WITH_NOTE'
  | 'RESOLVE_VERIFICATION'

export interface ReviewableFinding {
  readonly findingId: string
  readonly ruleId: string
  readonly state: 'CONFLICT' | 'NEEDS_HUMAN_VERIFICATION' | 'INSUFFICIENT_EVIDENCE'
  readonly parseStatus: 'PARSED_CLEAN' | 'PARSE_DEGRADED' | 'PARSE_FAILED'
  readonly summary: string
  readonly verbatimQuotes: readonly string[]
  disposition?: HumanDispositionAction
  reviewerRationale?: string
  reviewedBy?: string
  reviewedAtIso?: string
}

export interface VerifiableReviewEventRecord {
  readonly sequence: number
  readonly eventType:
    | 'SESSION_INITIALIZED'
    | 'HUMAN_DISPOSITION_RECORDED'
    | 'QA_REPORT_EXPORTED'
  readonly findingId?: string
  readonly action?: HumanDispositionAction
  readonly actorAlias: string
  readonly recordedAtIso: string
  readonly prevEventHash: string
  readonly eventHash: string
}

function computeChainHash(payloadWithoutHash: Omit<VerifiableReviewEventRecord, 'eventHash'>): string {
  const canonical = JSON.stringify({
    sequence: payloadWithoutHash.sequence,
    eventType: payloadWithoutHash.eventType,
    findingId: payloadWithoutHash.findingId ?? null,
    action: payloadWithoutHash.action ?? null,
    actorAlias: payloadWithoutHash.actorAlias,
    recordedAtIso: payloadWithoutHash.recordedAtIso,
    prevEventHash: payloadWithoutHash.prevEventHash
  })
  return createHash('sha256').update(canonical, 'utf8').digest('hex')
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

export class HumanReviewSessionOwner {
  readonly #sourceDirReal: string
  readonly #outputDirReal: string
  readonly #findings = new Map<string, ReviewableFinding>()
  readonly #events: VerifiableReviewEventRecord[] = []
  readonly #inputDigests: ReadonlyArray<{ documentId: string; role: string; sha256: string; parseStatus: string }>

  constructor(options: {
    sourceDir: string
    outputDir: string
    actorAlias: string
    inputDigests: ReadonlyArray<{ documentId: string; role: string; sha256: string; parseStatus: string }>
    initialFindings: readonly ReviewableFinding[]
  }) {
    mkdirSync(options.outputDir, { recursive: true })
    this.#sourceDirReal = realpathSync(resolve(options.sourceDir))
    this.#outputDirReal = realpathSync(resolve(options.outputDir))
    if (
      this.#outputDirReal === this.#sourceDirReal ||
      this.#outputDirReal.startsWith(`${this.#sourceDirReal}${sep}`) ||
      this.#sourceDirReal.startsWith(`${this.#outputDirReal}${sep}`)
    ) {
      throw new Error('Output directory for QA 审阅报告 must be strictly disjoint from input source directory.')
    }
    this.#inputDigests = options.inputDigests
    for (const f of options.initialFindings) {
      this.#findings.set(f.findingId, { ...f })
    }
    this.#appendEvent({
      eventType: 'SESSION_INITIALIZED',
      actorAlias: options.actorAlias
    })
  }

  recordDisposition(input: {
    findingId: string
    action: HumanDispositionAction
    rationale?: string
    actorAlias: string
  }): ReviewableFinding {
    const target = this.#findings.get(input.findingId)
    if (!target) throw new Error(`Unknown findingId: ${input.findingId}`)

    if (
      (input.action === 'DISMISS_FALSE_POSITIVE' || input.action === 'DEFER_WITH_NOTE') &&
      (!input.rationale || input.rationale.trim().length < 5)
    ) {
      throw new Error(`Action ${input.action} requires an explicit human reviewer rationale (>= 5 chars).`)
    }

    target.disposition = input.action
    target.reviewerRationale = input.rationale?.trim()
    target.reviewedBy = input.actorAlias
    target.reviewedAtIso = new Date().toISOString()

    this.#appendEvent({
      eventType: 'HUMAN_DISPOSITION_RECORDED',
      findingId: input.findingId,
      action: input.action,
      actorAlias: input.actorAlias
    })
    return { ...target }
  }

  exportQaReviewReport(actorAlias: string, encryptionKey32Bytes?: Buffer): {
    readonly markdownPath: string
    readonly jsonPath: string
    readonly csvPath: string
    readonly encryptedBundlePath?: string
  } {
    this.#appendEvent({ eventType: 'QA_REPORT_EXPORTED', actorAlias })

    const findingsList = Array.from(this.#findings.values())
    const parseWarnings = this.#inputDigests.filter((d) => d.parseStatus !== 'PARSED_CLEAN')

    const mdLines: string[] = [
      `# ClinArc QA 审阅报告`,
      ``,
      `> ${QA_REPORT_BANNER_ZH}`,
      ``,
      `## 1. 解析覆盖率与盲区置顶警示`,
      ...(parseWarnings.length === 0
        ? [`- 全部输入文档解析状态为 PARSED_CLEAN。`]
        : parseWarnings.map(
            (w) =>
              `- **未完全覆盖警告 [${w.parseStatus}]**：文档 \`${w.documentId}\` (${w.role}, SHA-256 \`${w.sha256.slice(0, 16)}...\`) 存在解析降级或失败，相关区域不可视为自动通过！`
          )),
      ``,
      `## 2. 一致性预审结果与人工裁决明细`,
      ...findingsList.map(
        (f) =>
          `- **[${f.state}] ${f.ruleId} (${f.findingId})**：${f.summary} | 裁决：\`${f.disposition ?? 'PENDING'}\`${f.reviewerRationale ? `（理由：${f.reviewerRationale}）` : ''}`
      ),
      ``,
      `## 3. 可验证的审阅事件记录摘要`,
      `- 事件总数：${this.#events.length} | 链尾哈希：\`${this.#events.at(-1)?.eventHash ?? ''}\``
    ]

    const markdownPath = join(this.#outputDirReal, 'ClinArc_QA_Review_Report.md')
    const jsonPath = join(this.#outputDirReal, 'ClinArc_QA_Review_Report.json')
    const csvPath = join(this.#outputDirReal, 'ClinArc_QA_Review_Report.csv')

    const reportJson = JSON.stringify(
      {
        banner: QA_REPORT_BANNER_ZH,
        generatedAtIso: new Date().toISOString(),
        inputDigests: this.#inputDigests,
        parseBlindSpotCount: parseWarnings.length,
        findings: findingsList,
        verifiableReviewEvents: this.#events
      },
      null,
      2
    )

    const csvRows = [
      'findingId,ruleId,state,parseStatus,disposition,reviewerRationale',
      ...findingsList.map(
        (f) =>
          `"${f.findingId}","${f.ruleId}","${f.state}","${f.parseStatus}","${f.disposition ?? 'PENDING'}","${(f.reviewerRationale ?? '').replace(/"/g, '""')}"`
      )
    ].join('\r\n')

    writeFileSync(markdownPath, mdLines.join('\n'), 'utf8')
    writeFileSync(jsonPath, reportJson, 'utf8')
    writeFileSync(csvPath, `\uFEFF${csvRows}\r\n`, 'utf8')

    let encryptedBundlePath: string | undefined
    if (encryptionKey32Bytes) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', encryptionKey32Bytes, iv)
      const encrypted = Buffer.concat([cipher.update(reportJson, 'utf8'), cipher.final()])
      const tag = cipher.getAuthTag()
      encryptedBundlePath = join(this.#outputDirReal, 'ClinArc_Evidence_Bundle.enc.json')
      writeFileSync(
        encryptedBundlePath,
        JSON.stringify({
          cipher: 'aes-256-gcm',
          ivHex: iv.toString('hex'),
          authTagHex: tag.toString('hex'),
          ciphertextBase64: encrypted.toString('base64')
        }),
        'utf8'
      )
    }

    return { markdownPath, jsonPath, csvPath, encryptedBundlePath }
  }

  get events(): readonly VerifiableReviewEventRecord[] {
    return [...this.#events]
  }

  #appendEvent(input: {
    eventType: VerifiableReviewEventRecord['eventType']
    findingId?: string
    action?: HumanDispositionAction
    actorAlias: string
  }): void {
    const prevEventHash = this.#events.at(-1)?.eventHash ?? '0'.repeat(64)
    const partial = {
      sequence: this.#events.length + 1,
      eventType: input.eventType,
      findingId: input.findingId,
      action: input.action,
      actorAlias: input.actorAlias,
      recordedAtIso: new Date().toISOString(),
      prevEventHash
    }
    const eventHash = computeChainHash(partial)
    this.#events.push({ ...partial, eventHash })
  }
}

export function decryptEvidenceBundle(bundleRawJson: string, key32Bytes: Buffer): string {
  const parsed = JSON.parse(bundleRawJson) as {
    ivHex: string
    authTagHex: string
    ciphertextBase64: string
  }
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key32Bytes,
    Buffer.from(parsed.ivHex, 'hex')
  )
  decipher.setAuthTag(Buffer.from(parsed.authTagHex, 'hex'))
  const out = Buffer.concat([
    decipher.update(Buffer.from(parsed.ciphertextBase64, 'base64')),
    decipher.final()
  ])
  return out.toString('utf8')
}
