import { defineConfig } from 'vitest/config'

// Dashboard component tests. Worker and storage suites use node:test (`test/*.node.test.ts`).
export default defineConfig({
  test: {
    include: ['dashboard/**/*.test.tsx'],
    environment: 'jsdom',
    setupFiles: ['./test/setup-dom.ts']
  }
})
