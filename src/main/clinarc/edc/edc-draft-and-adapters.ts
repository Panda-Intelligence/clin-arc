import { createHash } from 'node:crypto'

// Master Plan v004 §3 & §9.6:
// Default Shipped Generic CSV/Excel Draft Specification + 3-Tier Sandbox-Gated EDC Adapter Slots

export const MANDATORY_EDC_DRAFT_BANNER =
  '规格草稿 / 候选配置（Draft Specification — 非生产直导包）' as const

export type EdcVerificationTier =
  | 'TIER1_STRUCTURAL'
  | 'TIER2_SME_SEMANTIC'
  | 'TIER3_AUTHORIZED_SANDBOX_ROUNDTRIP'

export type EdcTargetReadiness =
  | 'STRUCTURAL_INVALID'
  | 'DRAFT_SPECIFICATION_READY'
  | 'EXPERIMENTAL_UNVERIFIED_TARGET'
  | 'SANDBOX_ROUNDTRIP_VERIFIED'

export interface EdcDraftVisit {
  readonly visitOid: string
  readonly visitLabel: string
  readonly nominalDay: number
  readonly windowMinusDays: number
  readonly windowPlusDays: number
  readonly footnoteSummary?: string
  readonly sourceQuoteId: string
}

export interface EdcDraftForm {
  readonly formOid: string
  readonly formName: string
  readonly repeating: boolean
  readonly sourceQuoteId: string
}

export interface EdcDraftField {
  readonly formOid: string
  readonly fieldOid: string
  readonly questionText: string
  readonly dataType: 'TEXT' | 'INTEGER' | 'FLOAT' | 'DATE' | 'CODELIST'
  readonly sourceQuoteId: string
}

export interface EdcDraftMatrixCell {
  readonly visitOid: string
  readonly formOid: string
  readonly isConditional: boolean
  readonly conditionNote?: string
  readonly sourceQuoteId: string
}

export interface EdcStudyDraftSpec {
  readonly studyOid: string
  readonly visits: readonly EdcDraftVisit[]
  readonly forms: readonly EdcDraftForm[]
  readonly fields: readonly EdcDraftField[]
  readonly matrix: readonly EdcDraftMatrixCell[]
}

export interface SandboxVerificationReceipt {
  readonly targetVendor: 'MEDIDATA_RAVE' | 'VEEVA_VAULT_CDMS'
  readonly targetVersion: string
  readonly partnerGrantId: string
  readonly importJobSha256: string
}

export interface EdcExportedFile {
  readonly filename: string
  readonly content: string
  readonly sha256: string
}

export interface EdcExportPackage {
  readonly adapterId: string
  readonly banner: typeof MANDATORY_EDC_DRAFT_BANNER
  readonly highestPassedTier: EdcVerificationTier | 'NONE'
  readonly readiness: EdcTargetReadiness
  readonly productionClaimBlocked: boolean
  readonly files: readonly EdcExportedFile[]
  readonly issues: readonly string[]
}

function csvCell(val: string | number | boolean | undefined): string {
  const s = val === undefined ? '' : String(val)
  const safe = /^[=+\-@]/.test(s) && !/^-\d/.test(s) ? `'${s}` : s
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

function toCsvFile(filename: string, headers: readonly string[], rows: readonly (readonly (string | number | boolean | undefined)[])[]): EdcExportedFile {
  const content = `\uFEFF# ${MANDATORY_EDC_DRAFT_BANNER}\r\n${headers.map(csvCell).join(',')}\r\n${rows
    .map((r) => r.map(csvCell).join(','))
    .join('\r\n')}\r\n`
  const sha256 = createHash('sha256').update(content, 'utf8').digest('hex')
  return { filename, content, sha256 }
}

export function validateStructuralIntegrity(spec: EdcStudyDraftSpec): string[] {
  const issues: string[] = []
  const visitIds = new Set(spec.visits.map((v) => v.visitOid))
  const formIds = new Set(spec.forms.map((f) => f.formOid))

  for (const v of spec.visits) {
    if (!v.sourceQuoteId.trim()) issues.push(`Visit ${v.visitOid} missing sourceQuoteId`)
  }
  for (const f of spec.fields) {
    if (!formIds.has(f.formOid)) issues.push(`Field ${f.fieldOid} references unknown form ${f.formOid}`)
    if (!f.sourceQuoteId.trim()) issues.push(`Field ${f.fieldOid} missing sourceQuoteId`)
  }
  for (const m of spec.matrix) {
    if (!visitIds.has(m.visitOid) || !formIds.has(m.formOid)) {
      issues.push(`Matrix ${m.visitOid}@${m.formOid} has broken visit/form reference`)
    }
    if (!m.sourceQuoteId.trim()) issues.push(`Matrix ${m.visitOid}@${m.formOid} missing sourceQuoteId`)
  }
  return issues
}

// Default formal deliverable in Check-Track MVP (§3 & §9.6)
export function exportGenericCsvDraftSpec(spec: EdcStudyDraftSpec): EdcExportPackage {
  const issues = validateStructuralIntegrity(spec)
  if (issues.length > 0) {
    return {
      adapterId: 'clinarc.generic-csv-draft',
      banner: MANDATORY_EDC_DRAFT_BANNER,
      highestPassedTier: 'NONE',
      readiness: 'STRUCTURAL_INVALID',
      productionClaimBlocked: true,
      files: [],
      issues
    }
  }

  const files: EdcExportedFile[] = [
    toCsvFile(
      'Visits.csv',
      ['StudyOID', 'VisitOID', 'VisitLabel', 'NominalDay', 'WindowMinusDays', 'WindowPlusDays', 'FootnoteSummary', 'SourceQuoteId'],
      spec.visits.map((v) => [
        spec.studyOid,
        v.visitOid,
        v.visitLabel,
        v.nominalDay,
        v.windowMinusDays,
        v.windowPlusDays,
        v.footnoteSummary,
        v.sourceQuoteId
      ])
    ),
    toCsvFile(
      'Forms.csv',
      ['StudyOID', 'FormOID', 'FormName', 'Repeating', 'SourceQuoteId'],
      spec.forms.map((f) => [spec.studyOid, f.formOid, f.formName, f.repeating, f.sourceQuoteId])
    ),
    toCsvFile(
      'Fields.csv',
      ['StudyOID', 'FormOID', 'FieldOID', 'QuestionText', 'DataType', 'SourceQuoteId'],
      spec.fields.map((fl) => [
        spec.studyOid,
        fl.formOid,
        fl.fieldOid,
        fl.questionText,
        fl.dataType,
        fl.sourceQuoteId
      ])
    ),
    toCsvFile(
      'Matrix.csv',
      ['StudyOID', 'VisitOID', 'FormOID', 'IsConditional', 'ConditionNote', 'SourceQuoteId'],
      spec.matrix.map((m) => [
        spec.studyOid,
        m.visitOid,
        m.formOid,
        m.isConditional,
        m.conditionNote,
        m.sourceQuoteId
      ])
    )
  ]

  return {
    adapterId: 'clinarc.generic-csv-draft',
    banner: MANDATORY_EDC_DRAFT_BANNER,
    highestPassedTier: 'TIER1_STRUCTURAL',
    readiness: 'DRAFT_SPECIFICATION_READY',
    productionClaimBlocked: false,
    files,
    issues: []
  }
}

export function exportVendorPluginDraft(options: {
  vendor: 'MEDIDATA_RAVE_ALS' | 'VEEVA_VAULT_EXTENDED_ODM' | 'VEEVA_LEGACY_STANDARD_ODM'
  spec: EdcStudyDraftSpec
  smeReviewed?: boolean
  sandboxReceipt?: SandboxVerificationReceipt
  claimProductionReady?: boolean
}): EdcExportPackage {
  // Veeva Vault CDMS deprecated standard unextended CDISC ODM study import as legacy since 19R3 (Dec 2019).
  if (options.vendor === 'VEEVA_LEGACY_STANDARD_ODM') {
    return {
      adapterId: 'clinarc.veeva-legacy-odm-blocked',
      banner: MANDATORY_EDC_DRAFT_BANNER,
      highestPassedTier: 'NONE',
      readiness: 'STRUCTURAL_INVALID',
      productionClaimBlocked: true,
      files: [],
      issues: [
        'Veeva Vault CDMS marked standard unextended CDISC ODM study import as legacy in 19R3 (Dec 2019); use VEEVA_VAULT_EXTENDED_ODM / CDB Manifest slot with authorized sandbox verification.'
      ]
    }
  }

  const issues = validateStructuralIntegrity(options.spec)
  if (issues.length > 0) {
    return {
      adapterId: options.vendor.toLowerCase(),
      banner: MANDATORY_EDC_DRAFT_BANNER,
      highestPassedTier: 'NONE',
      readiness: 'STRUCTURAL_INVALID',
      productionClaimBlocked: true,
      files: [],
      issues
    }
  }

  const hasValidSandboxReceipt = Boolean(
    options.sandboxReceipt &&
      options.sandboxReceipt.partnerGrantId.trim().length >= 6 &&
      /^[a-f0-9]{64}$/.test(options.sandboxReceipt.importJobSha256)
  )

  const highestPassedTier: EdcVerificationTier =
    options.smeReviewed && hasValidSandboxReceipt
      ? 'TIER3_AUTHORIZED_SANDBOX_ROUNDTRIP'
      : options.smeReviewed
        ? 'TIER2_SME_SEMANTIC'
        : 'TIER1_STRUCTURAL'

  const readiness: EdcTargetReadiness =
    highestPassedTier === 'TIER3_AUTHORIZED_SANDBOX_ROUNDTRIP'
      ? 'SANDBOX_ROUNDTRIP_VERIFIED'
      : 'EXPERIMENTAL_UNVERIFIED_TARGET'

  const payload =
    options.vendor === 'MEDIDATA_RAVE_ALS'
      ? toCsvFile(
          'Rave_ALS_Folders_Draft.csv',
          ['FolderOID', 'FolderName', 'TargetDays', 'OverdueDays', 'SourceQuoteId'],
          options.spec.visits.map((v) => [
            v.visitOid,
            v.visitLabel,
            v.nominalDay,
            v.windowPlusDays,
            v.sourceQuoteId
          ])
        )
      : {
          filename: 'veeva_extended_odm_draft.xml',
          content: `<?xml version="1.0" encoding="UTF-8"?>\n<!-- ${MANDATORY_EDC_DRAFT_BANNER} -->\n<ODM xmlns:veeva="urn:veeva:vault:cdms:extended-odm" StudyOID="${options.spec.studyOid}"/>\n`,
          sha256: createHash('sha256').update(options.spec.studyOid, 'utf8').digest('hex')
        }

  return {
    adapterId: options.vendor.toLowerCase(),
    banner: MANDATORY_EDC_DRAFT_BANNER,
    highestPassedTier,
    readiness,
    productionClaimBlocked: Boolean(options.claimProductionReady && !hasValidSandboxReceipt),
    files: [payload],
    issues: []
  }
}
