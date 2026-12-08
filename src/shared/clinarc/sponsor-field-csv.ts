import { designField, type CrfField } from './sponsor-design.ts'

const headers = [
  'Field ID',
  'Form',
  'Visit',
  'Question',
  'Type',
  'Unit',
  'Codes',
  'Required',
  'Condition',
  'Design basis',
  'Endpoint',
  'Repeating',
  'Validation',
  'Repeating form'
]

function protectCell(value: string): string {
  return /^\s*[=+@-]/.test(value) || /^['\t\r\n]/.test(value) ? "'" + value : value
}

function restoreCell(value: string): string {
  if (value.startsWith("'") && protectCell(value.slice(1)) === value) return value.slice(1)
  return value
}

export function encodeFieldDictionary(fields: readonly CrfField[]): string {
  const rows = [
    headers,
    ...fields.map((f) => [
      f.id,
      f.form,
      f.visit,
      f.question,
      f.type,
      f.unit,
      f.values,
      String(f.required),
      f.condition,
      f.basis,
      f.endpoint ?? '',
      String(Boolean(f.repeating)),
      f.validation ?? '',
      String(Boolean(f.repeatingForm))
    ])
  ]
  return (
    rows
      .map((row) => row.map((v) => '"' + protectCell(v).replaceAll('"', '""') + '"').join(','))
      .join('\r\n') + '\r\n'
  )
}

/** RFC 4180 reader with strict field quoting, including escaped quotes and multiline cells. */
function readRows(input: string): string[][] {
  const csv = input.replace(/^\uFEFF/, '')
  if (csv.length > 2 * 1024 * 1024) throw new Error('DESIGN_CSV_SIZE')
  const result: string[][] = []
  let row: string[] = [],
    value = '',
    quoted = false,
    closed = false
  for (let i = 0; i < csv.length; i++) {
    const char = csv[i]
    if (quoted) {
      if (char !== '"') value += char
      else if (csv[i + 1] === '"') {
        value += '"'
        i++
      } else {
        quoted = false
        closed = true
      }
      continue
    }
    if (char === ',') {
      row.push(restoreCell(value))
      value = ''
      closed = false
      continue
    }
    if (char === '\r' || char === '\n') {
      if (char === '\r' && csv[i + 1] === '\n') i++
      row.push(restoreCell(value))
      result.push(row)
      row = []
      value = ''
      closed = false
      if (result.length > 151) throw new Error('DESIGN_CSV_SIZE')
      continue
    }
    if (char === '"' && !closed && value.length === 0) {
      quoted = true
      continue
    }
    if (char === '"' || closed) throw new Error('DESIGN_CSV_QUOTING')
    value += char
  }
  if (quoted) throw new Error('DESIGN_CSV_QUOTING')
  if (row.length || value.length || closed) {
    row.push(restoreCell(value))
    result.push(row)
  }
  return result
}

function booleanValue(value: string): boolean {
  if (value === 'true') return true
  if (value === 'false') return false
  throw new Error('DESIGN_CSV_BOOLEAN')
}

export function decodeFieldDictionary(csv: string): CrfField[] {
  const [columns, ...rows] = readRows(csv)
  if (
    !columns ||
    ![10, 13, 14].includes(columns.length) ||
    !columns.every((c, i) => c === headers[i]) ||
    rows.length > 150
  )
    throw new Error('DESIGN_CSV_HEADER')
  const seen = new Set<string>()
  return rows.map((row) => {
    if (row.length !== columns.length || seen.has(row[0])) throw new Error('DESIGN_CSV_FIELD')
    seen.add(row[0])
    return designField.parse({
      id: row[0],
      form: row[1],
      visit: row[2],
      question: row[3],
      type: row[4],
      unit: row[5],
      values: row[6],
      required: booleanValue(row[7]),
      condition: row[8],
      basis: row[9],
      endpoint: row[10] ?? '',
      repeating: booleanValue(row[11] ?? 'false'),
      validation: row[12] ?? '',
      repeatingForm: booleanValue(row[13] ?? 'false')
    })
  })
}
