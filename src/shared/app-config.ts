// Single source of truth for ClinArc product identity and external links. Shared by the main process
// and the renderer. Keep this UI-free — no icons, no JSX — so both processes can import it.

import { DEFAULT_LOCALE, type Locale } from './locale'

const GITHUB_OWNER = 'Panda-Intelligence'
const GITHUB_REPO = 'clin-arc'
const GITHUB_REPO_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}`
const CDN_BASE_URL = 'https://updates.clinarc.local/clinarc'
// 固定运行时制品沿用已发布的上游资源，与应用更新服务独立。
const RUNTIME_ARTIFACT_CDN_BASE_URL = 'https://statics.aipoch.com/open-science'

// Product URLs are optional until a real public service is configured. Never expose the
// development placeholders as clickable links or update endpoints.
export const getConfiguredProductUrl = (value: string | undefined): string | undefined => {
  if (!value?.trim()) return undefined
  try {
    const url = new URL(value)
    const host = url.hostname.toLowerCase().replace(/[.]$/, '')
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host === 'local' ||
      host.endsWith('.local') ||
      host === '0.0.0.0' ||
      host.startsWith('127.') ||
      host === '[::1]'
    ) {
      return undefined
    }
    return url.href
  } catch {
    return undefined
  }
}

export const APP = {
  name: 'ClinArc',
  githubOwner: GITHUB_OWNER,
  githubRepo: GITHUB_REPO,
  cdnBaseUrl: CDN_BASE_URL,
  runtimeArtifactCdnBaseUrl: RUNTIME_ARTIFACT_CDN_BASE_URL,
  links: {
    website: getConfiguredProductUrl('https://clinarc.local'),
    docs: getConfiguredProductUrl('https://clinarc.local/docs/'),
    githubRepo: GITHUB_REPO_URL,
    security: `${GITHUB_REPO_URL}/blob/clinarc/main/SECURITY.md`,
    license: `${GITHUB_REPO_URL}/blob/clinarc/main/LICENSE`,
    githubReleases: `${GITHUB_REPO_URL}/releases`,
    githubApi: `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}`,
    githubIssues: `${GITHUB_REPO_URL}/issues`,
    githubFeedback: `${GITHUB_REPO_URL}/issues/new?template=feature_request.yml`,
    discord: getConfiguredProductUrl('https://clinarc.local/community'),
    x: getConfiguredProductUrl('https://clinarc.local/updates')
  },
  copyright: '© 2026 ClinArc',
  update: {
    manifestUrl: getConfiguredProductUrl(`${CDN_BASE_URL}/app/stable/version.json`),
    downloadPage: getConfiguredProductUrl('https://clinarc.local/download')
  }
} as const

// The documentation site uses the same locale identifiers as the app. English lives at the root;
// translated homepages use a locale subdirectory. Callers supply the already-resolved app locale.
export const getDocumentationUrl = (locale: Locale): string | undefined => {
  if (!APP.links.docs) return undefined
  const url = new URL(APP.links.docs)
  const basePath = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`
  url.pathname = `${basePath}${locale === DEFAULT_LOCALE ? '' : `${locale}/`}`
  return url.href
}

export const getInstallationDocumentationUrl = (locale: Locale): string | undefined => {
  const documentationUrl = getDocumentationUrl(locale)
  if (!documentationUrl) return undefined
  const url = new URL(documentationUrl)
  url.pathname += 'guides/installation/'
  url.hash = 'manual-update'
  return url.href
}
