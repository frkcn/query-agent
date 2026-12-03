/**
 * Demo: wipe chats and runs, flush Redis, keep users/orgs/data sources (dev machine only).
 *   pnpm demo:reset
 */
import { Redis } from 'ioredis'
import pg from 'pg'

const client = new pg.Client({
  connectionString:
    process.env.DATABASE_URL_SUPER ?? 'postgres://postgres:postgres_dev@localhost:55432/queryagent',
})
await client.connect()
await client.query(
  'truncate table audit_log, query_results, approvals, tool_calls, run_events, runs, messages, conversations cascade',
)
await client.end()
const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:56379')
await redis.flushdb()
redis.disconnect()
console.log('chats, runs and streams cleared')
