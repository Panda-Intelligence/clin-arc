// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import '@/i18n'
import type { RegistrySearchResult } from '../../../../shared/clinarc/registry-search'
import { RegistryTrialSearch } from './RegistryTrialSearch'

it('only sends explicitly entered public filters, ignores stale results and imports a selected comparator', async () => {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const received: RegistrySearchResult = {
    trials: [
      {
        id: 'NCT00000001',
        title: 'Registry trial',
        sponsor: 'Public sponsor',
        phase: 'PHASE2',
        date: '2026-10-01',
        primaryEndpoints: [],
        decision: 'pending',
        rationale: ''
      }
    ],
    nextPageToken: null,
    totalCount: 1,
    retrievedAt: '2026-12-01T10:00:00.000Z',
    sourceDataTimestamp: '2026-12-01T08:00:00'
  }
  let finishFirst: (v: RegistrySearchResult) => void = () => {}
  const search = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<RegistrySearchResult>((resolve) => {
          finishFirst = resolve
        })
    )
    .mockResolvedValueOnce(received)
  const add = vi.fn()
  async function input(value: string): Promise<void> {
    await act(async () => {
      const element = container.querySelector('input')!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        element,
        value
      )
      element.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  function button(label: string): HTMLButtonElement {
    const result = [...container.querySelectorAll('button')].find((b) => b.textContent === label)
    if (!result) throw new Error('Missing button ' + label)
    return result
  }
  try {
    await act(async () => root.render(<RegistryTrialSearch search={search} onImport={add} />))
    await input('asthma')
    expect(search).not.toHaveBeenCalled()
    await act(async () => button('Search ClinicalTrials.gov').click())
    expect(search).toHaveBeenNthCalledWith(1, { condition: 'asthma' })
    await input('psoriasis')
    await act(async () => finishFirst(received))
    expect(container.textContent).not.toContain('NCT00000001')
    await act(async () => button('Search ClinicalTrials.gov').click())
    expect(search).toHaveBeenNthCalledWith(2, { condition: 'psoriasis' })
    expect(container.textContent).toContain('NCT00000001')
    expect(add).not.toHaveBeenCalled()
    await act(async () => button('Add comparator').click())
    expect(add).toHaveBeenCalledWith(received.trials)
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})
