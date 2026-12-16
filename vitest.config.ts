import { configDefaults, defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    include: ['tests/**/*.test.{ts,tsx}'],
    // Per-role scratch tests written by parallel audit agents — never part of the suite.
    exclude: [...configDefaults.exclude, 'tests/audit-tmp/**'],
    environment: 'node',
    globals: true,
    // PGlite's WASM + `vector` extension can take ~12–15s to initialize on a
    // cold/slow runner. createTestDb() runs in beforeEach (hookTimeout), but a
    // test body that touches the DB first still pays the boot cost under
    // parallel load — cover both.
    hookTimeout: 30000,
    testTimeout: 15000,
  },
})
