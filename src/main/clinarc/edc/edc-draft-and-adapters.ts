import { createHash } from 'node:crypto'

// Master Plan v004 §3 & §9.6:
// Default Shipped Generic CSV/Excel Draft Specification + 3-Tier Sandbox-Gated EDC Adapter Slots

export const MANDATORY_EDC_DRAFT_BANNER =
  '规格草稿 / 候选配置（Draft Specification — 非生产直导包）' as const

export type EdcVerificationTier =
  'TIER1_STRUCTURAL' | 'TIER2_SME_SEMANTIC' | 'TIER3_AUTHORIZED_SANDBOX_ROUNDTRIP'

export type EdcTargetReadiness =
  | 'STRUCTURAL_INVALID'
  | 'DRAFT_SPECIFICATION_READY'
  | 'EXPERIMENTAL_UNVERIFIED_TARGET'
  | 'SANDBOX_ROUNDTRIP_VERIFIED'

export interface EdcDraftVisit {
  readonly visitOid: string
  readonly visitLabel: string
  readonly nominalDay?: number
  readonly windowMinusDays?: number
  readonly windowPlusDays?: number
  readonly timepointText?: string
  readonly anchorEvent?: string
  readonly footnoteSummary?: string
  readonly sourceQuoteId: string
}

export interface EdcDraftForm {
  readonly formOid: string
  readonly formName: string
  readonly repeating?: boolean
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
  readonly studyOid?: string
  readonly exportSha256?: string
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

function toCsvFile(
  filename: string,
  headers: readonly string[],
  rows: readonly (readonly (string | number | boolean | undefined)[])[]
): EdcExportedFile {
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

  if (!spec.studyOid.trim()) issues.push('StudyOID is required')
  if (spec.visits.length === 0) issues.push('At least one source-backed visit is required')
  if (spec.forms.length === 0) issues.push('At least one source-backed form is required')
  if (visitIds.size !== spec.visits.length) issues.push('Duplicate visit OID')
  if (formIds.size !== spec.forms.length) issues.push('Duplicate form OID')

  for (const v of spec.visits) {
    if (!v.sourceQuoteId.trim()) issues.push(`Visit ${v.visitOid} missing sourceQuoteId`)
    if (!v.visitOid.trim() || !v.visitLabel.trim()) issues.push('Visit OID and label are required')
    if (v.nominalDay !== undefined && !Number.isFinite(v.nominalDay))
      issues.push(`Visit ${v.visitOid} has invalid nominal day`)
    for (const window of [v.windowMinusDays, v.windowPlusDays]) {
      if (window !== undefined && (!Number.isFinite(window) || window < 0))
        issues.push(`Visit ${v.visitOid} has invalid window`)
    }
  }
  for (const form of spec.forms) {
    if (!form.sourceQuoteId.trim()) issues.push(`Form ${form.formOid} missing sourceQuoteId`)
  }
  for (const f of spec.fields) {
    if (!formIds.has(f.formOid))
      issues.push(`Field ${f.fieldOid} references unknown form ${f.formOid}`)
    if (!f.sourceQuoteId.trim()) issues.push(`Field ${f.fieldOid} missing sourceQuoteId`)
  }
  for (const m of spec.matrix) {
    if (!visitIds.has(m.visitOid) || !formIds.has(m.formOid)) {
      issues.push(`Matrix ${m.visitOid}@${m.formOid} has broken visit/form reference`)
    }
    if (!m.sourceQuoteId.trim())
      issues.push(`Matrix ${m.visitOid}@${m.formOid} missing sourceQuoteId`)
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
      [
        'StudyOID',
        'VisitOID',
        'VisitLabel',
        'NominalDay',
        'WindowMinusDays',
        'WindowPlusDays',
        'FootnoteSummary',
        'SourceQuoteId',
        'TimepointText',
        'AnchorEvent'
      ],
      spec.visits.map((v) => [
        spec.studyOid,
        v.visitOid,
        v.visitLabel,
        v.nominalDay,
        v.windowMinusDays,
        v.windowPlusDays,
        v.footnoteSummary,
        v.sourceQuoteId,
        v.timepointText,
        v.anchorEvent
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
    productionClaimBlocked: true,
    files,
    issues: []
  }
}

export function exportVendorPluginDraft(options: {
  vendor: 'MEDIDATA_RAVE_ALS' | 'VEEVA_VAULT_EXTENDED_ODM' | 'VEEVA_LEGACY_STANDARD_ODM'
  spec: EdcStudyDraftSpec
  smeReviewed?: boolean
  sandboxReceipt?: SandboxVerificationReceipt
  targetVersion?: string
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

  const xmlStudyOid = options.spec.studyOid.replace(
    /[<>&"']/g,
    (value) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[value]!
  )
  const xmlContent = `<?xml version="1.0" encoding="UTF-8"?>\n<!-- ${MANDATORY_EDC_DRAFT_BANNER} -->\n<ODM xmlns:veeva="urn:veeva:vault:cdms:extended-odm" StudyOID="${xmlStudyOid}"/>\n`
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
          content: xmlContent,
          sha256: createHash('sha256').update(xmlContent, 'utf8').digest('hex')
        }

  // These adapters generate draft templates, not complete production import packages.
  // A caller-supplied receipt is not a trusted verification result and can never grant Tier 3.
  const receipt = options.sandboxReceipt
  if (receipt) {
    const expectedVendor =
      options.vendor === 'MEDIDATA_RAVE_ALS' ? 'MEDIDATA_RAVE' : 'VEEVA_VAULT_CDMS'
    if (receipt.targetVendor !== expectedVendor)
      issues.push('Sandbox receipt target vendor does not match the adapter')
    if (!options.targetVersion || receipt.targetVersion !== options.targetVersion)
      issues.push('Sandbox receipt target version is not bound to this export')
    if (receipt.studyOid !== options.spec.studyOid)
      issues.push('Sandbox receipt study does not match this export')
    if (receipt.exportSha256 !== payload.sha256)
      issues.push('Sandbox receipt digest does not match the exported bytes')
    if (!receipt.partnerGrantId.trim() || !/^[a-f0-9]{64}$/.test(receipt.importJobSha256))
      issues.push('Sandbox receipt grant or import-job digest is invalid')
    issues.push('Sandbox receipt is unverified: no trusted sandbox result verifier is configured')
  }
  if (options.claimProductionReady)
    issues.push('Production readiness is unavailable for draft adapters')

  return {
    adapterId: options.vendor.toLowerCase(),
    banner: MANDATORY_EDC_DRAFT_BANNER,
    highestPassedTier: options.smeReviewed ? 'TIER2_SME_SEMANTIC' : 'TIER1_STRUCTURAL',
    readiness: 'EXPERIMENTAL_UNVERIFIED_TARGET',
    productionClaimBlocked: true,
    files: [payload],
    issues
  }
}
