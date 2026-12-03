import { member, organization } from '@qa/db'
import { eq } from 'drizzle-orm'
import { Router } from 'express'
import type { AppDeps } from '../app.ts'
import { ctxOf } from '../middleware.ts'

export function meRoutes({ db }: AppDeps) {
  const r = Router()

  r.get('/me', async (req, res) => {
    const ctx = ctxOf(req)
    const orgs = await db
      .select({
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
        role: member.role,
      })
      .from(member)
      .innerJoin(organization, eq(organization.id, member.organizationId))
      .where(eq(member.userId, ctx.userId))
    res.json({
      user: { id: ctx.userId, name: ctx.name, email: ctx.email },
      org: orgs.find((o) => o.id === ctx.orgId),
      role: ctx.role,
      orgs,
    })
  })

  return r
}
