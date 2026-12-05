// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import '@/i18n'
import type { EcoaCatalogEntry } from '../../../../shared/clinarc/ecoa-catalog'
import { EcoaCatalogPicker } from './EcoaCatalogPicker'

it('filters the permission-unknown references, shows no match, and records an explained exclusion', async () => {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const onAdd = vi.fn()
  async function input(el: HTMLInputElement, value: string): Promise<void> {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  try {
    await act(async () =>
      root.render(<EcoaCatalogPicker entries={[]} onEntriesChange={vi.fn()} onAdd={onAdd} />)
    )
    const textInputs = container.querySelectorAll<HTMLInputElement>('input:not([type="file"])')
    expect(container.querySelectorAll('article').length).toBe(2)
    await input(textInputs[0], 'unmatched')
    expect(container.textContent).toContain('No instruments match these filters.')
    await input(textInputs[0], 'QLQ')
    const one = container.querySelector('article')!
    expect(one.textContent).toContain('EORTC QLQ-C30')
    expect(one.querySelector('a')!.getAttribute('href')).toContain('qol.eortc.org')
    const exclude = [...one.querySelectorAll('button')].find(
      (b) => b.textContent === 'Record exclusion'
    )!
    expect(exclude.disabled).toBe(true)
    await input(one.querySelector('input')!, 'Out of scope for this endpoint')
    await act(async () => exclude.click())
    expect(onAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'EORTC QLQ-C30',
        decision: 'excluded',
        permission: 'unverified',
        rationale: 'Out of scope for this endpoint'
      })
    )
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})

it('imports approved local catalogue metadata and transfers a shortlisted entry for study-specific review', async () => {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const added = vi.fn()
  function Study(): React.JSX.Element {
    const [entries, setEntries] = useState<EcoaCatalogEntry[]>([])
    return <EcoaCatalogPicker entries={entries} onEntriesChange={setEntries} onAdd={added} />
  }
  try {
    await act(async () => root.render(<Study />))
    const file = container.querySelector<HTMLInputElement>('input[type=file]')!
    const entry = {
      id: 'MOB-A',
      version: '1',
      name: 'Partner mobility',
      concept: 'Mobility',
      population: 'Adults',
      languages: ['fr'],
      recall: '',
      burden: '',
      sourceUrl: 'https://example.org/mobility',
      permissionUrl: 'https://example.org/rights',
      reportedPermission: 'study-use-reported',
      rightsReference: 'Internal rights record 42'
    }
    const contents = JSON.stringify({
      schemaVersion: 1,
      use: 'authorized-instrument-metadata',
      entries: [entry]
    })
    Object.defineProperty(file, 'files', {
      value: [{ size: contents.length, text: async (): Promise<string> => contents }]
    })
    await act(async () => {
      file.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(container.querySelectorAll('article')).toHaveLength(3)
    const select = container.querySelector('select')!
    await act(async () => {
      select.value = 'study-use-reported'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const rows = container.querySelectorAll('article')
    expect(rows).toHaveLength(1)
    expect(rows[0].textContent).toContain('Partner mobility')
    await act(async () => rows[0].querySelector('button')!.click())
    expect(added).toHaveBeenCalledWith(
      expect.objectContaining({
        name: entry.name,
        permission: 'unverified',
        decision: 'candidate',
        language: 'fr'
      })
    )
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})
