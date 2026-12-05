import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    rollupOptions: { input: { admin: 'index.html', sponsor: 'sponsor/index.html' } },
    outDir: 'dist/client',
    emptyOutDir: true,
    chunkSizeWarningLimit: 800
  }
})
