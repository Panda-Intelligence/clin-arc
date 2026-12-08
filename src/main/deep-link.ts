// clinarc://activate?code=CLINARC-ACT-XXXX-XXXX-XXXX links from the post-payment page and the
// activation email. Only a well-formed activation code is accepted; anything else is ignored.

export const CLINARC_PROTOCOL = 'clinarc'
const CODE_RE = /^CLINARC-ACT-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/

export function parseActivationLink(raw: string): string | undefined {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return undefined
  }
  if (url.protocol !== `${CLINARC_PROTOCOL}:`) return undefined
  // URL parsing puts "activate" in the host for clinarc://activate?… and in the path for clinarc:activate?….
  const action = url.host || url.pathname.replace(/^\/+/, '')
  if (action !== 'activate') return undefined
  const code = url.searchParams.get('code')?.trim().toUpperCase()
  return code && CODE_RE.test(code) ? code : undefined
}

/** Finds an activation link among command-line arguments (Windows and Linux deliver links there). */
export function activationCodeFromArgv(argv: readonly string[]): string | undefined {
  for (const arg of argv) {
    if (arg.startsWith(`${CLINARC_PROTOCOL}:`)) {
      const code = parseActivationLink(arg)
      if (code) return code
    }
  }
  return undefined
}
