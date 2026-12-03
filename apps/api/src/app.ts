import type { Db } from '@qa/db'
import type { RunQueue, RunStreamStore } from '@qa/events'
import type { Logger } from '@qa/obs'
import type { ToolGateway } from '@qa/tool-gateway'
import { toNodeHandler } from 'better-auth/node'
import express from 'express'
import type { Redis } from 'ioredis'
import type { Auth } from './auth.ts'
import { errorHandler } from './errors.ts'
import { requireOrg, requireOrigin } from './middleware.ts'
import { branchRoutes } from './routes/branches.ts'
import { commandRoutes } from './routes/commands.ts'
import { conversationRoutes } from './routes/conversations.ts'
import { dataRoutes } from './routes/data.ts'
import { meRoutes } from './routes/me.ts'
import { projectRoutes } from './routes/projects.ts'
import { runRoutes } from './routes/runs.ts'

export interface AppDeps {
  db: Db
  auth: Auth
  redis: Redis
  queue: RunQueue
  store: RunStreamStore
  log: Logger
  webOrigin: string
  /** SSE heartbeat and Postgres terminal check interval while a stream is idle. */
  sseHeartbeatMs: number
  /** For data-source connection tests; runs never use the API's gateway. */
  gateway?: ToolGateway
  secrets: Record<string, string | undefined>
}

export function createApp(deps: AppDeps) {
  const app = express()
  app.disable('x-powered-by')
  app.get('/healthz', (_req, res) => {
    res.json({ ok: true })
  })

  // better-auth reads the raw body, so it is mounted before express.json().
  app.all('/api/auth/*splat', toNodeHandler(deps.auth))

  app.use('/api', requireOrigin(deps.webOrigin), express.json({ limit: '256kb' }))
  app.use(
    '/api',
    requireOrg(deps.auth, deps.db),
    meRoutes(deps),
    conversationRoutes(deps),
    runRoutes(deps),
    commandRoutes(deps),
    dataRoutes(deps),
    projectRoutes(deps),
    branchRoutes(deps),
  )

  app.use(errorHandler(deps.log))
  return app
}
