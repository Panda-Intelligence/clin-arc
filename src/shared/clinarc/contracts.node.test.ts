import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CLINARC_PRODUCT_NAME,
  CLINARC_TERMINOLOGY,
  canEvaluateDocumentAsPass,
  validateClinArcCopyCompliance,
  validateMinimalCloudEventPayload,
  validateTriStateFinding
} from './runtime-validators.ts'

test('ClinArc product identity & compliance copy guard blocks forbidden suffixes and claims', () => {
  assert.equal(CLINARC_PRODUCT_NAME, 'ClinArc')
  assert.equal(CLINARC_TERMINOLOGY.preReviewModeZh, '本地方案一致性预审')
  assert.equal(CLINARC_TERMINOLOGY.qaReportNameZh, 'QA 审阅报告')
  assert.equal(CLINARC_TERMINOLOGY.eventLogNameZh, '可验证的审阅事件记录')

  const valid = validateClinArcCopyCompliance(
    'ClinArc 提供本地方案一致性预审，导出 QA 审阅报告与可验证的审阅事件记录。'
  )
  assert.equal(valid.ok, true)

  for (const bad of [
    'ClinArc Copilot helps review protocols',
    'ClinArc AI Assistant',
    'FDA 21 CFR Part 11 certified audit trail',
    '底层采用不可篡改 WORM 存储',
    '一键自动生成 CSR 临床研究报告',
    '开启本地隐私预审模式'
  ]) {
    const res = validateClinArcCopyCompliance(bad)
    assert.equal(res.ok, false, `Expected "${bad}" to be rejected`)
  }
})

test('Tri-state finding & parse status invariants never allow silent pass on parse failure', () => {
  assert.equal(canEvaluateDocumentAsPass('PARSED_CLEAN'), true)
  assert.equal(canEvaluateDocumentAsPass('PARSE_DEGRADED'), false)
  assert.equal(canEvaluateDocumentAsPass('PARSE_FAILED'), false)

  const okFinding = validateTriStateFinding({
    findingId: 'F-001',
    ruleId: 'CA-VISIT-WINDOW-001',
    state: 'CONFLICT',
    parseStatus: 'PARSED_CLEAN',
    evidenceQuotes: ['Visit 2 occurs on Day 14 ± 2 days.']
  })
  assert.equal(okFinding.ok, true)

  const illegalPass = validateTriStateFinding({
    findingId: 'F-002',
    ruleId: 'CA-VISIT-WINDOW-001',
    state: 'PASS',
    parseStatus: 'PARSED_CLEAN',
    evidenceQuotes: ['Day 14']
  })
  assert.equal(illegalPass.ok, false)
})

test('MinimalCloudEventPayload strictly enforces whitelisted bounded tokens and blocks path/text leaks', () => {
  const clean = validateMinimalCloudEventPayload({
    schemaVersion: 1,
    eventType: 'RULE_STATUS_COUNTER',
    ruleId: 'CA-VISIT-WINDOW-001',
    status: 'CONFLICT',
    versionId: 'RP-1.0.0'
  })
  assert.equal(clean.ok, true)

  const extraKey = validateMinimalCloudEventPayload({
    schemaVersion: 1,
    eventType: 'RULE_STATUS_COUNTER',
    status: 'OK',
    versionId: 'RP-1.0.0',
    verbatimQuote: 'Protocol secret text'
  })
  assert.equal(extraKey.ok, false)

  const pathLeak = validateMinimalCloudEventPayload({
    schemaVersion: 1,
    eventType: 'LICENSE_CHECK',
    status: 'OK',
    versionId: '/Users/alice/Protocol_v2.pdf'
  })
  assert.equal(pathLeak.ok, false)
})
