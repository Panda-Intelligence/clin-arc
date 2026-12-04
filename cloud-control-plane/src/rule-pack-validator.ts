import canonicalTemplate from '../../resources/clinarc-rules/core-consistency-v1.json' with { type: 'json' }

// Worker-standard VersionedRulePack validator & canonical 8-rule template builder for R2 signing (P0 fix).
// Guarantees every signed rule pack stored in R2 / D1 passes DesktopLicenseAndRuleUpdater schema checks.

const VALID_RULE_CATEGORIES = new Set([
  'VISIT_WINDOW_CONSISTENCY',
  'SOA_BODY_PROCEDURE_CONSISTENCY',
  'SOA_FOOTNOTE_COMPLETENESS',
  'ICF_VISIT_BURDEN_CONSISTENCY',
  'ICF_INVASIVE_PROCEDURE_CONSISTENCY',
  'SAMPLE_SIZE_ARMS_CONSISTENCY',
  'INCLUSION_EXCLUSION_ALIGNMENT',
  'PARSE_INTEGRITY_GATE'
])

const VALID_COMPARATORS = new Set([
  'VISIT_WINDOW_MATCH',
  'SOA_BODY_FREQUENCY_MATCH',
  'PROCEDURE_PRESENCE_AND_FOOTNOTE',
  'ICF_VISIT_BURDEN_MATCH',
  'ICF_INVASIVE_DISCLOSURE',
  'SAMPLE_SIZE_ARMS_MATCH',
  'THRESHOLD_OPERATOR_MATCH',
  'PARSE_INTEGRITY_CHECK'
])

const VALID_ROLES = new Set(['PROTOCOL', 'SOA', 'ICF'])
const VALID_SEVERITIES = new Set(['CRITICAL', 'MAJOR', 'MINOR'])

export const DEFAULT_RULE_PACK_VERSION = canonicalTemplate.rulePackVersion

export function buildCanonicalRulePackJsonString(version: string): string {
  return JSON.stringify({
    ...canonicalTemplate,
    rulePackVersion: version,
    rules: canonicalTemplate.rules.map((rule) => ({ ...rule, rulePackVersion: version }))
  }, null, 2)
}

export function buildCanonicalRulePackBytes(version: string): Uint8Array {
  return new TextEncoder().encode(buildCanonicalRulePackJsonString(version))
}


const ROOT_KEYS = new Set(['packId', 'rulePackVersion', 'synonyms', 'rules'])
const RULE_KEYS = new Set([
  'ruleId', 'rulePackVersion', 'category', 'severity', 'title', 'description',
  'leftRole', 'rightRole', 'comparator', 'remediationGuidance'
])
const CATEGORY_COMPARATOR: Readonly<Record<string, string>> = {
  VISIT_WINDOW_CONSISTENCY: 'VISIT_WINDOW_MATCH',
  SOA_BODY_PROCEDURE_CONSISTENCY: 'SOA_BODY_FREQUENCY_MATCH',
  SOA_FOOTNOTE_COMPLETENESS: 'PROCEDURE_PRESENCE_AND_FOOTNOTE',
  ICF_VISIT_BURDEN_CONSISTENCY: 'ICF_VISIT_BURDEN_MATCH',
  ICF_INVASIVE_PROCEDURE_CONSISTENCY: 'ICF_INVASIVE_DISCLOSURE',
  SAMPLE_SIZE_ARMS_CONSISTENCY: 'SAMPLE_SIZE_ARMS_MATCH',
  INCLUSION_EXCLUSION_ALIGNMENT: 'THRESHOLD_OPERATOR_MATCH',
  PARSE_INTEGRITY_GATE: 'PARSE_INTEGRITY_CHECK'
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const boundedText = (value: unknown, limit: number): value is string => {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > limit) return false
  for (const character of value) {
    const code = character.charCodeAt(0)
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return false
  }
  return true
}

export function validateAndNormalizeRulePackJson(
  rawJson: string,
  expectedVersion: string
):
  | { readonly ok: true; readonly bytes: Uint8Array; readonly ruleCount: number }
  | { readonly ok: false; readonly error: string } {
  if (new TextEncoder().encode(rawJson).byteLength > 262144) {
    return { ok: false, error: 'RULE_PACK_TOO_LARGE' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    return { ok: false, error: 'INVALID_RULE_PACK_JSON' }
  }
  if (!isRecord(parsed) || Object.keys(parsed).some((key) => !ROOT_KEYS.has(key)) ||
      parsed.packId !== 'clinarc-core-consistency') {
    return { ok: false, error: 'INVALID_RULE_PACK_SCHEMA' }
  }
  if (parsed.rulePackVersion !== expectedVersion) {
    return { ok: false, error: 'RULE_PACK_VERSION_MISMATCH' }
  }
  if (!Array.isArray(parsed.rules) || parsed.rules.length === 0 || parsed.rules.length > 256) {
    return { ok: false, error: 'EMPTY_OR_MISSING_RULES_ARRAY' }
  }
  const ids = new Set<string>()
  for (const rule of parsed.rules) {
    if (!isRecord(rule) || Object.keys(rule).some((key) => !RULE_KEYS.has(key)) ||
        typeof rule.ruleId !== 'string' || !/^CA-[A-Z0-9_-]{2,48}$/.test(rule.ruleId) ||
        ids.has(rule.ruleId) ||
        rule.rulePackVersion !== expectedVersion ||
        typeof rule.category !== 'string' || !VALID_RULE_CATEGORIES.has(rule.category) ||
        typeof rule.comparator !== 'string' || !VALID_COMPARATORS.has(rule.comparator) ||
        CATEGORY_COMPARATOR[rule.category] !== rule.comparator ||
        typeof rule.severity !== 'string' || !VALID_SEVERITIES.has(rule.severity) ||
        typeof rule.leftRole !== 'string' || !VALID_ROLES.has(rule.leftRole) ||
        typeof rule.rightRole !== 'string' || !VALID_ROLES.has(rule.rightRole) ||
        !boundedText(rule.title, 256) ||
        !boundedText(rule.description, 4000) ||
        !boundedText(rule.remediationGuidance, 4000)) {
      return { ok: false, error: 'INVALID_RULE_DEFINITION' }
    }
    ids.add(rule.ruleId)
  }
  if (parsed.synonyms !== undefined) {
    if (!isRecord(parsed.synonyms) || Object.keys(parsed.synonyms).length > 256 ||
        Object.entries(parsed.synonyms).some(([key, aliases]) =>
          !/^[a-z][a-z0-9_]{0,63}$/.test(key) || !Array.isArray(aliases) ||
          aliases.length === 0 || aliases.length > 64 ||
          aliases.some((alias) => !boundedText(alias, 512)))) {
      return { ok: false, error: 'INVALID_RULE_SYNONYMS' }
    }
  }
  return {
    ok: true,
    bytes: new TextEncoder().encode(JSON.stringify(parsed, null, 2)),
    ruleCount: parsed.rules.length
  }
}
