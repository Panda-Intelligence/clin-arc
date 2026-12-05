// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import '@/i18n'
import { ownerReferences } from '../../../../shared/clinarc/ecoa-catalog'
import { StudyReferenceLink } from './StudyReferenceLink'

let container: HTMLDivElement
let root: Root
let prior: typeof window.clinarc
const openReference = vi.fn()

beforeEach(() => {
  prior = window.clinarc
  window.clinarc = {
    ...prior,
    sponsorDesign: { ...prior?.sponsorDesign, openStudyReference: openReference }
  } as typeof window.clinarc
  openReference.mockReset().mockResolvedValue(undefined)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  window.clinarc = prior
})

it.each(['source', 'permission'] as const)(
  'opens the displayed instrument %s through the dedicated bridge on click',
  async (link) => {
    const entry = ownerReferences[0]
    const reference = { kind: 'instrument', entry, link } as const
    await act(async () =>
      root.render(<StudyReferenceLink reference={reference}>Reference</StudyReferenceLink>)
    )
    expect(openReference).not.toHaveBeenCalled()
    const target = container.querySelector('a')!
    expect(target.href).toBe(link === 'source' ? entry.sourceUrl : entry.permissionUrl)
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    await act(async () => target.dispatchEvent(event))
    expect(event.defaultPrevented).toBe(true)
    expect(openReference).toHaveBeenCalledExactlyOnceWith(reference)
    expect(container.querySelector('[role=alert]')).toBeNull()
  }
)

it('preserves an imported query URL in visible failure feedback and makes it selectable', async () => {
  const entry = {
    ...ownerReferences[0],
    id: 'PARTNER-ENTRY',
    version: '1',
    sourceUrl: 'https://partner.example.org/catalog?id=12&lang=en#instrument'
  }
  openReference.mockRejectedValue(new Error('system browser unavailable'))
  await act(async () =>
    root.render(
      <StudyReferenceLink reference={{ kind: 'instrument', entry, link: 'source' }}>
        Source
      </StudyReferenceLink>
    )
  )
  await act(async () => container.querySelector('a')!.click())
  expect(container.querySelector('[role=alert]')?.textContent).toContain(
    'Could not open this reference.'
  )
  const url = container.querySelector<HTMLInputElement>('input')!
  expect(url.readOnly).toBe(true)
  expect(url.value).toBe(entry.sourceUrl)
  await act(async () => url.focus())
  expect([url.selectionStart, url.selectionEnd]).toEqual([0, entry.sourceUrl.length])
})

it('uses an NCT identifier for trial references and explains an unavailable bridge', async () => {
  window.clinarc = undefined as unknown as typeof window.clinarc
  await act(async () =>
    root.render(
      <StudyReferenceLink reference={{ kind: 'trial', nctId: 'NCT06657066' }}>
        NCT06657066
      </StudyReferenceLink>
    )
  )
  await act(async () => container.querySelector('a')!.click())
  expect(openReference).not.toHaveBeenCalled()
  expect(container.querySelector<HTMLInputElement>('input')!.value).toBe(
    'https://clinicaltrials.gov/study/NCT06657066'
  )
  expect(container.querySelector('[role=alert]')).not.toBeNull()
})
