import { runMigrations } from '../src/migrate.ts'

/** Brings the test database up to date once per test run. */
export default async function setup() {
  const url = process.env.DATABASE_URL_OWNER_TEST
  if (!url) throw new Error('DATABASE_URL_OWNER_TEST is not set')
  await runMigrations(url)
}
