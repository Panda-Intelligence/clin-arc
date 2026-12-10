import { decodeFieldDictionary } from '../../../../shared/clinarc/sponsor-field-csv'
import { StudyReferenceLink } from './StudyReferenceLink'
import { StudyRevisionChanges } from './StudyRevisionChanges'
import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { tabClass } from '@/components/ui/tab-style'
import { cn } from '@/lib/utils'
import clinArcMark from '@/assets/clinarc-mark.svg'
import { Input } from '@/components/ui/input'
import { controlClass, Textarea } from '@/components/ui/field'
import { EcoaCatalogPicker } from './EcoaCatalogPicker'
import { RegistryTrialSearch } from './RegistryTrialSearch'
import { ErrorNotice } from '@/components/error-notice'
import {
  blankStudy,
  fieldTypes,
  importRegistryFile,
  type PublicSummary,
  isApprovable,
  mergeRegistryFile,
  type CrfField,
  type DesignRevision,
  type DesignSnapshot,
  type InstrumentCandidate,
  type StudyDesign,
  type TrialEvidence
} from '../../../../shared/clinarc/sponsor-design'

function Control({ label, children }: { label: string; children: ReactNode }): React.JSX.Element {
  return (
    <label className="grid gap-1 text-sm">
      <span className="font-medium">{label}</span>
      {children}
    </label>
  )
}

const selectStyle = cn(controlClass, 'h-8 cursor-pointer pr-7')
const gridStyle = 'grid gap-3 sm:grid-cols-2'
const cardStyle = 'grid gap-3 rounded-xl border border-hairline bg-card p-5'

export function SponsorDesignWorkbench({
  onBack,
  readOnly
}: {
  onBack: () => void
  readOnly: boolean
}): React.JSX.Element {
  const { t } = useTranslation()
  const [project, setProject] = useState<StudyDesign>(() => blankStudy(crypto.randomUUID()))
  const [record, setRecord] = useState<DesignSnapshot | null>(null)
  const [library, setLibrary] = useState<DesignRevision[]>([])
  const [reviewer, setReviewer] = useState('')
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [tab, setTab] = useState<'protocol' | 'evidence' | 'crf' | 'ecoa'>('protocol')
  const [query, setQuery] = useState('')
  const [suggestion, setSuggestion] = useState<PublicSummary | null>(null)
  const gate = useRef(false)
  const bridge = window.clinarc?.sponsorDesign
  const locked = !dirty && Boolean(record?.approvedBy)

  useEffect(() => {
    let active = true
    if (bridge)
      void bridge
        .list()
        .then((items) => {
          if (active) setLibrary(items)
        })
        .catch(() => {
          if (active) setError(t('Could not open the local study archive.'))
        })
    return () => {
      active = false
    }
  }, [bridge, t])

  function edit(next: StudyDesign): void {
    setProject(next)
    setDirty(true)
    setMessage('')
    setError('')
  }
  function update<K extends keyof StudyDesign>(key: K, value: StudyDesign[K]): void {
    if (key === 'trials') {
      setSuggestion(null)
      edit({ ...project, [key]: value, acceptedSummary: undefined })
    } else edit({ ...project, [key]: value })
  }
  function discardOk(): boolean {
    return !dirty || window.confirm(t('Discard unsaved study changes?'))
  }
  function open(snapshot: DesignSnapshot): void {
    setSuggestion(null)
    setProject(snapshot.project)
    setRecord(snapshot)
    setDirty(false)
    setReviewer('')
    setQuery('')
  }
  async function action(work: () => Promise<void>): Promise<void> {
    if (gate.current) return
    gate.current = true
    setBusy(true)
    setMessage('')
    setError('')
    try {
      await work()
    } catch (cause) {
      const code = String(cause)
      if (code.includes('DESIGN_STALE') && bridge) {
        await bridge
          .list()
          .then(setLibrary)
          .catch(() => undefined)
      }
      setError(
        code.includes('DESIGN_STALE')
          ? t('A newer revision exists. Reopen the latest revision.')
          : code.includes('DESIGN_READ_ONLY')
            ? t('A valid seat is required to save study changes.')
            : code.includes('DESIGN_SECURE_STORAGE_UNAVAILABLE')
              ? t('Secure device storage is unavailable.')
              : t('The operation failed. Your current edits remain available.')
      )
    } finally {
      gate.current = false
      setBusy(false)
    }
  }
  async function save(approve: boolean): Promise<void> {
    if (!bridge) return
    const saved = await bridge.save({
      project,
      expectedRevision: record?.revision ?? 0,
      approvedBy: approve ? reviewer : ''
    })
    open(saved)
    setLibrary((previous) => [
      {
        id: saved.project.id,
        title: saved.project.title,
        revision: saved.revision,
        savedAt: saved.savedAt,
        approvedBy: saved.approvedBy
      },
      ...previous.filter((x) => x.id !== saved.project.id || x.revision !== saved.revision)
    ])
    setMessage(t('Revision saved.'))
  }
  async function importFile(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    await action(async () => {
      if (file.size > 8 * 1024 * 1024) {
        setError(t('Choose a registry JSON file under 8 MB.'))
        return
      }
      try {
        const data = await file.arrayBuffer()
        const digest = Array.from(
          new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
          (b) => b.toString(16).padStart(2, '0')
        ).join('')
        const incoming = importRegistryFile(JSON.parse(new TextDecoder().decode(data))).map(
          (item) => ({ ...item, importedSha256: digest })
        )
        update('trials', mergeRegistryFile(project.trials, incoming))
      } catch {
        setError(t('The registry file is invalid or conflicts with a saved record.'))
      }
    })
  }
  function changeField(id: string, patch: Partial<CrfField>): void {
    const original = project.fields.find((f) => f.id === id)
    if (!original) return
    const sameForm = patch.form
      ? project.fields.find((f) => f.id !== id && f.form.trim() === patch.form?.trim())
      : undefined
    update(
      'fields',
      project.fields.map((f) => {
        if (f.id === id)
          return {
            ...f,
            ...patch,
            ...(sameForm ? { repeatingForm: Boolean(sameForm.repeatingForm) } : {})
          }
        if (
          patch.repeatingForm !== undefined &&
          original.form.trim() &&
          f.form.trim() === original.form.trim()
        )
          return { ...f, repeatingForm: patch.repeatingForm }
        return f
      })
    )
  }
  function changeInstrument(id: string, patch: Partial<InstrumentCandidate>): void {
    update(
      'instruments',
      project.instruments.map((q) => (q.id === id ? { ...q, ...patch } : q))
    )
  }
  function changeTrial(id: string, patch: Partial<TrialEvidence>): void {
    update(
      'trials',
      project.trials.map((x) => (x.id === id ? { ...x, ...patch } : x))
    )
  }
  const protocolFields = [
    ['objective', t('Study objective')],
    ['population', t('Study population')],
    ['eligibility', t('Eligibility criteria')],
    ['primaryEndpoint', t('Primary endpoint')],
    ['secondaryEndpoints', t('Secondary endpoints')],
    ['visits', t('Visit schedule')],
    ['designBasis', t('Design rationale and evidence')]
  ] as const
  const fieldInputs = [
    ['form', t('Form name')],
    ['visit', t('Visit')],
    ['question', t('Field question')],
    ['endpoint', t('Linked endpoint')],
    ['validation', t('Field validation')],
    ['unit', t('Unit')],
    ['values', t('Allowed codes')],
    ['condition', t('Display condition')],
    ['basis', t('Field rationale and evidence')]
  ] as const
  const instrumentInputs = [
    ['name', t('Instrument name')],
    ['concept', t('Measured concept')],
    ['population', t('Study population')],
    ['language', t('Language')],
    ['recall', t('Recall period')],
    ['burden', t('Completion burden')],
    ['source', t('Source and licensing reference')],
    ['rationale', t('Selection rationale')]
  ] as const
  return (
    <main className="flex h-svh flex-col bg-paper text-foreground">
      <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-hairline px-5">
        <div className="flex min-w-0 items-center gap-3">
          <img src={clinArcMark} alt="" className="size-6 shrink-0" />
          <span className="text-sm font-semibold tracking-tight">ClinArc</span>
        </div>
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => {
            if (discardOk()) onBack()
          }}
        >
          <ArrowLeft aria-hidden="true" />
          {t('Back to review')}
        </Button>
      </header>
      <div className="scroll-quiet min-h-0 flex-1 overflow-auto">
        <div className="mx-auto grid max-w-5xl gap-6 px-6 py-10 lg:px-10">
          <h1 className="text-3xl font-semibold tracking-tight">{t('Study design workspace')}</h1>
          {readOnly && (
            <p className="text-sm text-muted-foreground">
              {t('A valid seat is required to save study changes.')}
            </p>
          )}
          {!bridge && <ErrorNotice title={t('Could not open the local study archive.')} />}
          {error && <ErrorNotice title={error} />}
          {message && (
            <p role="status" className="text-sm">
              {message}
            </p>
          )}
          <fieldset disabled={busy || !bridge} className="grid min-w-0 gap-4">
            <div className="flex flex-wrap items-end gap-3">
              <Control label={t('Saved revisions')}>
                <select
                  className={selectStyle}
                  value={record ? record.project.id + '/' + record.revision : ''}
                  onChange={(e) => {
                    const selection = library.find(
                      (x) => x.id + '/' + x.revision === e.target.value
                    )
                    if (selection && bridge && discardOk())
                      void action(async () =>
                        open(await bridge.read({ id: selection.id, revision: selection.revision }))
                      )
                  }}
                >
                  <option value="">—</option>
                  {library.map((item) => (
                    <option
                      disabled={item.unreadable}
                      key={item.id + '/' + item.revision}
                      value={item.id + '/' + item.revision}
                    >
                      {item.title || item.id} · v{item.revision} ·{' '}
                      {item.unreadable ? t('Unreadable revision') : item.approvedBy || t('Draft')}
                    </option>
                  ))}
                </select>
              </Control>
              <Button
                variant="outline"
                disabled={readOnly}
                onClick={() => {
                  if (discardOk()) {
                    setSuggestion(null)
                    setProject(blankStudy(crypto.randomUUID()))
                    setRecord(null)
                    setDirty(false)
                    setReviewer('')
                    setQuery('')
                    setMessage('')
                    setError('')
                  }
                }}
              >
                {t('New study')}
              </Button>
              <Button
                disabled={
                  readOnly || locked || !project.title.trim() || (!dirty && Boolean(record))
                }
                onClick={() => void action(() => save(false))}
              >
                {t('Save revision')}
              </Button>
              {locked && !readOnly && (
                <Button
                  variant="outline"
                  onClick={() => {
                    setDirty(true)
                    setReviewer('')
                  }}
                >
                  {t('Edit next revision')}
                </Button>
              )}
            </div>
            <fieldset disabled={locked || readOnly} className="grid min-w-0 gap-4">
              <Control label={t('Study title')}>
                <Input
                  value={project.title}
                  maxLength={300}
                  onChange={(e) => update('title', e.target.value)}
                />
              </Control>
            </fieldset>
            {record && bridge && (
              <StudyRevisionChanges
                key={project.id + '/' + record.revision}
                bridge={bridge}
                current={project}
                saved={record}
                dirty={dirty}
              />
            )}
            <nav
              className="flex flex-wrap gap-5 border-b border-hairline"
              aria-label={t('Study design workspace')}
            >
              {(
                [
                  ['protocol', t('Protocol synopsis')],
                  ['evidence', t('Comparator studies')],
                  ['crf', t('CRF fields')],
                  ['ecoa', t('eCOA selection')]
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={key === tab}
                  className={tabClass(key === tab)}
                  onClick={() => {
                    setTab(key)
                    setQuery('')
                  }}
                >
                  {label}
                </button>
              ))}
            </nav>
            <fieldset disabled={locked || readOnly} className="grid min-w-0 gap-4">
              {tab === 'protocol' && (
                <div className={gridStyle}>
                  {protocolFields.map(([key, label]) => (
                    <Control key={key} label={label}>
                      <Textarea
                        maxLength={2000}
                        value={project[key]}
                        onChange={(e) => update(key, e.target.value)}
                      />
                    </Control>
                  ))}
                </div>
              )}
              {tab === 'evidence' && (
                <>
                  {bridge && !locked && !readOnly && (
                    <RegistryTrialSearch
                      key={project.id + '/' + (record?.revision ?? 0)}
                      search={bridge.searchRegistry}
                      onImport={(incoming) =>
                        update('trials', mergeRegistryFile(project.trials, incoming))
                      }
                    />
                  )}

                  <Button
                    variant="outline"
                    disabled={
                      dirty || !record || !project.trials.some((x) => x.decision === 'include')
                    }
                    onClick={() =>
                      void action(async () => {
                        if (bridge && record)
                          setSuggestion(
                            await bridge.suggestSummary({
                              id: record.project.id,
                              revision: record.revision
                            })
                          )
                      })
                    }
                  >
                    {t('Summarize saved comparators')}
                  </Button>
                  {(suggestion || project.acceptedSummary) && (
                    <article className={cardStyle}>
                      <strong>
                        {(suggestion || project.acceptedSummary)?.mode === 'model'
                          ? t('Model suggestion')
                          : t('Registry summary')}
                      </strong>
                      <p className="whitespace-pre-wrap">
                        {(suggestion || project.acceptedSummary)?.summary}
                      </p>
                      <p>{(suggestion || project.acceptedSummary)?.citations.join(', ')}</p>
                      {suggestion && record && (
                        <>
                          <Control label={t('Reviewer name')}>
                            <Input
                              value={reviewer}
                              maxLength={300}
                              onChange={(e) => setReviewer(e.target.value)}
                            />
                          </Control>
                          <Button
                            variant="outline"
                            disabled={!reviewer.trim()}
                            onClick={() => {
                              update('acceptedSummary', {
                                ...suggestion,
                                acceptedBy: reviewer.trim(),
                                basisRevision: record.revision
                              })
                              setSuggestion(null)
                            }}
                          >
                            {t('Accept summary')}
                          </Button>
                        </>
                      )}
                    </article>
                  )}
                  <Control label={t('Import ClinicalTrials.gov JSON')}>
                    <Input
                      type="file"
                      accept=".json,application/json"
                      onChange={(e) => void importFile(e)}
                    />
                  </Control>
                  {project.trials.map((x) => (
                    <article className={cardStyle} key={x.id}>
                      <h2 className="font-medium">
                        <StudyReferenceLink reference={{ kind: 'trial', nctId: x.id }}>
                          {x.id}
                        </StudyReferenceLink>{' '}
                        · {x.title}
                      </h2>
                      <p className="text-sm">
                        {[x.sponsor, x.phase, x.date, ...x.primaryEndpoints]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                      <Control label={t('Comparator decision')}>
                        <select
                          className={selectStyle}
                          value={x.decision}
                          onChange={(e) =>
                            changeTrial(x.id, {
                              decision: e.target.value as TrialEvidence['decision']
                            })
                          }
                        >
                          <option value="pending">{t('Pending review')}</option>
                          <option value="include">{t('Include')}</option>
                          <option value="exclude">{t('Exclude')}</option>
                        </select>
                      </Control>
                      <Control label={t('Selection rationale')}>
                        <Textarea
                          value={x.rationale}
                          maxLength={2000}
                          onChange={(e) => changeTrial(x.id, { rationale: e.target.value })}
                        />
                      </Control>
                    </article>
                  ))}
                </>
              )}
              {tab === 'crf' && (
                <>
                  <Control label={t('Import CRF dictionary')}>
                    <Input
                      type="file"
                      accept=".csv,text/csv"
                      onChange={(e) => {
                        const file = e.target.files?.[0]
                        e.target.value = ''
                        if (!file) return
                        void action(async () => {
                          try {
                            if (file.size > 2 * 1024 * 1024) throw new Error()
                            const imported = decodeFieldDictionary(await file.text())
                            const merged = new Map(project.fields.map((field) => [field.id, field]))
                            for (const field of imported) merged.set(field.id, field)
                            if (merged.size > 150) throw new Error()
                            update('fields', Array.from(merged.values()))
                          } catch {
                            setError(t('The CRF dictionary is invalid.'))
                          }
                        })
                      }}
                    />
                  </Control>
                  {project.fields.map((f) => (
                    <article className={cardStyle} key={f.id}>
                      <div className={gridStyle}>
                        {fieldInputs.map(([key, label]) => (
                          <Control key={key} label={label}>
                            <Input
                              maxLength={
                                key === 'form' || key === 'visit' || key === 'unit' ? 300 : 2000
                              }
                              value={f[key] ?? ''}
                              onChange={(e) => changeField(f.id, { [key]: e.target.value })}
                            />
                          </Control>
                        ))}
                        <label className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={Boolean(f.repeating)}
                            onChange={(e) => changeField(f.id, { repeating: e.target.checked })}
                          />
                          {t('Repeating field')}
                        </label>
                        <label className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={Boolean(f.repeatingForm)}
                            onChange={(e) => changeField(f.id, { repeatingForm: e.target.checked })}
                          />
                          {t('Repeating form')}
                        </label>
                        <Control label={t('Field type')}>
                          <select
                            className={selectStyle}
                            value={f.type}
                            onChange={(e) =>
                              changeField(f.id, { type: e.target.value as CrfField['type'] })
                            }
                          >
                            {fieldTypes.map((value) => (
                              <option key={value}>{value}</option>
                            ))}
                          </select>
                        </Control>
                        <label className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={f.required}
                            onChange={(e) => changeField(f.id, { required: e.target.checked })}
                          />
                          {t('Required field')}
                        </label>
                      </div>
                      <Button
                        variant="ghost"
                        onClick={() =>
                          update(
                            'fields',
                            project.fields.filter((x) => x.id !== f.id)
                          )
                        }
                      >
                        {t('Remove field')}
                      </Button>
                    </article>
                  ))}
                  <Button
                    variant="outline"
                    disabled={project.fields.length >= 150}
                    onClick={() =>
                      update('fields', [
                        ...project.fields,
                        {
                          id: crypto.randomUUID(),
                          form: '',
                          visit: '',
                          question: '',
                          type: 'TEXT',
                          unit: '',
                          values: '',
                          required: false,
                          condition: '',
                          basis: ''
                        }
                      ])
                    }
                  >
                    {t('Add CRF field')}
                  </Button>
                </>
              )}
              {tab === 'ecoa' && (
                <>
                  {!locked && project.instruments.length < 60 && (
                    <EcoaCatalogPicker
                      key={project.id + '/' + (record?.revision ?? 0)}
                      entries={project.ecoaCatalog}
                      onEntriesChange={(items) => update('ecoaCatalog', items)}
                      onAdd={(candidate) => {
                        update('instruments', [
                          ...project.instruments,
                          { ...candidate, id: crypto.randomUUID() }
                        ])
                      }}
                    />
                  )}
                  <Control label={t('Filter instruments')}>
                    <Input value={query} onChange={(e) => setQuery(e.target.value)} />
                  </Control>
                  {project.instruments
                    .filter((q) =>
                      [q.name, q.concept, q.population, q.language, q.recall, q.burden]
                        .join(' ')
                        .toLowerCase()
                        .includes(query.trim().toLowerCase())
                    )
                    .map((q) => (
                      <article className={cardStyle} key={q.id}>
                        <div className={gridStyle}>
                          {instrumentInputs.map(([key, label]) => (
                            <Control key={key} label={label}>
                              <Input
                                value={q[key]}
                                maxLength={key === 'source' || key === 'rationale' ? 2000 : 300}
                                onChange={(e) => changeInstrument(q.id, { [key]: e.target.value })}
                              />
                            </Control>
                          ))}
                          <Control label={t('Recorded permission scope')}>
                            <select
                              className={selectStyle}
                              value={q.permission}
                              onChange={(e) =>
                                changeInstrument(q.id, {
                                  permission: e.target.value as InstrumentCandidate['permission']
                                })
                              }
                            >
                              <option value="unverified">{t('Unverified')}</option>
                              <option value="metadata">{t('Metadata only')}</option>
                              <option value="cleared">{t('Documented permission')}</option>
                            </select>
                          </Control>
                          <Control label={t('Instrument decision')}>
                            <select
                              className={selectStyle}
                              value={q.decision}
                              onChange={(e) =>
                                changeInstrument(q.id, {
                                  decision: e.target.value as InstrumentCandidate['decision']
                                })
                              }
                            >
                              <option value="candidate">{t('Pending review')}</option>
                              <option value="selected">{t('Select instrument')}</option>
                              <option value="excluded">{t('Exclude')}</option>
                            </select>
                          </Control>
                        </div>
                        <Button
                          variant="ghost"
                          onClick={() =>
                            update(
                              'instruments',
                              project.instruments.filter((x) => x.id !== q.id)
                            )
                          }
                        >
                          {t('Remove instrument')}
                        </Button>
                      </article>
                    ))}
                  <Button
                    variant="outline"
                    disabled={project.instruments.length >= 60}
                    onClick={() => {
                      setQuery('')
                      update('instruments', [
                        ...project.instruments,
                        {
                          id: crypto.randomUUID(),
                          name: '',
                          concept: '',
                          population: '',
                          language: '',
                          recall: '',
                          burden: '',
                          source: '',
                          permission: 'unverified',
                          decision: 'candidate',
                          rationale: ''
                        }
                      ])
                    }}
                  >
                    {t('Add instrument')}
                  </Button>
                </>
              )}
            </fieldset>
            <div className="flex flex-wrap items-end gap-3 border-t border-border pt-4">
              {locked ? (
                <>
                  <span>
                    {t('Reviewed by')} {record?.approvedBy}
                  </span>
                  {(['markdown', 'csv'] as const).map((format) => (
                    <Button
                      variant="outline"
                      key={format}
                      onClick={() =>
                        void action(async () => {
                          if (
                            record &&
                            (await bridge?.export({
                              id: project.id,
                              revision: record.revision,
                              format
                            }))
                          )
                            setMessage(t('Export complete.'))
                        })
                      }
                    >
                      {format === 'markdown'
                        ? t('Export design report')
                        : t('Export CRF dictionary')}
                    </Button>
                  ))}
                </>
              ) : (
                <>
                  <Control label={t('Reviewer name')}>
                    <Input
                      value={reviewer}
                      maxLength={300}
                      onChange={(e) => setReviewer(e.target.value)}
                    />
                  </Control>
                  <Button
                    disabled={readOnly || !reviewer.trim() || !isApprovable(project)}
                    onClick={() => void action(() => save(true))}
                  >
                    {t('Approve revision')}
                  </Button>
                  {!isApprovable(project) && (
                    <p className="text-sm text-muted-foreground">
                      {t(
                        'Complete the synopsis, design rationale and item decisions before approval.'
                      )}
                    </p>
                  )}
                </>
              )}
            </div>
          </fieldset>
        </div>
      </div>
    </main>
  )
}
