import { type Db, member } from '@qa/db'
import { fromNodeHeaders } from 'better-auth/node'
import { and, eq } from 'drizzle-orm'
import type { NextFunction, Request, Response } from 'express'
import { type Auth, isRole, type Role, roleAtLeast } from './auth.ts'
import { HttpError } from './errors.ts'

export interface RequestContext {
  userId: string
  orgId: string
  role: Role
  email: string
  name: string
}

declare global {
  namespace Express {
    interface Request {
      ctx?: RequestContext
    }
  }
}

/** The authenticated context. Only call after requireOrg. */
export function ctxOf(req: Request): RequestContext {
  if (!req.ctx) throw new HttpError(401, 'unauthorized', 'not signed in')
  return req.ctx
}

/**
 * Resolves the session and the active organization, and checks membership on every request.
 * orgId always comes from the session, never from the URL or body.
 */
export function requireOrg(auth: Auth, db: Db, min: Role = 'viewer') {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) })
    if (!session) throw new HttpError(401, 'unauthorized', 'not signed in')
    const orgId = session.session.activeOrganizationId
    if (!orgId) throw new HttpError(401, 'unauthorized', 'no active organization')
    const [m] = await db
      .select({ role: member.role })
      .from(member)
      .where(and(eq(member.organizationId, orgId), eq(member.userId, session.user.id)))
      .limit(1)
    if (!m || !isRole(m.role)) throw new HttpError(401, 'unauthorized', 'not a member')
    if (!roleAtLeast(m.role, min)) throw new HttpError(403, 'forbidden', `requires ${min}`)
    req.ctx = {
      userId: session.user.id,
      orgId,
      role: m.role,
      email: session.user.email,
      name: session.user.name,
    }
    next()
  }
}

/** Per-route role gate, after requireOrg. */
export function requireRole(min: Role) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!roleAtLeast(ctxOf(req).role, min)) throw new HttpError(403, 'forbidden', `requires ${min}`)
    next()
  }
}

/** CSRF: state-changing requests must come from the web origin (plus SameSite=Lax cookies). */
export function requireOrigin(webOrigin: string) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next()
    if (req.get('origin') !== webOrigin) throw new HttpError(403, 'forbidden', 'bad origin')
    next()
  }
}
