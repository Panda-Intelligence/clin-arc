// Review outcome summary for QA reports: what the pre-check raised and how the reviewers decided.
// It describes the decisions recorded in one session. It is not an accuracy estimate.

import type { ReviewableFinding } from './review-session-and-export.ts'

export interface RuleOutcomeRow {
  readonly ruleId: string
  readonly findings: number
  readonly confirmed: number
  readonly verifiedConsistent: number
  readonly dismissed: number
  readonly deferred: number
  readonly pending: number
}

export interface ReviewOutcomeSummary {
  readonly findingCount: number
  readonly byState: {
    readonly CONFLICT: number
    readonly NEEDS_HUMAN_VERIFICATION: number
    readonly INSUFFICIENT_EVIDENCE: number
  }
  /** Conflicts accepted, and verifications that found an inconsistency. */
  readonly confirmed: number
  /** Verifications that found the documents consistent. */
  readonly verifiedConsistent: number
  readonly dismissed: number
  /** Dismissals by structured reason code; `UNSPECIFIED` when none was recorded. */
  readonly dismissedByReason: Readonly<Record<string, number>>
  readonly deferred: number
  readonly pending: number
  /** confirmed / (confirmed + dismissed); null when nothing was confirmed or dismissed. */
  readonly confirmedShare: number | null
  readonly totalReviewMs: number
  /** Median recorded review time of decided findings; null when none has a time. */
  readonly medianReviewMsPerDecidedFinding: number | null
  readonly byRule: readonly RuleOutcomeRow[]
}

type Outcome = 'confirmed' | 'verifiedConsistent' | 'dismissed' | 'deferred' | 'pending'

const outcomeOf = (f: ReviewableFinding): Outcome => {
  switch (f.disposition) {
    case 'ACCEPT_CONFLICT':
      return 'confirmed'
    case 'RESOLVE_VERIFICATION':
      return f.reviewReasonCode === 'VERIFIED_INCONSISTENT' ? 'confirmed' : 'verifiedConsistent'
    case 'DISMISS_FALSE_POSITIVE':
      return 'dismissed'
    case 'DEFER_WITH_NOTE':
      return 'deferred'
    default:
      return 'pending'
  }
}

const median = (values: readonly number[]): number | null => {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2)
}

export function summarizeReviewOutcomes(
  findings: readonly ReviewableFinding[]
): ReviewOutcomeSummary {
  const totals: Record<Outcome, number> = {
    confirmed: 0,
    verifiedConsistent: 0,
    dismissed: 0,
    deferred: 0,
    pending: 0
  }
  const byState = { CONFLICT: 0, NEEDS_HUMAN_VERIFICATION: 0, INSUFFICIENT_EVIDENCE: 0 }
  const dismissedByReason: Record<string, number> = {}
  const rules = new Map<string, Record<Outcome | 'findings', number>>()
  const decidedTimes: number[] = []
  let totalReviewMs = 0

  for (const f of findings) {
    const outcome = outcomeOf(f)
    totals[outcome] += 1
    byState[f.state] += 1
    if (outcome === 'dismissed') {
      const reason = f.reviewReasonCode ?? 'UNSPECIFIED'
      dismissedByReason[reason] = (dismissedByReason[reason] ?? 0) + 1
    }
    totalReviewMs += f.reviewElapsedMs ?? 0
    if (outcome !== 'pending' && f.reviewElapsedMs !== undefined)
      decidedTimes.push(f.reviewElapsedMs)
    const row = rules.get(f.ruleId) ?? {
      findings: 0,
      confirmed: 0,
      verifiedConsistent: 0,
      dismissed: 0,
      deferred: 0,
      pending: 0
    }
    row.findings += 1
    row[outcome] += 1
    rules.set(f.ruleId, row)
  }

  const judged = totals.confirmed + totals.dismissed
  return {
    findingCount: findings.length,
    byState,
    ...totals,
    dismissedByReason,
    confirmedShare: judged === 0 ? null : totals.confirmed / judged,
    totalReviewMs,
    medianReviewMsPerDecidedFinding: median(decidedTimes),
    byRule: [...rules.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([ruleId, row]) => ({ ruleId, ...row }))
  }
}

const percent = (share: number | null): string =>
  share === null ? '—' : `${Math.round(share * 100)}%`

const minutes = (ms: number | null): string => {
  if (ms === null) return '—'
  const totalSeconds = Math.round(ms / 1000)
  const m = Math.floor(totalSeconds / 60)
  const s = totalSeconds % 60
  return m > 0 ? `${m} 分 ${s} 秒` : `${s} 秒`
}

/** Plain-text lines shared by the Markdown and Word reports (Chinese, like the rest of them). */
export function reviewSummaryLines(summary: ReviewOutcomeSummary): {
  readonly overview: readonly string[]
  readonly ruleHeader: readonly string[]
  readonly ruleRows: ReadonlyArray<readonly string[]>
  readonly note: string
} {
  const reasons = Object.entries(summary.dismissedByReason)
    .sort(([, a], [, b]) => b - a)
    .map(([reason, n]) => `${reason} ${n}`)
    .join('，')
  return {
    overview: [
      `预审发现 ${summary.findingCount} 项：冲突 ${summary.byState.CONFLICT}，需人工核实 ${summary.byState.NEEDS_HUMAN_VERIFICATION}，证据不足 ${summary.byState.INSUFFICIENT_EVIDENCE}。`,
      `人工裁决：确认为问题 ${summary.confirmed}，核实一致 ${summary.verifiedConsistent}，判为误报 ${summary.dismissed}${reasons ? `（${reasons}）` : ''}，暂缓 ${summary.deferred}，待裁决 ${summary.pending}。`,
      `已判定的发现中确认为问题的比例：${percent(summary.confirmedShare)}（确认 ÷（确认 + 误报））。`,
      `记录审阅时长共 ${minutes(summary.totalReviewMs)}；每项已裁决发现的审阅时长中位数 ${minutes(summary.medianReviewMsPerDecidedFinding)}。`
    ],
    ruleHeader: ['规则', '发现', '确认', '核实一致', '误报', '暂缓', '待裁决'],
    ruleRows: summary.byRule.map((r) => [
      r.ruleId,
      String(r.findings),
      String(r.confirmed),
      String(r.verifiedConsistent),
      String(r.dismissed),
      String(r.deferred),
      String(r.pending)
    ]),
    note: '本摘要仅统计本次会话中记录的人工裁决，不代表规则的总体准确率。'
  }
}
