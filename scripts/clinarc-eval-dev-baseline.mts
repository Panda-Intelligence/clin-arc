import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  evaluateConsistencyBundle,
  loadVersionedRulePack
} from '../src/main/clinarc/rules/tristate-engine.ts'

const packInfo = loadVersionedRulePack(
  join(process.cwd(), 'resources/clinarc-rules/core-consistency-v1.json')
)

const devStudies = [
  {
    fixtureId: 'DEV-ONC-001',
    studyFamily: 'PMC-CCBY-ONC-2024-A',
    docs: [
      {
        documentId: 'DEV-ONC-001-PROTO',
        role: 'PROTOCOL' as const,
        parseStatus: 'PARSED_CLEAN' as const,
        facts: [
          {
            key: 'visit_c1d15',
            visitLabel: 'C1D15',
            anchorEvent: 'CYCLE_START',
            nominalOffset: 15,
            windowLower: -1,
            windowUpper: 1,
            unit: 'DAYS',
            parseStatus: 'PARSED_CLEAN' as const,
            evidence: {
              documentId: 'DEV-ONC-001-PROTO',
              documentRole: 'PROTOCOL' as const,
              versionId: 'v1.0',
              sha256: '1'.repeat(64),
              pageNumber: 12,
              verbatimQuote: 'Cycle 1 Day 15 (±1 day)',
              footnoteMarkers: []
            }
          }
        ]
      },
      {
        documentId: 'DEV-ONC-001-SOA',
        role: 'SOA' as const,
        parseStatus: 'PARSED_CLEAN' as const,
        facts: [
          {
            key: 'visit_c1d15',
            visitLabel: 'C1D15',
            anchorEvent: 'CYCLE_START',
            nominalOffset: 15,
            windowLower: -3,
            windowUpper: 3,
            unit: 'DAYS',
            parseStatus: 'PARSED_CLEAN' as const,
            evidence: {
              documentId: 'DEV-ONC-001-SOA',
              documentRole: 'SOA' as const,
              versionId: 'v1.0',
              sha256: '2'.repeat(64),
              pageNumber: 22,
              verbatimQuote: 'C1D15 (±3 days)',
              footnoteMarkers: []
            }
          }
        ]
      },
      {
        documentId: 'DEV-ONC-001-ICF',
        role: 'ICF' as const,
        parseStatus: 'PARSED_CLEAN' as const,
        facts: []
      }
    ]
  },
  {
    fixtureId: 'DEV-IMM-002',
    studyFamily: 'PMC-CCBY-IMM-2024-B',
    docs: [
      {
        documentId: 'DEV-IMM-002-PROTO',
        role: 'PROTOCOL' as const,
        parseStatus: 'PARSED_CLEAN' as const,
        facts: [
          {
            key: 'pk_draw',
            isConditional: false,
            parseStatus: 'PARSED_CLEAN' as const,
            evidence: {
              documentId: 'DEV-IMM-002-PROTO',
              documentRole: 'PROTOCOL' as const,
              versionId: 'v1.0',
              sha256: '3'.repeat(64),
              pageNumber: 18,
              verbatimQuote: 'PK blood draw collected for all enrolled participants.',
              footnoteMarkers: []
            }
          }
        ]
      },
      {
        documentId: 'DEV-IMM-002-SOA',
        role: 'SOA' as const,
        parseStatus: 'PARSED_CLEAN' as const,
        facts: [
          {
            key: 'pk_draw',
            isConditional: true,
            parseStatus: 'PARSED_CLEAN' as const,
            evidence: {
              documentId: 'DEV-IMM-002-SOA',
              documentRole: 'SOA' as const,
              versionId: 'v1.0',
              sha256: '4'.repeat(64),
              pageNumber: 30,
              verbatimQuote: 'PK Draw: X* (*First 20 participants only)',
              footnoteMarkers: ['*']
            }
          }
        ]
      }
    ]
  },
  {
    fixtureId: 'DEV-CAR-003',
    studyFamily: 'PMC-CC0-CAR-2025-C',
    docs: [
      {
        documentId: 'DEV-CAR-003-PROTO',
        role: 'PROTOCOL' as const,
        parseStatus: 'PARSED_CLEAN' as const,
        facts: []
      },
      {
        documentId: 'DEV-CAR-003-SOA',
        role: 'SOA' as const,
        parseStatus: 'PARSE_DEGRADED' as const,
        facts: []
      }
    ]
  }
]

const ledger = JSON.parse(
  readFileSync(join(process.cwd(), 'docs/clinarc/license-ledger.json'), 'utf8')
)
const allowedDevIds = new Set(
  ledger.fixturePartitions.dev.map((x: { fixtureId: string }) => x.fixtureId)
)

const lines = [
  '# ClinArc Week 2 Dev Baseline Diagnostic Report',
  '',
  `- Rule Pack: \`${packInfo.pack.packId}@${packInfo.pack.rulePackVersion}\` (\`${packInfo.sha256.slice(0, 16)}...\`)`,
  ''
]

for (const study of devStudies) {
  if (!allowedDevIds.has(study.fixtureId)) {
    throw new Error(`Unregistered dev fixture: ${study.fixtureId}`)
  }
  const findings = evaluateConsistencyBundle(packInfo, study.docs)
  lines.push(`## ${study.fixtureId} (${study.studyFamily})`)
  for (const f of findings) {
    lines.push(`- **[${f.state}]** \`${f.ruleId}\`: ${f.summary}`)
  }
  lines.push('')
}

mkdirSync(join(process.cwd(), 'docs/clinarc'), { recursive: true })
writeFileSync(
  join(process.cwd(), 'docs/clinarc/w2-dev-baseline-report.md'),
  lines.join('\n'),
  'utf8'
)
console.log('Generated docs/clinarc/w2-dev-baseline-report.md successfully.')
