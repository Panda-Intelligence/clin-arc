import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FolderOpen, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Field, NativeSelect } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ErrorNotice } from '@/components/error-notice'
import { describeError, type UserFacingError } from '@/lib/errors'
import { storeLocale } from '@/lib/preferences'
import { initI18n, prepareI18nLocale } from '@/i18n'
import { LOCALES, LOCALE_SELF_NAMES, isLocale, type Locale } from '../../../../shared/locale'
import type { ClinArcSettings } from '../../../../shared/clinarc/ipc-contract'

interface SettingsProps {
  /** First run: the reviewer name is required before the dialog can be completed. */
  firstRun: boolean
  settings: ClinArcSettings
  licensed: boolean
  onClose: () => void
  onSaved: (settings: ClinArcSettings) => void
}

export function SettingsDialog({
  open,
  onOpenChange,
  ...props
}: Omit<SettingsProps, 'onClose'> & {
  open: boolean
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const { firstRun } = props
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (firstRun && !next ? undefined : onOpenChange(next))}
    >
      <DialogContent
        title={firstRun ? t('Welcome to ClinArc') : t('Settings')}
        description={
          firstRun
            ? t('Enter the name that should appear on your review decisions and reports.')
            : undefined
        }
        dismissible={!firstRun}
        onEscapeKeyDown={(e) => firstRun && e.preventDefault()}
        onPointerDownOutside={(e) => firstRun && e.preventDefault()}
      >
        <SettingsBody {...props} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  )
}

/** Mounted only while the dialog is open, so its fields start from the saved settings. */
function SettingsBody({
  firstRun,
  settings,
  licensed,
  onClose,
  onSaved
}: SettingsProps): React.JSX.Element {
  const { t, i18n } = useTranslation()
  const idBase = useId()
  const [alias, setAlias] = useState(settings.actorAlias)
  const [outputDir, setOutputDir] = useState(settings.defaultOutputDir)
  const [share, setShare] = useState(settings.shareUsageCounters)
  const [error, setError] = useState<UserFacingError | null>(null)

  const changeLanguage = async (value: string): Promise<void> => {
    if (!isLocale(value)) return
    const locale: Locale = value
    await prepareI18nLocale(locale)
    initI18n(locale)
    storeLocale(locale)
    document.documentElement.lang = locale
  }

  const save = async (): Promise<void> => {
    setError(null)
    try {
      const saved = await window.clinarc.updateSettings({
        actorAlias: alias,
        defaultOutputDir: outputDir,
        shareUsageCounters: share
      })
      onSaved(saved)
      onClose()
    } catch (err) {
      setError(describeError(t, err))
    }
  }

  const browse = async (): Promise<void> => {
    const res = await window.clinarc.pickOutputDirectory()
    if (!res.canceled && res.directoryPath) setOutputDir(res.directoryPath)
  }

  return (
    <div className="space-y-5">
      {firstRun ? (
        <p className="tone-success flex items-start gap-2 rounded-lg px-3 py-2.5 text-sm">
          <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {t('Files are opened read-only and never leave this computer.')}
        </p>
      ) : null}
      <Field label={t('Reviewer name')} htmlFor={`${idBase}-alias`}>
        <Input
          id={`${idBase}-alias`}
          value={alias}
          maxLength={80}
          autoFocus
          onChange={(e) => setAlias(e.target.value)}
        />
      </Field>
      {!firstRun ? (
        <div className="space-y-1.5">
          <span id={`${idBase}-out`} className="block text-sm font-medium">
            {t('Default output folder')}
          </span>
          <div className="flex h-8 items-center gap-2 rounded-md bg-paper-subtle pr-1 pl-2.5">
            <FolderOpen className="size-4 shrink-0 text-ink-muted" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate font-mono text-xs" title={outputDir}>
              {outputDir || '—'}
            </span>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              aria-describedby={`${idBase}-out`}
              onClick={() => void browse()}
            >
              {t('Choose…')}
            </Button>
          </div>
        </div>
      ) : null}
      <Field label={t('Language')} htmlFor={`${idBase}-lang`}>
        <NativeSelect
          id={`${idBase}-lang`}
          value={i18n.language}
          onChange={(e) => void changeLanguage(e.target.value)}
        >
          {LOCALES.map((locale) => (
            <option key={locale} value={locale}>
              {LOCALE_SELF_NAMES[locale]}
            </option>
          ))}
        </NativeSelect>
      </Field>
      {licensed ? (
        <label className="flex items-start gap-2.5 text-sm">
          <input
            type="checkbox"
            className="mt-1 accent-[var(--ink)]"
            checked={share}
            onChange={(e) => setShare(e.target.checked)}
          />
          <span>
            <span className="font-medium">
              {t('Share rule counters with the licensing server')}
            </span>
            <span className="block text-xs leading-relaxed text-ink-muted">
              {t(
                'Sends only rule IDs, result types, decision types and the rule pack version. Never document text, file names, quotes or notes.'
              )}
            </span>
          </span>
        </label>
      ) : null}
      {error ? <ErrorNotice title={error.title} description={error.detail} /> : null}
      <div className="flex justify-end gap-2 pt-1">
        {!firstRun ? (
          <Button type="button" variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
        ) : null}
        <Button type="button" disabled={!alias.trim()} onClick={() => void save()}>
          {t('Save')}
        </Button>
      </div>
    </div>
  )
}
