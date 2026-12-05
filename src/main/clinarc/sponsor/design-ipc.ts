import { safeStorage, dialog, shell } from 'electron'
import { resolveStudyReference } from '../../../shared/clinarc/study-reference.ts'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { writeFile, rename, rm } from 'node:fs/promises'
import { suggestPublicSummary } from './public-summary.ts'
import { designChannels } from '../../../shared/clinarc/ipc-contract.ts'
import { publicSummary } from '../../../shared/clinarc/sponsor-design.ts'
import { searchRegistry } from './registry-search.ts'
import { SponsorDesignStore } from './design-store.ts'

type Register = (channel: string, listener: (event: unknown, request: never) => unknown) => void

function requireSecureStorage(): void {
  if (
    !safeStorage.isEncryptionAvailable() ||
    (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
  ) {
    throw new Error('DESIGN_SECURE_STORAGE_UNAVAILABLE')
  }
}

export function registerSponsorDesign(
  handle: Register,
  profilePath: string,
  isReadOnly: () => boolean
): void {
  const store = new SponsorDesignStore(join(profilePath, 'clinarc-study-designs'), {
    encrypt: (value) => {
      requireSecureStorage()
      return safeStorage.encryptString(value)
    },
    decrypt: (bytes) => {
      requireSecureStorage()
      return safeStorage.decryptString(bytes)
    }
  })
  handle(designChannels.openStudyReference, async (_event, request) => {
    await shell.openExternal(resolveStudyReference(request))
  })
  handle(designChannels.searchRegistry, (_event, request) => {
    if (isReadOnly()) throw new Error('DESIGN_READ_ONLY')
    return searchRegistry(request)
  })
  handle(designChannels.suggestSummary, async (_event, request) => {
    if (isReadOnly()) throw new Error('DESIGN_READ_ONLY')
    const trials = store
      .read(request)
      .project.trials.filter((trial) => trial.decision === 'include')
    if (!trials.length) throw new Error('DESIGN_EVIDENCE_REQUIRED')
    const response = publicSummary.parse(await suggestPublicSummary(trials))
    if (
      !response.citations.length ||
      response.citations.some((id) => !trials.some((trial) => trial.id === id))
    )
      throw new Error('DESIGN_INVALID_CITATION')
    return response
  })
  handle(designChannels.list, () => store.list())
  handle(designChannels.read, (_event, request) => store.read(request))
  handle(designChannels.save, (_event, request) => {
    if (isReadOnly()) throw new Error('DESIGN_READ_ONLY')
    return store.save(request)
  })
  handle(designChannels.export, async (_event, request) => {
    const result = store.export(request)
    const choice = await dialog.showSaveDialog({
      defaultPath: result.basename + '.' + result.extension,
      filters: [{ name: result.extension.toUpperCase(), extensions: [result.extension] }]
    })
    if (choice.canceled || !choice.filePath) return false
    const target = choice.filePath
    if (!target.toLowerCase().endsWith('.' + result.extension))
      throw new Error('DESIGN_EXPORT_EXTENSION')
    const temporary = join(dirname(target), '.' + basename(target) + '-' + randomUUID() + '.tmp')
    try {
      await writeFile(temporary, result.text, { flag: 'wx', mode: 0o600 })
      await rename(temporary, target)
    } finally {
      await rm(temporary, { force: true })
    }
    return true
  })
}
