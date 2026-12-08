import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DocumentFactIrBundle } from '../../shared/clinarc/fact-ir.ts'
import type { ImmutableInputAuthority, ImmutableSourceLease } from './immutable-input-authority.ts'

// Durable AES-256-GCM encrypted Fact IR repository guarded by ImmutableInputAuthority

export interface StoredFactSnapshot {
  readonly lease: ImmutableSourceLease
  readonly bundle: DocumentFactIrBundle
  readonly persistedAtIso: string
}

export class EncryptedFactRepository {
  readonly #authority: ImmutableInputAuthority
  readonly #key32Bytes: Buffer
  readonly #snapshotsDir: string

  constructor(authority: ImmutableInputAuthority, key32Bytes: Buffer) {
    if (key32Bytes.length !== 32) {
      throw new Error('EncryptedFactRepository requires a 32-byte AES-256-GCM key.')
    }
    this.#authority = authority
    this.#key32Bytes = Buffer.from(key32Bytes)
    this.#snapshotsDir = join(authority.outputRoot, 'fact-ir-snapshots')
    mkdirSync(this.#snapshotsDir, { recursive: true })
  }

  saveSnapshot(lease: ImmutableSourceLease, bundle: DocumentFactIrBundle): string {
    if (!this.#authority.verifyUnmodified(lease.documentId)) {
      throw new Error(
        `Source file integrity check failed prior to snapshot save: ${lease.documentId}`
      )
    }
    const targetPath = this.#authority.assertWriteTargetAllowed(
      join(this.#snapshotsDir, `${lease.documentId}.ir.enc.json`)
    )

    const payload: StoredFactSnapshot = {
      lease,
      bundle,
      persistedAtIso: new Date().toISOString()
    }
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.#key32Bytes, iv)
    const plaintext = Buffer.from(JSON.stringify(payload), 'utf8')
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()])
    const authTag = cipher.getAuthTag()

    writeFileSync(
      targetPath,
      JSON.stringify({
        version: 1,
        cipher: 'aes-256-gcm',
        ivHex: iv.toString('hex'),
        authTagHex: authTag.toString('hex'),
        ciphertextBase64: encrypted.toString('base64')
      }),
      'utf8'
    )
    return targetPath
  }

  loadSnapshot(documentId: string): StoredFactSnapshot {
    const filePath = join(this.#snapshotsDir, `${documentId}.ir.enc.json`)
    const envelope = JSON.parse(readFileSync(filePath, 'utf8')) as {
      ivHex: string
      authTagHex: string
      ciphertextBase64: string
    }
    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.#key32Bytes,
      Buffer.from(envelope.ivHex, 'hex')
    )
    decipher.setAuthTag(Buffer.from(envelope.authTagHex, 'hex'))
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertextBase64, 'base64')),
      decipher.final()
    ])
    return JSON.parse(decrypted.toString('utf8')) as StoredFactSnapshot
  }
}
