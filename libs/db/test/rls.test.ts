import { newId } from '@qa/contracts'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createDb } from '../src/client.ts'
import { auditLog, conversations, runs } from '../src/schema/index.ts'
import {
  createConversation,
  createOrgWithUser,
  openDbs,
  resetDb,
  testUrls,
  withTenant,
} from './helpers.ts'

/** Postgres error code, unwrapping drizzle's query error. */
async function pgCode(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p
    return undefined
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } }
    return err.cause?.code ?? err.code
  }
}

const { owner, app } = openDbs()
let A: { orgId: string; userId: string }
let B: { orgId: string; userId: string }

beforeAll(async () => {
  await resetDb(owner)
})
afterAll(async () => {
  await owner.close()
  await app.close()
})
beforeEach(async () => {
  await resetDb(owner)
  A = await createOrgWithUser(owner, `acme-${newId()}`)
  B = await createOrgWithUser(owner, `globex-${newId()}`)
  await withTenant(app.db, A, (tx) => createConversation(tx, A))
  await withTenant(app.db, A, (tx) => createConversation(tx, A))
  await withTenant(app.db, B, (tx) => createConversation(tx, B))
})

describe('row-level security', () => {
  it('fails closed with no tenant set: zero rows, no error', async () => {
    const rows = await app.db.select().from(conversations)
    expect(rows).toHaveLength(0)
  })

  it('sees only the current org, even with no where clause', async () => {
    const a = await withTenant(app.db, A, (tx) => tx.select().from(conversations))
    const b = await withTenant(app.db, B, (tx) => tx.select().from(conversations))
    expect(a).toHaveLength(2)
    expect(b).toHaveLength(1)
    expect(a.every((r) => r.orgId === A.orgId)).toBe(true)
  })

  it('refuses a row for another org (WITH CHECK -> 42501)', async () => {
    const code = await pgCode(
      withTenant(app.db, A, (tx) =>
        tx.insert(conversations).values({ id: newId(), orgId: B.orgId, ownerUserId: B.userId }),
      ),
    )
    expect(code).toBe('42501')
  })

  it("cannot update another org's rows (they are invisible)", async () => {
    const [bRow] = await withTenant(app.db, B, (tx) => tx.select().from(conversations))
    const updated = await withTenant(app.db, A, (tx) =>
      tx
        .update(conversations)
        .set({ title: 'pwned' })
        .where(eq(conversations.id, bRow?.id ?? ''))
        .returning(),
    )
    expect(updated).toHaveLength(0)
  })

  it('keeps the tenant setting transaction-local on a pooled connection', async () => {
    const single = createDb(testUrls().app, { max: 1 })
    try {
      const inside = await withTenant(single.db, A, (tx) => tx.select().from(conversations))
      expect(inside).toHaveLength(2)
      const after = await single.db.select().from(conversations)
      expect(after).toHaveLength(0)
    } finally {
      await single.close()
    }
  })

  it('applies to the table owner too (FORCE)', async () => {
    const rows = await owner.db.select().from(conversations)
    expect(rows).toHaveLength(0)
  })

  it('is enabled and forced on every table that has org_id', async () => {
    const res = await owner.db.execute<{ relname: string; rls: boolean; force: boolean }>(sql`
      select c.relname, c.relrowsecurity as rls, c.relforcerowsecurity as force
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid and a.attname = 'org_id' and not a.attisdropped
      where n.nspname = 'public' and c.relkind = 'r'`)
    expect(res.rows.length).toBeGreaterThanOrEqual(9)
    for (const r of res.rows)
      expect({ table: r.relname, rls: r.rls, force: r.force }).toEqual({
        table: r.relname,
        rls: true,
        force: true,
      })
  })

  it('keeps audit_log append-only for app_user', async () => {
    await withTenant(app.db, A, (tx) =>
      tx.insert(auditLog).values({
        id: newId(),
        orgId: A.orgId,
        actorType: 'user',
        actorId: A.userId,
        action: 'test',
        targetType: 'test',
        targetId: 'x',
      }),
    )
    const code = await pgCode(
      withTenant(app.db, A, (tx) => tx.update(auditLog).set({ action: 'tampered' })),
    )
    expect(code).toBe('42501')
  })
})

describe('run invariants', () => {
  it('allows at most one active run per conversation', async () => {
    const c = await withTenant(app.db, A, (tx) => createConversation(tx, A, { status: 'queued' }))
    const second = withTenant(app.db, A, async (tx) => {
      await tx.insert(runs).values({
        id: newId(),
        orgId: A.orgId,
        conversationId: c.conversationId,
        userMessageId: c.userMessageId,
        assistantMessageId: (await createConversation(tx, A)).assistantMessageId,
        createdByUserId: A.userId,
        status: 'running',
      })
    })
    expect(await pgCode(second)).toBe('23505')

    await withTenant(app.db, A, (tx) =>
      tx
        .update(runs)
        .set({ status: 'completed', finishedAt: new Date() })
        .where(eq(runs.id, c.runId ?? '')),
    )
    const third = withTenant(app.db, A, async (tx) => {
      const other = await createConversation(tx, A)
      await tx.insert(runs).values({
        id: newId(),
        orgId: A.orgId,
        conversationId: c.conversationId,
        userMessageId: c.userMessageId,
        assistantMessageId: other.assistantMessageId,
        createdByUserId: A.userId,
        status: 'queued',
      })
    })
    expect(await pgCode(third)).toBeUndefined()
  })

  it('makes terminal runs immutable', async () => {
    const c = await withTenant(app.db, A, (tx) =>
      createConversation(tx, A, { status: 'completed' }),
    )
    const code = await pgCode(
      withTenant(app.db, A, (tx) =>
        tx
          .update(runs)
          .set({ status: 'running', finishedAt: null })
          .where(eq(runs.id, c.runId ?? '')),
      ),
    )
    expect(code).toBe('P0001')
  })

  it('reaper_candidates sees stale runs across orgs; app_user alone sees none', async () => {
    const a = await withTenant(app.db, A, (tx) => createConversation(tx, A, { status: 'running' }))
    const b = await withTenant(app.db, B, (tx) => createConversation(tx, B, { status: 'running' }))
    for (const [t, c] of [
      [A, a],
      [B, b],
    ] as const) {
      await withTenant(app.db, t, (tx) =>
        tx
          .update(runs)
          .set({ leaseUntil: sql`now() - interval '1 minute'` })
          .where(eq(runs.id, c.runId ?? '')),
      )
    }
    const direct = await app.db.select().from(runs)
    expect(direct).toHaveLength(0)
    const res = await app.db.execute<{ run_id: string; org_id: string }>(
      sql`select * from maint.reaper_candidates()`,
    )
    expect(new Set(res.rows.map((r) => r.org_id))).toEqual(new Set([A.orgId, B.orgId]))
  })
})
