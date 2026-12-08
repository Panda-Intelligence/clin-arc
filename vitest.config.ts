import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// Vitest covers renderer and shared TypeScript tests. Main-process suites use node:test
// (`*.node.test.ts`) and run through scripts/run-node-tests.mjs.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@': resolve('src/renderer/src') }
  },
  test: {
    include: [
      'src/renderer/**/*.test.{ts,tsx}',
      'src/shared/**/*.test.ts',
      'test/**/*.test.ts',
      'scripts/**/*.test.mjs'
    ],
    exclude: [
      '**/*.node.test.ts',
      '**/*.node.test.mjs',
      '**/node_modules/**',
      'cloud-control-plane/**'
    ],
    environment: 'jsdom'
  }
})
