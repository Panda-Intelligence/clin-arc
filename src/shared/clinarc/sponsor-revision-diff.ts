import type { CrfField, StudyDesign } from './sponsor-design.ts'

export type DesignDifference = {
  key:
    | 'title'
    | 'objective'
    | 'population'
    | 'eligibility'
    | 'primaryEndpoint'
    | 'secondaryEndpoints'
    | 'visits'
    | 'designBasis'
    | 'field'
    | 'instrument'
    | 'trial'
  id: string
  before: string
  after: string
}
function describeField(f: CrfField): string {
  return [
    f.question,
    f.form,
    f.visit,
    f.endpoint,
    f.type,
    f.unit,
    f.values,
    f.condition,
    f.validation,
    'required=' + f.required,
    'repeating=' + Boolean(f.repeating),
    'repeatingForm=' + Boolean(f.repeatingForm),
    f.basis
  ]
    .filter(Boolean)
    .join(' · ')
}
export function compareStudyDesigns(
  previous: StudyDesign,
  current: StudyDesign
): { changes: DesignDifference[]; fieldsToReview: string[] } {
  if (previous.id !== current.id) throw new Error('DESIGN_DIFFERENT_STUDIES')
  const changes: DesignDifference[] = []
  for (const key of [
    'title',
    'objective',
    'population',
    'eligibility',
    'primaryEndpoint',
    'secondaryEndpoints',
    'visits',
    'designBasis'
  ] as const) {
    if (previous[key] !== current[key])
      changes.push({ key, id: key, before: previous[key], after: current[key] })
  }
  function compareRecords<T extends { id: string }>(
    key: DesignDifference['key'],
    oldItems: T[],
    items: T[],
    describe: (item: T) => string
  ): void {
    const oldRows = new Map(oldItems.map((item) => [item.id, item]))
    const newRows = new Map(items.map((item) => [item.id, item]))
    for (const id of new Set([...oldRows.keys(), ...newRows.keys()])) {
      const beforeItem = oldRows.get(id),
        afterItem = newRows.get(id)
      if (!beforeItem || !afterItem || JSON.stringify(beforeItem) !== JSON.stringify(afterItem))
        changes.push({
          key,
          id,
          before: beforeItem ? describe(beforeItem) : '',
          after: afterItem ? describe(afterItem) : ''
        })
    }
  }
  compareRecords('field', previous.fields, current.fields, describeField)
  compareRecords('trial', previous.trials, current.trials, (x) =>
    [x.title, x.sponsor, x.date, x.phase, ...x.primaryEndpoints, x.decision, x.rationale].join(
      ' · '
    )
  )
  compareRecords('instrument', previous.instruments, current.instruments, (x) =>
    [
      x.name,
      x.concept,
      x.population,
      x.language,
      x.recall,
      x.burden,
      x.source,
      x.permission,
      x.decision,
      x.rationale
    ].join(' · ')
  )
  const protocolChanged = changes.some((x) =>
    ['primaryEndpoint', 'secondaryEndpoints', 'visits'].includes(x.key)
  )
  return {
    changes,
    fieldsToReview: protocolChanged
      ? current.fields.map((x) => x.form + ' / ' + x.visit + ' / ' + x.question)
      : []
  }
}
