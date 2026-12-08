import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { RefreshCw } from 'lucide-react'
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
  onOpenChange,
  onStatusChange
}: {
  open: boolean
  status: ClinArcLicenseAndRuleStatus
  onOpenChange: (open: boolean) => void
  onStatusChange: (status: ClinArcLicenseAndRuleStatus) => void
}): React.JSX.Element {
  const { t, i18n } = useTranslation()
  const idBase = useId()
  const [code, setCode] = useState('')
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
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">{t('Status')}</dt>
          <dd>{entitlementLabel(t, status)}</dd>
          {status.subscriptionId ? (
            <>
              <dt className="text-muted-foreground">{t('Subscription')}</dt>
              <dd className="font-mono text-xs">{status.subscriptionId}</dd>
            </>
          ) : null}
          {status.validUntilIso ? (
            <>
              <dt className="text-muted-foreground">{t('Lease valid until')}</dt>
              <dd>{dateTime(status.validUntilIso)}</dd>
              <dt className="text-muted-foreground">{t('Works offline until')}</dt>
              <dd>{dateTime(status.offlineGraceUntilIso)}</dd>
            </>
          ) : null}
          <dt className="text-muted-foreground">{t('Rule pack')}</dt>
          <dd>
            {t('v{{version}} · {{count}} rules', {
              version: status.activeRulePackVersion,
              count: status.rulePackRuleCount
            })}{' '}
            · {status.rulePackSource === 'bundled' ? t('built in') : t('updated')}
          </dd>
          <dt className="text-muted-foreground">SHA-256</dt>
          <dd className="truncate font-mono text-xs" title={status.activeRulePackSha256}>
            {status.activeRulePackSha256}
          </dd>
          <dt className="text-muted-foreground">{t('Last checked')}</dt>
          <dd>{dateTime(status.lastCheckedAtIso)}</dd>
        </dl>

        {evaluation ? (
          <ErrorNotice
            tone="info"
            title={t('This is an evaluation build.')}
            description={t(
              'Pre-checks run without a seat. Seat activation and signed rule updates are turned off in this build.'
            )}
          />
        ) : (
          <div className="space-y-3">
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
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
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
                variant="outline"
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
            </div>
          </div>
        )}
        {error ? <ErrorNotice title={error.title} description={error.detail} /> : null}
        {message ? <ErrorNotice tone="success" title={message} /> : null}
      </DialogContent>
    </Dialog>
  )
}
