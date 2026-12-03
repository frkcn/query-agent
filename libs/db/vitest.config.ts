import { defineProject } from 'vitest/config'

export default defineProject({
  test: {
    // DB-backed projects reset the shared test database, so they run one group at a time.
    sequence: { groupOrder: 1 },
    fileParallelism: false,
    globalSetup: ['./test/global-setup.ts'],
  },
})
