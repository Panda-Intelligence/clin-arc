import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight, FileSpreadsheet, FileText, FolderOpen, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ErrorNotice } from '@/components/error-notice'
import { describeError, type UserFacingError } from '@/lib/errors'
import type {
  ClinArcEvidenceVerificationOutcome,
  ClinArcPreCheckSnapshot
} from '../../../../shared/clinarc/ipc-contract'

const fileName = (path: string): string => path.split(/[\\/]/).at(-1) ?? path

interface ExportProps {
  snapshot: ClinArcPreCheckSnapshot
  actorAlias: string
  onExported: () => void
}

export function ExportDialog({
  open,
  onOpenChange,
  ...props
}: ExportProps & {
  open: boolean
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t('Export')}
        description={props.snapshot.outputDir}
        className="w-[min(640px,calc(100vw-2rem))]"
      >
        <ExportBody {...props} />
      </DialogContent>
    </Dialog>
  )
}

/** Mounted only while the dialog is open, so its state starts fresh each time. */
function ExportBody({ snapshot, actorAlias, onExported }: ExportProps): React.JSX.Element {
  const { t } = useTranslation()
  const idBase = useId()
  const [passphrase, setPassphrase] = useState('')
  const [studyOid, setStudyOid] = useState('')
  const [files, setFiles] = useState<readonly string[]>([])
  const [bundlePath, setBundlePath] = useState<string | null>(null)
  const [verifyPassphrase, setVerifyPassphrase] = useState('')
  const [verification, setVerification] = useState<ClinArcEvidenceVerificationOutcome | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<UserFacingError | null>(null)
  const pending = snapshot.findings.filter((f) => !f.disposition).length
  const passphraseTooShort = passphrase.length > 0 && passphrase.trim().length < 8

  const guard = async (task: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await task()
    } catch (err) {
      setError(describeError(t, err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {pending > 0 ? (
        <ErrorNotice
          tone="warning"
          title={t('{{count}} findings are still pending.', { count: pending })}
        />
      ) : null}

      <section className="space-y-3">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold">
          <FileText className="size-4" aria-hidden="true" />
          {t('QA review report')}
        </h3>
        <Field
          label={t('Evidence bundle passphrase (optional)')}
          htmlFor={`${idBase}-pass`}
          hint={
            passphrase
              ? t(
                  'With a passphrase of at least 8 characters, an encrypted evidence bundle is also written. Keep the passphrase: it cannot be recovered.'
                )
              : undefined
          }
        >
          <Input
            id={`${idBase}-pass`}
            type="password"
            value={passphrase}
            aria-invalid={passphraseTooShort || undefined}
            aria-describedby={passphrase ? `${idBase}-pass-hint` : undefined}
            onChange={(e) => setPassphrase(e.target.value)}
          />
        </Field>
        <Button
          type="button"
          disabled={busy || passphraseTooShort}
          onClick={() =>
            void guard(async () => {
              const out = await window.clinarc.exportQaReport({
                sessionId: snapshot.sessionId,
                actorAlias,
                passphrase: passphrase.trim() || undefined
              })
              setFiles(out.exportedFiles)
              if (out.encryptedBundlePath) setBundlePath(out.encryptedBundlePath)
              onExported()
            })
          }
        >
          {t('Export report')}
        </Button>
      </section>

      <section className="space-y-3 pt-2">
        <h3
          className="flex items-center gap-1.5 text-sm font-semibold"
          title={t(
            'A generic visit and form draft from the schedule of activities. It is a starting point for EDC build, not an import file for a specific vendor.'
          )}
        >
          <FileSpreadsheet className="size-4" aria-hidden="true" />
          {t('EDC draft specification')}
        </h3>
        <Field label={t('Study identifier')} htmlFor={`${idBase}-oid`}>
          <div className="flex gap-2">
            <Input
              id={`${idBase}-oid`}
              value={studyOid}
              placeholder={t('For example ABC-123')}
              onChange={(e) => setStudyOid(e.target.value)}
            />
            <Button
              type="button"
              variant="secondary"
              disabled={busy || !studyOid.trim()}
              onClick={() =>
                void guard(async () => {
                  const out = await window.clinarc.exportEdcDraft({
                    sessionId: snapshot.sessionId,
                    studyOid: studyOid.trim()
                  })
                  setFiles(out.exportedFiles)
                })
              }
            >
              {t('Export draft')}
            </Button>
          </div>
        </Field>
      </section>

      {files.length > 0 ? (
        <ErrorNotice
          tone="success"
          title={t('{{count}} files written', { count: files.length })}
          description={
            <ul className="space-y-0.5 font-mono text-xs">
              {files.map((f) => (
                <li key={f}>{fileName(f)}</li>
              ))}
            </ul>
          }
          action={
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() =>
                void guard(() => window.clinarc.revealOutputDir({ sessionId: snapshot.sessionId }))
              }
            >
              <FolderOpen aria-hidden="true" />
              {t('Show in folder')}
            </Button>
          }
        />
      ) : null}

      <details className="group space-y-3">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded text-sm text-ink-muted select-none hover:text-foreground focus-visible:keyboard-focus [&::-webkit-details-marker]:hidden">
          <ChevronRight
            className="size-3.5 transition-transform group-open:rotate-90 motion-reduce:transition-none"
            aria-hidden="true"
          />
          <ShieldCheck className="size-4" aria-hidden="true" />
          {t('Verify an evidence bundle')}
        </summary>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() =>
              void guard(async () => {
                const res = await window.clinarc.pickEvidenceBundle()
                if (!res.canceled && res.filePath) {
                  setBundlePath(res.filePath)
                  setVerification(null)
                }
              })
            }
          >
            {t('Choose bundle…')}
          </Button>
          <span
            className="truncate font-mono text-xs text-muted-foreground"
            title={bundlePath ?? undefined}
          >
            {bundlePath ? fileName(bundlePath) : t('No bundle chosen')}
          </span>
        </div>
        <div className="flex gap-2">
          <Input
            type="password"
            aria-label={t('Bundle passphrase')}
            placeholder={t('Bundle passphrase')}
            value={verifyPassphrase}
            onChange={(e) => setVerifyPassphrase(e.target.value)}
          />
          <Button
            type="button"
            variant="secondary"
            disabled={busy || !bundlePath || verifyPassphrase.trim().length < 8}
            onClick={() =>
              void guard(async () => {
                setVerification(
                  await window.clinarc.verifyEvidenceBundle({
                    bundlePath: bundlePath!,
                    passphrase: verifyPassphrase.trim()
                  })
                )
              })
            }
          >
            {t('Verify')}
          </Button>
        </div>
        {verification ? (
          verification.valid ? (
            <ErrorNotice
              tone="success"
              title={t('Bundle verified: the review record is intact.')}
              description={t('{{events}} events · {{findings}} findings · last hash {{hash}}', {
                events: verification.eventCount,
                findings: verification.findingCount,
                hash: verification.latestEventHash.slice(0, 16)
              })}
            />
          ) : (
            <ErrorNotice
              title={t(
                'Bundle could not be verified. The passphrase is wrong or the file was changed.'
              )}
              description={verification.failureReason}
            />
          )
        ) : null}
      </details>

      {error ? <ErrorNotice title={error.title} description={error.detail} /> : null}
    </>
  )
}
