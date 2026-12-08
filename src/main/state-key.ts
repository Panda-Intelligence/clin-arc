// Device key that encrypts saved session state. The key itself is protected by the OS credential
// store (macOS Keychain, Windows DPAPI, libsecret) through Electron safeStorage.

import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export interface KeyProtector {
  isEncryptionAvailable: () => boolean
  encryptString: (plain: string) => Buffer
  decryptString: (encrypted: Buffer) => string
}

export interface DeviceStateKey {
  readonly key: Buffer
  /** False when the OS store is unavailable and the key is only protected by file permissions. */
  readonly osProtected: boolean
}

export function loadOrCreateDeviceStateKey(
  filePath: string,
  protector: KeyProtector
): DeviceStateKey {
  const osProtected = protector.isEncryptionAvailable()
  if (existsSync(filePath)) {
    const stored = readFileSync(filePath)
    const hex =
      stored.subarray(0, 4).toString('utf8') === 'raw:'
        ? stored.subarray(4).toString('utf8')
        : protector.decryptString(stored)
    const key = Buffer.from(hex, 'hex')
    if (key.length !== 32) throw new Error('Session state key file is corrupt.')
    return { key, osProtected: stored.subarray(0, 4).toString('utf8') !== 'raw:' }
  }
  const key = randomBytes(32)
  mkdirSync(dirname(filePath), { recursive: true })
  const payload = osProtected
    ? protector.encryptString(key.toString('hex'))
    : Buffer.from(`raw:${key.toString('hex')}`, 'utf8')
  writeFileSync(filePath, payload, { mode: 0o600 })
  return { key, osProtected }
}
