import { useCallback, useEffect, useState, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { Button, Surface, Text } from '@cloudflare/kumo'
import '../dashboard/app.css'
import { PilotSeats, type PilotAccountSnapshot } from './PilotSeats.tsx'

type Role = 'editor' | 'viewer'
interface Account {
  orgId: string
  memberId: string
  orgRole: 'owner' | 'member'
  csrf: string
  expiresAt: number
}
interface Study {
  studyId: string
  registryId: string
  phase: string
  revision: number
  role: Role | 'owner'
}
interface Grant {
  memberId: string
  studyId: string | null
  role: Role | null
}
const eventLabels = {
  INVITE_ISSUED: 'Invitation issued',
  INVITE_REISSUED: 'Invitation replaced',
  INVITE_REDEEMED: 'Invitation accepted',
  STUDY_ACCESS_CHANGED: 'Study access changed',
  MEMBER_REVOKED: 'Membership revoked'
} as const
interface AccessEvent {
  sequence: number
  eventType: keyof typeof eventLabels
  actorId: string
  memberId: string
  studyId: string | null
  previousRole: string | null
  newRole: string | null
  occurredAt: number
}
interface AccessHistory {
  events: AccessEvent[]
  nextBefore: number | null
}
const phases = ['NA', 'EARLY_PHASE1', 'PHASE1', 'PHASE2', 'PHASE3', 'PHASE4']
const field = 'rounded-md border border-kumo-line bg-kumo-base p-2'
function takeInvitation(): string | null {
  const invite = new URLSearchParams(location.hash.slice(1)).get('invite')
  if (location.hash) history.replaceState(null, '', location.pathname + location.search)
  return invite
}

class RequestError extends Error {
  status: number
  constructor(status: number, code: string) {
    super(code)
    this.status = status
  }
}
async function api<T>(path: string, csrf = '', body?: object): Promise<T> {
  const res = await fetch('/v1/sponsor/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
    headers: {
      'content-type': 'application/json',
      ...(csrf ? { 'x-clinarc-sponsor-csrf': csrf } : {})
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  })
  const result = await res.json()
  if (!res.ok) throw new RequestError(res.status, result.error ?? 'Request failed')
  return result as T
}
interface WorkspaceSnapshot {
  current: Account
  studies: Study[]
  members: Grant[]
  history: AccessHistory
  pilot: PilotAccountSnapshot | null
}

async function loadWorkspace(): Promise<WorkspaceSnapshot> {
  const current = await api<Account>('session')
  const [data, group, history, pilot] = await Promise.all([
    api<{ studies: Study[] }>('studies', current.csrf),
    current.orgRole === 'owner'
      ? api<{ members: Grant[] }>('members', current.csrf)
      : Promise.resolve({ members: [] }),
    current.orgRole === 'owner'
      ? api<AccessHistory>('audit', current.csrf)
      : Promise.resolve({ events: [], nextBefore: null }),
    current.orgRole === 'owner'
      ? api<PilotAccountSnapshot>('account', current.csrf)
      : Promise.resolve(null)
  ])
  return { current, studies: data.studies, members: group.members, history, pilot }
}

export function SponsorApp(): ReactElement {
  const [pendingInvitation, setPendingInvitation] = useState(takeInvitation)
  useEffect(() => {
    const capture = (): void => setPendingInvitation(takeInvitation())
    window.addEventListener('hashchange', capture)
    return () => window.removeEventListener('hashchange', capture)
  }, [])
  const [account, setAccount] = useState<Account | null>(null)
  const [pilot, setPilot] = useState<PilotAccountSnapshot | null>(null)
  const [studies, setStudies] = useState<Study[]>([])
  const [audit, setAudit] = useState<AccessHistory>({ events: [], nextBefore: null })
  const [members, setMembers] = useState<Grant[]>([])
  const [registry, setRegistry] = useState('')
  const [phase, setPhase] = useState('PHASE2')
  const [studyId, setStudyId] = useState('')
  const [memberId, setMemberId] = useState('')
  const [role, setRole] = useState<Role>('viewer')
  const [versions, setVersions] = useState<
    { revision: number; phase: string; registryId: string; changedBy: string }[]
  >([])
  const [invite, setInvite] = useState('')
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const clear = useCallback((): void => {
    setAccount(null)
    setPilot(null)
    setStudies([])
    setMembers([])
    setAudit({ events: [], nextBefore: null })
    setInvite('')
    setMemberId('')
    setStudyId('')
    setRegistry('')
    setVersions([])
  }, [])
  function applyWorkspace({
    current,
    studies,
    members,
    history,
    pilot
  }: WorkspaceSnapshot): Account {
    setAccount(current)
    setPilot(pilot)
    setStudies(studies)
    setMembers(members)
    setAudit(history)
    setVersions([])
    setStudyId((old) =>
      studies.some((s) => s.studyId === old) ? old : (studies[0]?.studyId ?? '')
    )
    setMemberId((old) =>
      members.some((m) => m.memberId === old) ? old : (members[0]?.memberId ?? '')
    )
    return current
  }
  function refresh(): Promise<Account> {
    return loadWorkspace().then(applyWorkspace)
  }
  const failure = useCallback(
    (e: unknown): void => {
      if (
        e instanceof RequestError &&
        (e.status === 401 || e.message === 'SPONSOR_SESSION_CHANGED')
      )
        clear()
      setError(
        e instanceof RequestError && e.message === 'REVISION_CHANGED'
          ? 'The study changed. Refresh before saving another edit.'
          : e instanceof Error
            ? e.message
            : 'Request failed.'
      )
    },
    [clear]
  )
  useEffect(() => {
    let active = true
    void loadWorkspace()
      .then((snapshot) => {
        if (active) applyWorkspace(snapshot)
      })
      .catch((e) => {
        if (active && !(e instanceof RequestError && e.status === 401)) failure(e)
      })
      .finally(() => {
        if (active) setBusy(false)
      })
    return () => {
      active = false
    }
  }, [failure])
  useEffect(() => {
    if (!account) return
    const timer = setTimeout(
      () => {
        clear()
        setError('Your sponsor session has expired.')
      },
      Math.max(0, account.expiresAt * 1000 - Date.now())
    )
    return () => clearTimeout(timer)
  }, [account, clear])
  async function action(path: string, body: object, showLink = false): Promise<void> {
    if (busy) return
    setBusy(true)
    setError('')
    setInvite('')
    try {
      const result = await api<{ inviteUrl?: string }>(path, account?.csrf, body)
      if (path === 'logout') {
        clear()
        return
      }
      if (path === 'redeem') setPendingInvitation(null)
      const confirmed = await refresh()
      if (showLink && result.inviteUrl && confirmed.csrf === account?.csrf)
        setInvite(result.inviteUrl)
    } catch (e) {
      failure(e)
    } finally {
      setBusy(false)
    }
  }
  const memberIds = [...new Set(members.map((m) => m.memberId))]
  return (
    <main className="mx-auto grid max-w-4xl gap-5 p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <Text as="h1" variant="heading1">
          ClinArc sponsor workspace
        </Text>
        {account && (
          <Button variant="secondary" disabled={busy} onClick={() => void action('logout', {})}>
            Sign out
          </Button>
        )}
      </header>
      {error && <p role="alert">{error}</p>}
      {pendingInvitation && (
        <Surface className="grid gap-2 rounded-xl p-5">
          <Text>Accept this one-time invitation to access the sponsor workspace.</Text>
          <Button
            disabled={busy}
            onClick={() => void action('redeem', { invite: pendingInvitation })}
          >
            Accept invitation
          </Button>
        </Surface>
      )}
      {!account && !pendingInvitation && !busy && (
        <Text>Open a fresh invitation from your organization owner or ClinArc administrator.</Text>
      )}
      {account && (
        <>
          <PilotSeats
            snapshot={pilot}
            busy={busy}
            releaseSeat={(seatId) => void action('seats/release', { seatId })}
          />
          <Text>
            Organization {account.orgId} · {account.orgRole}
          </Text>
          <Surface className="grid gap-4 rounded-xl p-5">
            <Text as="h2" variant="heading3">
              Public study references
            </Text>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setBusy(true)
                setError('')
                void refresh()
                  .catch(failure)
                  .finally(() => setBusy(false))
              }}
            >
              Refresh workspace
            </Button>
            {studies.length === 0 && <Text>No studies assigned.</Text>}
            {studies.map((s) => (
              <div key={s.studyId} className="flex flex-wrap items-center gap-3">
                <a
                  className="underline"
                  href={'https://clinicaltrials.gov/study/' + s.registryId}
                  target="_blank"
                  rel="noreferrer"
                >
                  {s.registryId}
                </a>
                {s.role === 'viewer' ? (
                  <span>{s.phase}</span>
                ) : (
                  <select
                    aria-label={'Study phase ' + s.registryId}
                    className={field}
                    value={s.phase}
                    disabled={busy}
                    onChange={(e) =>
                      void action('studies/update', {
                        studyId: s.studyId,
                        phase: e.target.value,
                        revision: s.revision
                      })
                    }
                  >
                    {phases.map((p) => (
                      <option key={p}>{p}</option>
                    ))}
                  </select>
                )}
                <Text variant="secondary">
                  {s.role} · Revision {s.revision}
                </Text>
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    setBusy(true)
                    setError('')
                    void api<{ versions: typeof versions }>(
                      'studies/' + s.studyId + '/versions',
                      account.csrf
                    )
                      .then((result) => setVersions(result.versions))
                      .catch(failure)
                      .finally(() => setBusy(false))
                  }}
                >
                  History
                </Button>
              </div>
            ))}
            {versions.length > 0 && (
              <ul aria-label="Study history">
                {versions.map((v) => (
                  <li key={v.revision}>
                    {v.registryId} · Revision {v.revision} · {v.phase} · {v.changedBy}
                  </li>
                ))}
              </ul>
            )}
            {account.orgRole === 'owner' && (
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(e) => {
                  e.preventDefault()
                  void action('studies', { registryId: registry, phase })
                }}
              >
                <label>
                  Public NCT ID
                  <input
                    className={field}
                    required
                    pattern="NCT[0-9]{8}"
                    value={registry}
                    onChange={(e) => setRegistry(e.target.value.toUpperCase())}
                  />
                </label>
                <label>
                  Phase
                  <select
                    className={field}
                    value={phase}
                    onChange={(e) => setPhase(e.target.value)}
                  >
                    {phases.map((p) => (
                      <option key={p}>{p}</option>
                    ))}
                  </select>
                </label>
                <Button type="submit" disabled={busy}>
                  Add study
                </Button>
              </form>
            )}
          </Surface>
          {account.orgRole === 'owner' && (
            <Surface className="grid gap-3 rounded-xl p-5">
              <Text as="h2" variant="heading3">
                Study access
              </Text>
              <label>
                Study
                <select
                  className={field}
                  value={studyId}
                  onChange={(e) => setStudyId(e.target.value)}
                >
                  {studies.map((s) => (
                    <option key={s.studyId} value={s.studyId}>
                      {s.registryId}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Access
                <select
                  aria-label="Study access level"
                  className={field}
                  value={role}
                  onChange={(e) => setRole(e.target.value as Role)}
                >
                  <option value="viewer">Read only</option>
                  <option value="editor">Editor</option>
                </select>
              </label>
              <Button
                disabled={busy || !studyId}
                onClick={() => void action('invites', { studyId, role }, true)}
              >
                Invite new member to study
              </Button>
              {memberIds.length > 0 && (
                <>
                  <label>
                    Member
                    <select
                      className={field}
                      value={memberId}
                      onChange={(e) => setMemberId(e.target.value)}
                    >
                      {memberIds.map((id) => (
                        <option key={id}>{id}</option>
                      ))}
                    </select>
                  </label>
                  <Text variant="secondary">
                    {members
                      .filter((m) => m.memberId === memberId && m.studyId)
                      .map(
                        (m) =>
                          (studies.find((s) => s.studyId === m.studyId)?.registryId ?? 'Study') +
                          ' · ' +
                          m.role
                      )
                      .join(', ') || 'No assigned studies'}
                  </Text>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="secondary"
                      disabled={busy || !studyId}
                      onClick={() => void action('access', { memberId, studyId, role })}
                    >
                      Set study access
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={busy || !studyId}
                      onClick={() => void action('access', { memberId, studyId, role: 'none' })}
                    >
                      Remove study access
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={busy}
                      onClick={() => void action('members/reissue', { memberId }, true)}
                    >
                      Issue replacement sign-in link
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={busy}
                      onClick={() => {
                        if (
                          window.confirm(
                            'Revoke this member’s organization access and active sessions?'
                          )
                        )
                          void action('members/revoke', { memberId })
                      }}
                    >
                      Revoke member
                    </Button>
                  </div>
                </>
              )}
              {invite && (
                <label>
                  One-time invitation · expires in 30 minutes
                  <input
                    className={field + ' w-full'}
                    value={invite}
                    readOnly
                    onFocus={(e) => e.target.select()}
                  />
                </label>
              )}
            </Surface>
          )}
          {account.orgRole === 'owner' && (
            <Surface className="grid gap-3 rounded-xl p-5">
              <Text as="h2" variant="heading3">
                Membership and access history
              </Text>
              {audit.events.length === 0 && <Text>No access events recorded.</Text>}
              <ol aria-label="Access history" className="grid gap-3">
                {audit.events.map((entry) => (
                  <li key={entry.sequence}>
                    <strong>{eventLabels[entry.eventType]}</strong> ·{' '}
                    <time dateTime={new Date(entry.occurredAt * 1000).toISOString()}>
                      {new Date(entry.occurredAt * 1000).toLocaleString()}
                    </time>
                    <div>
                      Actor {entry.actorId} · Member {entry.memberId}
                    </div>
                    {entry.studyId && (
                      <div>
                        Study{' '}
                        {studies.find((s) => s.studyId === entry.studyId)?.registryId ??
                          entry.studyId}
                      </div>
                    )}
                    {entry.eventType === 'STUDY_ACCESS_CHANGED' ||
                    entry.eventType === 'MEMBER_REVOKED' ? (
                      <div>
                        Access {entry.previousRole ?? '—'} → {entry.newRole ?? '—'}
                      </div>
                    ) : (
                      <div>Role {entry.newRole}</div>
                    )}
                  </li>
                ))}
              </ol>
              {audit.nextBefore !== null && (
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true)
                    try {
                      const older = await api<AccessHistory>(
                        'audit?before=' + audit.nextBefore,
                        account.csrf
                      )
                      setAudit({
                        events: [...audit.events, ...older.events],
                        nextBefore: older.nextBefore
                      })
                    } catch (e) {
                      failure(e)
                    } finally {
                      setBusy(false)
                    }
                  }}
                >
                  Show earlier events
                </Button>
              )}
            </Surface>
          )}
        </>
      )}
    </main>
  )
}
createRoot(document.getElementById('root')!).render(<SponsorApp />)
