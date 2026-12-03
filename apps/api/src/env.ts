import { loadEnv } from '@qa/obs'
import { z } from 'zod'

export const EnvSchema = z.object({
  API_PORT: z.coerce.number().int().default(3000),
  WEB_ORIGIN: z.url(),
  DATABASE_URL_APP: z.string().min(1),
  BETTER_AUTH_SECRET: z.string().min(32),
  BETTER_AUTH_URL: z.url(),
  REDIS_URL: z.string().min(1),
  CLICKHOUSE_URL: z.url(),
  CLICKHOUSE_OPS_USER: z.string().min(1),
  CLICKHOUSE_OPS_PASSWORD: z.string().min(1),
  SSE_HEARTBEAT_MS: z.coerce.number().int().positive().default(15_000),
})
export type Env = z.infer<typeof EnvSchema>

export function loadApiEnv(): Env {
  return loadEnv(EnvSchema)
}
