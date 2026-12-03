import { loadEnv } from '@qa/obs'
import { z } from 'zod'

export const env = loadEnv(
  z.object({
    WORKER_HEALTH_PORT: z.coerce.number().int().default(3200),
    DATABASE_URL_APP: z.string().min(1),
    REDIS_URL: z.string().min(1),
    AGENT_URL: z.url(),
    SERVICE_JWT_SECRET: z.string().min(32),
    WORKER_CONCURRENCY: z.coerce.number().int().positive().default(10),
    LEASE_MS: z.coerce.number().int().positive().default(15_000),
    AGENT_IDLE_MS: z.coerce.number().int().positive().default(20_000),
    CHECKPOINT_MS: z.coerce.number().int().positive().default(1000),
    REAPER_MS: z.coerce.number().int().positive().default(5000),
    MAX_ATTEMPTS: z.coerce.number().int().positive().default(3),
    CLICKHOUSE_URL: z.url(),
    CLICKHOUSE_OPS_USER: z.string().min(1),
    CLICKHOUSE_OPS_PASSWORD: z.string().min(1),
    APPROVAL_TTL_MS: z.coerce.number().int().positive().default(600_000),
    GATEWAY_STATIC_CHECKS: z.enum(['on', 'off']).default('on'),
  }),
)
