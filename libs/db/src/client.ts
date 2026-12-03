import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import * as schema from './schema/index.ts'

export type Db = NodePgDatabase<typeof schema>
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

export interface DbHandle {
  db: Db
  pool: pg.Pool
  close(): Promise<void>
}

/**
 * Runtime code connects as app_user (DATABASE_URL_APP). The owner URL is only for migrations,
 * the seed and test resets.
 */
export function createDb(url: string, opts: { max?: number } = {}): DbHandle {
  const pool = new pg.Pool({ connectionString: url, max: opts.max ?? 10 })
  const db = drizzle(pool, { schema })
  return { db, pool, close: () => pool.end() }
}
