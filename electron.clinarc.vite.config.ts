import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { resolveClinArcBuildLicensePolicy } from './src/main/clinarc/product-profile'

// The clinical distribution has no research backend or sibling runtime. Bundle
// its own main/preload dependencies so a release needs only Electron and rules.
export default defineConfig({
  main: {
    define: {
      __CLINARC_BUILD_LICENSE_POLICY__: JSON.stringify(
        resolveClinArcBuildLicensePolicy(process.env)
      )
    },
    build: {
      outDir: 'out/clinarc/main',
      externalizeDeps: false,
      rollupOptions: { input: { index: resolve('src/main/clinarc/desktop/index.ts') } }
    }
  },
  preload: {
    build: {
      outDir: 'out/clinarc/preload',
      externalizeDeps: false,
      rollupOptions: { input: { index: resolve('src/preload/clinarc-desktop.ts') } }
    }
  },
  renderer: {
    root: resolve('src/renderer'),
    resolve: { alias: { '@': resolve('src/renderer/src') } },
    plugins: [react(), tailwindcss()],
    build: {
      outDir: resolve('out/clinarc/renderer'),
      rollupOptions: { input: resolve('src/renderer/clinarc.html') }
    }
  }
})
