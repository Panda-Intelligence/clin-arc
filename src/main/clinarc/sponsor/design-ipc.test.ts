import { shell } from 'electron'
import { ownerReferences } from '../../../shared/clinarc/ecoa-catalog'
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
  dialog: { showSaveDialog: () => Promise.resolve({ canceled: true }) },
  shell: { openExternal: vi.fn().mockResolvedValue(undefined) }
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

it('opens only validated study references and preserves exact imported URL queries', async () => {
  const handlers = new Map<string, (e: unknown, r: never) => unknown>()
  registerSponsorDesign(
    (channel, listener) => handlers.set(channel, listener),
    '/unused',
    () => true
  )
  const invoke = async (request: unknown): Promise<unknown> =>
    handlers.get(designChannels.openStudyReference)!({}, request as never)
  const external = vi.mocked(shell.openExternal)
  external.mockClear()

  for (const entry of ownerReferences) {
    for (const link of ['source', 'permission'] as const) {
      await invoke({ kind: 'instrument', entry, link })
      expect(external).toHaveBeenLastCalledWith(
        link === 'source' ? entry.sourceUrl : entry.permissionUrl
      )
    }
  }
  const entry = {
    ...ownerReferences[0],
    id: 'PARTNER-INSTRUMENT',
    version: '1',
    sourceUrl: 'https://catalog.example.org/instrument?catalog=12&language=en%2DGB#metadata',
    permissionUrl: 'https://rights.example.org/contact?instrument=12'
  }
  for (const link of ['source', 'permission'] as const) {
    await invoke({ kind: 'instrument', entry, link })
    expect(external).toHaveBeenLastCalledWith(
      link === 'source' ? entry.sourceUrl : entry.permissionUrl
    )
  }
  await invoke({ kind: 'trial', nctId: 'NCT06657066' })
  expect(external).toHaveBeenLastCalledWith('https://clinicaltrials.gov/study/NCT06657066')

  external.mockClear()
  const invalid = [
    { url: 'https://example.org/' },
    { kind: 'trial', nctId: 'NCT06657066?redirect=https://evil.example' },
    { kind: 'trial', nctId: 'NCT06657066', url: 'https://evil.example/' },
    { kind: 'instrument', entry, link: 'source', url: 'https://evil.example/' },
    { kind: 'instrument', entry, link: 'source', options: { activate: false } },
    { kind: 'instrument', entry, link: 'sourceUrl' },
    { kind: 'instrument', entry: { ...entry, unverifiedText: 'extra payload' }, link: 'source' },
    {
      kind: 'instrument',
      entry: { ...ownerReferences[0], sourceUrl: 'https://evil.example/' },
      link: 'source'
    },
    ...[
      'http://example.org/',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'mailto:owner@example.org',
      'data:text/plain,example',
      'custom://example.org/',
      'https://user:password@example.org/',
      'https://example.org/\nprivate',
      'https://example.org/has a space',
      'https://example.org\\private'
    ].map((sourceUrl) => ({ kind: 'instrument', entry: { ...entry, sourceUrl }, link: 'source' }))
  ]
  for (const request of invalid) {
    await expect(invoke(request), JSON.stringify(request)).rejects.toThrow()
  }
  expect(external).not.toHaveBeenCalled()
  external.mockRejectedValueOnce(new Error('system browser unavailable'))
  await expect(invoke({ kind: 'trial', nctId: 'NCT06657066' })).rejects.toThrow(
    'system browser unavailable'
  )
})
