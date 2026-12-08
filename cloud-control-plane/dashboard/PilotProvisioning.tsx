import { useRef, useState, type ReactElement } from 'react'
import { Button, Text } from '@cloudflare/kumo'
import { requestAdminJson } from './admin-client.ts'
import type { PilotRelease } from '../src/pilot-accounts.ts'

interface Pilot {
  orgId: string
  subscriptionId: string
  organizationLabel: string
  contactEmail: string
  maxSeats: number
  seatsUsed: number
  endsAt: number
  status: string
}
interface Delivery extends Pilot {
  activationCode: string
  inviteUrl: string
  inviteExpiresAt: number
  release: PilotRelease
}
function utc(time: number): string {
  return new Date(time * 1000).toISOString()
}
function deliveryText(d: Delivery): string {
  const lines = [
    'ClinArc evaluation delivery — prepared for manual handoff; not sent',
    'Organization: ' + d.organizationLabel,
    'Organization ID: ' + d.orgId,
    'Desktop activation code (keep private): ' + d.activationCode,
    'Workstation seats: ' + d.maxSeats,
    'Evaluation ends: ' + utc(d.endsAt),
    'Previously signed pilot leases also stop at this deadline.',
    'Owner invitation (single use): ' + d.inviteUrl,
    'Owner invitation expires: ' + utc(d.inviteExpiresAt),
    'A fresh owner invitation can be issued below if needed.',
    'The invitation is a bearer credential. Share only with the intended organization owner.',
    'Support: hello@clinarc.io'
  ]
  if (d.release.manifest) {
    lines.push('Release metadata supplied by the operator: ' + d.release.manifest.version)
    for (const a of d.release.manifest.artifacts)
      lines.push(a.platform + ' — ' + a.signing, a.url, 'SHA-256: ' + a.sha256)
  } else
    lines.push(
      'Installer delivery is not configured. Ask the operator for an approved installer and its checksum.'
    )
  lines.push(
    'Clinical evaluation remains subject to the current pilot readiness decision. This grant does not certify clinical accuracy.'
  )
  return lines.join('\n')
}

export function PilotProvisioning({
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
  const [organizationLabel, setLabel] = useState('')
  const [contactEmail, setEmail] = useState('')
  const [maxSeats, setSeats] = useState('1')
  const [pilots, setPilots] = useState<Pilot[]>([])
  const [delivery, setDelivery] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const requestId = useRef(crypto.randomUUID())
  const identity = { csrfToken, onUnauthorized, onSessionMismatch }
  async function run(create: boolean): Promise<void> {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError('')
    setDelivery('')
    try {
      if (create) {
        const n = Number(maxSeats)
        if (!Number.isSafeInteger(n) || n < 1 || n > 25)
          throw new Error('Seats must be an integer from 1 to 25.')
        const result = await requestAdminJson<Delivery>('/v1/admin/sponsor/pilots', identity, {
          requestId: requestId.current,
          organizationLabel: organizationLabel.trim(),
          contactEmail: contactEmail.trim(),
          maxSeats: n
        })
        if (!isCurrent()) return
        requestId.current = crypto.randomUUID()
        setDelivery(deliveryText(result))
      }
      const result = await requestAdminJson<{ pilots: Pilot[] }>(
        '/v1/admin/sponsor/pilots',
        identity
      )
      if (isCurrent()) setPilots(result.pilots)
    } catch (e) {
      if (isCurrent())
        setError(
          (e instanceof Error ? e.message : 'Operation failed.') +
            ' Refresh the pilot list before retrying an uncertain request. Activation codes are shown only once.'
        )
    } finally {
      inFlight.current = false
      if (isCurrent()) setBusy(false)
    }
  }
  return (
    <section className="grid gap-3 border-b pb-5">
      <Text as="h2" variant="heading3">
        Evaluation pilots
      </Text>
      <Text>
        Create a fixed 30-day evaluation grant without Stripe. No payment or email is sent.
      </Text>
      <form
        className="grid gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          void run(true)
        }}
      >
        <label>
          Business organization name
          <input
            required
            maxLength={160}
            className="block w-full rounded border p-2"
            value={organizationLabel}
            onChange={(e) => setLabel(e.target.value)}
            disabled={busy}
          />
        </label>
        <label>
          Business contact email
          <input
            required
            type="email"
            maxLength={254}
            className="block w-full rounded border p-2"
            value={contactEmail}
            onChange={(e) => setEmail(e.target.value)}
            disabled={busy}
          />
        </label>
        <label>
          Workstation seats (1–25)
          <input
            required
            type="number"
            min={1}
            max={25}
            step={1}
            className="block rounded border p-2"
            value={maxSeats}
            onChange={(e) => setSeats(e.target.value)}
            disabled={busy}
          />
        </label>
        <Text>
          Use business contact details only. Do not enter patient data, study documents or
          confidential protocol content.
        </Text>
        <div className="flex gap-3">
          <Button type="submit" disabled={busy}>
            Create 30-day pilot and delivery copy
          </Button>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => void run(false)}>
            Refresh pilot list
          </Button>
        </div>
      </form>
      {error && <p role="alert">{error}</p>}
      {delivery && (
        <label>
          One-time delivery copy — save before leaving this page
          <textarea
            readOnly
            rows={14}
            className="block w-full rounded border p-2"
            value={delivery}
            onFocus={(e) => e.target.select()}
          />
        </label>
      )}
      {pilots.map((p) => (
        <div className="rounded border p-3" key={p.orgId}>
          <strong>{p.organizationLabel}</strong> · {p.contactEmail}
          <p>
            {p.seatsUsed}/{p.maxSeats} seats activated · Ends {utc(p.endsAt)} ·{' '}
            {p.status === 'canceled'
              ? 'Canceled'
              : p.endsAt * 1000 <= Date.now()
                ? 'Expired'
                : p.endsAt * 1000 <= Date.now() + 7 * 86400000
                  ? 'Expires within 7 days'
                  : 'Evaluation active'}
          </p>
          <code>{p.orgId}</code>
        </div>
      ))}
    </section>
  )
}
