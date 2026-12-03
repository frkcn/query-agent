import { existsSync } from 'node:fs'
import { defineConfig } from 'vitest/config'

if (existsSync('.env')) process.loadEnvFile('.env')

export default defineConfig({
  test: {
    projects: ['apps/*/vitest.config.ts', 'libs/*/vitest.config.ts', 'tests/*/vitest.config.ts'],
    // Integration tests share one test database and reset it; run files one at a time.
    fileParallelism: false,
    maxWorkers: 1,
  },
})
