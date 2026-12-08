// AES-256-GCM envelope for session state files. Session state contains extracted document text
// (Fact IR and previews), so it must not sit in plaintext in the output folder. The key is held
// per device (see src/main/state-key.ts); a session can only be resumed on the device that wrote it.

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

interface EncryptedStateEnvelope {
  readonly clinarcEncryptedState: 1
  readonly cipher: 'aes-256-gcm'
  readonly ivHex: string
  readonly authTagHex: string
  readonly ciphertextBase64: string
}

export function encryptJsonState(value: unknown, key32Bytes: Buffer): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key32Bytes, iv)
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
  const envelope: EncryptedStateEnvelope = {
    clinarcEncryptedState: 1,
    cipher: 'aes-256-gcm',
    ivHex: iv.toString('hex'),
    authTagHex: cipher.getAuthTag().toString('hex'),
    ciphertextBase64: ciphertext.toString('base64')
  }
  return JSON.stringify(envelope)
}

export function isEncryptedState(parsed: unknown): parsed is EncryptedStateEnvelope {
  return (
    typeof parsed === 'object' &&
    parsed !== null &&
    (parsed as { clinarcEncryptedState?: unknown }).clinarcEncryptedState === 1
  )
}

export function decryptJsonState<T>(envelope: EncryptedStateEnvelope, key32Bytes: Buffer): T {
  const decipher = createDecipheriv('aes-256-gcm', key32Bytes, Buffer.from(envelope.ivHex, 'hex'))
  decipher.setAuthTag(Buffer.from(envelope.authTagHex, 'hex'))
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(envelope.ciphertextBase64, 'base64')),
    decipher.final()
  ]).toString('utf8')
  return JSON.parse(plaintext) as T
}
