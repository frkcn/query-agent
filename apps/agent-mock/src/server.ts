import { AgentCancelRequest, AgentStepRequest, type ServiceTokenClaims } from '@qa/contracts'
import { verifyServiceToken } from '@qa/contracts/service-token'
import type { Logger } from '@qa/obs'
import express, { type NextFunction, type Request, type Response } from 'express'
import { RunRegistry } from './registry.ts'
import { runStep } from './runner.ts'

export interface ServerOptions {
  secret: string
  /** Multiplies every scripted delay: 1 = demo pacing, 0 = instant. */
  speed: number
  pingMs?: number
  log?: Logger
}

function fail(res: Response, status: number, code: string, message: string) {
  res.status(status).json({ error: { code, message } })
}

export function createServer(opts: ServerOptions) {
  const registry = new RunRegistry()
  const app = express()
  app.disable('x-powered-by')

  app.get('/healthz', (_req, res) => {
    res.json({ ok: true })
  })

  async function auth(req: Request, res: Response, next: NextFunction) {
    const header = req.get('authorization') ?? ''
    const token = header.startsWith('Bearer ') ? header.slice(7) : ''
    try {
      const claims = await verifyServiceToken(token, opts.secret)
      if (claims.runId !== req.params.runId) {
        fail(res, 403, 'forbidden', 'token is for another run')
        return
      }
      res.locals.claims = claims
      next()
    } catch {
      fail(res, 401, 'unauthorized', 'invalid service token')
    }
  }

  app.post('/v1/runs/:runId/steps', express.json({ limit: '1mb' }), auth, async (req, res) => {
    const claims = res.locals.claims as ServiceTokenClaims
    const parsed = AgentStepRequest.safeParse(req.body)
    if (!parsed.success) {
      fail(res, 400, 'validation_failed', parsed.error.message)
      return
    }
    const body = parsed.data
    if (body.runId !== claims.runId || body.attempt !== claims.attempt) {
      fail(res, 403, 'forbidden', 'body does not match token')
      return
    }
    if (!registry.admit(body.runId, body.attempt)) {
      fail(res, 409, 'stale_attempt', 'a newer attempt exists for this run')
      return
    }

    const ac = registry.openStream(body.runId)
    res.on('close', () => ac.abort())
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    })
    res.flushHeaders()
    req.socket.setNoDelay(true)

    const write = (type: string, body: unknown) => {
      if (!res.writableEnded) res.write(`event: ${type}\ndata: ${JSON.stringify(body)}\n\n`)
    }
    const ping = setInterval(
      () => write('agent.ping', { type: 'agent.ping', data: {} }),
      opts.pingMs ?? 5000,
    )
    const log = opts.log?.child({ runId: body.runId, attempt: body.attempt })
    log?.info({ toolResults: body.toolResults.length }, 'step started')

    try {
      await runStep(
        body,
        {
          emit: (e) => write(e.type, e),
          raw: write,
          crash: () => {
            log?.warn('injected crash')
            res.socket?.destroy()
          },
          stopPings: () => clearInterval(ping),
        },
        { speed: opts.speed, signal: ac.signal },
      )
    } finally {
      clearInterval(ping)
      registry.closeStream(body.runId, ac)
      if (!res.writableEnded && !res.destroyed) res.end()
      log?.info({ aborted: ac.signal.aborted }, 'step ended')
    }
  })

  app.post('/v1/runs/:runId/cancel', express.json(), auth, (req, res) => {
    const parsed = AgentCancelRequest.safeParse(req.body)
    if (!parsed.success) {
      fail(res, 400, 'validation_failed', parsed.error.message)
      return
    }
    const runId = req.params.runId as string
    const hadStream = registry.cancel(runId)
    opts.log?.info({ runId, hadStream }, 'cancel')
    res.status(202).json({ ok: true })
  })

  return app
}
