import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createZipArchive, escapeXml } from '../parser/ooxml-zip.ts'
import {
  QA_REPORT_BANNER_ZH,
  type ReviewableFinding,
  type VerifiableReviewEventRecord
} from '../review/review-session-and-export.ts'

// Generates genuine OOXML .docx and .xlsx packages for "ClinArc QA 审阅报告" (non-CSR)

export function buildDocxBuffer(options: {
  title: string
  paragraphs: ReadonlyArray<{ heading?: boolean; text: string }>
  table?: { headers: readonly string[]; rows: readonly (readonly string[])[] }
  footnotes?: ReadonlyArray<{ id: number; text: string }>
}): Buffer {
  const fnRefsByPara = new Map<number, number>()
  const pXml = options.paragraphs
    .map((p, i) => {
      const style = p.heading ? '<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' : ''
      const fnXml = fnRefsByPara.has(i)
        ? `<w:r><w:footnoteReference w:id="${fnRefsByPara.get(i)}"/></w:r>`
        : ''
      return `<w:p>${style}<w:r><w:t xml:space="preserve">${escapeXml(p.text)}</w:t></w:r>${fnXml}</w:p>`
    })
    .join('')

  let tblXml = ''
  if (options.table) {
    const allRows = [options.table.headers, ...options.table.rows]
    tblXml = `<w:tbl>${allRows
      .map(
        (row) =>
          `<w:tr>${row
            .map(
              (cell) =>
                `<w:tc><w:p><w:r><w:t xml:space="preserve">${escapeXml(cell)}</w:t></w:r></w:p></w:tc>`
            )
            .join('')}</w:tr>`
      )
      .join('')}</w:tbl>`
  }

  const entries: Array<{ name: string; content: string }> = [
    {
      name: '[Content_Types].xml',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  ${options.footnotes?.length ? '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>' : ''}
</Types>`
    },
    {
      name: '_rels/.rels',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`
    },
    {
      name: 'word/document.xml',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${escapeXml(options.title)}</w:t></w:r></w:p>
    ${pXml}
    ${tblXml}
  </w:body>
</w:document>`
    }
  ]

  if (options.footnotes?.length) {
    entries.push({
      name: 'word/footnotes.xml',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  ${options.footnotes
    .map(
      (fn) =>
        `<w:footnote w:id="${fn.id}"><w:p><w:r><w:t xml:space="preserve">${escapeXml(fn.text)}</w:t></w:r></w:p></w:footnote>`
    )
    .join('')}
</w:footnotes>`
    })
  }

  return createZipArchive(entries)
}

interface XlsxSheet {
  readonly sheetName: string
  readonly rows: readonly (readonly string[])[]
}

export function buildXlsxBuffer(
  options: XlsxSheet & {
    readonly additionalSheets?: readonly XlsxSheet[]
  }
): Buffer {
  const sheets: readonly XlsxSheet[] = [options, ...(options.additionalSheets ?? [])]
  const sheetEntries = sheets.map((sheet, index) => ({
    name: `xl/worksheets/sheet${index + 1}.xml`,
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${sheet.rows
    .map(
      (row, rowIndex) =>
        `<row r="${rowIndex + 1}">${row
          .map(
            (cell) => `<c t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell)}</t></is></c>`
          )
          .join('')}</row>`
    )
    .join('')}</sheetData>
</worksheet>`
  }))

  return createZipArchive([
    {
      name: '[Content_Types].xml',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  ${sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('\n')}
</Types>`
    },
    {
      name: '_rels/.rels',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`
    },
    {
      name: 'xl/workbook.xml',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${sheets.map((sheet, index) => `<sheet name="${escapeXml(sheet.sheetName)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('')}</sheets>
</workbook>`
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${sheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join('\n')}
</Relationships>`
    },
    ...sheetEntries
  ])
}

const NOT_RECORDED = 'NOT_RECORDED'

interface ReportEvidence {
  readonly findingId: string
  readonly number: number
  readonly quote: string
  readonly source?: NonNullable<ReviewableFinding['sourceEvidence']>[number]
}

function reportEvidence(finding: ReviewableFinding): readonly ReportEvidence[] {
  const evidence: ReportEvidence[] = (finding.sourceEvidence ?? []).map((source, index) => ({
    findingId: finding.findingId,
    number: index + 1,
    quote: source.verbatimQuote,
    source
  }))
  // Old sessions may have quotes without structured provenance. Retain those quotes and
  // explicitly show the missing locator instead of inventing a page/document relationship.
  const locatedQuotes = new Set(evidence.map((entry) => entry.quote))
  for (const quote of finding.verbatimQuotes) {
    if (!locatedQuotes.has(quote)) {
      evidence.push({ findingId: finding.findingId, number: evidence.length + 1, quote })
    }
  }
  if (evidence.length === 0) {
    evidence.push({ findingId: finding.findingId, number: 1, quote: NOT_RECORDED })
  }
  return evidence
}

function evidenceSourceLabel(entry: ReportEvidence): string {
  const source = entry.source
  if (!source) return '来源定位未记录；不得将此引文视为已定位证据。'
  return [
    `Document ID: ${source.documentId}`,
    `Role: ${source.documentRole}`,
    `Imported revision: ${source.versionId}`,
    `SHA-256: ${source.sha256}`,
    `Page: ${source.pageNumber}`,
    `Section: ${source.sectionHeading ?? NOT_RECORDED}`,
    `Table: ${source.tableId ?? NOT_RECORDED}`,
    `Cell: ${source.cellRef ?? NOT_RECORDED}`,
    `Footnote markers: ${source.footnoteMarkers.join(', ') || 'NONE'}`,
    `Bounding box: ${source.bbox?.join(', ') ?? NOT_RECORDED}`
  ].join(' | ')
}

export function exportOoxmlQaReviewReports(options: {
  outputDir: string
  inputDigests: ReadonlyArray<{
    documentId: string
    role: string
    sha256: string
    parseStatus: string
  }>
  findings: readonly ReviewableFinding[]
  events: readonly VerifiableReviewEventRecord[]
}): { readonly docxPath: string; readonly xlsxPath: string } {
  const blindSpots = options.inputDigests.filter((input) => input.parseStatus !== 'PARSED_CLEAN')
  const generatedAtIso = new Date().toISOString()
  const evidence = options.findings.flatMap(reportEvidence)
  const coverageText =
    blindSpots.length === 0
      ? '全部输入文档解析状态为 PARSED_CLEAN；这不代表所有临床语义均已验证。'
      : `未完全覆盖警告：${blindSpots.length} 份输入存在解析盲区，不可视为自动通过。`
  const evidenceNotice =
    'NOT_RECORDED 表示当前会话未记录该信息；导入修订标识不自动代表方案作者版本；SHA-256 标识输入内容，不能用缺失值推断来源。'

  const docxBuf = buildDocxBuffer({
    title: 'ClinArc QA 审阅报告',
    paragraphs: [
      { text: QA_REPORT_BANNER_ZH },
      { text: `Generated at: ${generatedAtIso}` },
      { text: evidenceNotice },
      { heading: true, text: '1. 解析覆盖率与盲区警示' },
      { text: coverageText },
      ...blindSpots.map((input) => ({
        text: `未完全覆盖警告 [${input.parseStatus}]：${input.documentId} (${input.role})。`
      })),
      { heading: true, text: '2. 输入文档清单' },
      ...options.inputDigests.map((input) => ({
        text: `Document ID: ${input.documentId} | Role: ${input.role} | SHA-256: ${input.sha256} | Parse status: ${input.parseStatus}`
      })),
      { heading: true, text: '3. 一致性预审结果与人工裁决明细' },
      ...(options.findings.length === 0
        ? [{ text: '本次未产生发现；请同时查看解析覆盖范围与人工审阅要求。' }]
        : []),
      ...options.findings.flatMap((finding) => [
        { heading: true, text: `${finding.findingId} · ${finding.ruleId} · ${finding.state}` },
        { text: `Summary: ${finding.summary}` },
        { text: `Parse status: ${finding.parseStatus}` },
        { text: `Remediation guidance: ${finding.remediationGuidance ?? NOT_RECORDED}` },
        {
          text: `Rule pack version: ${finding.rulePackVersion ?? NOT_RECORDED} | Rule pack SHA-256: ${finding.rulePackSha256 ?? NOT_RECORDED}`
        },
        {
          text: `Disposition: ${finding.disposition ?? 'PENDING'} | Reviewer: ${finding.reviewedBy ?? NOT_RECORDED} | Reviewed at: ${finding.reviewedAtIso ?? NOT_RECORDED}`
        },
        { text: `Reviewer rationale: ${finding.reviewerRationale ?? NOT_RECORDED}` },
        ...reportEvidence(finding).flatMap((entry) => [
          { text: `Evidence ${entry.number}: ${entry.quote}` },
          { text: evidenceSourceLabel(entry) }
        ])
      ]),
      { heading: true, text: '4. 可验证的审阅事件记录' },
      {
        text: `事件总数：${options.events.length} | 链尾哈希：${options.events.at(-1)?.eventHash ?? NOT_RECORDED}`
      },
      ...options.events.map((event) => ({
        text: `Sequence: ${event.sequence} | Event: ${event.eventType} | Finding: ${event.findingId ?? 'N/A'} | Action: ${event.action ?? 'N/A'} | Actor: ${event.actorAlias} | At: ${event.recordedAtIso} | Previous hash: ${event.prevEventHash} | Event hash: ${event.eventHash}`
      }))
    ]
  })

  const xlsxBuf = buildXlsxBuffer({
    sheetName: 'QA_Review_Report',
    rows: [
      ['ClinArc QA 审阅报告'],
      [QA_REPORT_BANNER_ZH],
      ['GeneratedAtIso', generatedAtIso],
      ['ParseBlindSpotCount', String(blindSpots.length), coverageText],
      [evidenceNotice],
      [],
      [
        'FindingID',
        'RuleID',
        'State',
        'ParseStatus',
        'Summary',
        'RemediationGuidance',
        'RulePackVersion',
        'RulePackSHA256',
        'Disposition',
        'ReviewerRationale',
        'ReviewedBy',
        'ReviewedAtIso'
      ],
      ...options.findings.map((finding) => [
        finding.findingId,
        finding.ruleId,
        finding.state,
        finding.parseStatus,
        finding.summary,
        finding.remediationGuidance ?? NOT_RECORDED,
        finding.rulePackVersion ?? NOT_RECORDED,
        finding.rulePackSha256 ?? NOT_RECORDED,
        finding.disposition ?? 'PENDING',
        finding.reviewerRationale ?? NOT_RECORDED,
        finding.reviewedBy ?? NOT_RECORDED,
        finding.reviewedAtIso ?? NOT_RECORDED
      ])
    ],
    additionalSheets: [
      {
        sheetName: 'Evidence',
        rows: [
          [
            'FindingID',
            'EvidenceNumber',
            'LocatorStatus',
            'DocumentID',
            'DocumentRole',
            'ImportedRevisionID',
            'SHA256',
            'PageNumber',
            'SectionHeading',
            'TableID',
            'CellRef',
            'FootnoteMarkers',
            'BoundingBox',
            'VerbatimQuote'
          ],
          ...evidence.map((entry) => [
            entry.findingId,
            String(entry.number),
            entry.source ? 'RECORDED' : NOT_RECORDED,
            entry.source?.documentId ?? NOT_RECORDED,
            entry.source?.documentRole ?? NOT_RECORDED,
            entry.source?.versionId ?? NOT_RECORDED,
            entry.source?.sha256 ?? NOT_RECORDED,
            entry.source ? String(entry.source.pageNumber) : NOT_RECORDED,
            entry.source?.sectionHeading ?? NOT_RECORDED,
            entry.source?.tableId ?? NOT_RECORDED,
            entry.source?.cellRef ?? NOT_RECORDED,
            entry.source?.footnoteMarkers.join(', ') || (entry.source ? 'NONE' : NOT_RECORDED),
            entry.source?.bbox?.join(', ') ?? NOT_RECORDED,
            entry.quote
          ])
        ]
      },
      {
        sheetName: 'Input_Documents',
        rows: [
          ['DocumentID', 'Role', 'SHA256', 'ParseStatus', 'Coverage'],
          ...options.inputDigests.map((input) => [
            input.documentId,
            input.role,
            input.sha256,
            input.parseStatus,
            input.parseStatus === 'PARSED_CLEAN' ? 'PARSED_CLEAN' : 'INCOMPLETE_REVIEW_REQUIRED'
          ])
        ]
      },
      {
        sheetName: 'Review_Events',
        rows: [
          [
            'Sequence',
            'EventType',
            'FindingID',
            'Action',
            'ActorAlias',
            'RecordedAtIso',
            'PreviousEventHash',
            'EventHash'
          ],
          ...options.events.map((event) => [
            String(event.sequence),
            event.eventType,
            event.findingId ?? 'N/A',
            event.action ?? 'N/A',
            event.actorAlias,
            event.recordedAtIso,
            event.prevEventHash,
            event.eventHash
          ])
        ]
      }
    ]
  })

  const docxPath = join(options.outputDir, 'ClinArc_QA_Review_Report.docx')
  const xlsxPath = join(options.outputDir, 'ClinArc_QA_Review_Report.xlsx')
  writeFileSync(docxPath, docxBuf)
  writeFileSync(xlsxPath, xlsxBuf)
  return { docxPath, xlsxPath }
}
