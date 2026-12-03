import { fileURLToPath } from 'node:url'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { createDb } from './client.ts'

export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url))

/** Applies migrations as the owner role. */
export async function runMigrations(ownerUrl: string): Promise<void> {
  const h = createDb(ownerUrl, { max: 1 })
  try {
    await migrate(h.db, { migrationsFolder: MIGRATIONS_DIR })
  } finally {
    await h.close()
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const url =
    process.argv[2] === '--test'
      ? process.env.DATABASE_URL_OWNER_TEST
      : process.env.DATABASE_URL_OWNER
  if (!url) throw new Error('DATABASE_URL_OWNER(_TEST) is not set')
  await runMigrations(url)
  console.log('migrations applied')
}
