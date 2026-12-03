import { newId, ProjectBody } from '@qa/contracts'
import { projects, withTenant } from '@qa/db'
import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import { Router } from 'express'
import type { AppDeps } from '../app.ts'
import { notFound } from '../errors.ts'
import { ctxOf, requireRole } from '../middleware.ts'

const dto = (p: typeof projects.$inferSelect) => ({
  id: p.id,
  name: p.name,
  createdAt: p.createdAt.toISOString(),
})

/** Sidebar folders. Private to their owner, like conversations. */
export function projectRoutes({ db }: AppDeps) {
  const r = Router()

  r.get('/projects', async (req, res) => {
    const ctx = ctxOf(req)
    const rows = await withTenant(db, ctx, (tx) =>
      tx
        .select()
        .from(projects)
        .where(and(eq(projects.ownerUserId, ctx.userId), isNull(projects.deletedAt)))
        .orderBy(desc(projects.createdAt), desc(projects.id)),
    )
    res.json({ items: rows.map(dto) })
  })

  r.post('/projects', requireRole('member'), async (req, res) => {
    const ctx = ctxOf(req)
    const body = ProjectBody.parse(req.body)
    const [row] = await withTenant(db, ctx, (tx) =>
      tx
        .insert(projects)
        .values({ id: newId(), orgId: ctx.orgId, ownerUserId: ctx.userId, name: body.name })
        .returning(),
    )
    if (!row) throw new Error('insert failed')
    res.status(201).json(dto(row))
  })

  r.patch('/projects/:id', requireRole('member'), async (req, res) => {
    const ctx = ctxOf(req)
    const body = ProjectBody.parse(req.body)
    const [row] = await withTenant(db, ctx, (tx) =>
      tx
        .update(projects)
        .set({ name: body.name, updatedAt: sql`now()` })
        .where(
          and(
            eq(projects.id, req.params.id as string),
            eq(projects.ownerUserId, ctx.userId),
            isNull(projects.deletedAt),
          ),
        )
        .returning(),
    )
    if (!row) throw notFound('project')
    res.json(dto(row))
  })

  return r
}
