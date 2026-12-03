import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react'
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
  PackageIcon,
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

export type DashboardTab = 'overview' | 'leases' | 'releases' | 'telemetry' | 'ledger'

export interface ControlPlaneDashboardProps {
  readonly initialOverview?: ControlPlaneAdminOverview | null
  readonly defaultAdminToken?: string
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
  defaultAdminToken = ''
}: ControlPlaneDashboardProps) {
  const toastManager = useKumoToastManager()
  const [overview, setOverview] = useState<ControlPlaneAdminOverview | null>(initialOverview)
  const [loading, setLoading] = useState<boolean>(initialOverview === null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<DashboardTab>('overview')
  const [darkMode, setDarkMode] = useState<boolean>(false)
  const [adminToken, setAdminToken] = useState<string>(defaultAdminToken)

  const [leaseQuery, setLeaseQuery] = useState<string>('')
  const [leaseStatusFilter, setLeaseStatusFilter] = useState<string>('all')
  const [telemetryFilter, setTelemetryFilter] = useState<string>('all')

  // Always-mounted Kumo Dialog states (per kumo-design dialog-rendering rule)
  const [leaseDialogOpen, setLeaseDialogOpen] = useState<boolean>(false)
  const [selectedSubForLease, setSelectedSubForLease] = useState<string>('sub_uk_royal_marsden_01')
  const [graceHoursInput, setGraceHoursInput] = useState<string>('72')
  const [issuingLease, setIssuingLease] = useState<boolean>(false)
  const [latestIssuedLeaseToken, setLatestIssuedLeaseToken] = useState<string | null>(null)

  const [activationDialogOpen, setActivationDialogOpen] = useState<boolean>(false)
  const [selectedSubForActivation, setSelectedSubForActivation] =
    useState<string>('sub_uk_royal_marsden_01')
  const [maxSeatsInput, setMaxSeatsInput] = useState<string>('5')
  const [ttlDaysInput, setTtlDaysInput] = useState<string>('30')
  const [mintingCode, setMintingCode] = useState<boolean>(false)
  const [latestActivationCode, setLatestActivationCode] = useState<string | null>(null)

  const [signDialogOpen, setSignDialogOpen] = useState<boolean>(false)
  const [newRuleVersion, setNewRuleVersion] = useState<string>('1.1.0')
  const [newRuleChannel, setNewRuleChannel] = useState<'stable' | 'canary'>('stable')
  const [signingRulePack, setSigningRulePack] = useState<boolean>(false)

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.mode = darkMode ? 'dark' : 'light'
    }
  }, [darkMode])

  const buildHeaders = useCallback((): Record<string, string> => {
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (adminToken.trim().length > 0) {
      headers.authorization = `Bearer ${adminToken.trim()}`
    }
    return headers
  }, [adminToken])

  const refreshOverview = useCallback(async () => {
    setLoading(true)
    setErrorMsg(null)
    try {
      const response = await fetch('/v1/admin/overview', {
        method: 'GET',
        headers: buildHeaders()
      })
      if (!response.ok) {
        setErrorMsg(
          response.status === 401
            ? 'Admin bearer token is required to inspect control-plane state.'
            : `Failed to load control-plane snapshot (HTTP ${response.status}).`
        )
        return
      }
      const data = (await response.json()) as ControlPlaneAdminOverview
      setOverview(data)
      if (data.subscriptions.length > 0 && !selectedSubForLease) {
        setSelectedSubForLease(data.subscriptions[0].subscriptionId)
      }
    } catch {
      setErrorMsg('Control-plane worker endpoint is unreachable.')
    } finally {
      setLoading(false)
    }
  }, [buildHeaders, selectedSubForLease])

  useEffect(() => {
    if (initialOverview === null) {
      void refreshOverview()
    }
  }, [initialOverview, refreshOverview])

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

  const handleIssueLeaseSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setIssuingLease(true)
    try {
      const parsedHours = Number.parseInt(graceHoursInput, 10)
      const response = await fetch('/v1/admin/leases/issue', {
        method: 'POST',
        headers: buildHeaders(),
        body: JSON.stringify({
          subscriptionId: selectedSubForLease,
          offlineGraceHours: Number.isFinite(parsedHours) ? parsedHours : 72
        })
      })
      if (!response.ok) {
        toastManager.add({
          title: 'Lease issuance declined',
          description: `Control plane returned HTTP ${response.status}.`
        })
        return
      }
      const payload = (await response.json()) as {
        lease: { subscriptionId: string; signatureBase64: string; offlineGraceUntilSec: number }
      }
      setLatestIssuedLeaseToken(
        `${payload.lease.subscriptionId}.${payload.lease.offlineGraceUntilSec}.${payload.lease.signatureBase64}`
      )
      setLeaseDialogOpen(false)
      toastManager.add({
        title: 'Offline lease signed',
        description: `Ed25519 lease refreshed for ${payload.lease.subscriptionId}.`
      })
      await refreshOverview()
    } finally {
      setIssuingLease(false)
    }
  }

  const handleCreateActivationCodeSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setMintingCode(true)
    try {
      const maxSeats = Number.parseInt(maxSeatsInput, 10)
      const ttlDays = Number.parseInt(ttlDaysInput, 10)
      const response = await fetch('/v1/admin/activations/create', {
        method: 'POST',
        headers: buildHeaders(),
        body: JSON.stringify({
          subscriptionId: selectedSubForActivation,
          maxSeats: Number.isFinite(maxSeats) ? maxSeats : 5,
          ttlDays: Number.isFinite(ttlDays) ? ttlDays : 30
        })
      })
      if (!response.ok) {
        toastManager.add({
          title: 'Seat code creation failed',
          description: `Control plane returned HTTP ${response.status}.`
        })
        return
      }
      const payload = (await response.json()) as {
        activationCode: string
        subscriptionId: string
      }
      setLatestActivationCode(payload.activationCode)
      setActivationDialogOpen(false)
      toastManager.add({
        title: 'Seat activation code minted',
        description: `One-time code ready for ${payload.subscriptionId} (hash stored in D1).`
      })
      await refreshOverview()
    } finally {
      setMintingCode(false)
    }
  }

  const handleSignRulePackSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setSigningRulePack(true)
    try {
      const response = await fetch('/v1/admin/rules/sign', {
        method: 'POST',
        headers: buildHeaders(),
        body: JSON.stringify({
          version: newRuleVersion.trim(),
          channel: newRuleChannel
        })
      })
      if (!response.ok) {
        toastManager.add({
          title: 'Manifest signature failed',
          description: `Verify semantic version format (HTTP ${response.status}).`
        })
        return
      }
      setSignDialogOpen(false)
      toastManager.add({
        title: 'Rule pack signed and stored',
        description: `Ed25519 manifest ${newRuleVersion.trim()} (${newRuleChannel}) persisted.`
      })
      await refreshOverview()
    } finally {
      setSigningRulePack(false)
    }
  }

  const subscriptionSelectItems = useMemo(() => {
    const map: Record<string, string> = {}
    for (const s of overview?.subscriptions ?? []) {
      map[s.subscriptionId] = `${s.subscriptionId} (${s.status})`
    }
    if (Object.keys(map).length === 0) {
      map.sub_uk_royal_marsden_01 = 'sub_uk_royal_marsden_01'
    }
    return map
  }, [overview])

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
              <Badge variant="info">EU / UK isolated</Badge>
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
            <div className="w-56">
              <SensitiveInput
                aria-label="Admin bearer token"
                placeholder="Admin bearer token (optional locally)"
                size="sm"
                value={adminToken}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setAdminToken(e.target.value)}
              />
            </div>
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
              onClick={() => void refreshOverview()}
            >
              Refresh
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon={TicketIcon}
              onClick={() => setActivationDialogOpen(true)}
            >
              Mint seat code
            </Button>
            <Button
              variant="primary"
              size="sm"
              icon={KeyIcon}
              onClick={() => setLeaseDialogOpen(true)}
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
              { value: 'ledger', label: 'Public corpus ledger' }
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
            description={errorMsg}
          />
        ) : null}

        {latestActivationCode ? (
          <Banner
            variant="secondary"
            icon={<TicketIcon size={18} />}
            title="Copy one-time desktop seat activation code now"
            description={`Redeem via /v1/licenses/activate in ClinArc desktop (only SHA-256 hash is persisted in D1): ${latestActivationCode}`}
          />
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
                    <Text variant="secondary">Active and trialing seats</Text>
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
                      v{overview.signedRulePacks[0]?.version ?? '1.0.0'}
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
                    Cloudflare D1 and R2 bindings pinned to EU/UK jurisdiction with strict 5-key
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
                    {latestActivationCode ? (
                      <div className="grid gap-1.5">
                        <Text variant="secondary">Minted one-time seat activation code</Text>
                        <ClipboardText text={latestActivationCode} />
                      </div>
                    ) : null}
                    {latestIssuedLeaseToken ? (
                      <div className="grid gap-1.5">
                        <Text variant="secondary">Most recently issued 72h lease token</Text>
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
                        onClick={() => setSignDialogOpen(true)}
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
                    onClick={() => setActivationDialogOpen(true)}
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
                          <Badge variant={act.revoked ? 'error' : 'success'}>
                            {act.revoked ? 'revoked' : 'active'}
                          </Badge>
                        </Table.Cell>
                      </Table.Row>
                    ))}
                  </Table.Body>
                </Table>
              </LayerCard>
            </div>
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
                  <span className="font-mono text-[0.9em]">
                    /v1/updates/rule-pack/:version
                  </span>
                  ) with SHA-256 and Ed25519 signatures.
                </Text>
              </div>
              <Button
                variant="primary"
                size="sm"
                icon={PlusIcon}
                onClick={() => setSignDialogOpen(true)}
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
      </main>

      {/* Unconditionally rendered Dialog.Root instances per kumo-design dialog-rendering rule */}
      <Dialog.Root open={leaseDialogOpen} onOpenChange={setLeaseDialogOpen}>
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

            <div className="grid gap-4">
              <Select
                label="Subscription"
                value={selectedSubForLease}
                onValueChange={(val) =>
                  setSelectedSubForLease(String(val ?? 'sub_uk_royal_marsden_01'))
                }
                items={subscriptionSelectItems}
              />
              <Input
                label="Offline grace window (hours)"
                description="Standard policy grants 72 hours beyond billing period end for active seats."
                value={graceHoursInput}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setGraceHoursInput(e.target.value)}
              />
            </div>

            <div className={cn('flex items-center justify-end gap-2 pt-1')}>
              <Dialog.Close
                render={(props) => (
                  <Button {...props} type="button" variant="secondary">
                    Cancel
                  </Button>
                )}
              />
              <Button type="submit" variant="primary" loading={issuingLease}>
                Sign 72h lease
              </Button>
            </div>
          </form>
        </Dialog>
      </Dialog.Root>

      <Dialog.Root open={activationDialogOpen} onOpenChange={setActivationDialogOpen}>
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

            <div className="grid gap-4">
              <Select
                label="Subscription"
                value={selectedSubForActivation}
                onValueChange={(val) =>
                  setSelectedSubForActivation(String(val ?? 'sub_uk_royal_marsden_01'))
                }
                items={subscriptionSelectItems}
              />
              <Input
                label="Maximum workstation seats"
                description="Idempotent per device SHA-256 fingerprint; re-activating the same workstation does not consume an extra seat."
                value={maxSeatsInput}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setMaxSeatsInput(e.target.value)}
              />
              <Input
                label="Code validity (days)"
                value={ttlDaysInput}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setTtlDaysInput(e.target.value)}
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <Dialog.Close
                render={(props) => (
                  <Button {...props} type="button" variant="secondary">
                    Cancel
                  </Button>
                )}
              />
              <Button type="submit" variant="primary" loading={mintingCode}>
                Mint code
              </Button>
            </div>
          </form>
        </Dialog>
      </Dialog.Root>

      <Dialog.Root open={signDialogOpen} onOpenChange={setSignDialogOpen}>
        <Dialog size="base" className="px-6 py-5">
          <form className="grid gap-5" onSubmit={(e) => void handleSignRulePackSubmit(e)}>
            <div className="grid gap-1.5">
              <Dialog.Title className="text-lg font-semibold text-kumo-default">
                Sign rule pack manifest
              </Dialog.Title>
              <Dialog.Description className="text-kumo-subtle">
                Compute SHA-256 digest and Ed25519 signature and upload the signed Rule Pack object
                to EU R2 storage.
              </Dialog.Description>
            </div>

            <div className="grid gap-4">
              <Input
                label="Semantic version"
                description="Example: 1.1.0 or 1.2.0-rc.1"
                value={newRuleVersion}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setNewRuleVersion(e.target.value)}
              />
              <Select
                label="Release channel"
                value={newRuleChannel}
                onValueChange={(val) =>
                  setNewRuleChannel(val === 'canary' ? 'canary' : 'stable')
                }
                items={{
                  stable: 'Stable channel',
                  canary: 'Canary channel'
                }}
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <Dialog.Close
                render={(props) => (
                  <Button {...props} type="button" variant="secondary">
                    Cancel
                  </Button>
                )}
              />
              <Button type="submit" variant="primary" loading={signingRulePack}>
                Sign manifest
              </Button>
            </div>
          </form>
        </Dialog>
      </Dialog.Root>
    </div>
  )
}
