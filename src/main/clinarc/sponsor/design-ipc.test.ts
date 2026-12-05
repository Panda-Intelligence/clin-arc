import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { designChannels } from '../../../shared/clinarc/ipc-contract'
import { blankStudy } from '../../../shared/clinarc/sponsor-design'
import { registerSponsorDesign } from './design-ipc'
import { searchRegistry } from './registry-search'
import { suggestPublicSummary } from './public-summary'

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'test-keyring',
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => b.toString()
  },
  dialog: { showSaveDialog: () => Promise.resolve({ canceled: true }) }
}))
vi.mock('./registry-search.ts', () => ({ searchRegistry: vi.fn() }))
vi.mock('./public-summary.ts', () => ({ suggestPublicSummary: vi.fn() }))

it('enforces seat changes in main while retaining offline read and export of approved revisions', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'clinarc-entitlement-'))
  const handlers = new Map<string, (e: unknown, r: never) => unknown>()
  let locked = true
  const invoke = async (s: string, req?: unknown): Promise<unknown> =>
    handlers.get(s)!({}, req as never)
  try {
    registerSponsorDesign(
      (channel, listener) => handlers.set(channel, listener),
      directory,
      () => locked
    )
    const p = blankStudy(randomUUID())
    Object.assign(p, {
      title: 'Example',
      objective: 'Objective',
      population: 'Adults',
      primaryEndpoint: 'Measure',
      visits: 'Week 1',
      designBasis: 'Sponsor decision'
    })
    const req = { project: p, expectedRevision: 0, approvedBy: 'Reviewer' }
    await expect(invoke(designChannels.save, req)).rejects.toThrow('DESIGN_READ_ONLY')
    await expect(invoke(designChannels.searchRegistry, { condition: 'public' })).rejects.toThrow(
      'DESIGN_READ_ONLY'
    )
    await expect(invoke(designChannels.suggestSummary, { id: p.id, revision: 1 })).rejects.toThrow(
      'DESIGN_READ_ONLY'
    )
    expect(searchRegistry).not.toHaveBeenCalled()
    expect(suggestPublicSummary).not.toHaveBeenCalled()
    locked = false
    await expect(invoke(designChannels.save, req)).resolves.toMatchObject({
      revision: 1,
      approvedBy: 'Reviewer'
    })
    locked = true
    await expect(invoke(designChannels.save, { ...req, expectedRevision: 1 })).rejects.toThrow(
      'DESIGN_READ_ONLY'
    )
    await expect(invoke(designChannels.list)).resolves.toHaveLength(1)
    await expect(invoke(designChannels.read, { id: p.id, revision: 1 })).resolves.toMatchObject({
      project: { title: 'Example' }
    })
    await expect(
      invoke(designChannels.export, { id: p.id, revision: 1, format: 'markdown' })
    ).resolves.toBe(false)
    expect(searchRegistry).not.toHaveBeenCalled()
    expect(suggestPublicSummary).not.toHaveBeenCalled()
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
