import { afterEach, describe, expect, it } from 'vitest'

import {
  APP,
  getConfiguredProductUrl,
  getDocumentationUrl,
  getInstallationDocumentationUrl
} from './app-config'
import { LOCALES } from './locale'

const originalDocumentationUrl = APP.links.docs
afterEach(() => Object.assign(APP.links, { docs: originalDocumentationUrl }))

describe('ClinArc product resource configuration', () => {
  it('does not advertise development placeholders as public services', () => {
    expect({
      website: APP.links.website,
      docs: APP.links.docs,
      discord: APP.links.discord,
      x: APP.links.x,
      downloadPage: APP.update.downloadPage,
      manifestUrl: APP.update.manifestUrl
    }).toEqual({
      website: undefined,
      docs: undefined,
      discord: undefined,
      x: undefined,
      downloadPage: undefined,
      manifestUrl: undefined
    })
    expect(APP.name).toBe('ClinArc')
    expect(APP.links.githubRepo).toBe('https://github.com/Panda-Intelligence/clin-arc')
  })

  it.each([
    undefined,
    '',
    '   ',
    'not a URL',
    'http://downloads.clinarc.example/',
    'https://clinarc.local/download',
    'https://UPDATES.CLINARC.LOCAL./app/stable/version.json',
    'https://localhost/',
    'https://docs.localhost/',
    'https://127.0.0.1/',
    'https://[::1]/',
    'https://user:secret@downloads.clinarc.example/'
  ])('treats an absent, private-development or invalid product URL as unconfigured: %s', (url) => {
    expect(getConfiguredProductUrl(url)).toBeUndefined()
  })

  it('preserves a configured HTTPS destination and its path', () => {
    expect(getConfiguredProductUrl('https://downloads.clinarc.example/releases/')).toBe(
      'https://downloads.clinarc.example/releases/'
    )
  })

  it('does not fabricate locale or installation paths without a documentation site', () => {
    Object.assign(APP.links, { docs: undefined })
    for (const locale of LOCALES) {
      expect(getDocumentationUrl(locale)).toBeUndefined()
      expect(getInstallationDocumentationUrl(locale)).toBeUndefined()
    }
  })

  it('retains locale-specific resource paths when documentation is configured', () => {
    Object.assign(APP.links, { docs: 'https://docs.clinarc.example/help' })
    expect(getDocumentationUrl('en')).toBe('https://docs.clinarc.example/help/')
    expect(getDocumentationUrl('zh-Hans')).toBe('https://docs.clinarc.example/help/zh-Hans/')
    expect(getInstallationDocumentationUrl('zh-Hant')).toBe(
      'https://docs.clinarc.example/help/zh-Hant/guides/installation/#manual-update'
    )
  })
})

it('keeps locale and installation paths outside documentation query and fragment values', () => {
  Object.assign(APP.links, { docs: 'https://docs.clinarc.example/help?version=1#overview' })
  expect(getDocumentationUrl('zh-Hans')).toBe(
    'https://docs.clinarc.example/help/zh-Hans/?version=1#overview'
  )
  expect(getInstallationDocumentationUrl('zh-Hant')).toBe(
    'https://docs.clinarc.example/help/zh-Hant/guides/installation/?version=1#manual-update'
  )
})
