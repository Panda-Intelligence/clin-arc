// Pure logic for building a ClinArc prospect list from public ClinicalTrials.gov records.
// Only public registry metadata is used: sponsor names, trial IDs, phases, dates, countries and
// whether a protocol / ICF document is posted. No personal data is collected.

export const UK_EU_EEA_CH = [
  'United Kingdom',
  'Austria',
  'Belgium',
  'Bulgaria',
  'Croatia',
  'Cyprus',
  'Czechia',
  'Denmark',
  'Estonia',
  'Finland',
  'France',
  'Germany',
  'Greece',
  'Hungary',
  'Ireland',
  'Italy',
  'Latvia',
  'Lithuania',
  'Luxembourg',
  'Malta',
  'Netherlands',
  'Poland',
  'Portugal',
  'Romania',
  'Slovakia',
  'Slovenia',
  'Spain',
  'Sweden',
  'Norway',
  'Iceland',
  'Liechtenstein',
  'Switzerland'
]

/** Flattens one CT.gov v2 study into the fields the prospect list needs. */
export function summarizeStudy(study) {
  const p = study.protocolSection ?? {}
  const docs = study.documentSection?.largeDocumentModule?.largeDocs ?? []
  const countries = [
    ...new Set((p.contactsLocationsModule?.locations ?? []).map((l) => l.country).filter(Boolean))
  ]
  return {
    nctId: p.identificationModule?.nctId ?? '',
    title: p.identificationModule?.briefTitle ?? '',
    sponsor: (p.sponsorCollaboratorsModule?.leadSponsor?.name ?? '').trim(),
    phases: p.designModule?.phases ?? [],
    status: p.statusModule?.overallStatus ?? '',
    firstPosted: p.statusModule?.studyFirstPostDateStruct?.date ?? '',
    conditions: p.conditionsModule?.conditions ?? [],
    countries,
    hasProtocolDoc: docs.some((d) => d.hasProtocol),
    hasIcfDoc: docs.some((d) => d.hasIcf)
  }
}

const ACTIVE = new Set(['NOT_YET_RECRUITING', 'RECRUITING', 'ENROLLING_BY_INVITATION'])

/**
 * Groups recent studies by sponsor, keeps sponsors with at least one study in the target
 * countries, and scores them. Higher score = better first outreach target.
 */
export function rankSponsors(
  studies,
  { countries = UK_EU_EEA_CH, sponsorTotals = new Map(), documentedTrials = new Map() } = {}
) {
  const target = new Set(countries)
  const bySponsor = new Map()
  for (const s of studies) {
    if (!s.sponsor || !s.countries.some((c) => target.has(c))) continue
    const list = bySponsor.get(s.sponsor) ?? []
    list.push(s)
    bySponsor.set(s.sponsor, list)
  }
  const rows = []
  for (const [sponsor, list] of bySponsor) {
    const totalTrials = sponsorTotals.get(sponsor)
    // Any trial by this sponsor (recent or past) with a public protocol and ICF can be used
    // for a free consistency check in the first outreach message.
    const concierge = [
      ...new Set([
        ...list.filter((s) => s.hasProtocolDoc && s.hasIcfDoc).map((s) => s.nctId),
        ...(documentedTrials.get(sponsor) ?? [])
      ])
    ]
    const active = list.filter((s) => ACTIVE.has(s.status))
    let score = 0
    score += Math.min(list.length, 3) // currently writing protocols
    score += active.length > 0 ? 2 : 0
    score += concierge.length > 0 ? 3 : list.some((s) => s.hasProtocolDoc) ? 1 : 0
    // Small sponsors decide fast and rarely have in-house document QC tooling.
    if (totalTrials !== undefined)
      score += totalTrials <= 5 ? 3 : totalTrials <= 20 ? 1 : totalTrials <= 100 ? -2 : -6
    rows.push({
      sponsor,
      score,
      recentStudies: list.length,
      totalTrials: totalTrials ?? '',
      activeStudies: active.length,
      conciergeReady: concierge.slice(0, 5).join(' '),
      countries: [...new Set(list.flatMap((s) => s.countries.filter((c) => target.has(c))))].join(
        '; '
      ),
      phases: [...new Set(list.flatMap((s) => s.phases))].join(' '),
      latestFirstPosted:
        list
          .map((s) => s.firstPosted)
          .sort()
          .at(-1) ?? '',
      exampleStudies: list
        .slice(0, 3)
        .map((s) => `${s.nctId}: ${s.title}`)
        .join(' | '),
      conditions: [...new Set(list.flatMap((s) => s.conditions))].slice(0, 5).join('; ')
    })
  }
  return rows.sort((a, b) => b.score - a.score || b.recentStudies - a.recentStudies)
}

const CSV_COLUMNS = [
  'sponsor',
  'score',
  'recentStudies',
  'totalTrials',
  'activeStudies',
  'conciergeReady',
  'countries',
  'phases',
  'latestFirstPosted',
  'conditions',
  'exampleStudies',
  // Filled in by hand during outreach:
  'contactRole',
  'channel',
  'firstContactDate',
  'highestCommitmentLevel',
  'nextAsk',
  'notes'
]

export function toCsv(rows) {
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
  return [CSV_COLUMNS.join(','), ...rows.map((r) => CSV_COLUMNS.map((c) => cell(r[c])).join(','))]
    .join('\r\n')
    .concat('\r\n')
}
