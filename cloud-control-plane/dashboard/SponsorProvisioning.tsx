import { useState, type ReactElement } from 'react'
import { Button, Surface, Text } from '@cloudflare/kumo'
import { requestAdminJson } from './admin-client.ts'
import { PilotProvisioning } from './PilotProvisioning.tsx'

export function SponsorProvisioning({
  csrfToken,
  onUnauthorized,
  onSessionMismatch,
  isCurrent
}: {
  csrfToken: string
  onUnauthorized: () => void
  onSessionMismatch: () => void
  isCurrent: () => boolean
}): ReactElement {
  const [orgs, setOrgs] = useState<{ orgId: string }[]>([])
  const [link, setLink] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const identity = { csrfToken, onUnauthorized, onSessionMismatch }
  async function perform(orgId?: string, create = false): Promise<void> {
    if (busy) return
    setBusy(true)
    setError('')
    setLink('')
    try {
      if (create || orgId) {
        const result = await requestAdminJson<{ inviteUrl: string }>(
          orgId ? '/v1/admin/sponsor/owner-invites' : '/v1/admin/sponsor/organizations',
          identity,
          orgId ? { orgId } : {}
        )
        if (!isCurrent()) return
        setLink(result.inviteUrl)
      }
      const data = await requestAdminJson<{ organizations: { orgId: string }[] }>(
        '/v1/admin/sponsor/organizations',
        identity
      )
      if (isCurrent()) setOrgs(data.organizations)
    } catch (ex) {
      if (isCurrent()) setError(ex instanceof Error ? ex.message : 'Operation failed.')
    } finally {
      if (isCurrent()) setBusy(false)
    }
  }
  return (
    <Surface className="mx-auto mb-8 grid max-w-5xl gap-3 rounded-xl p-5">
      <PilotProvisioning
        csrfToken={csrfToken}
        onUnauthorized={onUnauthorized}
        onSessionMismatch={onSessionMismatch}
        isCurrent={isCurrent}
      />
      <Text as="h2" variant="heading3">
        Sponsor workspaces
      </Text>
      <div className="flex gap-3">
        <Button disabled={busy} onClick={() => void perform(undefined, true)}>
          Create organization and owner invitation
        </Button>
        <Button variant="secondary" disabled={busy} onClick={() => void perform()}>
          List organizations
        </Button>
      </div>
      {link && (
        <label>
          One-time owner invitation · expires in 30 minutes
          <input
            className="block w-full rounded border p-2"
            value={link}
            readOnly
            onFocus={(e) => e.target.select()}
          />
        </label>
      )}
      {error && <p role="alert">{error}</p>}
      {orgs.map((o) => (
        <div className="flex items-center gap-3" key={o.orgId}>
          <code>{o.orgId}</code>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              if (
                window.confirm(
                  'End the owner’s active sessions and issue a replacement invitation?'
                )
              )
                void perform(o.orgId)
            }}
          >
            Reset owner access
          </Button>
        </div>
      ))}
    </Surface>
  )
}
