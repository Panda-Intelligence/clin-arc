// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { i18next } from '@/i18n'
import { useLocaleStore } from '@/stores/locale-store'
import { useThemeStore } from '@/stores/theme-store'
import { useUpdateStore } from '@/stores/update-store'
import { AppVersionSection } from './AppVersionSection'
import { APP } from '../../../../shared/app-config'
import { UPDATE_INSTALLATION_REQUIRED } from '../../../../shared/update'

vi.mock('@/assets/logo.png', () => ({ default: 'logo.png' }))
vi.mock('@/assets/logo-dark.png', () => ({ default: 'logo-dark.png' }))

const originalDocsUrl = APP.links.docs
const originalUpdateStore = useUpdateStore.getState()

let container: HTMLDivElement
let root: Root

const originalDownloadPage = APP.update.downloadPage

beforeEach(() => {
  Object.assign(APP.update, { downloadPage: 'https://downloads.example/' })
  Object.assign(APP.links, { docs: 'https://docs.example/docs/' })
  useLocaleStore.setState({ preference: 'system', locale: 'en' })
  useThemeStore.getState().setPreference('light')
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)

  useUpdateStore.setState({
    ...originalUpdateStore,
    appInfo: {
      name: 'ClinArc',
      version: '0.2.0',
      copyright: '© 2026 ClinArc'
    },
    status: { state: 'up-to-date', current: '0.2.0', latest: '0.2.0' }
  })
})

afterEach(async () => {
  Object.assign(APP.update, { downloadPage: originalDownloadPage })
  Object.assign(APP.links, { docs: originalDocsUrl })
  act(() => root.unmount())
  useUpdateStore.setState(originalUpdateStore)
  container.remove()
  useLocaleStore.setState({ preference: 'system', locale: 'en' })
  await i18next.changeLanguage('en')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps unconfigured resources static and prevents remote update actions', async () => {
  Object.assign(APP.links, { docs: undefined })
  Object.assign(APP.update, { downloadPage: undefined })
  const check = vi.fn(async () => {})
  const setAutomaticDownloads = vi.fn(async () => {})
  useUpdateStore.setState({
    check,
    setAutomaticDownloads,
    status: {
      state: 'idle',
      current: '0.2.0',
      updatesConfigured: false,
      automaticDownloads: true
    }
  })
  await act(async () => root.render(<AppVersionSection />))

  for (const anchor of ['general.download', 'general.manual-install', 'general.help-center']) {
    const card = container.querySelector<HTMLElement>(`[data-settings-anchor="${anchor}"]`)!
    expect(card.tagName).toBe('DIV')
    expect(card.getAttribute('aria-disabled')).toBe('true')
    expect(card.hasAttribute('href')).toBe(false)
    expect(card.querySelector('a, button, [tabindex]')).toBeNull()
    expect(card.className).not.toContain('hover:')
    expect(card.textContent).toContain('not configured for this build')
  }
  expect(container.querySelectorAll('a')).toHaveLength(3)
  expect(container.textContent).toContain('ClinArc')
  expect(container.textContent).toContain('Updates are not configured for this build.')
  expect(container.textContent).not.toContain('You are on the latest version')
  const checkButton = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === 'Check now'
  )!
  const automatic = container.querySelector<HTMLButtonElement>('[role="switch"]')!
  expect(checkButton.disabled).toBe(true)
  expect(automatic.disabled).toBe(true)
  await act(async () => {
    checkButton.click()
    automatic.click()
  })
  expect(check).not.toHaveBeenCalled()
  expect(setAutomaticDownloads).not.toHaveBeenCalled()
})

it('keeps a confirmed installer reachable when remote updates are unconfigured', async () => {
  const openDialog = vi.fn()
  useUpdateStore.setState({
    openDialog,
    status: {
      state: 'ready',
      current: '0.2.0',
      latest: '0.3.0',
      applyKind: 'installer',
      updatesConfigured: false
    }
  })
  await act(async () => root.render(<AppVersionSection />))
  const installer = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === 'Open installer'
  )!
  expect(installer.disabled).toBe(false)
  await act(async () => installer.click())
  expect(openDialog).toHaveBeenCalledOnce()
})

describe('AppVersionSection', () => {
  it('opens the project license from a resource row without an inline disclosure', () => {
    act(() => root.render(<AppVersionSection />))
    const link = container.querySelector('a[aria-label="Open-source license"]')
    expect(link?.getAttribute('href')).toBe(
      'https://github.com/Panda-Intelligence/clin-arc/blob/clinarc/main/LICENSE'
    )
    expect(link?.textContent).toContain('Apache-2.0')
    expect(container.querySelector('details, pre')).toBeNull()
  })

  it('shows the app name, version, and copyright', () => {
    act(() => {
      root.render(<AppVersionSection />)
    })

    expect(container.textContent).toContain('ClinArc')
    expect(container.textContent).toContain('v0.2.0')
    expect(container.textContent).toContain('© 2026 ClinArc')
  })

  it('links help and release history to the canonical external resources', () => {
    act(() => {
      root.render(<AppVersionSection />)
    })

    const links = Array.from(container.querySelectorAll('a'))
    expect(links).toHaveLength(6)
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      'https://downloads.example/',
      'https://docs.example/docs/guides/installation/#manual-update',
      'https://docs.example/docs/',
      'https://github.com/Panda-Intelligence/clin-arc/releases',
      'https://github.com/Panda-Intelligence/clin-arc/blob/clinarc/main/LICENSE',
      'https://github.com/Panda-Intelligence/clin-arc/blob/clinarc/main/SECURITY.md'
    ])
    expect(links.every((link) => link.target === '_blank' && link.rel === 'noreferrer')).toBe(true)
    expect(container.querySelector('[data-testid="manual-update-links"] a')).toBeNull()
    expect(container.querySelector('[data-settings-anchor="general.download"]')).not.toBeNull()
  })

  it('uses a compact two-column grid for external resources', () => {
    act(() => root.render(<AppVersionSection />))

    const grid = container.querySelector('[data-testid="about-resource-grid"]')
    const cards = Array.from(
      grid?.querySelectorAll<HTMLAnchorElement>('[data-slot="about-resource-card"]') ?? []
    )

    expect(grid).not.toBeNull()
    expect(grid?.classList.contains('grid')).toBe(true)
    expect(grid?.classList.contains('sm:grid-cols-2')).toBe(true)
    expect(cards).toHaveLength(6)
    expect(cards.every((card) => card.classList.contains('min-h-20'))).toBe(true)
    expect(cards.every((card) => card.classList.contains('bg-muted/40'))).toBe(true)
    expect(cards.every((card) => card.classList.contains('border-border'))).toBe(true)
    expect(cards.every((card) => card.classList.contains('dark:hover:bg-background/40'))).toBe(true)
    expect(cards.every((card) => card.classList.contains('rounded-lg'))).toBe(true)
  })

  it('links manual installation guidance to the configured localized documentation page', async () => {
    await act(async () => {
      root.render(<AppVersionSection />)
    })
    const link = container.querySelector<HTMLAnchorElement>(
      '[data-settings-anchor="general.manual-install"]'
    )
    expect(link?.href).toBe('https://docs.example/docs/guides/installation/#manual-update')
    expect(link?.textContent).toContain('Manual install or update')
    expect(link?.textContent).toContain('If an update runs into a problem')

    await act(async () => {
      useLocaleStore.getState().setPreference('zh-Hans')
    })
    expect(link?.href).toBe('https://docs.example/docs/zh-Hans/guides/installation/#manual-update')
    expect(link?.textContent).toContain('手动安装或更新')
    expect(link?.textContent).toContain('更新遇到问题')
  })

  it.each([
    ['en', '/docs/'],
    ['zh-Hans', '/docs/zh-Hans/'],
    ['zh-Hant', '/docs/zh-Hant/'],
    ['ja', '/docs/ja/'],
    ['ko', '/docs/ko/'],
    ['fr', '/docs/fr/'],
    ['ru', '/docs/ru/'],
    ['de', '/docs/de/'],
    ['es', '/docs/es/']
  ] as const)('opens the documentation homepage for the active %s locale', async (locale, path) => {
    await act(async () => {
      useLocaleStore.getState().setPreference(locale)
      root.render(<AppVersionSection />)
    })

    const link = container.querySelector<HTMLAnchorElement>(
      '[data-settings-anchor="general.help-center"]'
    )!
    expect(link.href).toBe(`https://docs.example${path}`)
    expect(link.getAttribute('aria-label')).toBe(i18next.t('Open Help Center in your browser'))
    expect(link.target).toBe('_blank')
    expect(link.rel).toBe('noreferrer')

    const security = container.querySelector<HTMLAnchorElement>(
      'a[href="https://github.com/Panda-Intelligence/clin-arc/blob/clinarc/main/SECURITY.md"]'
    )!
    expect(security.getAttribute('aria-label')).toBe(i18next.t('Security'))
    expect(security.textContent).toContain(
      i18next.t('Read the security policy and report vulnerabilities.')
    )
  })

  it('updates the existing help link after a language switch and resolves System through the app', async () => {
    act(() => root.render(<AppVersionSection />))
    const link = container.querySelector<HTMLAnchorElement>(
      '[data-settings-anchor="general.help-center"]'
    )!
    expect(link.href).toBe('https://docs.example/docs/')

    await act(async () => useLocaleStore.getState().setPreference('es'))
    expect(link.href).toBe('https://docs.example/docs/es/')

    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['zh-TW', 'en-US'])
    await act(async () => useLocaleStore.getState().setPreference('system'))
    expect(useLocaleStore.getState().preference).toBe('system')
    expect(link.href).toBe('https://docs.example/docs/zh-Hant/')

    await act(async () => useLocaleStore.getState().setPreference('en'))
    expect(link.href).toBe('https://docs.example/docs/')
  })

  it('keeps resource details visible and highlights icons on pointer hover or keyboard focus', () => {
    act(() => {
      root.render(<AppVersionSection />)
    })

    const links = Array.from(container.querySelectorAll('a.group'))
    const icons = Array.from(container.querySelectorAll('[data-slot="about-resource-icon"]'))
    const titles = Array.from(container.querySelectorAll('[data-slot="about-resource-title"]'))
    const descriptions = Array.from(
      container.querySelectorAll('[data-slot="about-resource-description"]')
    )

    expect(links).toHaveLength(6)
    expect(links.every((link) => link.classList.contains('group'))).toBe(true)
    expect(icons).toHaveLength(6)
    expect(
      icons.every(
        (icon) =>
          icon.classList.contains('group-hover:text-primary') &&
          icon.classList.contains('group-focus-visible:text-primary')
      )
    ).toBe(true)
    expect(titles).toHaveLength(6)
    expect(titles.every((title) => !title.className.includes('translate-y'))).toBe(true)
    expect(titles.every((title) => title.classList.contains('whitespace-normal'))).toBe(true)
    expect(descriptions).toHaveLength(6)
    expect(descriptions.every((description) => !description.className.includes('opacity-'))).toBe(
      true
    )
  })

  it('switches the About logo with an explicit app Theme', () => {
    act(() => {
      root.render(<AppVersionSection />)
    })

    expect(container.querySelector('img')?.getAttribute('src')).toBe('logo.png')

    act(() => useThemeStore.getState().setPreference('dark'))

    expect(container.querySelector('img')?.getAttribute('src')).toBe('logo-dark.png')
  })

  it('switches the About logo when System follows an OS appearance change', () => {
    let systemListener: ((event: { matches: boolean }) => void) | undefined
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        matches: false,
        media: '(prefers-color-scheme: dark)',
        addEventListener: (_event: string, listener: (event: { matches: boolean }) => void) => {
          systemListener = listener
        },
        removeEventListener: vi.fn()
      }))
    )

    act(() => {
      useThemeStore.getState().setPreference('system')
      root.render(<AppVersionSection />)
    })
    expect(container.querySelector('img')?.getAttribute('src')).toBe('logo.png')

    act(() => systemListener?.({ matches: true }))

    expect(useThemeStore.getState().preference).toBe('system')
    expect(container.querySelector('img')?.getAttribute('src')).toBe('logo-dark.png')
  })

  it('keeps the full update error available and routes retry to the existing owner', () => {
    const check = vi.fn(async () => {})
    useUpdateStore.setState({
      status: { state: 'error', current: '0.2.0', error: 'net::ERR_NAME_NOT_RESOLVED' },
      check
    })
    act(() => root.render(<AppVersionSection />))
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'net::ERR_NAME_NOT_RESOLVED'
    )
    const button = Array.from(container.querySelectorAll('button')).find((element) =>
      /check now/i.test(element.textContent ?? '')
    )!
    act(() => button.click())
    expect(check).toHaveBeenCalledOnce()
  })

  it('emphasizes the update action and opens the update dialog when a new version is available', () => {
    useUpdateStore.setState({
      status: { state: 'available', current: '0.2.0', latest: '0.3.0', notes: 'n' }
    })
    const openDialog = vi
      .spyOn(useUpdateStore.getState(), 'openDialog')
      .mockImplementation(() => {})

    act(() => {
      root.render(<AppVersionSection />)
    })

    const button = Array.from(container.querySelectorAll('button')).find((element) =>
      /update to 0\.3\.0/i.test(element.textContent ?? '')
    )

    expect(button?.dataset.variant).toBe('default')
    expect(button?.querySelector('.update-reminder-attention[aria-hidden="true"]')).not.toBeNull()
    act(() => button!.click())
    expect(openDialog).toHaveBeenCalledOnce()
  })

  it.each([
    ['restart', 'Restart to update'],
    ['installer', 'Update downloaded — open the installer to finish']
  ] as const)('shows the ready instruction for the %s apply strategy', (applyKind, message) => {
    useUpdateStore.setState({
      status: { state: 'ready', current: '0.2.0', latest: '0.3.0', applyKind }
    })

    act(() => {
      root.render(<AppVersionSection />)
    })

    expect(container.textContent).toContain(message)
  })

  it.each([
    ['downloading', true],
    ['ready', false]
  ] as const)('sets check availability while the update is %s', (state, disabled) => {
    useUpdateStore.setState({
      status: { state, current: '0.2.0', latest: '0.3.0', applyKind: 'restart' }
    })

    act(() => {
      root.render(<AppVersionSection />)
    })

    const checkButton = Array.from(container.querySelectorAll('button')).find((element) =>
      /check now/i.test(element.textContent ?? '')
    )
    expect(checkButton?.disabled).toBe(disabled)
    const resources = container.querySelector('[data-testid="about-resource-grid"]')!
    expect(
      checkButton!.compareDocumentPosition(resources) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    if (state === 'ready') {
      const restart = Array.from(container.querySelectorAll('button')).find(
        (b) => b.textContent === 'Restart to update'
      )!
      expect(
        resources.compareDocumentPosition(restart) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
    }
  })
})

it('shows a rejected update action while preserving the ready installer action', () => {
  useUpdateStore.setState({
    status: { state: 'ready', current: '0.2.0', latest: '0.3.0', error: 'IPC unavailable' }
  })
  act(() => root.render(<AppVersionSection />))
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('IPC unavailable')
  expect(useUpdateStore.getState().status.state).toBe('ready')
})

it.each(['idle', 'checking', 'up-to-date', 'error'] as const)(
  'keeps official download and manual update guidance available while %s',
  (state) => {
    const check = vi.fn(async () => {})
    const download = vi.fn(async () => {})
    const apply = vi.fn(async () => {})
    useUpdateStore.setState({ check, download, apply, status: { state, current: '0.2.0' } })
    act(() => root.render(<AppVersionSection />))
    const websiteLink = container.querySelector<HTMLAnchorElement>(
      '[data-settings-anchor="general.download"]'
    )!
    expect(websiteLink.getAttribute('href')).toBe('https://downloads.example/')
    const manualLink = container.querySelector<HTMLAnchorElement>(
      '[data-settings-anchor="general.manual-install"]'
    )
    expect(manualLink?.getAttribute('href')).toBe(
      'https://docs.example/docs/guides/installation/#manual-update'
    )
    expect(manualLink?.textContent).toContain('Manual install or update')
    expect(check).not.toHaveBeenCalled()
    expect(download).not.toHaveBeenCalled()
    expect(apply).not.toHaveBeenCalled()
  }
)

it('projects the known installation wire error to ClinArc while preserving other backend details', async () => {
  useUpdateStore.setState({
    status: {
      state: 'error',
      current: '0.2.0',
      error: UPDATE_INSTALLATION_REQUIRED,
      updatesConfigured: false
    }
  })
  await act(async () => root.render(<AppVersionSection />))
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    'ClinArc is running on a read-only disk. Drag it to Applications'
  )
  expect(container.querySelector('[role="alert"]')?.textContent).not.toContain('Open-Science')

  const backendDetail = 'Backend diagnostic: Open-Science compatibility marker'
  await act(async () =>
    useUpdateStore.setState({
      status: { state: 'error', current: '0.2.0', error: backendDetail }
    })
  )
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(backendDetail)
})
