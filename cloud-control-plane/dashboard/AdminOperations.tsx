import type { ReactElement } from 'react'
import { Button, Empty, InlineCopyText, LayerCard, Table, Text } from '@cloudflare/kumo'
import type { ActivatedDeviceSeatRow, AdminAuditEventRow } from '../src/control-plane-core.ts'

function timestamp(value: number): string {
  return new Date(value * 1000).toISOString().replace('T', ' ').slice(0, 19) + ' UTC'
}

export function ActivatedDeviceSeats({
  seats,
  disabled,
  onRelease
}: {
  readonly seats: readonly ActivatedDeviceSeatRow[]
  readonly disabled: boolean
  readonly onRelease: (seat: ActivatedDeviceSeatRow) => void
}): ReactElement {
  return (
    <section className="grid gap-3" aria-label="Activated workstations">
      <Text as="h3" variant="heading3">Activated workstations</Text>
      {seats.length === 0 ? (
        <LayerCard className="px-5 py-8">
          <Empty title="No activated workstations" description="Redeemed activation codes will appear here with a masked device fingerprint." />
        </LayerCard>
      ) : (
        <LayerCard className="overflow-x-auto p-0">
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.Head>Seat and subscription</Table.Head>
                <Table.Head>Device fingerprint</Table.Head>
                <Table.Head>App version</Table.Head>
                <Table.Head>Last lease refresh</Table.Head>
                <Table.Head>Action</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {seats.map((seat) => (
                <Table.Row key={seat.seatId}>
                  <Table.Cell>
                    <div className="grid gap-1">
                      <InlineCopyText value={seat.seatId}>{seat.seatId}</InlineCopyText>
                      <Text variant="secondary">{seat.subscriptionId}</Text>
                    </div>
                  </Table.Cell>
                  <Table.Cell><span className="font-mono">{seat.deviceFingerprintPrefix}…</span></Table.Cell>
                  <Table.Cell>{seat.appVersion}</Table.Cell>
                  <Table.Cell>{timestamp(seat.lastLeaseRefreshSec)}</Table.Cell>
                  <Table.Cell>
                    <Button variant="secondary" size="sm" disabled={disabled} aria-label={`Release seat ${seat.seatId}`} onClick={() => onRelease(seat)}>Release seat</Button>
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </LayerCard>
      )}
    </section>
  )
}

export function AdminAuditEvents({
  events
}: {
  readonly events: readonly AdminAuditEventRow[]
}): ReactElement {
  return (
    <section className="grid gap-3" aria-label="Recent administrator activity">
      <div className="grid gap-1.5">
        <Text as="h2" variant="heading3">Recent administrator activity</Text>
        <Text variant="secondary">Recent completed operations. Credentials and full activation codes are excluded.</Text>
      </div>
      {events.length === 0 ? (
        <LayerCard className="px-5 py-8">
          <Empty title="No recorded administrator operations" description="Completed lease, activation and rule-pack operations will appear here." />
        </LayerCard>
      ) : (
        <LayerCard className="overflow-x-auto p-0">
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.Head>Recorded</Table.Head>
                <Table.Head>Operation</Table.Head>
                <Table.Head>Target</Table.Head>
                <Table.Head>Result</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {events.map((event) => (
                <Table.Row key={event.auditId}>
                  <Table.Cell>{timestamp(event.recordedAtSec)}</Table.Cell>
                  <Table.Cell><span className="font-mono">{event.actionType}</span></Table.Cell>
                  <Table.Cell>{event.targetId}</Table.Cell>
                  <Table.Cell>{event.summary}</Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </LayerCard>
      )}
    </section>
  )
}
