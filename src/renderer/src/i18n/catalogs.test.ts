// Localization guard: every literal t() key in the renderer exists in all eight catalogs (with
// each plural category the locale needs when the key takes {{count}}), catalogs contain no orphan
// keys, and translations keep the English key's placeholders and tags.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sanitizeCatalog } from '../../../shared/i18n/core'

const LOCALES = ['de', 'es', 'fr', 'ja', 'ko', 'ru', 'zh-Hans', 'zh-Hant'] as const
const rendererRoot = resolve(import.meta.dirname, '..')
const catalogRoot = resolve(import.meta.dirname, '../../../shared/i18n/locales')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) return sourceFiles(full)
    return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [full] : []
  })
}

function usedKeys(): Set<string> {
  const keys = new Set<string>()
  for (const file of sourceFiles(rendererRoot)) {
    const text = readFileSync(file, 'utf8')
    for (const match of text.matchAll(/\bt\(\s*'((?:[^'\\]|\\.)*)'/g))
      keys.add(match[1].replace(/\\'/g, "'"))
    for (const match of text.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)) keys.add(match[1])
  }
  return keys
}

const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/

describe('locale catalogs', () => {
  const keys = usedKeys()

  it('finds the renderer keys', () => {
    expect(keys.size).toBeGreaterThan(100)
  })

  for (const locale of LOCALES) {
    describe(locale, () => {
      const catalog = (
        JSON.parse(readFileSync(join(catalogRoot, `${locale}.json`), 'utf8')) as {
          renderer: Record<string, string>
        }
      ).renderer
      const categories = new Intl.PluralRules(locale).resolvedOptions().pluralCategories

      it('translates every key, with all plural forms for {{count}} keys', () => {
        const missing: string[] = []
        for (const key of keys) {
          if (key.includes('{{count}}')) {
            for (const category of categories) {
              if (!catalog[`${key}_${category}`]) missing.push(`${key}_${category}`)
            }
          } else if (!catalog[key]) {
            missing.push(key)
          }
        }
        expect(missing).toEqual([])
      })

      it('has no orphan keys', () => {
        const orphans = Object.keys(catalog).filter((k) => !keys.has(k.replace(PLURAL_SUFFIX, '')))
        expect(orphans).toEqual([])
      })

      it('keeps placeholders and tags intact', () => {
        const sanitized = sanitizeCatalog(catalog)
        const broken = Object.keys(catalog).filter((k) => sanitized[k] !== catalog[k])
        expect(broken).toEqual([])
      })
    })
  }
})
