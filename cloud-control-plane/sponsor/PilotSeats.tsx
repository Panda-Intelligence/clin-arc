import type { ReactElement } from 'react'
import { Button, Surface, Text } from '@cloudflare/kumo'
import type { PilotRelease } from '../src/pilot-accounts.ts'

export interface PilotAccountSnapshot {
  account: {
    organizationLabel: string
    maxSeats: number
    seatsUsed: number
    endsAt: number
    status: string
  } | null
  seats: { seatId: string; devicePrefix: string; appVersion: string; lastRefreshAt: number }[]
  release: PilotRelease
  now: number
}
export function PilotSeats({
  snapshot,
  busy,
  releaseSeat
}: {
  snapshot: PilotAccountSnapshot | null
  busy: boolean
  releaseSeat: (seatId: string) => void
}): ReactElement | null {
  if (!snapshot?.account) return null
  const a = snapshot.account
  return (
    <Surface className="grid gap-3 rounded-xl p-5">
      <Text as="h2" variant="heading3">
        Desktop evaluation seats
      </Text>
      <Text>
        {a.organizationLabel} · {a.seatsUsed}/{a.maxSeats} workstations ·{' '}
        {a.status === 'canceled'
          ? 'Canceled'
          : snapshot.now >= a.endsAt
            ? 'Expired'
            : 'Evaluation active'}
      </Text>
      <Text>Evaluation and cached pilot leases end {new Date(a.endsAt * 1000).toISOString()}.</Text>
      <Text>
        Releasing a workstation stops future renewal. Previously signed leases keep their existing
        expiry.
      </Text>
      {snapshot.seats.map((s) => (
        <div className="flex flex-wrap items-center gap-3 rounded border p-3" key={s.seatId}>
          <span>
            Device {s.devicePrefix}… · App {s.appVersion}
          </span>
          <span>Last refresh {new Date(s.lastRefreshAt * 1000).toISOString()}</span>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              if (
                window.confirm(
                  'Release this workstation seat? Its existing offline lease keeps its current expiry.'
                )
              )
                releaseSeat(s.seatId)
            }}
          >
            Release workstation
          </Button>
        </div>
      ))}
      {!snapshot.seats.length && <Text>No workstations are activated.</Text>}
      {snapshot.release.manifest ? (
        <div className="grid gap-2">
          <Text>Operator-provided release {snapshot.release.manifest.version}</Text>
          {snapshot.release.manifest.artifacts.map((file) => (
            <div key={file.platform}>
              <a href={file.url} target="_blank" rel="noreferrer">
                Download {file.platform}
              </a>{' '}
              · {file.signing}
              <p className="break-all">SHA-256: {file.sha256}</p>
            </div>
          ))}
        </div>
      ) : (
        <Text>
          Installer delivery is not configured. Request the approved installer and checksum from
          your ClinArc operator.
        </Text>
      )}
    </Surface>
  )
}
