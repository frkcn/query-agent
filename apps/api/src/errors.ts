import type { ErrorCode } from '@qa/contracts'
import type { Logger } from '@qa/obs'
import type { NextFunction, Request, Response } from 'express'
import { ZodError } from 'zod'

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly extra?: Record<string, unknown>,
  ) {
    super(message)
  }
}

/** Not found and cross-tenant look the same from outside: always 404. */
export const notFound = (what = 'resource') => new HttpError(404, 'not_found', `${what} not found`)

export function errorHandler(log: Logger) {
  return (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message }, ...err.extra })
      return
    }
    if (err instanceof ZodError) {
      res.status(400).json({ error: { code: 'validation_failed', message: err.message } })
      return
    }
    log.error({ err }, 'unhandled error')
    res.status(500).json({ error: { code: 'internal', message: 'internal error' } })
  }
}
