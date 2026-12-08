import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// The packaged app ships without node_modules (see electron-builder.yml), so every runtime
// dependency is bundled into main, preload and renderer outputs. Electron itself stays external.
export default defineConfig({
  main: {
    build: {
      externalizeDeps: false,
      rollupOptions: { external: ['electron'] }
    }
  },
  preload: {
    build: {
      externalizeDeps: false,
      rollupOptions: {
        external: ['electron'],
        output: { format: 'cjs', entryFileNames: '[name].js' }
      }
    }
  },
  renderer: {
    resolve: {
      alias: { '@': resolve('src/renderer/src') }
    },
    plugins: [react(), tailwindcss()]
  }
})
