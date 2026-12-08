// Keys are the English source text (there is no English catalog), so t() accepts any string.
// src/renderer/src/i18n/catalogs.test.ts matches every literal t() key against all catalogs.
// keySeparator / nsSeparator must be false to match the runtime init in ./index.ts.

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'renderer'
    keySeparator: false
    nsSeparator: false
    returnNull: false
  }
}

export {}
