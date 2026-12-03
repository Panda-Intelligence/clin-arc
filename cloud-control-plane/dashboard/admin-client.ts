/** The dashboard only displays bounded, public error messages from the admin API. */
export class DashboardRequestError extends Error {
  readonly status?: number
  constructor(message: string, status?: number) {
    super(message)
    this.name = 'DashboardRequestError'
    this.status = status
  }
}

const API_ERRORS: Readonly<Record<string, string>> = {
  UNAUTHORIZED_ADMIN: 'The admin token was not accepted. Enter a valid token and refresh.',
  INVALID_SUBSCRIPTION_ID: 'Select a subscription from the current list.',
  SUBSCRIPTION_NOT_FOUND: 'This subscription is no longer available. Refresh and select another.',
  SUBSCRIPTION_NOT_ENTITLED: 'Activation codes require an active or trialing subscription. Refresh and select an eligible subscription.',
  INVALID_OFFLINE_GRACE_HOURS: 'Offline grace must be a whole number from 1 to 168 hours.',
  INVALID_MAX_SEATS: 'The seat limit must be a whole number from 1 to 500.',
  INVALID_TTL_DAYS: 'Code validity must be a whole number from 1 to 365 days.',
  INVALID_ACTIVATION_LIMITS: 'Use a whole number from 1 to 500 seats and 1 to 365 validity days.',
  ACTIVATION_CODE_NOT_FOUND: 'This activation code no longer exists. Refresh the inventory.',
  AMBIGUOUS_ACTIVATION_CODE_PREFIX: 'This prefix matches multiple codes. No code was revoked.',
  SEAT_NOT_FOUND: 'This seat has already been released. Refresh the inventory.',
  INVALID_SEMVER: 'Enter a semantic version such as 1.2.0 or 1.2.0-rc.1.',
  RULE_PACK_VERSION_EXISTS: 'This version is already published. Choose a new version.',
  INVALID_RULE_PACK: 'The rule pack failed validation and was not published.',
  RULE_PACK_VERSION_MISMATCH: 'The rule-pack version must match the requested release version.',
  SIGNING_KEY_NOT_CONFIGURED: 'The control-plane signing key is not configured.',
  RULE_PACK_STORAGE_NOT_CONFIGURED: 'Rule-pack storage is not configured. Nothing was published.',
  INVALID_JSON: 'The request was not valid JSON.',
  INVALID_CHANNEL: 'Select the stable or canary release channel.',
  INVALID_RELEASE_CHANNEL: 'Select the stable or canary release channel.'
}

export function dashboardErrorMessage(error: unknown): string {
  return error instanceof DashboardRequestError
    ? error.message
    : 'The operation could not be confirmed. Refresh the state before retrying.'
}

export function parseBoundedInteger(value: string, min: number, max: number, label: string): number {
  const normalized = value.trim()
  const parsed = Number(normalized)
  if (!/^\d+$/.test(normalized) || !Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new DashboardRequestError(`${label} must be a whole number from ${min} to ${max}.`)
  }
  return parsed
}

export function selectAvailableSubscription(
  current: string,
  subscriptions: readonly { readonly subscriptionId: string }[]
): string {
  return subscriptions.some((item) => item.subscriptionId === current)
    ? current
    : (subscriptions[0]?.subscriptionId ?? '')
}

export function eligibleActivationSubscriptions<T extends { readonly status: string }>(
  subscriptions: readonly T[]
): T[] {
  return subscriptions.filter((subscription) => subscription.status === 'active' || subscription.status === 'trialing')
}

export function requireAvailableSubscription(
  selected: string,
  subscriptions: readonly { readonly subscriptionId: string }[]
): string {
  if (!selected || !subscriptions.some((item) => item.subscriptionId === selected)) {
    throw new DashboardRequestError('Select an available subscription before continuing.')
  }
  return selected
}

export async function requestAdminJson<T extends object>(
  path: string,
  token: string,
  body?: object,
  fetcher: typeof fetch = fetch
): Promise<T> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 15_000)
  try {
    let response: Response
    try {
      response = await fetcher(path, {
        method: body === undefined ? 'GET' : 'POST',
        cache: 'no-store',
        headers: {
          'content-type': 'application/json',
          ...(token.trim() ? { authorization: `Bearer ${token.trim()}` } : {})
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: controller.signal
      })
    } catch {
      throw new DashboardRequestError(
        'The control plane could not be reached. The operation was not confirmed; refresh before retrying.'
      )
    }
    let payload: unknown
    try {
      payload = await response.json()
    } catch {
      throw new DashboardRequestError(
        `The control plane returned an unreadable response (HTTP ${response.status}). Refresh before retrying.`
      )
    }
    if (!response.ok) {
      const code =
        typeof payload === 'object' && payload !== null && 'error' in payload
          ? String(payload.error)
          : ''
      throw new DashboardRequestError(
        (Object.hasOwn(API_ERRORS, code) ? API_ERRORS[code] : undefined) ??
          (response.status === 401
            ? API_ERRORS.UNAUTHORIZED_ADMIN
            : `The control plane rejected the request (HTTP ${response.status}). Refresh before retrying.`),
        response.status
      )
    }
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new DashboardRequestError('The control plane returned an invalid response. Refresh before retrying.')
    }
    return payload as T
  } finally {
    clearTimeout(timeout)
  }
}
