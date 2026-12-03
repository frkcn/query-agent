import { pino } from 'pino'

export type Logger = pino.Logger

export function createLogger(service: string): Logger {
  const pretty = process.env.NODE_ENV !== 'production' && process.stdout.isTTY
  return pino({
    name: service,
    level: process.env.LOG_LEVEL ?? 'info',
    ...(pretty ? { transport: { target: 'pino-pretty', options: { singleLine: true } } } : {}),
  })
}

export interface RunLogContext {
  orgId: string
  runId: string
  attempt: number
  traceId?: string
}

export function runLogger(base: Logger, ctx: RunLogContext): Logger {
  return base.child(ctx)
}
