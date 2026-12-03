import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Db, Tx } from './client.ts'

export interface TenantContext {
  orgId: string
  userId?: string
}

const Ctx = z.object({ orgId: z.uuid(), userId: z.uuid().optional() })

/**
 * Runs `fn` in a transaction scoped to one tenant. set_config(..., true) is transaction-local,
 * so the setting never leaks to the next user of a pooled connection. Never use session-level
 * SET on pooled connections. orgId must come from the authenticated session, never from input.
 */
export async function withTenant<T>(
  db: Db,
  ctx: TenantContext,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  const { orgId, userId } = Ctx.parse(ctx)
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.org_id', ${orgId}, true), set_config('app.user_id', ${userId ?? ''}, true)`,
    )
    return fn(tx)
  })
}
