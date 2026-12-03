// Single source of truth for ClinArc product identity and external links. Shared by the main process
// and the renderer. Keep this UI-free — no icons, no JSX — so both processes can import it.

import { DEFAULT_LOCALE, type Locale } from './locale'

const GITHUB_OWNER = 'Panda-Intelligence'
const GITHUB_REPO = 'clin-arc'
const GITHUB_REPO_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}`
const CDN_BASE_URL = 'https://updates.clinarc.local/clinarc'

export const APP = {
  name: 'ClinArc',
  githubOwner: GITHUB_OWNER,
  githubRepo: GITHUB_REPO,
  cdnBaseUrl: CDN_BASE_URL,
  links: {
    website: 'https://clinarc.local',
    docs: 'https://clinarc.local/docs/',
    githubRepo: GITHUB_REPO_URL,
    security: `${GITHUB_REPO_URL}/blob/clinarc-main/SECURITY.md`,
    license: `${GITHUB_REPO_URL}/blob/clinarc-main/LICENSE`,
    githubReleases: `${GITHUB_REPO_URL}/releases`,
    githubApi: `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}`,
    githubIssues: `${GITHUB_REPO_URL}/issues`,
    githubFeedback: `${GITHUB_REPO_URL}/issues/new?template=feature_request.yml`,
    discord: 'https://clinarc.local/community',
    x: 'https://clinarc.local/updates'
  },
  copyright: '© 2026 ClinArc',
  update: {
    manifestUrl: `${CDN_BASE_URL}/app/stable/version.json`,
    downloadPage: 'https://clinarc.local/download'
  }
} as const

// The documentation site uses the same locale identifiers as the app. English lives at the root;
// translated homepages use a locale subdirectory. Callers supply the already-resolved app locale.
export const getDocumentationUrl = (locale: Locale): string =>
  `${APP.links.docs}${locale === DEFAULT_LOCALE ? '' : `${locale}/`}`

export const getInstallationDocumentationUrl = (locale: Locale): string =>
  `${getDocumentationUrl(locale)}guides/installation/#manual-update`
