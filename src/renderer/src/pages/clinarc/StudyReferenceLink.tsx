import { useState, type MouseEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Input } from '@/components/ui/input'
import type { StudyReference } from '../../../../shared/clinarc/study-reference'

export function StudyReferenceLink({
  reference,
  children
}: {
  reference: StudyReference
  children: ReactNode
}): React.JSX.Element {
  const { t } = useTranslation()
  const [failed, setFailed] = useState(false)
  const href =
    reference.kind === 'trial'
      ? 'https://clinicaltrials.gov/study/' + reference.nctId
      : reference.link === 'source'
        ? reference.entry.sourceUrl
        : reference.entry.permissionUrl

  async function open(event: MouseEvent<HTMLAnchorElement>): Promise<void> {
    event.preventDefault()
    setFailed(false)
    try {
      const bridge = window.clinarc?.sponsorDesign
      if (!bridge) throw new Error('STUDY_REFERENCE_UNAVAILABLE')
      await bridge.openStudyReference(reference)
    } catch {
      setFailed(true)
    }
  }

  return (
    <span className="inline-grid gap-1">
      <a
        href={href}
        title={href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(event) => void open(event)}
        onAuxClick={(event) => {
          if (event.button === 1) void open(event)
        }}
      >
        {children}
      </a>
      {failed && (
        <span role="alert" className="grid gap-1 text-sm">
          {t('Could not open this reference. Copy the URL to open it in your browser.')}
          <Input
            aria-label={t('Reference URL')}
            readOnly
            value={href}
            onFocus={(event) => event.currentTarget.select()}
          />
        </span>
      )}
    </span>
  )
}
