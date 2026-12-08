import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { Banner, Button, Loader, Surface, Text, Toasty } from '@cloudflare/kumo'
import { SponsorProvisioning } from './SponsorProvisioning.tsx'
import { LeadInbox } from './LeadInbox.tsx'
import { ControlPlaneDashboard } from './ControlPlaneDashboard.tsx'
import { dashboardErrorMessage, isAdminSessionMismatch, requestAdminJson } from './admin-client.ts'

interface AdminSessionResponse {
  readonly authenticated: boolean
  readonly localPreview: boolean
  readonly user: { readonly displayName: string; readonly provider: 'google' | 'microsoft' } | null
  readonly csrfToken: string | null
  readonly expiresAtSec: number | null
  readonly providers: readonly {
    readonly id: 'google' | 'microsoft'
    readonly label: string
    readonly loginPath: string
    readonly enabled: boolean
  }[]
}

const SIGN_IN_ERRORS: Readonly<Record<string, string>> = {
  access_denied:
    'This account does not have ClinArc administrator access. Contact your administrator.',
  invalid_state: 'This sign-in request has expired or was already used. Start again.',
  signin_failed: 'Sign-in could not be completed. Try again.'
}

function callbackError(): string | null {
  if (typeof window === 'undefined') return null
  const code = new URLSearchParams(window.location.search).get('auth_error') ?? ''
  return Object.hasOwn(SIGN_IN_ERRORS, code) ? SIGN_IN_ERRORS[code] : null
}

export function AdminApp(): ReactElement {
  const [session, setSession] = useState<AdminSessionResponse | null>(null)
  const [error, setError] = useState<string | null>(callbackError)
  const [loading, setLoading] = useState(true)
  const [signingOut, setSigningOut] = useState(false)
  const [sessionVersion, setSessionVersion] = useState(0)
  const sessionRequestId = useRef(0)

  const loadSession = useCallback(async (): Promise<AdminSessionResponse> => {
    const data = await requestAdminJson<AdminSessionResponse>('/v1/auth/session', '')
    if (
      typeof data.authenticated !== 'boolean' ||
      !Array.isArray(data.providers) ||
      (data.authenticated &&
        !data.localPreview &&
        (!data.user || !data.csrfToken || !Number.isSafeInteger(data.expiresAtSec)))
    ) {
      throw new Error('Invalid administrator session')
    }
    return data
  }, [])

  useEffect(() => {
    const requestId = ++sessionRequestId.current
    void loadSession()
      .then((data) => {
        if (requestId === sessionRequestId.current) {
          setSessionVersion(requestId)
          setSession(data)
        }
      })
      .catch((caught: unknown) => {
        if (requestId === sessionRequestId.current) setError(dashboardErrorMessage(caught))
      })
      .finally(() => {
        if (requestId === sessionRequestId.current) setLoading(false)
      })
    return () => {
      sessionRequestId.current += 1
    }
  }, [loadSession])

  const expireSession = useCallback((): void => {
    sessionRequestId.current += 1
    setLoading(false)
    setSigningOut(false)
    setSession((current) =>
      current
        ? { ...current, authenticated: false, user: null, csrfToken: null, expiresAtSec: null }
        : null
    )
    setError('Your administrator session has expired. Sign in again.')
  }, [])

  const recoverSession = useCallback((): void => {
    const requestId = ++sessionRequestId.current
    setSession(null)
    // A new instance also clears private state if React batches both session updates.
    setSessionVersion(requestId)
    setSigningOut(false)
    setLoading(true)
    setError(null)
    void loadSession()
      .then((data) => {
        if (requestId !== sessionRequestId.current) return
        setSession(data)
        setError(
          data.authenticated
            ? 'Your administrator session changed. Review the current account before retrying your action.'
            : 'Your administrator session has expired. Sign in again.'
        )
      })
      .catch((caught: unknown) => {
        if (requestId === sessionRequestId.current) setError(dashboardErrorMessage(caught))
      })
      .finally(() => {
        if (requestId === sessionRequestId.current) setLoading(false)
      })
  }, [loadSession])

  useEffect(() => {
    if (!session?.authenticated || session.localPreview || session.expiresAtSec === null) return
    const requestId = sessionRequestId.current
    const timer = setTimeout(
      () => {
        if (requestId === sessionRequestId.current) expireSession()
      },
      Math.max(0, session.expiresAtSec * 1000 - Date.now())
    )
    return () => clearTimeout(timer)
  }, [session, expireSession])

  const isSessionCurrent = useCallback(
    (): boolean => sessionVersion === sessionRequestId.current,
    [sessionVersion]
  )

  const signOut = async (): Promise<void> => {
    if (signingOut) return
    const requestId = sessionRequestId.current
    const isCurrent = (): boolean => requestId === sessionRequestId.current
    setSigningOut(true)
    setError(null)
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15000)
    try {
      const response = await fetch('/v1/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        signal: controller.signal,
        headers: { 'x-clinarc-csrf': session?.csrfToken ?? '' }
      })
      if (!isCurrent()) return
      if (response.status === 401) {
        expireSession()
        return
      }
      if (response.status === 403) {
        const payload: unknown = await response.json().catch(() => null)
        if (!isCurrent()) return
        if (isAdminSessionMismatch(response.status, payload)) {
          recoverSession()
          return
        }
      }
      if (response.status !== 204) throw new Error('Sign-out failed')
      // The 204 response confirms revocation. Clear private state immediately;
      // a second network request must not keep a signed-out dashboard visible.
      sessionRequestId.current += 1
      setLoading(false)
      setSigningOut(false)
      setSession((current) =>
        current
          ? { ...current, authenticated: false, user: null, csrfToken: null, expiresAtSec: null }
          : null
      )
    } catch {
      if (isCurrent())
        setError('Sign-out could not be confirmed. Retry before leaving this shared device.')
    } finally {
      clearTimeout(timeout)
      if (isCurrent()) setSigningOut(false)
    }
  }

  if (session?.authenticated)
    return (
      <Toasty key={sessionVersion}>
        {error ? (
          <Banner variant="error" title="Administrator session" description={error} />
        ) : null}
        <ControlPlaneDashboard
          sessionCsrfToken={session.csrfToken ?? undefined}
          sessionDisplayName={session.localPreview ? 'Local preview' : session.user?.displayName}
          onSignOut={
            session.localPreview
              ? undefined
              : () => {
                  void signOut()
                }
          }
          onSessionExpired={expireSession}
          onSessionMismatch={recoverSession}
          isSessionCurrent={isSessionCurrent}
          signOutPending={signingOut}
        />
        <SponsorProvisioning csrfToken={session.csrfToken ?? ''} onUnauthorized={expireSession} onSessionMismatch={recoverSession} isCurrent={isSessionCurrent} />
        <LeadInbox csrfToken={session.csrfToken ?? ''} onUnauthorized={expireSession} onSessionMismatch={recoverSession} isCurrent={isSessionCurrent} />
      </Toasty>
    )

  return (
    <main className="flex min-h-screen items-center justify-center bg-kumo-canvas p-6 text-kumo-default">
      <Surface className="grid w-full max-w-md gap-6 rounded-xl p-8 ring ring-kumo-hairline">
        <div className="grid gap-2">
          <Text as="h1" variant="heading1">
            ClinArc Admin
          </Text>
          <Text variant="secondary">Sign in with your administrator account.</Text>
        </div>
        {error ? <Banner variant="error" title="Sign-in" description={error} /> : null}
        {loading ? (
          <div role="status" className="flex items-center gap-2">
            <Loader size={18} />
            <Text>Checking your session…</Text>
          </div>
        ) : null}
        {!loading && session ? (
          <div className="grid gap-3">
            {session.providers.map((provider) =>
              provider.enabled ? (
                <a
                  key={provider.id}
                  href={`/v1/auth/login/${provider.id}`}
                  className="rounded-md border border-kumo-line bg-kumo-base px-4 py-3 text-center font-medium hover:bg-kumo-tint focus-visible:outline focus-visible:outline-2"
                >
                  Continue with {provider.label}
                </a>
              ) : (
                <Button key={provider.id} variant="secondary" disabled>
                  Continue with {provider.label}
                </Button>
              )
            )}
            {!session.providers.some((provider) => provider.enabled) ? (
              <Text variant="secondary">
                Administrator sign-in has not been configured. Contact the ClinArc administrator.
              </Text>
            ) : null}
          </div>
        ) : null}
        {!loading && !session ? (
          <Button variant="secondary" onClick={() => window.location.reload()}>
            Retry
          </Button>
        ) : null}
      </Surface>
    </main>
  )
}
