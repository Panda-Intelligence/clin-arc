import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CLINARC_DECISION_OUTCOME_CODES,
  type ClinArcPreCheckSnapshot
} from '../../../shared/clinarc/ipc-contract.ts'
import {
  MinimalCloudEventPayloadSchema,
  type MinimalCloudEventPayload
} from '../../../shared/clinarc/contracts.ts'
import { validateMinimalCloudEventPayload } from '../../../shared/clinarc/runtime-validators.ts'
import {
  DECISION_OUTCOME_CODES,
  validateMinimalTelemetryAtIngress
} from '../../../../cloud-control-plane/src/control-plane-core.ts'
import { ClinArcMainCoordinator } from '../ipc-handlers.ts'

const decision = (
  status: string,
  extra: Record<string, unknown> = {}
): Record<string, unknown> => ({
  schemaVersion: 1,
  eventType: 'DECISION_COUNTER',
  ruleId: 'CA-ELIGIBILITY-005',
  status,
  versionId: '1.1.0',
  ...extra
})

const validators: Array<[string, (event: unknown) => boolean]> = [
  ['zod schema', (e) => MinimalCloudEventPayloadSchema.safeParse(e).success],
  ['runtime validator', (e) => validateMinimalCloudEventPayload(e).ok],
  ['control-plane ingress', (e) => validateMinimalTelemetryAtIngress(e).ok]
]

test('Decision outcome codes are the same on the desktop and the control plane', () => {
  assert.deepEqual([...DECISION_OUTCOME_CODES].sort(), [...CLINARC_DECISION_OUTCOME_CODES].sort())
  for (const code of CLINARC_DECISION_OUTCOME_CODES) assert.match(code, /^[A-Z0-9_.-]{1,64}$/)
})

test('Every validator accepts decision counters and rejects text, extra fields and mismatches', () => {
  for (const [name, ok] of validators) {
    assert.ok(ok(decision('DISMISS_FALSE_POSITIVE.EXTRACTION_ERROR')), name)
    assert.ok(ok(decision('ACCEPT_CONFLICT')), name)
    assert.ok(!ok(decision('Same criterion, reworded')), `${name}: free text`)
    assert.ok(
      !ok(decision('ACCEPT_CONFLICT.EQUIVALENT_WORDING')),
      `${name}: reason of another action`
    )
    assert.ok(!ok(decision('ACCEPT_CONFLICT', { rationale: 'x' })), `${name}: extra field`)
    assert.ok(!ok(decision('ACCEPT_CONFLICT', { ruleId: undefined })), `${name}: no rule`)
    assert.ok(
      !ok({ ...decision('ACCEPT_CONFLICT'), eventType: 'RULE_STATUS_COUNTER' }),
      `${name}: decision code as a rule result`
    )
    assert.ok(!ok(decision('CONFLICT')), `${name}: rule result as a decision`)
  }
})

test('Recording a decision counts its rule and outcome, never the note or document', () => {
  const root = mkdtempSync(join(tmpdir(), 'clinarc-decision-counter-'))
  try {
    const demo = (name: string): string =>
      join(import.meta.dirname, '../../../../docs/clinarc/demo-study', name)
    const sent: MinimalCloudEventPayload[] = []
    const coordinator = new ClinArcMainCoordinator({
      sessionIndexDir: join(root, 'index'),
      eventSink: (event) => sent.push(event)
    })
    const snapshot: ClinArcPreCheckSnapshot = coordinator.runPreCheck({
      sessionId: 'DECISION-1',
      outputDir: join(root, 'out'),
      actorAlias: 'reviewer.1',
      sources: [
        { documentId: 'P', role: 'PROTOCOL', filePath: demo('ARC-DEMO-01_Protocol.md') },
        { documentId: 'S', role: 'SOA', filePath: demo('ARC-DEMO-01_SoA.csv') },
        { documentId: 'I', role: 'ICF', filePath: demo('ARC-DEMO-01_ICF.md') }
      ]
    })
    const finding = snapshot.findings.find((f) => f.state === 'CONFLICT')
    assert.ok(finding, 'the fixture raises a conflict')
    sent.length = 0

    coordinator.recordDisposition({
      sessionId: 'DECISION-1',
      findingId: finding.findingId,
      action: 'DISMISS_FALSE_POSITIVE',
      reasonCode: 'EQUIVALENT_WORDING',
      rationale: 'Secret note about the biopsy wording',
      actorAlias: 'reviewer.1',
      elapsedMs: 4200
    })

    assert.equal(sent.length, 1)
    assert.ok(MinimalCloudEventPayloadSchema.safeParse(sent[0]).success)
    assert.equal(sent[0].eventType, 'DECISION_COUNTER')
    assert.equal(sent[0].ruleId, finding.ruleId)
    assert.equal(sent[0].status, 'DISMISS_FALSE_POSITIVE.EQUIVALENT_WORDING')
    const wire = JSON.stringify(sent)
    for (const leak of [
      'Secret',
      'biopsy',
      'reviewer',
      'ARC-DEMO',
      'demo-study',
      finding.findingId
    ]) {
      assert.ok(!wire.includes(leak), `counter carries ${leak}`)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
