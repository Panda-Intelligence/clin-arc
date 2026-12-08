// Per-device ClinArc settings, persisted as JSON in the app's data folder.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute } from 'node:path'
import type { ClinArcSettings } from '../shared/clinarc/ipc-contract.ts'

export const DEFAULT_SETTINGS: ClinArcSettings = {
  actorAlias: '',
  defaultOutputDir: '',
  shareUsageCounters: true
}

const MAX_ALIAS_LENGTH = 80

export function normalizeSettingsPatch(patch: Partial<ClinArcSettings>): Partial<ClinArcSettings> {
  const next: { -readonly [K in keyof ClinArcSettings]?: ClinArcSettings[K] } = {}
  if (patch.actorAlias !== undefined) {
    if (typeof patch.actorAlias !== 'string') throw new Error('Reviewer name must be text.')
    const alias = patch.actorAlias.trim()
    if (alias.length > MAX_ALIAS_LENGTH) {
      throw new Error(`Reviewer name must be at most ${MAX_ALIAS_LENGTH} characters.`)
    }
    next.actorAlias = alias
  }
  if (patch.defaultOutputDir !== undefined) {
    if (typeof patch.defaultOutputDir !== 'string') throw new Error('Output folder must be a path.')
    const dir = patch.defaultOutputDir.trim()
    if (dir && !isAbsolute(dir)) throw new Error('Output folder must be an absolute path.')
    next.defaultOutputDir = dir
  }
  if (patch.shareUsageCounters !== undefined) {
    if (typeof patch.shareUsageCounters !== 'boolean') {
      throw new Error('Usage counter preference must be true or false.')
    }
    next.shareUsageCounters = patch.shareUsageCounters
  }
  return next
}

export class SettingsStore {
  readonly #filePath: string
  #current: ClinArcSettings

  constructor(filePath: string) {
    this.#filePath = filePath
    this.#current = this.#read()
  }

  get(): ClinArcSettings {
    return this.#current
  }

  update(patch: Partial<ClinArcSettings>): ClinArcSettings {
    this.#current = { ...this.#current, ...normalizeSettingsPatch(patch) }
    mkdirSync(dirname(this.#filePath), { recursive: true })
    writeFileSync(this.#filePath, JSON.stringify(this.#current, null, 2), {
      encoding: 'utf8',
      mode: 0o600
    })
    return this.#current
  }

  #read(): ClinArcSettings {
    if (!existsSync(this.#filePath)) return DEFAULT_SETTINGS
    try {
      const raw = JSON.parse(readFileSync(this.#filePath, 'utf8')) as Partial<ClinArcSettings>
      return { ...DEFAULT_SETTINGS, ...normalizeSettingsPatch(raw) }
    } catch {
      return DEFAULT_SETTINGS
    }
  }
}
