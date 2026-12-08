// Per-device renderer preferences. These are conveniences only; nothing here is part of the
// review record.
import { isLocale, type Locale } from '../../../shared/locale'

const LOCALE_KEY = 'clinarc.locale'

export const readStoredLocale = (): Locale | undefined => {
  const value = window.localStorage.getItem(LOCALE_KEY)
  return isLocale(value) ? value : undefined
}

export const storeLocale = (locale: Locale): void => {
  window.localStorage.setItem(LOCALE_KEY, locale)
}
