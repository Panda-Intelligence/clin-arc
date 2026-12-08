// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  fireEvent,
  getByLabelText,
  getByRole,
  getByText,
  queryByLabelText
} from '@testing-library/dom'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { PilotProvisioning } from './PilotProvisioning.tsx'
import { PilotSeats } from '../sponsor/PilotSeats.tsx'

const original = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
const fetchMock = vi.fn<typeof fetch>()
let root: Root
let container: HTMLDivElement
const fail = vi.fn(),
  mismatch = vi.fn()
beforeAll(() =>
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
)
beforeEach(() => {
  fetchMock.mockReset()
  fail.mockReset()
  mismatch.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
afterAll(() => {
  if (original) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', original)
  else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
})
const mount = (current = () => true) =>
  act(async () =>
    root.render(
      <PilotProvisioning
        csrfToken="test-csrf"
        onUnauthorized={fail}
        onSessionMismatch={mismatch}
        isCurrent={current}
      />
    )
  )
async function input(label: string, value: string): Promise<void> {
  await act(async () => fireEvent.change(getByLabelText(container, label), { target: { value } }))
}
const delivery = {
  orgId: 'fixture-org',
  organizationLabel: 'Sponsor Example',
  contactEmail: 'owner@example.test',
  activationCode: 'CLINARC-ACT-ABCD-EFGH-JKLM',
  maxSeats: 3,
  endsAt: 1800000000,
  inviteUrl: 'https://app.clinarc.test/sponsor/#invite=one-time',
  inviteExpiresAt: 1797410000,
  release: { state: 'unconfigured', manifest: null }
}
it('prepares one-time manual delivery with CSRF, shows missing installers and does not resend a pending request', async () => {
  await mount()
  await input('Business organization name', 'Sponsor Example')
  await input('Business contact email', 'owner@example.test')
  await input('Workstation seats (1–25)', '3')
  let finish!: (value: Response) => void
  fetchMock.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  const create = getByRole(container, 'button', { name: 'Create 30-day pilot and delivery copy' })
  await act(async () => {
    fireEvent.click(create)
    fireEvent.click(create)
  })
  expect(fetchMock).toHaveBeenCalledTimes(1)
  const [url, init] = fetchMock.mock.calls[0]
  expect(url).toBe('/v1/admin/sponsor/pilots')
  expect(new Headers(init?.headers).get('x-clinarc-csrf')).toBe('test-csrf')
  expect(JSON.parse(String(init?.body))).toMatchObject({
    organizationLabel: 'Sponsor Example',
    contactEmail: 'owner@example.test',
    maxSeats: 3
  })
  fetchMock.mockResolvedValueOnce(
    Response.json({ pilots: [{ ...delivery, seatsUsed: 0, status: 'trialing' }] })
  )
  await act(async () => finish(Response.json(delivery, { status: 201 })))
  const copy = getByLabelText<HTMLTextAreaElement>(
    container,
    'One-time delivery copy — save before leaving this page'
  )
  expect(copy.value).toContain(delivery.activationCode)
  expect(copy.value).toContain('prepared for manual handoff; not sent')
  expect(copy.value).toContain('Installer delivery is not configured')
  expect(getByText(container, /0\/3 seats activated/)).toBeTruthy()
})

it('discards stale-session delivery without showing activation secrets', async () => {
  let current = true
  await mount(() => current)
  await input('Business organization name', 'Sponsor Example')
  await input('Business contact email', 'owner@example.test')
  let finish!: (value: Response) => void
  fetchMock.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  await act(async () =>
    fireEvent.click(
      getByRole(container, 'button', { name: 'Create 30-day pilot and delivery copy' })
    )
  )
  current = false
  await act(async () => finish(Response.json(delivery, { status: 201 })))
  expect(queryByLabelText(container, /One-time delivery copy/)).toBeNull()
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('owner seat panel explains release effects and passes only the selected seat after confirmation', async () => {
  const release = vi.fn()
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  await act(async () =>
    root.render(
      <PilotSeats
        busy={false}
        releaseSeat={release}
        snapshot={{
          account: {
            organizationLabel: 'Sponsor Example',
            maxSeats: 2,
            seatsUsed: 1,
            endsAt: 1800000000,
            status: 'trialing'
          },
          now: 1799990000,
          release: { state: 'unconfigured', manifest: null },
          seats: [
            {
              seatId: 'seat_alpha',
              devicePrefix: '12345678',
              appVersion: '1.4.1',
              lastRefreshAt: 1799990000
            }
          ]
        }}
      />
    )
  )
  const button = getByRole(container, 'button', { name: 'Release workstation' })
  await act(async () => fireEvent.click(button))
  expect(release).not.toHaveBeenCalled()
  confirm.mockReturnValue(true)
  await act(async () => fireEvent.click(button))
  expect(release).toHaveBeenCalledWith('seat_alpha')
  expect(getByText(container, /Previously signed leases keep their existing expiry/)).toBeTruthy()
})
