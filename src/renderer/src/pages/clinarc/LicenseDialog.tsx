import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight, CreditCard, ExternalLink, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ErrorNotice } from '@/components/error-notice'
import { describeError, type UserFacingError } from '@/lib/errors'
import { entitlementLabel } from '@/lib/labels'
import type { ClinArcLicenseAndRuleStatus } from '../../../../shared/clinarc/ipc-contract'

export function LicenseDialog({
  open,
  status,
  prefillCode,
  onOpenChange,
  onStatusChange
}: {
  open: boolean
  status: ClinArcLicenseAndRuleStatus
  /** Activation code from a clinarc://activate link. The parent remounts the dialog per code. */
  prefillCode?: string
  onOpenChange: (open: boolean) => void
  onStatusChange: (status: ClinArcLicenseAndRuleStatus) => void
}): React.JSX.Element {
  const { t, i18n } = useTranslation()
  const idBase = useId()
  const [code, setCode] = useState(prefillCode ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<UserFacingError | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const evaluation = status.licensingMode === 'EVALUATION'
  const dateTime = (iso?: string): string =>
    iso
      ? new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }).format(
          new Date(iso)
        )
      : '—'

  const run = async (task: () => Promise<string>): Promise<void> => {
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      setMessage(await task())
    } catch (err) {
      setError(describeError(t, err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('License and rules')}>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
          <dt className="text-ink-muted">{t('Status')}</dt>
          <dd>{entitlementLabel(t, status)}</dd>
          {status.validUntilIso ? (
            <>
              <dt className="text-ink-muted">{t('Works offline until')}</dt>
              <dd>{dateTime(status.offlineGraceUntilIso)}</dd>
            </>
          ) : null}
          <dt className="text-ink-muted">{t('Rule pack')}</dt>
          <dd title={`SHA-256 ${status.activeRulePackSha256}`}>
            {t('v{{version}} · {{count}} rules', {
              version: status.activeRulePackVersion,
              count: status.rulePackRuleCount
            })}{' '}
            · {status.rulePackSource === 'bundled' ? t('built in') : t('updated')}
          </dd>
        </dl>

        <details className="group text-sm">
          <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded text-xs text-ink-muted select-none hover:text-foreground focus-visible:keyboard-focus [&::-webkit-details-marker]:hidden">
            <ChevronRight
              className="size-3.5 transition-transform group-open:rotate-90 motion-reduce:transition-none"
              aria-hidden="true"
            />
            {t('Details')}
          </summary>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 rounded-lg bg-paper-subtle p-3 text-xs">
            {status.subscriptionId ? (
              <>
                <dt className="text-ink-muted">{t('Subscription')}</dt>
                <dd className="font-mono">{status.subscriptionId}</dd>
              </>
            ) : null}
            {status.validUntilIso ? (
              <>
                <dt className="text-ink-muted">{t('Lease valid until')}</dt>
                <dd>{dateTime(status.validUntilIso)}</dd>
              </>
            ) : null}
            <dt className="text-ink-muted">SHA-256</dt>
            <dd className="truncate font-mono" title={status.activeRulePackSha256}>
              {status.activeRulePackSha256}
            </dd>
            <dt className="text-ink-muted">{t('Last checked')}</dt>
            <dd>{dateTime(status.lastCheckedAtIso)}</dd>
          </dl>
        </details>

        {evaluation ? (
          <ErrorNotice tone="info" title={t('This is an evaluation build.')} />
        ) : (
          <div className="space-y-4">
            <Field label={t('Activation code')} htmlFor={`${idBase}-code`}>
              <div className="flex gap-2">
                <Input
                  id={`${idBase}-code`}
                  value={code}
                  placeholder="CLINARC-ACT-XXXX-XXXX-XXXX"
                  onChange={(e) => setCode(e.target.value)}
                  className="font-mono text-xs"
                />
                <Button
                  type="button"
                  disabled={busy || !code.trim()}
                  onClick={() =>
                    void run(async () => {
                      const next = await window.clinarc.activateSeat({
                        activationCode: code.trim()
                      })
                      onStatusChange(next)
                      setCode('')
                      return t('This computer is activated.')
                    })
                  }
                >
                  {t('Activate')}
                </Button>
              </div>
            </Field>
            {status.entitlementMode === 'UNACTIVATED' && !prefillCode ? (
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-auto px-0"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await window.clinarc.openPurchasePage()
                    return t(
                      'The pricing page is open in your browser. Your code will arrive by email.'
                    )
                  })
                }
              >
                <ExternalLink aria-hidden="true" />
                {t('Buy or start a free trial')}
              </Button>
            ) : null}
            <div className="flex flex-wrap gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={busy || !status.subscriptionId}
                onClick={() =>
                  void run(async () => {
                    const res = await window.clinarc.refreshLicenseLease()
                    onStatusChange(res.status)
                    return res.offlineFallback
                      ? t('The licensing server could not be reached. Using the saved lease.')
                      : t('License renewed.')
                  })
                }
              >
                <RefreshCw aria-hidden="true" />
                {t('Renew license')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const res = await window.clinarc.syncRulePackUpdate()
                    onStatusChange(res.status)
                    return res.updated
                      ? t('Rules updated to v{{version}}.', { version: res.activeVersion })
                      : t('Rules are up to date.')
                  })
                }
              >
                {t('Check for rule updates')}
              </Button>
              {status.subscriptionId ? (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await window.clinarc.openBillingPortal()
                      return t('Subscription management is open in your browser.')
                    })
                  }
                >
                  <CreditCard aria-hidden="true" />
                  {t('Manage subscription')}
                </Button>
              ) : null}
            </div>
          </div>
        )}
        {error ? <ErrorNotice title={error.title} description={error.detail} /> : null}
        {message ? <ErrorNotice tone="success" title={message} /> : null}
      </DialogContent>
    </Dialog>
  )
}
