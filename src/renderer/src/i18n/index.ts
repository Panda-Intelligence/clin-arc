// i18next setup. Keys are the English source text ("Run pre-check"), never a semantic path.
// English has no catalog; a missing translation falls back to the English key.

import type { i18n } from 'i18next'
import { initReactI18next } from 'react-i18next'
import {
  createI18nInstance,
  initializeI18nInstance,
  RENDERER_NAMESPACE
} from '../../../shared/i18n/core'
import type { Locale } from '../../../shared/locale'
import { preparedI18nResources } from './locale-loader'
export { prepareI18nLocale } from './locale-loader'

let initialized = false
const i18next = createI18nInstance()

export const initI18n = (locale: Locale): i18n => {
  const resources = preparedI18nResources(locale)
  if (initialized) {
    for (const [namespace, catalog] of Object.entries(resources[locale] ?? {})) {
      if (!i18next.hasResourceBundle(locale, namespace))
        i18next.addResourceBundle(locale, namespace, catalog)
    }
    void i18next.changeLanguage(locale)
    return i18next
  }

  i18next.use(initReactI18next)
  initializeI18nInstance(i18next, {
    locale,
    resources,
    namespaces: [RENDERER_NAMESPACE],
    defaultNamespace: RENDERER_NAMESPACE,
    fallbackNamespaces: []
  })
  initialized = true
  return i18next
}

export { i18next }
