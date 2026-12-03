import { createDb } from '@qa/db'
import { createRedis, createRunQueue, RunStreamStore } from '@qa/events'
import { createLogger } from '@qa/obs'
import { ToolGateway } from '@qa/tool-gateway'
import { createApp } from './app.ts'
import { createAuth } from './auth.ts'
import { loadApiEnv } from './env.ts'

const env = loadApiEnv()
const log = createLogger('api')
const { db, close } = createDb(env.DATABASE_URL_APP)
const auth = createAuth({
  db,
  secret: env.BETTER_AUTH_SECRET,
  baseURL: env.BETTER_AUTH_URL,
  trustedOrigins: [env.WEB_ORIGIN],
})
const redis = createRedis(env.REDIS_URL)
const queue = createRunQueue(redis)
const gateway = new ToolGateway({
  url: env.CLICKHOUSE_URL,
  ops: { user: env.CLICKHOUSE_OPS_USER, password: env.CLICKHOUSE_OPS_PASSWORD },
  staticChecks: true,
})
const server = createApp({
  db,
  auth,
  redis,
  queue,
  store: new RunStreamStore(redis),
  log,
  webOrigin: env.WEB_ORIGIN,
  sseHeartbeatMs: env.SSE_HEARTBEAT_MS,
  gateway,
  secrets: process.env,
}).listen(env.API_PORT, () => log.info({ port: env.API_PORT }, 'listening'))

process.on('SIGTERM', () =>
  server.close(() => {
    void queue.close()
    void gateway.close()
    redis.disconnect()
    void close()
  }),
)
