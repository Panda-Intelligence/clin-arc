import './assets/main.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { initI18n, prepareI18nLocale } from '@/i18n'
import { readStoredLocale } from '@/lib/preferences'
import { resolveLocaleFromTags } from '../../shared/locale'

const locale = readStoredLocale() ?? resolveLocaleFromTags(navigator.languages)
document.documentElement.lang = locale
if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
  document.documentElement.classList.add('dark')
}

void Promise.resolve(prepareI18nLocale(locale)).then(() => {
  initI18n(locale)
  createRoot(document.getElementById('root') as HTMLElement).render(
    <StrictMode>
      <App />
    </StrictMode>
  )
})
