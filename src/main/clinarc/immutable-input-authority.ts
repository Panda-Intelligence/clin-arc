import { createHash } from 'node:crypto'
import {
  openSync,
  closeSync,
  readFileSync,
  statSync,
  realpathSync,
  mkdirSync,
  mkdtempSync,
  existsSync
} from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'

export interface ImmutableSourceLease {
  readonly documentId: string
  readonly role: 'PROTOCOL' | 'SOA' | 'ICF'
  readonly absolutePath: string
  readonly realPath: string
  readonly byteLength: number
  readonly sha256: string
  readonly registeredAtIso: string
}

function canonicalizeTargetPath(targetPath: string): string {
  const abs = resolve(targetPath)
  if (existsSync(abs)) {
    return realpathSync(abs)
  }
  const parent = dirname(abs)
  if (existsSync(parent)) {
    return resolve(realpathSync(parent), basename(abs))
  }
  return abs
}

export class ImmutableInputAuthority {
  readonly #sourceRoots = new Set<string>()
  readonly #leases = new Map<string, ImmutableSourceLease>()
  readonly #outputRoot: string

  constructor(outputRootDir: string) {
    mkdirSync(outputRootDir, { recursive: true })
    this.#outputRoot = realpathSync(resolve(outputRootDir))
  }

  get outputRoot(): string {
    return this.#outputRoot
  }

  registerReadOnlySource(
    documentId: string,
    role: 'PROTOCOL' | 'SOA' | 'ICF',
    filePath: string
  ): ImmutableSourceLease {
    const realFile = realpathSync(resolve(filePath))
    const realParent = realpathSync(resolve(realFile, '..'))
    if (
      this.#isSameOrSubpath(realFile, this.#outputRoot) ||
      this.#isSameOrSubpath(this.#outputRoot, realParent)
    ) {
      throw new Error(
        'Source clinical document folder and ClinArc output directory must be strictly disjoint.'
      )
    }

    const fd = openSync(realFile, 'r')
    closeSync(fd)

    const stat = statSync(realFile)
    if (!stat.isFile()) {
      throw new Error(`Input source is not a regular file: ${realFile}`)
    }
    const bytes = readFileSync(realFile)
    const sha256 = createHash('sha256').update(bytes).digest('hex')

    this.#sourceRoots.add(realParent)
    const lease: ImmutableSourceLease = Object.freeze({
      documentId,
      role,
      absolutePath: resolve(filePath),
      realPath: realFile,
      byteLength: stat.size,
      sha256,
      registeredAtIso: new Date().toISOString()
    })
    this.#leases.set(documentId, lease)
    return lease
  }

  createReviewRound(): ImmutableInputAuthority {
    const root = mkdtempSync(join(this.#outputRoot, 'ClinArc-Review-'))
    const round = new ImmutableInputAuthority(root)
    for (const source of this.#sourceRoots) round.#sourceRoots.add(source)
    for (const [id, lease] of this.#leases) round.#leases.set(id, lease)
    return round
  }

  assertWriteTargetAllowed(candidateWritePath: string): string {
    const resolvedTarget = canonicalizeTargetPath(candidateWritePath)
    for (const lease of this.#leases.values()) {
      if (resolvedTarget === lease.realPath || resolvedTarget === lease.absolutePath) {
        throw new Error(
          `Write blocked: "${resolvedTarget}" is a protected read-only clinical source file.`
        )
      }
    }
    for (const sourceDir of this.#sourceRoots) {
      if (this.#isSameOrSubpath(resolvedTarget, sourceDir)) {
        throw new Error(
          `Write blocked: "${resolvedTarget}" resides inside protected clinical input folder "${sourceDir}".`
        )
      }
    }
    if (!this.#isSameOrSubpath(resolvedTarget, this.#outputRoot)) {
      throw new Error(
        `Write blocked: "${resolvedTarget}" is outside authorized ClinArc output directory "${this.#outputRoot}".`
      )
    }
    return resolvedTarget
  }

  verifyUnmodified(documentId: string): boolean {
    const lease = this.#leases.get(documentId)
    if (!lease) throw new Error(`Unknown documentId: ${documentId}`)
    const currentHash = createHash('sha256').update(readFileSync(lease.realPath)).digest('hex')
    return currentHash === lease.sha256
  }

  #isSameOrSubpath(child: string, parent: string): boolean {
    return child === parent || child.startsWith(parent.endsWith(sep) ? parent : `${parent}${sep}`)
  }
}
