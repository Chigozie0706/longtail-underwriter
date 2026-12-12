import path from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
      // `server-only` throws outside Next's server bundler; tests run server modules directly.
      'server-only': path.resolve(import.meta.dirname, './vitest.server-only.ts'),
    },
  },
  test: { environment: 'node', setupFiles: ['./vitest.setup.ts'] },
})
