import type { PathLike } from 'node:fs'

export interface BackendBuilderOptions {
  root?: PathLike
  development?: boolean
  desktop?: boolean
}

export interface BackendBuilder {
  rebuild(): Promise<number>
  dispose(): Promise<void[]>
}

export function createBackendBuilder(options?: BackendBuilderOptions): Promise<BackendBuilder>
