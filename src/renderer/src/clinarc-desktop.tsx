import { createRoot } from 'react-dom/client'
import { initI18n, prepareI18nLocale } from './i18n'
import { resolveLocaleFromTags } from '../../shared/locale'
import { ClinArcReviewWorkbench } from './pages/clinarc/ClinArcReviewWorkbench'
import './assets/main.css'

async function mountWorkbench(): Promise<void> {
  const locale = resolveLocaleFromTags(navigator.languages)
  await prepareI18nLocale(locale)
  initI18n(locale)
  document.documentElement.lang = locale
  createRoot(document.getElementById('root')!).render(<ClinArcReviewWorkbench />)
}

void mountWorkbench()
