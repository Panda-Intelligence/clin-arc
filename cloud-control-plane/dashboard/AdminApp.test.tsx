// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  fireEvent,
  getByRole,
  getByText,
  queryByLabelText,
  queryByRole,
  queryByText,
  waitFor
} from '@testing-library/dom'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { AdminApp } from './AdminApp.tsx'
import {
  MinimalControlPlaneService,
  seedOperationalPreviewState
} from '../src/control-plane-core.ts'

const fetchMock = vi.fn<typeof fetch>()
const originalActEnvironment = Object.getOwnPropertyDescriptor(
  globalThis,
  'IS_REACT_ACT_ENVIRONMENT'
)
const providers = [
  { id: 'google', label: 'Google', loginPath: '/v1/auth/login/google', enabled: true },
  { id: 'microsoft', label: 'Microsoft', loginPath: '/v1/auth/login/microsoft', enabled: true }
]
const signedOut = {
  authenticated: false,
  localPreview: false,
  user: null,
  csrfToken: null,
  expiresAtSec: null,
  providers
}
const signedIn = {
  ...signedOut,
  authenticated: true,
  user: { provider: 'google', displayName: 'Isaac' },
  csrfToken: 'fixture-csrf',
  expiresAtSec: Math.floor(Date.now() / 1000) + 3600
}
let root: Root
let container: HTMLDivElement

function overview(): ReturnType<MinimalControlPlaneService['getAdminOverview']> {
  const service = new MinimalControlPlaneService()
  seedOperationalPreviewState(service, Math.floor(Date.now() / 1000))
  return service.getAdminOverview(Math.floor(Date.now() / 1000))
}

async function mount(): Promise<void> {
  await act(async () => root.render(<AdminApp />))
}

beforeAll(() =>
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
)
beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  window.history.replaceState({}, '', '/')
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
afterAll(() => {
  if (originalActEnvironment)
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', originalActEnvironment)
  else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
})

it('shows Google and Microsoft entry links before requesting any admin data', async () => {
  fetchMock.mockResolvedValueOnce(Response.json(signedOut))
  await mount()
  expect(
    getByRole<HTMLAnchorElement>(container, 'link', { name: 'Continue with Google' }).getAttribute(
      'href'
    )
  ).toBe('/v1/auth/login/google')
  expect(
    getByRole<HTMLAnchorElement>(container, 'link', {
      name: 'Continue with Microsoft'
    }).getAttribute('href')
  ).toBe('/v1/auth/login/microsoft')
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(fetchMock.mock.calls[0]?.[0]).toBe('/v1/auth/session')
  expect(queryByLabelText(container, 'Admin bearer token')).toBeNull()
})

it('uses the cookie session for operations and sends CSRF on a real dashboard mutation', async () => {
  const snapshot = overview()
  fetchMock
    .mockResolvedValueOnce(Response.json(signedIn))
    .mockResolvedValueOnce(Response.json(snapshot))
  await mount()
  await waitFor(() => expect(getByText(container, 'Isaac')).toBeTruthy())
  expect(queryByLabelText(container, 'Admin bearer token')).toBeNull()
  await act(async () =>
    fireEvent.click(getByRole(container, 'button', { name: 'Issue offline lease' }))
  )
  fetchMock
    .mockImplementationOnce(async (_input, init) => {
      const payload = JSON.parse(String(init?.body)) as { subscriptionId: string }
      return Response.json({
        lease: {
          subscriptionId: payload.subscriptionId,
          signatureBase64: 'fixture-signature',
          offlineGraceUntilSec: 1
        }
      })
    })
    .mockResolvedValueOnce(Response.json(snapshot))
  await act(async () => fireEvent.click(getByRole(document.body, 'button', { name: 'Sign lease' })))
  const mutation = fetchMock.mock.calls.find(([url]) => url === '/v1/admin/leases/issue')
  expect(mutation).toBeTruthy()
  expect(new Headers(mutation?.[1]?.headers).get('x-clinarc-csrf')).toBe('fixture-csrf')
  expect(new Headers(mutation?.[1]?.headers).has('authorization')).toBe(false)
  expect(mutation?.[1]?.credentials).toBe('same-origin')
})

it('logs out on the server and returns to the provider chooser', async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json(signedIn))
    .mockResolvedValueOnce(Response.json(overview()))
  await mount()
  fetchMock
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockRejectedValueOnce(new Error('subsequent session request unavailable'))
  await act(async () => fireEvent.click(getByRole(container, 'button', { name: 'Sign out' })))
  expect(getByRole(container, 'link', { name: 'Continue with Google' })).toBeTruthy()
  const logout = fetchMock.mock.calls.find(([url]) => url === '/v1/auth/logout')
  expect(fetchMock).toHaveBeenCalledTimes(3)
  expect(logout?.[1]?.method).toBe('POST')
  expect(new Headers(logout?.[1]?.headers).get('x-clinarc-csrf')).toBe('fixture-csrf')
})

it('shows configuration and access-denied states without granting dashboard access', async () => {
  window.history.replaceState({}, '', '/?auth_error=access_denied')
  fetchMock.mockResolvedValueOnce(
    Response.json({
      ...signedOut,
      providers: providers.map((provider) => ({ ...provider, enabled: false }))
    })
  )
  await mount()
  expect(
    getByText(
      container,
      'This account does not have ClinArc administrator access. Contact your administrator.'
    )
  ).toBeTruthy()
  expect(
    getByRole<HTMLButtonElement>(container, 'button', { name: 'Continue with Google' }).disabled
  ).toBe(true)
  expect(
    getByRole<HTMLButtonElement>(container, 'button', { name: 'Continue with Microsoft' }).disabled
  ).toBe(true)
  expect(queryByRole(container, 'button', { name: 'Issue offline lease' })).toBeNull()
})

it('clears private dashboard data on a non-JSON expired-session 401', async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json(signedIn))
    .mockResolvedValueOnce(Response.json(overview()))
  await mount()
  fetchMock.mockResolvedValueOnce(
    new Response('<html>Sign in required</html>', {
      status: 401,
      headers: { 'content-type': 'text/html' }
    })
  )
  await act(async () => fireEvent.click(getByRole(container, 'button', { name: 'Refresh' })))
  expect(getByRole(container, 'link', { name: 'Continue with Google' })).toBeTruthy()
  expect(queryByRole(container, 'button', { name: 'Issue offline lease' })).toBeNull()
})

it('expires the private view at the server session deadline without a user action', async () => {
  vi.useFakeTimers()
  fetchMock
    .mockResolvedValueOnce(
      Response.json({ ...signedIn, expiresAtSec: Math.floor(Date.now() / 1000) + 2 })
    )
    .mockResolvedValueOnce(Response.json(overview()))
  await mount()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2100)
  })
  expect(getByRole(container, 'link', { name: 'Continue with Microsoft' })).toBeTruthy()
  expect(queryByRole(container, 'button', { name: 'Issue offline lease' })).toBeNull()
})

it('bounds logout network time and does not claim success when revocation is unconfirmed', async () => {
  vi.useFakeTimers()
  fetchMock
    .mockResolvedValueOnce(Response.json(signedIn))
    .mockResolvedValueOnce(Response.json(overview()))
  await mount()
  fetchMock.mockImplementationOnce(
    (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
  )
  await act(async () => fireEvent.click(getByRole(container, 'button', { name: 'Sign out' })))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15001)
  })
  expect(
    getByText(
      container,
      'Sign-out could not be confirmed. Retry before leaving this shared device.'
    )
  ).toBeTruthy()
  expect(getByRole<HTMLButtonElement>(container, 'button', { name: 'Sign out' }).disabled).toBe(
    false
  )
})

it('clears a rotated session before confirming the current account and requires an explicit retry', async () => {
  const oldSnapshot = {
    ...overview(),
    isolationBoundary: { ...overview().isolationBoundary, d1Database: 'private-before-rotation' }
  }
  const newSnapshot = {
    ...overview(),
    isolationBoundary: { ...overview().isolationBoundary, d1Database: 'private-after-rotation' }
  }
  const rotatedSession = {
    ...signedIn,
    user: { provider: 'microsoft', displayName: 'Current administrator' },
    csrfToken: 'rotated-csrf'
  }
  fetchMock
    .mockResolvedValueOnce(Response.json(signedIn))
    .mockResolvedValueOnce(Response.json(oldSnapshot))
  await mount()
  expect(getByText(container, 'private-before-rotation')).toBeTruthy()
  await act(async () =>
    fireEvent.click(getByRole(container, 'button', { name: 'Issue offline lease' }))
  )

  let confirmSession: (response: Response) => void = () => {
    throw new Error('Session confirmation did not start')
  }
  fetchMock
    .mockResolvedValueOnce(Response.json({ error: 'INVALID_CSRF' }, { status: 403 }))
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          confirmSession = resolve
        })
    )
  await act(async () => fireEvent.click(getByRole(document.body, 'button', { name: 'Sign lease' })))
  expect(queryByText(container, 'Isaac')).toBeNull()
  expect(queryByText(container, 'private-before-rotation')).toBeNull()
  expect(queryByRole(container, 'button', { name: 'Issue offline lease' })).toBeNull()
  expect(queryByRole(document.body, 'button', { name: 'Sign lease' })).toBeNull()
  expect(getByText(container, 'Checking your session…')).toBeTruthy()

  fetchMock.mockResolvedValueOnce(Response.json(newSnapshot))
  await act(async () => confirmSession(Response.json(rotatedSession)))
  expect(getByText(container, 'Current administrator')).toBeTruthy()
  expect(getByText(container, 'private-after-rotation')).toBeTruthy()
  expect(queryByText(container, 'private-before-rotation')).toBeNull()
  expect(queryByRole(document.body, 'button', { name: 'Sign lease' })).toBeNull()
  expect(
    getByText(
      container,
      'Your administrator session changed. Review the current account before retrying your action.'
    )
  ).toBeTruthy()
  expect(fetchMock.mock.calls.filter(([url]) => url === '/v1/admin/leases/issue')).toHaveLength(1)

  await act(async () =>
    fireEvent.click(getByRole(container, 'button', { name: 'Issue offline lease' }))
  )
  fetchMock
    .mockImplementationOnce(async (_input, init) => {
      const payload = JSON.parse(String(init?.body)) as { subscriptionId: string }
      return Response.json({
        lease: {
          subscriptionId: payload.subscriptionId,
          signatureBase64: 'current-session-signature',
          offlineGraceUntilSec: 1
        }
      })
    })
    .mockResolvedValueOnce(Response.json(newSnapshot))
  await act(async () => fireEvent.click(getByRole(document.body, 'button', { name: 'Sign lease' })))
  const mutations = fetchMock.mock.calls.filter(([url]) => url === '/v1/admin/leases/issue')
  expect(mutations).toHaveLength(2)
  expect(new Headers(mutations[1]?.[1]?.headers).get('x-clinarc-csrf')).toBe('rotated-csrf')
})

for (const kind of ['operation-error', 'unreadable-response'] as const) {
  it('keeps ordinary 403 ' + kind + ' separate from session rotation', async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json(signedIn))
      .mockResolvedValueOnce(Response.json(overview()))
    await mount()
    await act(async () =>
      fireEvent.click(getByRole(container, 'button', { name: 'Issue offline lease' }))
    )
    fetchMock.mockResolvedValueOnce(
      kind === 'operation-error'
        ? Response.json({ error: 'SUBSCRIPTION_NOT_ENTITLED' }, { status: 403 })
        : new Response('Forbidden', { status: 403 })
    )
    await act(async () =>
      fireEvent.click(getByRole(document.body, 'button', { name: 'Sign lease' }))
    )
    expect(getByText(container, 'Isaac')).toBeTruthy()
    expect(getByRole(document.body, 'button', { name: 'Sign lease' })).toBeTruthy()
    expect(queryByRole(container, 'link', { name: 'Continue with Google' })).toBeNull()
    expect(fetchMock.mock.calls.filter(([url]) => url === '/v1/auth/session')).toHaveLength(1)
  })
}

it('confirms a rotated session after logout refusal without automatically logging out that account', async () => {
  const rotatedSession = {
    ...signedIn,
    user: { provider: 'microsoft', displayName: 'Current administrator' },
    csrfToken: 'rotated-csrf'
  }
  fetchMock
    .mockResolvedValueOnce(Response.json(signedIn))
    .mockResolvedValueOnce(Response.json(overview()))
  await mount()
  fetchMock
    .mockResolvedValueOnce(Response.json({ error: 'INVALID_CSRF' }, { status: 403 }))
    .mockResolvedValueOnce(Response.json(rotatedSession))
    .mockResolvedValueOnce(Response.json(overview()))
  await act(async () => fireEvent.click(getByRole(container, 'button', { name: 'Sign out' })))
  expect(getByText(container, 'Current administrator')).toBeTruthy()
  expect(queryByText(container, 'Isaac')).toBeNull()
  expect(fetchMock.mock.calls.filter(([url]) => url === '/v1/auth/logout')).toHaveLength(1)

  fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
  await act(async () => fireEvent.click(getByRole(container, 'button', { name: 'Sign out' })))
  const logouts = fetchMock.mock.calls.filter(([url]) => url === '/v1/auth/logout')
  expect(logouts).toHaveLength(2)
  expect(new Headers(logouts[1]?.[1]?.headers).get('x-clinarc-csrf')).toBe('rotated-csrf')
  expect(getByRole(container, 'link', { name: 'Continue with Google' })).toBeTruthy()
  expect(queryByRole(container, 'button', { name: 'Issue offline lease' })).toBeNull()
})

it('keeps private state cleared if the current session cannot be confirmed after a mismatch', async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json(signedIn))
    .mockResolvedValueOnce(Response.json(overview()))
  await mount()
  fetchMock
    .mockResolvedValueOnce(Response.json({ error: 'INVALID_CSRF' }, { status: 403 }))
    .mockRejectedValueOnce(new Error('Session confirmation unavailable'))
  await act(async () => fireEvent.click(getByRole(container, 'button', { name: 'Sign out' })))
  expect(queryByText(container, 'Isaac')).toBeNull()
  expect(queryByRole(container, 'button', { name: 'Issue offline lease' })).toBeNull()
  expect(getByRole(container, 'button', { name: 'Retry' })).toBeTruthy()
  expect(fetchMock.mock.calls.filter(([url]) => url === '/v1/auth/logout')).toHaveLength(1)
})

it('clears private data when logout receives an unreadable unauthorized response', async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json(signedIn))
    .mockResolvedValueOnce(Response.json(overview()))
  await mount()
  fetchMock.mockResolvedValueOnce(new Response('Sign in required', { status: 401 }))
  await act(async () => fireEvent.click(getByRole(container, 'button', { name: 'Sign out' })))
  expect(queryByText(container, 'Isaac')).toBeNull()
  expect(queryByRole(container, 'button', { name: 'Issue offline lease' })).toBeNull()
  expect(getByRole(container, 'link', { name: 'Continue with Google' })).toBeTruthy()
  expect(
    getByText(container, 'Your administrator session has expired. Sign in again.')
  ).toBeTruthy()
})

it('does not treat an unexpected successful logout response as confirmed revocation', async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json(signedIn))
    .mockResolvedValueOnce(Response.json(overview()))
  await mount()
  fetchMock.mockResolvedValueOnce(Response.json({ ok: true }))
  await act(async () => fireEvent.click(getByRole(container, 'button', { name: 'Sign out' })))
  expect(getByText(container, 'Isaac')).toBeTruthy()
  expect(
    getByText(
      container,
      'Sign-out could not be confirmed. Retry before leaving this shared device.'
    )
  ).toBeTruthy()
  expect(queryByRole(container, 'link', { name: 'Continue with Google' })).toBeNull()
})

for (const phase of ['starting', 'pending', 'confirmed'] as const) {
  it('ignores stale overview authorization after a replacement session is ' + phase, async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json(signedIn))
      .mockResolvedValueOnce(Response.json(overview()))
    await mount()
    let releaseOldOverview: (response: Response) => void = () => {
      throw new Error('Old overview did not start')
    }
    let confirmCurrentSession: (response: Response) => void = () => {
      throw new Error('Current session confirmation did not start')
    }
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          releaseOldOverview = resolve
        })
    )
    await act(async () => fireEvent.click(getByRole(container, 'button', { name: 'Refresh' })))
    fetchMock
      .mockResolvedValueOnce(Response.json({ error: 'INVALID_CSRF' }, { status: 403 }))
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            confirmCurrentSession = resolve
            if (phase === 'starting')
              releaseOldOverview(new Response('Old session unauthorized', { status: 401 }))
          })
      )
    await act(async () => fireEvent.click(getByRole(container, 'button', { name: 'Sign out' })))
    const confirm = async (): Promise<void> => {
      fetchMock.mockResolvedValueOnce(Response.json(overview()))
      await act(async () =>
        confirmCurrentSession(
          Response.json({
            ...signedIn,
            user: { provider: 'microsoft', displayName: 'Replacement administrator' },
            csrfToken: 'replacement-csrf'
          })
        )
      )
    }
    if (phase === 'confirmed') await confirm()
    if (phase !== 'starting')
      await act(async () =>
        releaseOldOverview(new Response('Old session unauthorized', { status: 401 }))
      )
    if (phase !== 'confirmed') await confirm()
    expect(getByText(container, 'Replacement administrator')).toBeTruthy()
    expect(queryByRole(container, 'link', { name: 'Continue with Google' })).toBeNull()
    expect(fetchMock.mock.calls.filter(([url]) => url === '/v1/auth/session')).toHaveLength(2)
    expect(fetchMock.mock.calls.filter(([url]) => url === '/v1/auth/logout')).toHaveLength(1)
  })
}

for (const boundary of ['logout', 'rotation'] as const) {
  it('clears private toasts at the ' + boundary + ' session boundary', async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json(signedIn))
      .mockResolvedValueOnce(Response.json(overview()))
    await mount()
    await act(async () =>
      fireEvent.click(getByRole(container, 'button', { name: 'Issue offline lease' }))
    )
    fetchMock
      .mockImplementationOnce(async (_input, init) => {
        const payload = JSON.parse(String(init?.body)) as { subscriptionId: string }
        return Response.json({
          lease: {
            subscriptionId: payload.subscriptionId,
            signatureBase64: 'private-session-signature',
            offlineGraceUntilSec: 1
          }
        })
      })
      .mockResolvedValueOnce(Response.json(overview()))
    await act(async () =>
      fireEvent.click(getByRole(document.body, 'button', { name: 'Sign lease' }))
    )
    await waitFor(() => expect(getByText(document.body, 'Offline lease signed')).toBeTruthy())
    if (boundary === 'logout') {
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
    } else {
      fetchMock
        .mockResolvedValueOnce(Response.json({ error: 'INVALID_CSRF' }, { status: 403 }))
        .mockResolvedValueOnce(
          Response.json({
            ...signedIn,
            user: { provider: 'microsoft', displayName: 'Replacement administrator' },
            csrfToken: 'replacement-csrf'
          })
        )
        .mockResolvedValueOnce(Response.json(overview()))
    }
    await act(async () => fireEvent.click(getByRole(container, 'button', { name: 'Sign out' })))
    expect(queryByText(document.body, 'Offline lease signed')).toBeNull()
    expect(queryByText(document.body, /^Ed25519 lease refreshed for /)).toBeNull()
  })
}

it('suppresses a late mutation success and follow-up refresh after session expiry', async () => {
  vi.useFakeTimers()
  fetchMock
    .mockResolvedValueOnce(
      Response.json({ ...signedIn, expiresAtSec: Math.floor(Date.now() / 1000) + 2 })
    )
    .mockResolvedValueOnce(Response.json(overview()))
  await mount()
  await act(async () =>
    fireEvent.click(getByRole(container, 'button', { name: 'Issue offline lease' }))
  )
  let releaseMutation: () => void = () => {
    throw new Error('Mutation did not start')
  }
  fetchMock.mockImplementationOnce(
    (_input, init) =>
      new Promise<Response>((resolve) => {
        const payload = JSON.parse(String(init?.body)) as { subscriptionId: string }
        releaseMutation = () =>
          resolve(
            Response.json({
              lease: {
                subscriptionId: payload.subscriptionId,
                signatureBase64: 'late-private-signature',
                offlineGraceUntilSec: 1
              }
            })
          )
      })
  )
  await act(async () => fireEvent.click(getByRole(document.body, 'button', { name: 'Sign lease' })))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2100)
  })
  expect(getByRole(container, 'link', { name: 'Continue with Google' })).toBeTruthy()
  fetchMock.mockResolvedValueOnce(Response.json(overview()))
  await act(async () => releaseMutation())
  expect(queryByText(document.body, 'Offline lease signed')).toBeNull()
  expect(queryByText(document.body, /^Ed25519 lease refreshed for /)).toBeNull()
  expect(fetchMock.mock.calls.filter(([url]) => url === '/v1/admin/overview')).toHaveLength(1)
  expect(fetchMock.mock.calls.filter(([url]) => url === '/v1/admin/leases/issue')).toHaveLength(1)
})

it('does not let a previous expiry timer cancel session confirmation already in progress', async () => {
  vi.useFakeTimers()
  fetchMock
    .mockResolvedValueOnce(
      Response.json({ ...signedIn, expiresAtSec: Math.floor(Date.now() / 1000) + 2 })
    )
    .mockResolvedValueOnce(Response.json(overview()))
  await mount()

  let confirmSession: (response: Response) => void = () => {
    throw new Error('Replacement session confirmation did not start')
  }
  fetchMock
    .mockResolvedValueOnce(Response.json({ error: 'INVALID_CSRF' }, { status: 403 }))
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          confirmSession = resolve
          // The old effect has not been cleaned up while recovery starts its request.
          vi.advanceTimersByTime(2100)
        })
    )
  await act(async () => fireEvent.click(getByRole(container, 'button', { name: 'Sign out' })))

  fetchMock.mockResolvedValueOnce(Response.json(overview()))
  await act(async () =>
    confirmSession(
      Response.json({
        ...signedIn,
        user: { provider: 'microsoft', displayName: 'Administrator after old deadline' },
        csrfToken: 'after-deadline-csrf',
        expiresAtSec: Math.floor(Date.now() / 1000) + 3600
      })
    )
  )
  expect(getByText(container, 'Administrator after old deadline')).toBeTruthy()
  expect(queryByRole(container, 'link', { name: 'Continue with Google' })).toBeNull()
  expect(fetchMock.mock.calls.filter(([url]) => url === '/v1/auth/session')).toHaveLength(2)
  expect(fetchMock.mock.calls.filter(([url]) => url === '/v1/admin/overview')).toHaveLength(2)
  expect(fetchMock.mock.calls.filter(([url]) => url === '/v1/auth/logout')).toHaveLength(1)
})
