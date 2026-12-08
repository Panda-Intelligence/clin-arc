/// <reference types="electron-vite/node" />

interface ImportMetaEnv {
  /** https:// origin of the ClinArc licensing control plane (release builds only). */
  readonly MAIN_VITE_CLINARC_CONTROL_PLANE_ORIGIN?: string
  /** Ed25519 public key (PEM) that signs leases and rule packs (release builds only). */
  readonly MAIN_VITE_CLINARC_PUBLIC_KEY_PEM?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
