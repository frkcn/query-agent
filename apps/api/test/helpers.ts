import { createDb } from '@qa/db'
import { createRedis, createRunQueue, RunStreamStore } from '@qa/events'
import { createLogger } from '@qa/obs'
import { sql } from 'drizzle-orm'
import request from 'supertest'
import { createApp } from '../src/app.ts'
import { createAuth } from '../src/auth.ts'
import { seed } from '../src/seed.ts'

export const WEB_ORIGIN = 'http://localhost:5173'
export const PASSWORD = 'test-password-123'

/** App wired to the test database, freshly reset and seeded. */
export async function setupApp() {
  const owner = createDb(process.env.DATABASE_URL_OWNER_TEST ?? '', { max: 1 })
  await owner.db.execute(sql`
    truncate table audit_log, query_results, approvals, tool_calls, run_events, runs, messages,
      conversations, data_sources, invitation, member, session, account, verification,
      organization, "user" cascade`)
  await owner.close()

  const h = createDb(process.env.DATABASE_URL_APP_TEST ?? '', { max: 5 })
  const seeded = await seed(h.db, PASSWORD)
  const auth = createAuth({
    db: h.db,
    secret: 'test-better-auth-secret-test-better-auth',
    baseURL: WEB_ORIGIN,
    trustedOrigins: [WEB_ORIGIN],
  })
  const redis = createRedis(process.env.REDIS_URL_TEST ?? 'redis://localhost:56379/1')
  const queue = createRunQueue(redis)
  const app = createApp({
    db: h.db,
    auth,
    redis,
    queue,
    store: new RunStreamStore(redis),
    log: createLogger('api-test'),
    webOrigin: WEB_ORIGIN,
    sseHeartbeatMs: 500,
    secrets: process.env,
  })
  const close = async () => {
    await queue.close()
    redis.disconnect()
    await h.close()
  }
  return { app, db: h.db, seeded, close }
}

/** Signs in and returns the session cookie header. */
export async function signIn(app: Parameters<typeof request>[0], email: string): Promise<string> {
  const res = await request(app)
    .post('/api/auth/sign-in/email')
    .set('origin', WEB_ORIGIN)
    .send({ email, password: PASSWORD })
  if (res.status !== 200) throw new Error(`sign-in ${email} failed: ${res.status} ${res.text}`)
  const cookies = res.headers['set-cookie'] as unknown as string[]
  return cookies.map((c) => c.split(';')[0]).join('; ')
}
