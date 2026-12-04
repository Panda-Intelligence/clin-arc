import type { Metafile } from 'esbuild'

type EsbuildInput = Metafile['inputs'][string]
type EsbuildOutput = Metafile['outputs'][string]

type BackendInputImport = Pick<EsbuildInput['imports'][number], 'path'> &
  Partial<Omit<EsbuildInput['imports'][number], 'path'>>
type BackendOutputImport = Pick<EsbuildOutput['imports'][number], 'path' | 'external'> &
  Partial<Omit<EsbuildOutput['imports'][number], 'path' | 'external'>>

type BackendMetafileInput = Partial<Omit<EsbuildInput, 'imports'>> & {
  readonly imports: readonly BackendInputImport[]
}
type BackendMetafileOutput = Partial<Omit<EsbuildOutput, 'imports'>> & {
  readonly imports: readonly BackendOutputImport[]
}

// 路径检查不读取输入内容，导入检查才要求对应 imports；真实 esbuild 元数据同样适用。
export interface BackendSourceMetafile {
  readonly inputs: Readonly<Record<string, Partial<BackendMetafileInput>>>
  readonly outputs?: Readonly<Record<string, Partial<BackendMetafileOutput>>>
}

export interface BackendRuntimeMetafile extends BackendSourceMetafile {
  readonly outputs: Readonly<Record<string, BackendMetafileOutput>>
}

export interface BackendImportMetafile extends BackendRuntimeMetafile {
  readonly inputs: Readonly<Record<string, BackendMetafileInput>>
}

export type PackageEntryTarget =
  | string
  | boolean
  | null
  | readonly PackageEntryTarget[]
  | { readonly [condition: string]: PackageEntryTarget }

// 明确实现读取的字段；其余 package.json 元数据保持 unknown，读取前仍须缩窄。
export interface BackendDependencyManifest {
  readonly name?: string
  readonly version?: string
  readonly files?: readonly string[]
  readonly main?: PackageEntryTarget
  readonly module?: PackageEntryTarget
  readonly bin?: PackageEntryTarget
  readonly exports?: PackageEntryTarget
  readonly imports?: PackageEntryTarget
  readonly browser?: PackageEntryTarget
  readonly dependencies?: Readonly<Record<string, string>>
  readonly optionalDependencies?: Readonly<Record<string, string>>
  readonly peerDependencies?: Readonly<Record<string, string>>
  readonly peerDependenciesMeta?: Readonly<Record<string, { readonly optional?: boolean }>>
  readonly [property: string]: unknown
}

export interface PrismaRuntimeTarget {
  platform?: string
  arch?: string
  desktop?: boolean
}

export type DesktopDependencyFilter = (relativePath: string, isDirectory?: boolean) => boolean

export function inlineDesktopDependencyMaps(
  manifest: BackendDependencyManifest,
  directory: string
): Promise<number>
export function isElectronPackage(name: string): boolean
export function assertNoInstalledElectron(directory: string): Promise<void>
export function isBackendRuntimeDependency(name: string, parentName?: string): boolean
export function prismaEngineFilenames(platform?: string, arch?: string): string[]
export function generatedPrismaIncludes(relativePath: string, target?: PrismaRuntimeTarget): boolean
export function desktopBackendDependencies(
  dependencies: Readonly<Record<string, string>>,
  metafiles: readonly BackendImportMetafile[],
  allowed?: ReadonlySet<string>,
  root?: string
): string[]
export function desktopExternalClosure(root: string): Set<string>
export function desktopBundledDependencies(
  metafiles: readonly BackendRuntimeMetafile[],
  external?: ReadonlySet<string>,
  root?: string
): Set<string>
export function desktopBackendPeerDependencies(manifest: BackendDependencyManifest): string[]
export function isShippableDependencyPath(relativePath: string): boolean
export function usesPackedDesktopPdfJs(manifest: BackendDependencyManifest): boolean
export function createDesktopDependencyFilter(
  manifest: BackendDependencyManifest
): DesktopDependencyFilter
export function missingOptionalDependencies(
  root: string,
  metafiles: readonly BackendSourceMetafile[]
): Set<string>
export function assertBundledModulesStayPortable(
  metafiles: readonly BackendSourceMetafile[],
  root: string,
  external?: ReadonlySet<string>
): void
export function assertBackendImports(
  metafiles: readonly BackendImportMetafile[],
  dependencies: Readonly<Record<string, string>>,
  allowed?: ReadonlySet<string>
): void
export function backendDependencyIncludes(
  manifest: BackendDependencyManifest,
  relativePath: string
): boolean
