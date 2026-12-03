import type { ConversationDto, MessageDto, MessagePart, RunSummary } from '@qa/contracts'
import type { conversations, messages, RunRow } from '@qa/db'

type MessageRow = typeof messages.$inferSelect
type ConversationRow = typeof conversations.$inferSelect

const iso = (d: Date | null) => (d ? d.toISOString() : null)

export function toRunSummary(r: RunRow | null | undefined): RunSummary | null {
  if (!r) return null
  return {
    id: r.id,
    status: r.status,
    attempt: r.attempt,
    lastSeq: r.lastSeq,
    error: r.error ?? null,
    startedAt: iso(r.startedAt),
    finishedAt: iso(r.finishedAt),
  }
}

export function toMessageDto(
  m: MessageRow,
  run?: RunRow | null,
  siblingIds?: string[],
): MessageDto {
  return {
    id: m.id,
    conversationId: m.conversationId,
    parentMessageId: m.parentMessageId,
    role: m.role as 'user' | 'assistant',
    parts: m.parts as MessagePart[],
    status: m.status,
    runId: m.runId,
    snapshotSeq: m.snapshotSeq,
    snapshotAttempt: m.snapshotAttempt,
    durationMs: m.durationMs,
    createdAt: m.createdAt.toISOString(),
    run: toRunSummary(run),
    siblingIds: siblingIds ?? [m.id],
  }
}

export function toConversationDto(
  c: ConversationRow,
  activeRun: RunRow | null,
  waitingRunIds: string[],
): ConversationDto {
  return {
    id: c.id,
    title: c.title,
    visibility: c.visibility as 'private' | 'org',
    ownerUserId: c.ownerUserId,
    projectId: c.projectId,
    version: c.version,
    activeLeafMessageId: c.activeLeafMessageId,
    lastMessageAt: iso(c.lastMessageAt),
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
    activeRun: toRunSummary(activeRun),
    waitingRunIds,
  }
}
