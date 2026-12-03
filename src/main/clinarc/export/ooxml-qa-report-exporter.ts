import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createZipArchive, escapeXml } from '../parser/ooxml-zip.ts'
import { QA_REPORT_BANNER_ZH, type ReviewableFinding, type VerifiableReviewEventRecord } from '../review/review-session-and-export.ts'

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
      const fnXml = fnRefsByPara.has(i) ? `<w:r><w:footnoteReference w:id="${fnRefsByPara.get(i)}"/></w:r>` : ''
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

export function buildXlsxBuffer(options: {
  sheetName: string
  rows: readonly (readonly string[])[]
}): Buffer {
  const sheetRowsXml = options.rows
    .map(
      (row, rIdx) =>
        `<row r="${rIdx + 1}">${row
          .map(
            (cell) =>
              `<c t="inlineStr"><is><t>${escapeXml(cell)}</t></is></c>`
          )
          .join('')}</row>`
    )
    .join('')

  return createZipArchive([
    {
      name: '[Content_Types].xml',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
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
  <sheets><sheet name="${escapeXml(options.sheetName)}" sheetId="1" r:id="rId1"/></sheets>
</workbook>`
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${sheetRowsXml}</sheetData>
</worksheet>`
    }
  ])
}

export function exportOoxmlQaReviewReports(options: {
  outputDir: string
  inputDigests: ReadonlyArray<{ documentId: string; role: string; sha256: string; parseStatus: string }>
  findings: readonly ReviewableFinding[]
  events: readonly VerifiableReviewEventRecord[]
}): { readonly docxPath: string; readonly xlsxPath: string } {
  const blindSpots = options.inputDigests.filter((d) => d.parseStatus !== 'PARSED_CLEAN')

  const docxBuf = buildDocxBuffer({
    title: 'ClinArc QA 审阅报告',
    paragraphs: [
      { text: QA_REPORT_BANNER_ZH },
      { heading: true, text: '1. 解析覆盖率与盲区警示' },
      ...(blindSpots.length === 0
        ? [{ text: '全部输入文档解析状态为 PARSED_CLEAN。' }]
        : blindSpots.map((b) => ({
            text: `未完全覆盖警告 [${b.parseStatus}]：${b.documentId} (${b.role}) 存在解析盲区，不可视为自动通过。`
          }))),
      { heading: true, text: '2. 一致性预审结果与人工裁决明细' },
      { text: `可验证的审阅事件记录链尾哈希：${options.events.at(-1)?.eventHash ?? ''}` }
    ],
    table: {
      headers: ['Finding ID', 'Rule ID', 'State', 'Parse Status', 'Disposition', 'Rationale'],
      rows: options.findings.map((f) => [
        f.findingId,
        f.ruleId,
        f.state,
        f.parseStatus,
        f.disposition ?? 'PENDING',
        f.reviewerRationale ?? ''
      ])
    }
  })

  const xlsxBuf = buildXlsxBuffer({
    sheetName: 'QA_Review_Report',
    rows: [
      [QA_REPORT_BANNER_ZH, '', '', '', '', ''],
      ['FindingID', 'RuleID', 'State', 'ParseStatus', 'Disposition', 'ReviewerRationale'],
      ...options.findings.map((f) => [
        f.findingId,
        f.ruleId,
        f.state,
        f.parseStatus,
        f.disposition ?? 'PENDING',
        f.reviewerRationale ?? ''
      ])
    ]
  })

  const docxPath = join(options.outputDir, 'ClinArc_QA_Review_Report.docx')
  const xlsxPath = join(options.outputDir, 'ClinArc_QA_Review_Report.xlsx')
  writeFileSync(docxPath, docxBuf)
  writeFileSync(xlsxPath, xlsxBuf)
  return { docxPath, xlsxPath }
}
