import { initRunState, type MessagePart } from '@qa/contracts'
import { type Db, messages, type RunRow, withTenant } from '@qa/db'
import { eq } from 'drizzle-orm'
import type { RunStreamStore } from './store.ts'
import { LeaseLostError, RunEventWriter } from './writer.ts'

/**
 * A writer for a run nobody holds a lease on (queued, waiting, awaiting approval): used by the
 * API (cancel, approval decisions) and by the approval-timeout job. It writes at the run's
 * current attempt; every transition it makes is a CAS on status, which fences it against a
 * worker acquiring the run at the same moment. State starts from the message snapshot so the
 * final message keeps its parts.
 */
export async function openRunWriter(
  deps: { db: Db; store: RunStreamStore },
  run: RunRow,
  opts: { attempt?: number } = {},
): Promise<RunEventWriter> {
  const attempt = opts.attempt ?? run.attempt
  if ((await deps.store.beginAttempt(run.id, attempt, run.lastSeq)) !== attempt) {
    throw new LeaseLostError('a newer attempt owns this run')
  }
  const [m] = await withTenant(deps.db, { orgId: run.orgId }, (tx) =>
    tx
      .select({ parts: messages.parts, snapshotSeq: messages.snapshotSeq })
      .from(messages)
      .where(eq(messages.id, run.assistantMessageId)),
  )
  return new RunEventWriter(
    deps,
    {
      orgId: run.orgId,
      runId: run.id,
      conversationId: run.conversationId,
      messageId: run.assistantMessageId,
      attempt,
    },
    initRunState({
      runId: run.id,
      attempt: 0,
      lastSeq: 0,
      parts: (m?.parts ?? []) as MessagePart[],
    }),
  )
}
