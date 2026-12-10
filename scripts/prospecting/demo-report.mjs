#!/usr/bin/env node
// Builds the ClinArc QA report for the fictional ARC-DEMO-01 study in docs/clinarc/demo-study.
// The documents are invented and contain deliberately inserted inconsistencies, so the report
// can be shown to prospects as a demonstration without using any sponsor's documents.
//
//   node scripts/prospecting/demo-report.mjs --out ../clinarc-demo
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { ClinArcMainCoordinator } from '../../src/main/clinarc/ipc-handlers.ts'

export const DEMO_DIR = resolve(import.meta.dirname, '../../docs/clinarc/demo-study')
export const DEMO_SOURCES = [
  { documentId: 'ARC-DEMO-01-PROTOCOL', role: 'PROTOCOL', file: 'ARC-DEMO-01_Protocol.md' },
  { documentId: 'ARC-DEMO-01-SOA', role: 'SOA', file: 'ARC-DEMO-01_SoA.csv' },
  { documentId: 'ARC-DEMO-01-ICF', role: 'ICF', file: 'ARC-DEMO-01_ICF.md' }
]

/** Runs the pre-check on the demo study and returns the review snapshot. */
export function runDemoPreCheck(outputDir) {
  const coordinator = new ClinArcMainCoordinator({
    sessionIndexDir: mkdtempSync(join(tmpdir(), 'clinarc-demo-')),
    rulePackPath: resolve(
      import.meta.dirname,
      '../../resources/clinarc-rules/core-consistency-v1.json'
    )
  })
  const snapshot = coordinator.runPreCheck({
    sessionId: 'ARC-DEMO-01',
    outputDir,
    actorAlias: 'ClinArc demo',
    sources: DEMO_SOURCES.map((s) => ({
      documentId: s.documentId,
      role: s.role,
      filePath: join(DEMO_DIR, s.file)
    }))
  })
  return { coordinator, snapshot }
}

async function main() {
  const i = process.argv.indexOf('--out')
  const outputDir = resolve(i >= 0 ? process.argv[i + 1] : '../clinarc-demo')
  const { coordinator, snapshot } = runDemoPreCheck(outputDir)
  const exported = coordinator.exportQaReport({
    sessionId: snapshot.sessionId,
    actorAlias: 'ClinArc demo'
  })
  for (const f of snapshot.findings) {
    console.log(`${f.state.padEnd(24)} ${f.ruleId.padEnd(24)} ${f.summary}`)
  }
  console.log(`\nReport: ${exported.outputDir}`)
  await coordinator.dispose()
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
