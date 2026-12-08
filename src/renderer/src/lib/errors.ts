// Turns main-process errors ("CODE: English detail") into translated, actionable copy. Unknown
// errors keep their original message as the detail.
import type { TFunction } from 'i18next'

export interface UserFacingError {
  readonly title: string
  readonly detail?: string
}

const rawMessage = (error: unknown): string => {
  const message = error instanceof Error ? error.message : String(error)
  // Electron prefixes IPC errors with "Error invoking remote method '<channel>': Error: ".
  return message.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

export function describeError(t: TFunction, error: unknown): UserFacingError {
  const message = rawMessage(error)
  const code = /^([A-Z][A-Z0-9_]{3,}):/.exec(message)?.[1]
  const titles: Record<string, string> = {
    UNSUPPORTED_FILE_TYPE: t(
      'This file type is not supported. Use PDF, DOCX, XLSX, CSV, TSV, Markdown or plain text.'
    ),
    OUTPUT_DIR_REQUIRED: t('Choose an output folder first.'),
    REVIEWER_REQUIRED: t('Set your reviewer name in Settings first.'),
    LICENSE_LEASE_EXPIRED_READ_ONLY: t(
      'Your license has expired. Saved sessions stay readable; refresh or activate your seat to run new pre-checks.'
    ),
    LICENSE_READ_ONLY: t(
      'Your license has expired, so decisions cannot be recorded. Refresh or activate your seat.'
    ),
    LICENSING_NOT_CONFIGURED: t('This is an evaluation build without a licensing server.'),
    REASON_CODE_INVALID: t('Choose a reason that matches the decision.'),
    SESSION_NOT_REGISTERED: t('This session is no longer in the saved list.'),
    SESSION_DECRYPT_FAILED: t(
      'This session was saved on another computer or the file was changed, so it cannot be opened here.'
    ),
    SESSION_KEY_UNAVAILABLE: t(
      'This session was saved on another computer and cannot be opened here.'
    ),
    EDC_STUDY_OID_REQUIRED: t('Enter a study identifier before exporting.'),
    EDC_SOA_REQUIRED: t('Add a schedule of activities before exporting an EDC draft.'),
    EDC_SOA_PARSE_INCOMPLETE: t(
      'The schedule of activities was not fully parsed, so an EDC draft cannot be exported.'
    ),
    EDC_SOA_FACTS_REQUIRED: t('No visits and procedures were found in the schedule of activities.'),
    EDC_SOA_FACT_INCOMPLETE: t('A schedule cell is missing its visit or procedure.'),
    EDC_CONFLICTING_VISIT: t('The schedule has conflicting timing for the same visit.'),
    EDC_CONFLICTING_CELL: t(
      'The schedule has conflicting conditions for the same visit and procedure.'
    ),
    EDC_DRAFT_INVALID: t('The EDC draft failed structural checks.'),
    SEAT_BINDING_REQUIRED_REACTIVATE: t(
      'This computer needs to be activated again with a new code.'
    ),
    SEAT_NOT_ACTIVE_REACTIVATE: t('This seat is no longer active. Activate again with a new code.'),
    BILLING_REQUIRES_ACTIVATION: t('Activate this computer before managing the subscription.'),
    BILLING_NOT_SELF_SERVE: t(
      'This license is billed by invoice. Write to support@clinarc.io to change it.'
    ),
    BILLING_PORTAL_FAILED: t(
      'Subscription management could not be opened. Try again or write to support@clinarc.io.'
    ),
    PURCHASE_UNAVAILABLE: t('Online purchase is not available in this build.'),
    RULE_PACK_ED25519_SIGNATURE_INVALID: t(
      'The rule pack update failed its signature check and was not installed.'
    )
  }
  if (code && titles[code]) {
    const detail = message.slice(code.length + 1).trim()
    return { title: titles[code], ...(detail ? { detail } : {}) }
  }
  if (/at least 8 characters/.test(message)) {
    return { title: t('The passphrase must be at least 8 characters.') }
  }
  if (/requires an explicit human reviewer rationale/.test(message)) {
    return { title: t('Add a note of at least 5 characters for this decision.') }
  }
  if (/requires a reason code/.test(message)) {
    return { title: t('Choose a reason for this decision.') }
  }
  if (/strictly disjoint/.test(message)) {
    return { title: t('The output folder must be outside the folder that holds the source files.') }
  }
  if (/modified on disk since pre-check/.test(message)) {
    return {
      title: t('A source file changed after the pre-check. Run a new pre-check.'),
      detail: message
    }
  }
  return { title: t('Something went wrong.'), detail: message }
}
