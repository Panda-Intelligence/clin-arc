// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import '@/i18n'
import { SponsorDesignWorkbench } from './SponsorDesignWorkbench'
import { blankStudy, type DesignSnapshot } from '../../../../shared/clinarc/sponsor-design'

describe('Sponsor design revisions', () => {
  it('reopens an approved study and exports the archived revision through the native bridge', async () => {
    const old = window.clinarc
    const sample = blankStudy('a4bbc471-ad8b-4b24-885b-f44859f24459')
    sample.title = 'Study A'
    sample.primaryEndpoint = 'Updated endpoint'
    const record: DesignSnapshot = {
      project: sample,
      revision: 3,
      approvedBy: 'Reviewer',
      savedAt: '2026-12-05T00:00:00.000Z'
    }
    const bridge = {
      list: vi.fn().mockResolvedValue([
        {
          id: sample.id,
          title: sample.title,
          revision: 3,
          approvedBy: record.approvedBy,
          savedAt: record.savedAt
        }
      ]),
      read: vi.fn().mockImplementation(async ({ revision }: { revision: number }) =>
        revision === 3
          ? record
          : {
              ...record,
              revision: 2,
              project: { ...sample, primaryEndpoint: 'Earlier endpoint' }
            }
      ),
      save: vi.fn(),
      searchRegistry: vi.fn(),
      openStudyReference: vi.fn(),
      suggestSummary: vi.fn(),
      export: vi.fn().mockResolvedValue(true)
    }
    window.clinarc = { ...old, sponsorDesign: bridge }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      await act(async () => root.render(<SponsorDesignWorkbench readOnly onBack={() => {}} />))
      const select = container.querySelector('select')!
      await act(async () => {
        select.value = sample.id + '/3'
        select.dispatchEvent(new Event('change', { bubbles: true }))
      })
      expect(bridge.read).toHaveBeenCalledWith({ id: sample.id, revision: 3 })
      const labels = Array.from(container.querySelectorAll('button'))
      expect(labels.find((b) => b.textContent === 'New study')?.disabled).toBe(true)
      expect(labels.some((b) => b.textContent === 'Edit next revision')).toBe(false)
      await act(async () => labels.find((b) => b.textContent === 'Compare revisions')?.click())
      expect(bridge.read).toHaveBeenCalledWith({ id: sample.id, revision: 2 })
      expect(container.querySelector('table')?.textContent).toContain('Earlier endpoint')
      expect(container.querySelector('table')?.textContent).toContain('Updated endpoint')
      const exportButton = labels.find((b) => b.textContent === 'Export CRF dictionary')!
      await act(async () => exportButton.click())
      expect(bridge.export).toHaveBeenCalledWith({ id: sample.id, revision: 3, format: 'csv' })
      expect(bridge.save).not.toHaveBeenCalled()
    } finally {
      await act(async () => root.unmount())
      container.remove()
      window.clinarc = old
    }
  })
  it('requires explicit acceptance of a cited summary and preserves its evidence revision', async () => {
    const old = window.clinarc
    const sample = blankStudy('d3e9ab49-8ba1-4f62-9766-2512377146ad')
    sample.title = 'Registry review'
    sample.trials = [
      {
        id: 'NCT00000001',
        title: 'Public study',
        sponsor: 'Sponsor',
        phase: 'PHASE2',
        date: '2026-12-01',
        primaryEndpoints: ['Days'],
        decision: 'include',
        rationale: 'Matches'
      }
    ]
    const record: DesignSnapshot = {
      project: sample,
      revision: 4,
      savedAt: '2026-12-05T00:00:00.000Z',
      approvedBy: ''
    }
    const proposal = {
      mode: 'deterministic' as const,
      summary: 'Public study [NCT00000001]',
      citations: ['NCT00000001'],
      model: 'registry',
      promptVersion: 'v1',
      elapsedMs: 1
    }
    const bridge = {
      list: vi.fn().mockResolvedValue([
        {
          id: sample.id,
          title: sample.title,
          revision: 4,
          approvedBy: '',
          savedAt: record.savedAt
        }
      ]),
      read: vi.fn().mockResolvedValue(record),
      save: vi
        .fn()
        .mockImplementation(async (r) => ({ ...record, revision: 5, project: r.project })),
      export: vi.fn(),
      searchRegistry: vi.fn(),
      openStudyReference: vi.fn(),
      suggestSummary: vi.fn().mockResolvedValue(proposal)
    }
    window.clinarc = { ...old, sponsorDesign: bridge }
    const node = document.createElement('div')
    document.body.appendChild(node)
    const root = createRoot(node)
    const button = (name: string): HTMLButtonElement =>
      Array.from(node.querySelectorAll('button')).find((b) => b.textContent === name)!
    try {
      await act(async () =>
        root.render(<SponsorDesignWorkbench readOnly={false} onBack={() => {}} />)
      )
      const select = node.querySelector('select')!
      await act(async () => {
        select.value = sample.id + '/4'
        select.dispatchEvent(new Event('change', { bubbles: true }))
      })
      await act(async () => button('Comparator studies').click())
      await act(async () => button('Summarize saved comparators').click())
      expect(bridge.suggestSummary).toHaveBeenCalledWith({ id: sample.id, revision: 4 })
      expect(bridge.save).not.toHaveBeenCalled()
      expect(button('Accept summary').disabled).toBe(true)
      const reviewer = Array.from(node.querySelectorAll('label'))
        .find((el) => el.textContent === 'Reviewer name')!
        .querySelector('input')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          reviewer,
          'Sponsor Reviewer'
        )
        reviewer.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await act(async () => button('Accept summary').click())
      await act(async () => button('Save revision').click())
      expect(bridge.save).toHaveBeenCalledWith(
        expect.objectContaining({
          expectedRevision: 4,
          project: expect.objectContaining({
            acceptedSummary: { ...proposal, acceptedBy: 'Sponsor Reviewer', basisRevision: 4 }
          })
        })
      )
    } finally {
      await act(async () => root.unmount())
      node.remove()
      window.clinarc = old
    }
  })
})
