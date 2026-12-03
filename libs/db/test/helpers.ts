import { newId } from '@qa/contracts'
import { sql } from 'drizzle-orm'
import { createDb, type DbHandle, type Tx } from '../src/client.ts'
import { conversations, messages, organization, runs, user } from '../src/schema/index.ts'
import { withTenant } from '../src/tenant.ts'

export function testUrls() {
  const owner = process.env.DATABASE_URL_OWNER_TEST
  const app = process.env.DATABASE_URL_APP_TEST
  if (!owner || !app) throw new Error('DATABASE_URL_OWNER_TEST / DATABASE_URL_APP_TEST not set')
  return { owner, app }
}

/** TRUNCATE is not subject to RLS, so the owner can wipe every tenant at once. */
export async function resetDb(owner: DbHandle): Promise<void> {
  await owner.db.execute(sql`
    truncate table audit_log, query_results, approvals, tool_calls, run_events, runs, messages,
      conversations, data_sources, invitation, member, session, account, verification,
      organization, "user" cascade`)
}

export async function createOrgWithUser(owner: DbHandle, slug: string) {
  const [org] = await owner.db
    .insert(organization)
    .values({ name: slug, slug })
    .returning({ id: organization.id })
  const [u] = await owner.db
    .insert(user)
    .values({ name: slug, email: `${slug}-${newId()}@test.local` })
    .returning({ id: user.id })
  if (!org || !u) throw new Error('seed failed')
  return { orgId: org.id, userId: u.id }
}

/** One conversation with a user + assistant message, and optionally a run. */
export async function createConversation(
  tx: Tx,
  t: { orgId: string; userId: string },
  run?: { status: (typeof runs.$inferInsert)['status'] },
) {
  const conversationId = newId()
  const userMessageId = newId()
  const assistantMessageId = newId()
  await tx
    .insert(conversations)
    .values({ id: conversationId, orgId: t.orgId, ownerUserId: t.userId })
  await tx.insert(messages).values([
    { id: userMessageId, orgId: t.orgId, conversationId, role: 'user', status: 'complete' },
    {
      id: assistantMessageId,
      orgId: t.orgId,
      conversationId,
      parentMessageId: userMessageId,
      role: 'assistant',
      status: 'streaming',
    },
  ])
  let runId: string | undefined
  if (run) {
    runId = newId()
    await tx.insert(runs).values({
      id: runId,
      orgId: t.orgId,
      conversationId,
      userMessageId,
      assistantMessageId,
      createdByUserId: t.userId,
      status: run.status,
      ...(['completed', 'failed', 'cancelled', 'timed_out'].includes(run.status ?? '')
        ? { finishedAt: new Date() }
        : {}),
    })
  }
  return { conversationId, userMessageId, assistantMessageId, runId }
}

export function openDbs() {
  const urls = testUrls()
  return { owner: createDb(urls.owner, { max: 2 }), app: createDb(urls.app, { max: 4 }) }
}

export { withTenant }
