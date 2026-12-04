// @vitest-environment jsdom
import { act, StrictMode, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  fireEvent,
  getByLabelText,
  getByRole,
  getByText,
  queryByText,
  waitFor
} from '@testing-library/dom'
import { Toasty } from '@cloudflare/kumo'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MinimalControlPlaneService,
  seedOperationalPreviewState,
  type ControlPlaneAdminOverview
} from '../src/control-plane-core.ts'
import { ControlPlaneDashboard, type ControlPlaneDashboardProps } from './ControlPlaneDashboard.tsx'

const originalActEnvironment = Object.getOwnPropertyDescriptor(
  globalThis,
  'IS_REACT_ACT_ENVIRONMENT'
)
const fetchMock = vi.fn<typeof fetch>()
let container: HTMLDivElement
let root: Root

function snapshot(database: string): ControlPlaneAdminOverview {
  const service = new MinimalControlPlaneService()
  seedOperationalPreviewState(service, 1_800_000_000)
  const overview = service.getAdminOverview(1_800_000_000)
  return {
    ...overview,
    isolationBoundary: { ...overview.isolationBoundary, d1Database: database }
  }
}

function dashboard(props: ControlPlaneDashboardProps, strict: boolean): ReactElement {
  const content = (
    <Toasty>
      <ControlPlaneDashboard {...props} />
    </Toasty>
  )
  return strict ? <StrictMode>{content}</StrictMode> : content
}

async function mount(props: ControlPlaneDashboardProps = {}, strict = false): Promise<void> {
  await act(async () => {
    root.render(dashboard(props, strict))
  })
}

async function clickButton(name: string): Promise<void> {
  await act(async () => {
    fireEvent.click(getByRole(container, 'button', { name }))
  })
}

async function editToken(token: string): Promise<void> {
  await act(async () => {
    fireEvent.change(getByLabelText(container, 'Admin bearer token'), { target: { value: token } })
  })
}

function authorizationAt(index: number): string | null {
  return new Headers(fetchMock.mock.calls[index]?.[1]?.headers).get('authorization')
}

beforeAll(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    configurable: true,
    writable: true,
    value: true
  })
})

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  container.remove()
  delete document.documentElement.dataset.mode
  vi.unstubAllGlobals()
})

afterAll(() => {
  if (originalActEnvironment) {
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', originalActEnvironment)
  } else {
    Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
  }
})

describe('ControlPlaneDashboard snapshot loading', () => {
  it('loads the initial snapshot through the real request client', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(snapshot('db-bootstrap')))
    await mount({ defaultAdminToken: ' bootstrap-token ' })

    await waitFor(() => expect(getByText(container, 'db-bootstrap')).toBeTruthy())
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/v1/admin/overview')
    expect(authorizationAt(0)).toBe('Bearer bootstrap-token')
    expect(
      getByRole<HTMLButtonElement>(container, 'button', { name: 'Mint seat code' }).disabled
    ).toBe(false)
  })

  it('retains a supplied initial snapshot until an explicit refresh', async () => {
    await mount({ initialOverview: snapshot('db-supplied'), defaultAdminToken: 'existing-token' })
    expect(getByText(container, 'db-supplied')).toBeTruthy()
    expect(fetchMock).not.toHaveBeenCalled()

    fetchMock.mockResolvedValueOnce(Response.json(snapshot('db-refreshed')))
    await clickButton('Refresh')
    await waitFor(() => expect(getByText(container, 'db-refreshed')).toBeTruthy())
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(authorizationAt(0)).toBe('Bearer existing-token')
  })

  it('requires Connect after credentials change and sends the newly applied token', async () => {
    await mount({ initialOverview: snapshot('db-old-connection'), defaultAdminToken: 'old-token' })
    await editToken('new-token')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(
      getByRole<HTMLButtonElement>(container, 'button', { name: 'Mint seat code' }).disabled
    ).toBe(true)

    fetchMock.mockResolvedValueOnce(Response.json(snapshot('db-new-connection')))
    await clickButton('Connect')
    await waitFor(() => expect(getByText(container, 'db-new-connection')).toBeTruthy())
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(authorizationAt(0)).toBe('Bearer new-token')
    expect(getByRole<HTMLButtonElement>(container, 'button', { name: 'Refresh' }).disabled).toBe(
      false
    )
    expect(
      getByRole<HTMLButtonElement>(container, 'button', { name: 'Mint seat code' }).disabled
    ).toBe(false)
  })

  it('ignores an earlier pending response after StrictMode replay and a new connection', async () => {
    let releaseOldResponse: (response: Response) => void = () => {
      throw new Error('The initial request did not start')
    }
    fetchMock
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            releaseOldResponse = resolve
          })
      )
      .mockResolvedValueOnce(Response.json(snapshot('db-active-old-token')))
      .mockResolvedValueOnce(Response.json(snapshot('db-current-new-token')))

    await mount({ defaultAdminToken: 'old-token' }, true)
    await waitFor(() => expect(getByText(container, 'db-active-old-token')).toBeTruthy())
    expect(fetchMock).toHaveBeenCalledTimes(2)

    await editToken('new-token')
    await clickButton('Connect')
    await waitFor(() => expect(getByText(container, 'db-current-new-token')).toBeTruthy())
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(authorizationAt(2)).toBe('Bearer new-token')

    await act(async () => {
      releaseOldResponse(Response.json(snapshot('db-stale-old-token')))
    })
    expect(getByText(container, 'db-current-new-token')).toBeTruthy()
    expect(queryByText(container, 'db-stale-old-token')).toBeNull()
  })

  it('preserves the last snapshot after failure and recovers through Refresh', async () => {
    await mount({ initialOverview: snapshot('db-retained'), defaultAdminToken: 'same-token' })
    fetchMock.mockRejectedValueOnce(new TypeError('Synthetic offline transport'))
    await clickButton('Refresh')

    await waitFor(() =>
      expect(getByText(container, 'Control-plane synchronization issue')).toBeTruthy()
    )
    expect(getByText(container, 'db-retained')).toBeTruthy()
    expect(
      getByRole<HTMLButtonElement>(container, 'button', { name: 'Mint seat code' }).disabled
    ).toBe(true)

    fetchMock.mockResolvedValueOnce(Response.json(snapshot('db-recovered')))
    await clickButton('Refresh')
    await waitFor(() => expect(getByText(container, 'db-recovered')).toBeTruthy())
    expect(queryByText(container, 'Control-plane synchronization issue')).toBeNull()
    expect(
      getByRole<HTMLButtonElement>(container, 'button', { name: 'Mint seat code' }).disabled
    ).toBe(false)
    expect(authorizationAt(1)).toBe('Bearer same-token')
  })
})
