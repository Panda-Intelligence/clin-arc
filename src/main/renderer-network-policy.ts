// Renderer requests may only load the app's own bundled files (or the dev server in development).
// Anything else — remote hosts, loopback services, other schemes — is cancelled.

const ALWAYS_ALLOWED_SCHEMES = new Set([
  'file:',
  'data:',
  'blob:',
  'devtools:',
  'chrome-extension:'
])

export function isRendererRequestAllowed(url: string, devOrigin?: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (ALWAYS_ALLOWED_SCHEMES.has(parsed.protocol)) return true
  if (devOrigin && parsed.origin === devOrigin) return true
  // Vite's HMR websocket shares the dev server host and port.
  if (devOrigin && parsed.protocol === 'ws:') {
    const dev = new URL(devOrigin)
    return parsed.host === dev.host
  }
  return false
}
