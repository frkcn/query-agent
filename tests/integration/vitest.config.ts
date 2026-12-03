import { defineProject } from 'vitest/config'

export default defineProject({
  test: {
    // DB-backed projects reset the shared test database, so they run one group at a time.
    sequence: { groupOrder: 4 },
    fileParallelism: false,
    globalSetup: ['../../libs/db/test/global-setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
})
