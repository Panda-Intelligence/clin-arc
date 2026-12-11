import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactElement
} from 'react'
import {
  Badge,
  Banner,
  Breadcrumbs,
  Button,
  ClipboardText,
  Dialog,
  Empty,
  Grid,
  InlineCopyText,
  Input,
  InputGroup,
  LayerCard,
  Loader,
  Meter,
  Select,
  SensitiveInput,
  Surface,
  Switch,
  Table,
  Tabs,
  Text,
  Toolbar,
  cn,
  useKumoToastManager
} from '@cloudflare/kumo'
import {
  ArrowsClockwiseIcon,
  ChartBarIcon,
  CheckCircleIcon,
  DatabaseIcon,
  KeyIcon,
  LockKeyIcon,
  MagnifyingGlassIcon,
  MoonIcon,
  PlusIcon,
  ScalesIcon,
  ShieldCheckIcon,
  SunIcon,
  TicketIcon
} from '@phosphor-icons/react'
import type {
  ControlPlaneAdminOverview,
  LicenseRightStatus,
  MinimalEventStatus,
  SubscriptionStatus
} from '../src/control-plane-core.ts'
import { ActivatedDeviceSeats, AdminAuditEvents } from './AdminOperations.tsx'
import {
  DashboardRequestError,
  dashboardErrorMessage,
  eligibleActivationSubscriptions,
  parseBoundedInteger,
  requestAdminJson,
  requireAvailableSubscription,
  selectAvailableSubscription
} from './admin-client.ts'

export type DashboardTab = 'overview' | 'leases' | 'releases' | 'telemetry' | 'ledger' | 'audit'

type Confirmation = { readonly kind: 'revoke' | 'release'; readonly targetId: string }

export interface ControlPlaneDashboardProps {
  readonly initialOverview?: ControlPlaneAdminOverview | null
  readonly defaultAdminToken?: string
  readonly sessionCsrfToken?: string
  readonly sessionDisplayName?: string
  readonly onSignOut?: () => void
  readonly onSessionExpired?: () => void
  readonly onSessionMismatch?: () => void
  readonly isSessionCurrent?: () => boolean
  readonly signOutPending?: boolean
}

function formatUtcTimestamp(epochSec: number): string {
  return new Date(epochSec * 1000).toISOString().replace('T', ' ').slice(0, 19) + ' UTC'
}

function subscriptionBadgeVariant(
  status: SubscriptionStatus
): 'success' | 'info' | 'warning' | 'error' {
  switch (status) {
    case 'active':
      return 'success'
    case 'trialing':
      return 'info'
    case 'past_due':
      return 'warning'
    case 'canceled':
      return 'error'
  }
}

function entitlementBadgeVariant(
  mode: 'ACTIVE' | 'OFFLINE_GRACE' | 'EXPIRED_OR_INVALID'
): 'success' | 'warning' | 'error' {
  switch (mode) {
    case 'ACTIVE':
      return 'success'
    case 'OFFLINE_GRACE':
      return 'warning'
    case 'EXPIRED_OR_INVALID':
      return 'error'
  }
}

function telemetryStatusBadgeVariant(
  status: MinimalEventStatus
): 'success' | 'error' | 'warning' | 'info' | 'secondary' {
  switch (status) {
    case 'OK':
      return 'success'
    case 'CONFLICT':
    case 'PARSE_FAILED':
      return 'error'
    case 'NEEDS_HUMAN_VERIFICATION':
    case 'PARSE_DEGRADED':
      return 'warning'
    case 'INSUFFICIENT_EVIDENCE':
      return 'info'
    default:
      // Reviewer decision outcomes (DECISION_COUNTER).
      return 'secondary'
  }
}

function licenseRightBadgeVariant(
  right: LicenseRightStatus
): 'success' | 'error' | 'warning' | 'secondary' {
  switch (right) {
    case 'PERMITTED':
      return 'success'
    case 'PROHIBITED':
      return 'error'
    case 'REQUIRES_WRITTEN_LICENSE':
      return 'warning'
    case 'PENDING_COUNSEL_REVIEW':
      return 'secondary'
  }
}

export function ControlPlaneDashboard({
  initialOverview = null,
  defaultAdminToken = '',
  sessionCsrfToken,
  sessionDisplayName,
  onSignOut,
  onSessionExpired,
  onSessionMismatch,
  isSessionCurrent,
  signOutPending = false
}: ControlPlaneDashboardProps): ReactElement {
  const toastManager = useKumoToastManager()
  const [overview, setOverview] = useState<ControlPlaneAdminOverview | null>(initialOverview)
  const [loading, setLoading] = useState<boolean>(initialOverview === null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<DashboardTab>('overview')
  const [darkMode, setDarkMode] = useState<boolean>(false)
  const [adminToken, setAdminToken] = useState<string>(defaultAdminToken)
  const [appliedAdminToken, setAppliedAdminToken] = useState(defaultAdminToken.trim())
  // 初始快照与默认凭据仅用于挂载；后续连接由显式操作发起。
  const [initialFetchToken] = useState<string | null>(() =>
    initialOverview === null ? defaultAdminToken.trim() : null
  )
  const overviewRequestId = useRef(0)
  const mutationInFlight = useRef(false)
  const requestLifetime = useRef({ active: false, epoch: 0 })

  useEffect(() => {
    const lifetime = requestLifetime.current
    lifetime.active = true
    return () => {
      lifetime.active = false
      lifetime.epoch += 1
    }
  }, [])

  const captureRequest = useCallback((): (() => boolean) => {
    const lifetime = requestLifetime.current
    const epoch = lifetime.epoch
    return () => lifetime.active && lifetime.epoch === epoch && (isSessionCurrent?.() ?? true)
  }, [isSessionCurrent])

  const [leaseQuery, setLeaseQuery] = useState<string>('')
  const [leaseStatusFilter, setLeaseStatusFilter] = useState<string>('all')
  const [telemetryFilter, setTelemetryFilter] = useState<string>('all')

  // Always-mounted Kumo Dialog states (per kumo-design dialog-rendering rule)
  const [leaseDialogOpen, setLeaseDialogOpen] = useState<boolean>(false)
  const [selectedSubForLease, setSelectedSubForLease] = useState<string>(() =>
    selectAvailableSubscription('', initialOverview?.subscriptions ?? [])
  )
  const [graceHoursInput, setGraceHoursInput] = useState<string>('72')
  const [issuingLease, setIssuingLease] = useState<boolean>(false)
  const [latestIssuedLeaseToken, setLatestIssuedLeaseToken] = useState<string | null>(null)
  const [leaseError, setLeaseError] = useState<string | null>(null)

  const [activationDialogOpen, setActivationDialogOpen] = useState<boolean>(false)
  const [selectedSubForActivation, setSelectedSubForActivation] = useState<string>(() =>
    selectAvailableSubscription(
      '',
      eligibleActivationSubscriptions(initialOverview?.subscriptions ?? [])
    )
  )
  const [maxSeatsInput, setMaxSeatsInput] = useState<string>('5')
  const [ttlDaysInput, setTtlDaysInput] = useState<string>('30')
  const [mintingCode, setMintingCode] = useState<boolean>(false)
  const [latestActivationCode, setLatestActivationCode] = useState<string | null>(null)
  const [activationError, setActivationError] = useState<string | null>(null)

  const [signDialogOpen, setSignDialogOpen] = useState<boolean>(false)
  const [newRuleVersion, setNewRuleVersion] = useState<string>('')
  const [newRuleChannel, setNewRuleChannel] = useState<'stable' | 'canary'>('stable')
  const [signingRulePack, setSigningRulePack] = useState<boolean>(false)
  const [signError, setSignError] = useState<string | null>(null)
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  const [confirmingAction, setConfirmingAction] = useState(false)
  const [confirmationError, setConfirmationError] = useState<string | null>(null)
  const mutationPending = issuingLease || mintingCode || signingRulePack || confirmingAction
  const sessionMode = onSignOut !== undefined
  const credentialsChanged = !sessionMode && adminToken.trim() !== appliedAdminToken
  const requestCredentials = useCallback(
    (isCurrent: () => boolean, token: string): Parameters<typeof requestAdminJson>[1] =>
      sessionCsrfToken
        ? {
            csrfToken: sessionCsrfToken,
            onUnauthorized: () => {
              if (isCurrent()) onSessionExpired?.()
            },
            onSessionMismatch: () => {
              if (isCurrent()) onSessionMismatch?.()
            }
          }
        : token,
    [sessionCsrfToken, onSessionExpired, onSessionMismatch]
  )
  const operationsDisabled =
    mutationPending || signOutPending || loading || credentialsChanged || !overview || !!errorMsg
  const hasSubscriptions = !!overview?.subscriptions.length
  const activationSubscriptions = useMemo(
    () => eligibleActivationSubscriptions(overview?.subscriptions ?? []),
    [overview]
  )
  const hasEligibleSubscriptions = activationSubscriptions.length > 0

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.mode = darkMode ? 'dark' : 'light'
    }
  }, [darkMode])

  const loadOverview = useCallback(
    (token: string): Promise<void> => {
      const currentLifetime = captureRequest()
      if (!currentLifetime()) return Promise.resolve()
      const requestId = ++overviewRequestId.current
      const isCurrent = (): boolean => currentLifetime() && requestId === overviewRequestId.current
      // 状态只在真实请求的完成回调中提交，effect 仅建立和清理请求。
      return requestAdminJson<ControlPlaneAdminOverview>(
        '/v1/admin/overview',
        requestCredentials(isCurrent, token)
      )
        .then((data) => {
          if (!isCurrent()) return
          if (
            !Array.isArray(data.subscriptions) ||
            !Array.isArray(data.activatedSeats) ||
            !Array.isArray(data.adminAuditEvents)
          ) {
            throw new DashboardRequestError(
              'The operational snapshot is incomplete. Refresh after the control plane is updated.'
            )
          }
          setOverview(data)
          setSelectedSubForLease((current) =>
            selectAvailableSubscription(current, data.subscriptions)
          )
          setSelectedSubForActivation((current) =>
            selectAvailableSubscription(
              current,
              eligibleActivationSubscriptions(data.subscriptions)
            )
          )
        })
        .catch((error: unknown) => {
          if (!isCurrent()) return
          setErrorMsg(dashboardErrorMessage(error))
          if (error instanceof DashboardRequestError && error.status === 401) {
            setOverview(null)
            setLatestActivationCode(null)
            setLatestIssuedLeaseToken(null)
          }
        })
        .finally(() => {
          if (isCurrent()) setLoading(false)
        })
    },
    [captureRequest, requestCredentials]
  )

  const refreshOverview = useCallback(
    async (token = appliedAdminToken): Promise<void> => {
      setLoading(true)
      setErrorMsg(null)
      await loadOverview(token)
    },
    [appliedAdminToken, loadOverview]
  )

  useEffect(() => {
    if (initialFetchToken !== null) {
      void loadOverview(initialFetchToken)
    }
    return () => {
      overviewRequestId.current += 1
    }
  }, [initialFetchToken, loadOverview])

  const handleRefresh = (): void => {
    if (mutationInFlight.current) return
    if (credentialsChanged) {
      overviewRequestId.current += 1
      setOverview(null)
      setLatestActivationCode(null)
      setLatestIssuedLeaseToken(null)
      setAppliedAdminToken(adminToken.trim())
    }
    void refreshOverview(adminToken.trim())
  }

  const filteredSubscriptions = useMemo(() => {
    if (!overview) return []
    const q = leaseQuery.trim().toLowerCase()
    return overview.subscriptions.filter((row) => {
      const matchesStatus = leaseStatusFilter === 'all' || row.status === leaseStatusFilter
      const matchesQuery =
        q.length === 0 ||
        row.subscriptionId.toLowerCase().includes(q) ||
        row.customerId.toLowerCase().includes(q)
      return matchesStatus && matchesQuery
    })
  }, [overview, leaseQuery, leaseStatusFilter])

  const filteredTelemetryBuckets = useMemo(() => {
    if (!overview) return []
    return overview.telemetry.buckets.filter(
      (b) => telemetryFilter === 'all' || b.status === telemetryFilter
    )
  }, [overview, telemetryFilter])

  const ingressPassRate = useMemo(() => {
    if (!overview) return 100
    const total = overview.telemetry.acceptedTotal + overview.telemetry.rejectedTotal
    if (total === 0) return 100
    return Math.round((overview.telemetry.acceptedTotal / total) * 100)
  }, [overview])

  const handleIssueLeaseSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (mutationInFlight.current || operationsDisabled) return
    const isCurrent = captureRequest()
    if (!isCurrent()) return
    mutationInFlight.current = true
    setIssuingLease(true)
    setLeaseError(null)
    try {
      const subscriptionId = requireAvailableSubscription(
        selectedSubForLease,
        overview?.subscriptions ?? []
      )
      const payload = await requestAdminJson<{
        lease: { subscriptionId: string; signatureBase64: string; offlineGraceUntilSec: number }
      }>('/v1/admin/leases/issue', requestCredentials(isCurrent, appliedAdminToken), {
        subscriptionId,
        offlineGraceHours: parseBoundedInteger(graceHoursInput, 1, 168, 'Offline grace hours')
      })
      if (!isCurrent()) return
      if (
        !payload.lease ||
        payload.lease.subscriptionId !== subscriptionId ||
        typeof payload.lease.signatureBase64 !== 'string'
      ) {
        throw new DashboardRequestError(
          'The signed lease response is incomplete. Refresh before retrying.'
        )
      }
      setLatestIssuedLeaseToken(JSON.stringify(payload.lease))
      setLeaseDialogOpen(false)
      toastManager.add({
        title: 'Offline lease signed',
        description: `Ed25519 lease refreshed for ${payload.lease.subscriptionId}.`
      })
      await refreshOverview()
    } catch (error) {
      if (isCurrent()) setLeaseError(dashboardErrorMessage(error))
    } finally {
      if (isCurrent()) {
        mutationInFlight.current = false
        setIssuingLease(false)
      }
    }
  }

  const handleCreateActivationCodeSubmit = async (
    event: FormEvent<HTMLFormElement>
  ): Promise<void> => {
    event.preventDefault()
    if (mutationInFlight.current || operationsDisabled) return
    const isCurrent = captureRequest()
    if (!isCurrent()) return
    mutationInFlight.current = true
    setMintingCode(true)
    setActivationError(null)
    try {
      const subscriptionId = requireAvailableSubscription(
        selectedSubForActivation,
        activationSubscriptions
      )
      const payload = await requestAdminJson<{
        activationCode: string
        subscriptionId: string
      }>('/v1/admin/activations/create', requestCredentials(isCurrent, appliedAdminToken), {
        subscriptionId,
        maxSeats: parseBoundedInteger(maxSeatsInput, 1, 500, 'Maximum workstation seats'),
        ttlDays: parseBoundedInteger(ttlDaysInput, 1, 365, 'Code validity days')
      })
      if (!isCurrent()) return
      if (typeof payload.activationCode !== 'string' || payload.subscriptionId !== subscriptionId) {
        throw new DashboardRequestError(
          'The activation code response is incomplete. Refresh before retrying.'
        )
      }
      setLatestActivationCode(payload.activationCode)
      setActivationDialogOpen(false)
      toastManager.add({
        title: 'Seat activation code minted',
        description: `Copy the new activation code for ${payload.subscriptionId} now.`
      })
      await refreshOverview()
    } catch (error) {
      if (isCurrent()) setActivationError(dashboardErrorMessage(error))
    } finally {
      if (isCurrent()) {
        mutationInFlight.current = false
        setMintingCode(false)
      }
    }
  }

  const handleSignRulePackSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (mutationInFlight.current || operationsDisabled) return
    const isCurrent = captureRequest()
    if (!isCurrent()) return
    mutationInFlight.current = true
    setSigningRulePack(true)
    setSignError(null)
    try {
      const version = newRuleVersion.trim()
      if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(version)) {
        throw new DashboardRequestError('Enter a semantic version such as 1.2.0 or 1.2.0-rc.1.')
      }
      const result = await requestAdminJson<{ manifest: { version: string }; ruleCount: number }>(
        '/v1/admin/rules/sign',
        requestCredentials(isCurrent, appliedAdminToken),
        {
          version,
          channel: newRuleChannel
        }
      )
      if (!isCurrent()) return
      if (
        result.manifest?.version !== version ||
        !Number.isInteger(result.ruleCount) ||
        result.ruleCount < 1
      ) {
        throw new DashboardRequestError(
          'The publication response is incomplete. Refresh before retrying.'
        )
      }
      setSignDialogOpen(false)
      toastManager.add({
        title: 'Rule pack signed and stored',
        description: `${result.ruleCount} rules published as ${version} (${newRuleChannel}).`
      })
      await refreshOverview()
    } catch (error) {
      if (isCurrent()) setSignError(dashboardErrorMessage(error))
    } finally {
      if (isCurrent()) {
        mutationInFlight.current = false
        setSigningRulePack(false)
      }
    }
  }

  const openConfirmation = (action: Confirmation): void => {
    setConfirmationError(null)
    setConfirmation(action)
  }

  const handleConfirmationSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!confirmation || mutationInFlight.current || operationsDisabled) return
    const isCurrent = captureRequest()
    if (!isCurrent()) return
    mutationInFlight.current = true
    setConfirmingAction(true)
    setConfirmationError(null)
    try {
      const revoking = confirmation.kind === 'revoke'
      const result = await requestAdminJson<{ ok: boolean; capacityRestored?: boolean }>(
        revoking ? '/v1/admin/activations/revoke' : '/v1/admin/seats/release',
        requestCredentials(isCurrent, appliedAdminToken),
        revoking ? { codePrefix: confirmation.targetId } : { seatId: confirmation.targetId }
      )
      if (!isCurrent()) return
      if (result.ok !== true)
        throw new DashboardRequestError('The operation was not confirmed. Refresh before retrying.')
      setConfirmation(null)
      toastManager.add({
        title: revoking ? 'Activation code revoked' : 'Workstation seat released',
        description:
          !revoking && result.capacityRestored === false
            ? 'The seat binding was removed. Its original activation code was not recorded, so code capacity was unchanged.'
            : confirmation.targetId
      })
      await refreshOverview()
    } catch (error) {
      if (isCurrent()) setConfirmationError(dashboardErrorMessage(error))
    } finally {
      if (isCurrent()) {
        mutationInFlight.current = false
        setConfirmingAction(false)
      }
    }
  }

  const subscriptionSelectItems = useMemo(() => {
    const map: Record<string, string> = {}
    for (const s of overview?.subscriptions ?? []) {
      map[s.subscriptionId] = `${s.subscriptionId} (${s.status})`
    }
    return map
  }, [overview])
  const activationSelectItems = useMemo(
    () =>
      Object.fromEntries(
        activationSubscriptions.map((subscription) => [
          subscription.subscriptionId,
          `${subscription.subscriptionId} (${subscription.status})`
        ])
      ),
    [activationSubscriptions]
  )

  return (
    <div className="min-h-screen bg-kumo-canvas text-kumo-default">
      <header className="sticky top-0 z-10 border-b border-kumo-line bg-kumo-base">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-6 py-3.5">
          <div className="flex flex-col gap-1">
            <Breadcrumbs size="sm">
              <Breadcrumbs.Link href="#control-plane">Panda-Intelligence</Breadcrumbs.Link>
              <Breadcrumbs.Separator />
              <Breadcrumbs.Link href="#clinarc">ClinArc</Breadcrumbs.Link>
              <Breadcrumbs.Separator />
              <Breadcrumbs.Current>Control plane</Breadcrumbs.Current>
            </Breadcrumbs>
            <div className="flex flex-wrap items-center gap-2">
              <Text as="h1" variant="heading2">
                ClinArc control plane
              </Text>
              <Badge variant="info">EU isolated</Badge>
              {overview ? (
                <Badge
                  variant={
                    overview.isolationBoundary.storageMode === 'cloudflare-d1-r2'
                      ? 'success'
                      : 'secondary'
                  }
                >
                  {overview.isolationBoundary.storageMode}
                </Badge>
              ) : null}
              {overview ? (
                <Badge
                  variant={
                    overview.isolationBoundary.signingKeyMode === 'pinned-secret'
                      ? 'success'
                      : 'warning'
                  }
                >
                  {overview.isolationBoundary.signingKeyMode}
                </Badge>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {sessionMode ? (
              <div className="flex items-center gap-2">
                <Text variant="secondary">{sessionDisplayName ?? 'Administrator'}</Text>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={mutationPending || signOutPending}
                  loading={signOutPending}
                  onClick={onSignOut}
                >
                  Sign out
                </Button>
              </div>
            ) : (
              <div className="w-56">
                <SensitiveInput
                  aria-label="Admin bearer token"
                  placeholder="Admin bearer token (optional locally)"
                  size="sm"
                  disabled={mutationPending}
                  value={adminToken}
                  onChange={(e: ChangeEvent<HTMLInputElement>) => setAdminToken(e.target.value)}
                />
              </div>
            )}
            <Switch
              size="sm"
              label={darkMode ? 'Dark theme' : 'Light theme'}
              checked={darkMode}
              onCheckedChange={(checked: boolean) => setDarkMode(checked)}
            />
            <Button
              variant="secondary"
              size="sm"
              icon={darkMode ? SunIcon : MoonIcon}
              onClick={() => setDarkMode((prev) => !prev)}
            >
              {darkMode ? 'Light' : 'Dark'}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon={ArrowsClockwiseIcon}
              loading={loading}
              disabled={mutationPending}
              onClick={handleRefresh}
            >
              {credentialsChanged ? 'Connect' : 'Refresh'}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon={TicketIcon}
              disabled={operationsDisabled || !hasEligibleSubscriptions}
              onClick={() => {
                setActivationError(null)
                setActivationDialogOpen(true)
              }}
            >
              Mint seat code
            </Button>
            <Button
              variant="primary"
              size="sm"
              icon={KeyIcon}
              disabled={operationsDisabled || !hasSubscriptions}
              onClick={() => {
                setLeaseError(null)
                setLeaseDialogOpen(true)
              }}
            >
              Issue offline lease
            </Button>
          </div>
        </div>

        <div className="mx-auto max-w-7xl px-6">
          <Tabs
            variant="underline"
            value={activeTab}
            onValueChange={(value) => setActiveTab(value as DashboardTab)}
            tabs={[
              { value: 'overview', label: 'Overview' },
              { value: 'leases', label: 'Subscriptions and seats' },
              { value: 'releases', label: 'Rule packs and R2' },
              { value: 'telemetry', label: 'Minimal telemetry' },
              { value: 'ledger', label: 'Public corpus ledger' },
              { value: 'audit', label: 'Admin activity' }
            ]}
          />
        </div>
      </header>

      <main className="mx-auto grid max-w-7xl gap-6 px-6 py-6">
        <Banner
          variant="default"
          icon={<ShieldCheckIcon size={18} />}
          title="Physical isolation boundary enforced"
          description="Clinical Protocol, SoA, and ICF files remain strictly read-only on customer workstations. This worker ingests zero document text, zero verbatim quotes, and zero local file paths."
        />

        {errorMsg ? (
          <Banner
            variant="error"
            title="Control-plane synchronization issue"
            description={overview ? `The snapshot may be out of date. ${errorMsg}` : errorMsg}
          />
        ) : null}

        {overview && !hasEligibleSubscriptions ? (
          <Banner
            variant="secondary"
            title={
              hasSubscriptions
                ? 'No subscription eligible for activation'
                : 'No subscriptions available'
            }
            description={
              hasSubscriptions
                ? 'Only active or trialing subscriptions can receive new activation codes.'
                : 'License and activation actions will be available when a subscription is present.'
            }
          />
        ) : null}

        {latestActivationCode ? (
          <LayerCard
            className="flex flex-wrap items-center justify-between gap-4 px-5 py-4"
            role="status"
          >
            <div className="grid gap-2">
              <Text as="strong" bold>
                Copy the new activation code now
              </Text>
              <InlineCopyText value={latestActivationCode}>{latestActivationCode}</InlineCopyText>
              <Text variant="secondary">
                The full code will not be shown again after this page is closed.
              </Text>
            </div>
            <Button variant="secondary" size="sm" onClick={() => setLatestActivationCode(null)}>
              Dismiss code
            </Button>
          </LayerCard>
        ) : null}

        {loading && !overview ? (
          <Surface className="flex items-center justify-center gap-3 rounded-lg px-5 py-10 ring ring-kumo-hairline">
            <Loader size={18} />
            <Text variant="secondary">Loading control-plane operational snapshot...</Text>
          </Surface>
        ) : null}

        {overview && activeTab === 'overview' ? (
          <div className="grid gap-6">
            <Grid variant="4up" gap="sm">
              <LayerCard>
                <LayerCard.Secondary>
                  <div className="flex items-start gap-2">
                    <span className="flex h-lh items-center text-kumo-subtle">
                      <KeyIcon size={16} />
                    </span>
                    <Text variant="secondary">Active and trialing subscriptions</Text>
                  </div>
                </LayerCard.Secondary>
                <LayerCard.Primary>
                  <div className="grid gap-1.5">
                    <Text as="p" variant="heading2">
                      {overview.billingSummary.activeOrTrialingCount} /{' '}
                      {overview.billingSummary.totalSubscriptions}
                    </Text>
                    <Text variant="secondary">
                      {overview.releasePolicy.offlineGraceHours}h Ed25519 offline grace window
                    </Text>
                  </div>
                </LayerCard.Primary>
              </LayerCard>

              <LayerCard>
                <LayerCard.Secondary>
                  <div className="flex items-start gap-2">
                    <span className="flex h-lh items-center text-kumo-subtle">
                      <DatabaseIcon size={16} />
                    </span>
                    <Text variant="secondary">D1 and R2 persistence</Text>
                  </div>
                </LayerCard.Secondary>
                <LayerCard.Primary>
                  <div className="grid gap-1.5">
                    <Text as="p" variant="heading2">
                      {overview.signedRulePacks[0]
                        ? `v${overview.signedRulePacks[0].version}`
                        : 'No published rule packs'}
                    </Text>
                    <Text variant="secondary">
                      Storage{' '}
                      <span className="font-mono text-[0.9em]">
                        {overview.isolationBoundary.storageMode}
                      </span>{' '}
                      · Key{' '}
                      <span className="font-mono text-[0.9em]">
                        {overview.isolationBoundary.signingKeyMode}
                      </span>
                    </Text>
                  </div>
                </LayerCard.Primary>
              </LayerCard>

              <LayerCard>
                <LayerCard.Secondary>
                  <div className="flex items-start gap-2">
                    <span className="flex h-lh items-center text-kumo-subtle">
                      <ChartBarIcon size={16} />
                    </span>
                    <Text variant="secondary">Whitelisted event counters</Text>
                  </div>
                </LayerCard.Secondary>
                <LayerCard.Primary>
                  <div className="grid gap-1.5">
                    <Text as="p" variant="heading2">
                      {overview.telemetry.acceptedTotal}
                    </Text>
                    <Text variant="secondary">
                      {overview.telemetry.rejectedTotal} non-whitelisted payloads blocked at ingress
                    </Text>
                  </div>
                </LayerCard.Primary>
              </LayerCard>

              <LayerCard>
                <LayerCard.Secondary>
                  <div className="flex items-start gap-2">
                    <span className="flex h-lh items-center text-kumo-subtle">
                      <ScalesIcon size={16} />
                    </span>
                    <Text variant="secondary">SLM gate and corpus ledger</Text>
                  </div>
                </LayerCard.Secondary>
                <LayerCard.Primary>
                  <div className="grid gap-1.5">
                    <div className="flex items-center gap-2">
                      <Badge variant="secondary">Rule-only default</Badge>
                      <Badge variant="success">
                        {overview.ledger.finetuneQueueLength} cleared records
                      </Badge>
                    </div>
                    <Text variant="secondary">
                      Cloud Workers AI inference disabled ({overview.ledger.entries.length} audited
                      sources)
                    </Text>
                  </div>
                </LayerCard.Primary>
              </LayerCard>
            </Grid>

            <Grid variant="2up" gap="base">
              <div className="grid gap-3">
                <div className="grid gap-1.5">
                  <Text as="h2" variant="heading3">
                    Isolation and schema guard posture
                  </Text>
                  <Text variant="secondary">
                    Cloudflare D1 and R2 bindings pinned to EU jurisdiction with strict 5-key
                    ingress validation.
                  </Text>
                </div>
                <LayerCard className="px-5 py-4">
                  <div className="grid gap-4">
                    <Meter
                      label="Schema-compliant ingress ratio"
                      value={ingressPassRate}
                      max={100}
                      customValue={`${ingressPassRate}% accepted (${overview.telemetry.rejectedTotal} rejected)`}
                    />
                    <div className="rounded-xl bg-kumo-recessed p-1">
                      <div className="grid gap-2 rounded-lg bg-kumo-base px-4 py-3">
                        <div className="flex items-center justify-between gap-2">
                          <Text variant="secondary">D1 binding (EU jurisdiction)</Text>
                          <span className="font-mono text-[0.9em] text-kumo-default">
                            {overview.isolationBoundary.d1Database}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <Text variant="secondary">R2 rule bucket (EU jurisdiction)</Text>
                          <span className="font-mono text-[0.9em] text-kumo-default">
                            {overview.isolationBoundary.r2Bucket}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <Text variant="secondary">Whitelisted telemetry keys</Text>
                          <span className="font-mono text-[0.9em] text-kumo-default">
                            {overview.isolationBoundary.allowedTelemetryFields.join(', ')}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <Text variant="secondary">Document text or path ingress</Text>
                          <Badge variant="error" appearance="dot">
                            Blocked (HTTP 400)
                          </Badge>
                        </div>
                      </div>
                    </div>
                  </div>
                </LayerCard>
              </div>

              <div className="grid gap-3">
                <div className="grid gap-1.5">
                  <Text as="h2" variant="heading3">
                    Ed25519 root verification key
                  </Text>
                  <Text variant="secondary">
                    Pinned inside ClinArc desktop builds to verify offline license leases and R2
                    rule pack digests without network calls.
                  </Text>
                </div>
                <LayerCard className="px-5 py-4">
                  <div className="grid gap-3">
                    <ClipboardText
                      text={overview.releasePolicy.publicKeyPem.replace(/\s+/g, ' ').trim()}
                      textToCopy={overview.releasePolicy.publicKeyPem}
                    />
                    {latestIssuedLeaseToken ? (
                      <div className="grid gap-1.5">
                        <Text variant="secondary">Most recently issued signed lease</Text>
                        <ClipboardText text={latestIssuedLeaseToken} />
                      </div>
                    ) : null}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <Text variant="secondary">
                        Snapshot generated {formatUtcTimestamp(overview.generatedAtSec)}
                      </Text>
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={PlusIcon}
                        disabled={operationsDisabled}
                        onClick={() => {
                          setSignError(null)
                          setSignDialogOpen(true)
                        }}
                      >
                        Sign rule pack
                      </Button>
                    </div>
                  </div>
                </LayerCard>
              </div>
            </Grid>
          </div>
        ) : null}

        {overview && activeTab === 'leases' ? (
          <div className="grid gap-6">
            <div className="grid gap-4">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div className="grid gap-1.5">
                  <Text as="h2" variant="heading3">
                    Subscription leases
                  </Text>
                  <Text variant="secondary">
                    Idempotent Stripe webhook state in D1 and Ed25519 offline-grace lease status.
                  </Text>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <Toolbar>
                    <Toolbar.InputGroup aria-label="Filter subscriptions">
                      <InputGroup.Addon>
                        <MagnifyingGlassIcon className="text-kumo-subtle" />
                      </InputGroup.Addon>
                      <InputGroup.Input
                        placeholder="Search subscription or customer ID"
                        value={leaseQuery}
                        onChange={(e: ChangeEvent<HTMLInputElement>) =>
                          setLeaseQuery(e.target.value)
                        }
                      />
                    </Toolbar.InputGroup>
                  </Toolbar>
                  <Select
                    aria-label="Filter subscription status"
                    className="w-44"
                    value={leaseStatusFilter}
                    onValueChange={(val) => setLeaseStatusFilter(String(val ?? 'all'))}
                    items={{
                      all: 'All statuses',
                      active: 'Active',
                      trialing: 'Trialing',
                      past_due: 'Past due',
                      canceled: 'Canceled'
                    }}
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={TicketIcon}
                    disabled={operationsDisabled || !hasEligibleSubscriptions}
                    onClick={() => {
                      setActivationError(null)
                      setActivationDialogOpen(true)
                    }}
                  >
                    Mint seat code
                  </Button>
                </div>
              </div>

              {filteredSubscriptions.length === 0 ? (
                <LayerCard className="px-5 py-8">
                  <Empty
                    icon={<LockKeyIcon size={40} />}
                    title="No matching subscriptions"
                    description="Adjust your search filter or wait for verified Stripe webhook events."
                  />
                </LayerCard>
              ) : (
                <LayerCard className="p-0">
                  <Table>
                    <Table.Header>
                      <Table.Row>
                        <Table.Head>Subscription ID</Table.Head>
                        <Table.Head>Customer ID</Table.Head>
                        <Table.Head>Stripe status</Table.Head>
                        <Table.Head>Entitlement mode</Table.Head>
                        <Table.Head>Offline grace until</Table.Head>
                        <Table.Head>Ed25519 signature prefix</Table.Head>
                      </Table.Row>
                    </Table.Header>
                    <Table.Body>
                      {filteredSubscriptions.map((sub) => (
                        <Table.Row key={sub.subscriptionId} className="hover:bg-kumo-tint">
                          <Table.Cell>
                            <InlineCopyText value={sub.subscriptionId}>
                              {sub.subscriptionId}
                            </InlineCopyText>
                          </Table.Cell>
                          <Table.Cell>
                            <span className="font-mono text-[0.9em] text-kumo-subtle">
                              {sub.customerId}
                            </span>
                          </Table.Cell>
                          <Table.Cell>
                            <Badge variant={subscriptionBadgeVariant(sub.status)}>
                              {sub.status}
                            </Badge>
                          </Table.Cell>
                          <Table.Cell>
                            <Badge
                              variant={entitlementBadgeVariant(sub.entitlementMode)}
                              appearance="dot"
                            >
                              {sub.entitlementMode}
                            </Badge>
                          </Table.Cell>
                          <Table.Cell>{formatUtcTimestamp(sub.offlineGraceUntilSec)}</Table.Cell>
                          <Table.Cell>
                            <span className="font-mono text-[0.9em] text-kumo-subtle">
                              {sub.lastLeaseSignaturePrefix
                                ? `${sub.lastLeaseSignaturePrefix}...`
                                : 'Not issued'}
                            </span>
                          </Table.Cell>
                        </Table.Row>
                      ))}
                    </Table.Body>
                  </Table>
                </LayerCard>
              )}
            </div>

            <div className="grid gap-3">
              <div className="grid gap-1.5">
                <Text as="h3" variant="heading3">
                  Desktop seat activation codes
                </Text>
                <Text variant="secondary">
                  SHA-256 hashed activation codes redeemable via{' '}
                  <span className="font-mono text-[0.9em]">/v1/licenses/activate</span> with
                  idempotent per-device seat caps.
                </Text>
              </div>
              <LayerCard className="p-0">
                <Table>
                  <Table.Header>
                    <Table.Row>
                      <Table.Head>Code prefix</Table.Head>
                      <Table.Head>Subscription ID</Table.Head>
                      <Table.Head>Seats redeemed</Table.Head>
                      <Table.Head>Expires</Table.Head>
                      <Table.Head>State</Table.Head>
                      <Table.Head>Action</Table.Head>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {overview.seatActivations.map((act) => (
                      <Table.Row
                        key={`${act.codePrefix}-${act.createdAtSec}`}
                        className="hover:bg-kumo-tint"
                      >
                        <Table.Cell>
                          <span className="font-mono text-[0.9em]">{act.codePrefix}-****-****</span>
                        </Table.Cell>
                        <Table.Cell>
                          <span className="font-mono text-[0.9em]">{act.subscriptionId}</span>
                        </Table.Cell>
                        <Table.Cell>
                          <Text as="strong" bold>
                            {act.redeemedSeats} / {act.maxSeats}
                          </Text>
                        </Table.Cell>
                        <Table.Cell>{formatUtcTimestamp(act.expiresAtSec)}</Table.Cell>
                        <Table.Cell>
                          <Badge
                            variant={
                              act.revoked
                                ? 'error'
                                : act.expiresAtSec <= overview.generatedAtSec
                                  ? 'secondary'
                                  : 'success'
                            }
                          >
                            {act.revoked
                              ? 'revoked'
                              : act.expiresAtSec <= overview.generatedAtSec
                                ? 'expired'
                                : 'active'}
                          </Badge>
                        </Table.Cell>
                        <Table.Cell>
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={operationsDisabled || act.revoked}
                            aria-label={`Revoke activation code ${act.codePrefix}`}
                            onClick={() =>
                              openConfirmation({ kind: 'revoke', targetId: act.codePrefix })
                            }
                          >
                            Revoke code
                          </Button>
                        </Table.Cell>
                      </Table.Row>
                    ))}
                  </Table.Body>
                </Table>
              </LayerCard>
              {overview.seatActivations.length === 0 ? (
                <Empty
                  title="No activation codes"
                  description="Mint a code after a subscription is available."
                />
              ) : null}
            </div>
            <ActivatedDeviceSeats
              seats={overview.activatedSeats}
              disabled={operationsDisabled}
              onRelease={(seat) => openConfirmation({ kind: 'release', targetId: seat.seatId })}
            />
          </div>
        ) : null}

        {overview && activeTab === 'releases' ? (
          <div className="grid gap-4">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="grid gap-1.5">
                <Text as="h2" variant="heading3">
                  Signed release manifests
                </Text>
                <Text variant="secondary">
                  Versioned deterministic Rule DSL packs persisted in EU R2 storage (
                  <span className="font-mono text-[0.9em]">/v1/updates/rule-pack/:version</span>)
                  with SHA-256 and Ed25519 signatures.
                </Text>
              </div>
              <Button
                variant="primary"
                size="sm"
                icon={PlusIcon}
                disabled={operationsDisabled}
                onClick={() => {
                  setSignError(null)
                  setSignDialogOpen(true)
                }}
              >
                Sign rule pack
              </Button>
            </div>

            <LayerCard className="p-0">
              <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.Head>Rule pack version</Table.Head>
                    <Table.Head>Channel</Table.Head>
                    <Table.Head>SHA-256 digest</Table.Head>
                    <Table.Head>Ed25519 signature</Table.Head>
                    <Table.Head>Signed timestamp</Table.Head>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {overview.signedRulePacks.map((pack) => (
                    <Table.Row key={pack.version} className="hover:bg-kumo-tint">
                      <Table.Cell>
                        <Text as="strong" bold>
                          v{pack.version}
                        </Text>
                      </Table.Cell>
                      <Table.Cell>
                        <Badge variant={pack.channel === 'stable' ? 'success' : 'beta'}>
                          {pack.channel}
                        </Badge>
                      </Table.Cell>
                      <Table.Cell>
                        <InlineCopyText value={pack.sha256}>
                          {pack.sha256.slice(0, 20)}...
                        </InlineCopyText>
                      </Table.Cell>
                      <Table.Cell>
                        <InlineCopyText value={pack.signatureBase64}>
                          {pack.signatureBase64.slice(0, 20)}...
                        </InlineCopyText>
                      </Table.Cell>
                      <Table.Cell>{formatUtcTimestamp(pack.signedAtSec)}</Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table>
            </LayerCard>
            {overview.signedRulePacks.length === 0 ? (
              <Empty
                title="No published rule packs"
                description="Publish a validated rule pack to make a release available."
              />
            ) : null}
          </div>
        ) : null}

        {overview && activeTab === 'telemetry' ? (
          <div className="grid gap-4">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="grid gap-1.5">
                <Text as="h2" variant="heading3">
                  Minimal telemetry counters
                </Text>
                <Text variant="secondary">
                  Aggregated strictly over the 5 whitelisted keys (
                  <span className="font-mono text-[0.9em]">
                    schemaVersion, eventType, ruleId, status, versionId
                  </span>
                  ). Payloads containing document text or file paths are rejected with HTTP 400.
                </Text>
              </div>
              <Select
                aria-label="Filter telemetry status"
                className="w-56"
                value={telemetryFilter}
                onValueChange={(val) => setTelemetryFilter(String(val ?? 'all'))}
                items={{
                  all: 'All finding statuses',
                  CONFLICT: 'Conflict',
                  NEEDS_HUMAN_VERIFICATION: 'Needs human verification',
                  INSUFFICIENT_EVIDENCE: 'Insufficient evidence',
                  PARSE_DEGRADED: 'Parse degraded',
                  PARSE_FAILED: 'Parse failed',
                  OK: 'OK (system check)'
                }}
              />
            </div>

            <Grid variant="2up" gap="sm">
              <LayerCard className="px-5 py-4">
                <div className="grid gap-1.5">
                  <Text variant="secondary">Accepted whitelisted events</Text>
                  <Text as="p" variant="heading2">
                    {overview.telemetry.acceptedTotal}
                  </Text>
                </div>
              </LayerCard>
              <LayerCard className="px-5 py-4">
                <div className="grid gap-1.5">
                  <Text variant="secondary">Blocked non-compliant payloads</Text>
                  <div className="flex flex-wrap items-center gap-2">
                    <Text as="p" variant="heading2">
                      {overview.telemetry.rejectedTotal}
                    </Text>
                    {Object.entries(overview.telemetry.rejectedByReason).map(([reason, count]) => (
                      <Badge key={reason} variant="warning">
                        {reason}: {count}
                      </Badge>
                    ))}
                  </div>
                </div>
              </LayerCard>
            </Grid>

            <LayerCard className="p-0">
              <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.Head>Event type</Table.Head>
                    <Table.Head>Rule ID</Table.Head>
                    <Table.Head>Tri-state or parse status</Table.Head>
                    <Table.Head>Version ID</Table.Head>
                    <Table.Head>Aggregated count</Table.Head>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {filteredTelemetryBuckets.map((bucket) => (
                    <Table.Row
                      key={`${bucket.eventType}-${bucket.ruleId ?? 'none'}-${bucket.status}-${bucket.versionId}`}
                      className="hover:bg-kumo-tint"
                    >
                      <Table.Cell>
                        <span className="font-mono text-[0.9em]">{bucket.eventType}</span>
                      </Table.Cell>
                      <Table.Cell>
                        <span className="font-mono text-[0.9em] text-kumo-strong">
                          {bucket.ruleId ?? '—'}
                        </span>
                      </Table.Cell>
                      <Table.Cell>
                        <Badge variant={telemetryStatusBadgeVariant(bucket.status)}>
                          {bucket.status}
                        </Badge>
                      </Table.Cell>
                      <Table.Cell>
                        <span className="font-mono text-[0.9em]">{bucket.versionId}</span>
                      </Table.Cell>
                      <Table.Cell>
                        <Text as="strong" bold>
                          {bucket.count}
                        </Text>
                      </Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table>
            </LayerCard>
          </div>
        ) : null}

        {overview && activeTab === 'ledger' ? (
          <div className="grid gap-4">
            <div className="grid gap-1.5">
              <Text as="h2" variant="heading3">
                Public corpus license ledger
              </Text>
              <Text variant="secondary">
                9-field governance gate separating evaluation permission from model training and
                redistribution rights. Qwen3-8B LoRA stays disabled by default and never executes on
                Cloudflare Workers AI.
              </Text>
            </div>

            <Banner
              variant="secondary"
              icon={<CheckCircleIcon size={18} />}
              title="Conditional SLM gate remains closed by default"
              description={`Fine-tune export queue holds ${overview.ledger.finetuneQueueLength} CC0 / CC-BY cleared public records. Sources marked PROHIBITED or PENDING_COUNSEL_REVIEW return HTTP 403 on fine-tune export.`}
            />

            <LayerCard className="p-0">
              <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.Head>Source and rights holder</Table.Head>
                    <Table.Head>Download / process</Table.Head>
                    <Table.Head>Third-party upload</Table.Head>
                    <Table.Head>Model training</Table.Head>
                    <Table.Head>Redistribution</Table.Head>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {overview.ledger.entries.map((entry) => (
                    <Table.Row key={entry.sourceId} className="hover:bg-kumo-tint">
                      <Table.Cell>
                        <div className="grid gap-1">
                          <div className="flex items-center gap-2">
                            <Text as="strong" bold>
                              {entry.source}
                            </Text>
                            <span className="font-mono text-[0.9em] text-kumo-subtle">
                              ({entry.version})
                            </span>
                          </div>
                          <Text variant="secondary">{entry.rightsHolder}</Text>
                          <Text variant="secondary" size="xs">
                            {entry.signingRequirementsAndEvidence}
                          </Text>
                        </div>
                      </Table.Cell>
                      <Table.Cell>
                        <Badge variant={licenseRightBadgeVariant(entry.canProcess)}>
                          {entry.canProcess}
                        </Badge>
                      </Table.Cell>
                      <Table.Cell>
                        <Badge variant={licenseRightBadgeVariant(entry.canUploadThirdParty)}>
                          {entry.canUploadThirdParty}
                        </Badge>
                      </Table.Cell>
                      <Table.Cell>
                        <Badge variant={licenseRightBadgeVariant(entry.canTrain)}>
                          {entry.canTrain}
                        </Badge>
                      </Table.Cell>
                      <Table.Cell>
                        <Badge variant={licenseRightBadgeVariant(entry.canRedistribute)}>
                          {entry.canRedistribute}
                        </Badge>
                      </Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table>
            </LayerCard>
          </div>
        ) : null}
        {overview && activeTab === 'audit' ? (
          <AdminAuditEvents events={overview.adminAuditEvents} />
        ) : null}
      </main>

      {/* Unconditionally rendered Dialog.Root instances per kumo-design dialog-rendering rule */}
      <Dialog.Root
        open={leaseDialogOpen}
        onOpenChange={(open) => {
          if (!issuingLease) setLeaseDialogOpen(open)
        }}
      >
        <Dialog size="base" className="px-6 py-5">
          <form className="grid gap-5" onSubmit={(e) => void handleIssueLeaseSubmit(e)}>
            <div className="grid gap-1.5">
              <Dialog.Title className="text-lg font-semibold text-kumo-default">
                Issue offline lease
              </Dialog.Title>
              <Dialog.Description className="text-kumo-subtle">
                Generate a fresh Ed25519-signed entitlement lease persisted in D1 for offline
                workstation verification.
              </Dialog.Description>
            </div>

            {leaseError ? (
              <Banner
                variant="error"
                title="Lease issuance not confirmed"
                description={leaseError}
              />
            ) : null}
            {!hasSubscriptions ? (
              <Banner
                variant="alert"
                title="No subscription available"
                description="Refresh after a subscription is created."
              />
            ) : null}
            <div className="grid gap-4">
              <Select
                label="Subscription"
                value={selectedSubForLease}
                onValueChange={(val) => setSelectedSubForLease(String(val ?? ''))}
                items={subscriptionSelectItems}
                disabled={issuingLease || !hasSubscriptions}
              />
              <Input
                label="Offline grace window (hours)"
                description="Standard policy grants 72 hours beyond billing period end for active seats."
                value={graceHoursInput}
                type="number"
                min={1}
                max={168}
                step={1}
                disabled={issuingLease}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setGraceHoursInput(e.target.value)}
              />
            </div>

            <div className={cn('flex items-center justify-end gap-2 pt-1')}>
              <Dialog.Close
                render={(props) => (
                  <Button {...props} type="button" variant="secondary" disabled={issuingLease}>
                    Cancel
                  </Button>
                )}
              />
              <Button
                type="submit"
                variant="primary"
                loading={issuingLease}
                disabled={operationsDisabled || !hasSubscriptions}
              >
                Sign lease
              </Button>
            </div>
          </form>
        </Dialog>
      </Dialog.Root>

      <Dialog.Root
        open={activationDialogOpen}
        onOpenChange={(open) => {
          if (!mintingCode) setActivationDialogOpen(open)
        }}
      >
        <Dialog size="base" className="px-6 py-5">
          <form className="grid gap-5" onSubmit={(e) => void handleCreateActivationCodeSubmit(e)}>
            <div className="grid gap-1.5">
              <Dialog.Title className="text-lg font-semibold text-kumo-default">
                Mint desktop seat activation code
              </Dialog.Title>
              <Dialog.Description className="text-kumo-subtle">
                Generate a bounded activation code redeemable via /v1/licenses/activate. Only the
                SHA-256 hash is stored in D1.
              </Dialog.Description>
            </div>

            {activationError ? (
              <Banner
                variant="error"
                title="Activation code creation not confirmed"
                description={activationError}
              />
            ) : null}
            {!hasEligibleSubscriptions ? (
              <Banner
                variant="alert"
                title="No eligible subscription"
                description="Activation codes require an active or trialing subscription."
              />
            ) : null}
            <div className="grid gap-4">
              <Select
                label="Subscription"
                value={selectedSubForActivation}
                onValueChange={(val) => setSelectedSubForActivation(String(val ?? ''))}
                items={activationSelectItems}
                disabled={mintingCode || !hasEligibleSubscriptions}
              />
              <Input
                label="Maximum workstation seats"
                description="Idempotent per device SHA-256 fingerprint; re-activating the same workstation does not consume an extra seat."
                value={maxSeatsInput}
                type="number"
                min={1}
                max={500}
                step={1}
                disabled={mintingCode}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setMaxSeatsInput(e.target.value)}
              />
              <Input
                label="Code validity (days)"
                value={ttlDaysInput}
                type="number"
                min={1}
                max={365}
                step={1}
                disabled={mintingCode}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setTtlDaysInput(e.target.value)}
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <Dialog.Close
                render={(props) => (
                  <Button {...props} type="button" variant="secondary" disabled={mintingCode}>
                    Cancel
                  </Button>
                )}
              />
              <Button
                type="submit"
                variant="primary"
                loading={mintingCode}
                disabled={operationsDisabled || !hasEligibleSubscriptions}
              >
                Mint code
              </Button>
            </div>
          </form>
        </Dialog>
      </Dialog.Root>

      <Dialog.Root
        open={signDialogOpen}
        onOpenChange={(open) => {
          if (!signingRulePack) setSignDialogOpen(open)
        }}
      >
        <Dialog size="base" className="px-6 py-5">
          <form className="grid gap-5" onSubmit={(e) => void handleSignRulePackSubmit(e)}>
            <div className="grid gap-1.5">
              <Dialog.Title className="text-lg font-semibold text-kumo-default">
                Publish a signed rule pack
              </Dialog.Title>
              <Dialog.Description className="text-kumo-subtle">
                Publish the canonical pack of eight consistency rules with a new version and an
                Ed25519 signature. Published versions cannot be overwritten.
              </Dialog.Description>
            </div>

            {signError ? (
              <Banner
                variant="error"
                title="Rule publication not confirmed"
                description={signError}
              />
            ) : null}
            <div className="grid gap-4">
              <Input
                label="Semantic version"
                description="Example: 1.1.0 or 1.2.0-rc.1"
                value={newRuleVersion}
                required
                placeholder="1.2.0"
                disabled={signingRulePack}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setNewRuleVersion(e.target.value)}
              />
              <Select
                label="Release channel"
                value={newRuleChannel}
                disabled={signingRulePack}
                onValueChange={(val) => setNewRuleChannel(val === 'canary' ? 'canary' : 'stable')}
                items={{
                  stable: 'Stable channel',
                  canary: 'Canary channel'
                }}
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <Dialog.Close
                render={(props) => (
                  <Button {...props} type="button" variant="secondary" disabled={signingRulePack}>
                    Cancel
                  </Button>
                )}
              />
              <Button
                type="submit"
                variant="primary"
                loading={signingRulePack}
                disabled={operationsDisabled || !newRuleVersion.trim()}
              >
                Publish rule pack
              </Button>
            </div>
          </form>
        </Dialog>
      </Dialog.Root>
      <Dialog.Root
        open={confirmation !== null}
        onOpenChange={(open) => {
          if (!open && !confirmingAction) setConfirmation(null)
        }}
      >
        <Dialog size="base" className="px-6 py-5">
          <form className="grid gap-5" onSubmit={(event) => void handleConfirmationSubmit(event)}>
            <div className="grid gap-1.5">
              <Dialog.Title className="text-lg font-semibold text-kumo-default">
                {confirmation?.kind === 'revoke'
                  ? 'Revoke activation code?'
                  : 'Release workstation seat?'}
              </Dialog.Title>
              <Dialog.Description className="text-kumo-subtle">
                {confirmation?.kind === 'revoke'
                  ? 'Prevent new activations with this code. Already activated workstations are unchanged.'
                  : 'Remove this device binding and prevent future license renewals for this seat.'}{' '}
                Existing signed offline leases remain valid until expiry.
              </Dialog.Description>
            </div>
            <Text as="p">
              <span className="font-mono">{confirmation?.targetId}</span>
            </Text>
            {confirmationError ? (
              <Banner
                variant="error"
                title="Operation not completed"
                description={confirmationError}
              />
            ) : null}
            <div className="flex items-center justify-end gap-2 pt-1">
              <Dialog.Close
                render={(props) => (
                  <Button {...props} type="button" variant="secondary" disabled={confirmingAction}>
                    Cancel
                  </Button>
                )}
              />
              <Button
                type="submit"
                variant="primary"
                loading={confirmingAction}
                disabled={operationsDisabled}
              >
                {confirmation?.kind === 'revoke' ? 'Revoke code' : 'Release seat'}
              </Button>
            </div>
          </form>
        </Dialog>
      </Dialog.Root>
    </div>
  )
}
