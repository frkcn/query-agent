import { loadEnv } from '@qa/obs'
import { z } from 'zod'

export const env = loadEnv(
  z.object({
    AGENT_MOCK_PORT: z.coerce.number().int().default(3100),
    AGENT_MOCK_SPEED: z.coerce.number().min(0).default(1),
    SERVICE_JWT_SECRET: z.string().min(32),
  }),
)
