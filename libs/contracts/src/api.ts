import { z } from 'zod'
import { MessageStatus, RunError, RunStatus } from './events.ts'
import { MessagePart } from './parts.ts'

/** Request/response shapes for the browser-facing REST API under /api. */

export const CreateConversationBody = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  projectId: z.uuid().optional(),
})

export const UpdateConversationBody = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    projectId: z.uuid().nullable().optional(),
    visibility: z.enum(['private', 'org']).optional(),
  })
  .refine((b) => Object.keys(b).length > 0, 'nothing to update')

export const ProjectDto = z.object({
  id: z.uuid(),
  name: z.string(),
  createdAt: z.iso.datetime(),
})
export type ProjectDto = z.infer<typeof ProjectDto>

export const ProjectBody = z.object({ name: z.string().trim().min(1).max(80) })

export const SendMessageBody = z.object({
  clientMessageId: z.uuid(),
  text: z.string().trim().min(1).max(8000),
})
export type SendMessageBody = z.infer<typeof SendMessageBody>

export const RunSummary = z.object({
  id: z.uuid(),
  status: RunStatus,
  attempt: z.int(),
  lastSeq: z.int(),
  error: RunError.nullable(),
  startedAt: z.iso.datetime().nullable(),
  finishedAt: z.iso.datetime().nullable(),
})
export type RunSummary = z.infer<typeof RunSummary>

export const MessageDto = z.object({
  id: z.uuid(),
  conversationId: z.uuid(),
  parentMessageId: z.uuid().nullable(),
  role: z.enum(['user', 'assistant']),
  parts: z.array(MessagePart),
  status: MessageStatus,
  runId: z.uuid().nullable(),
  /** Seq the stored parts correspond to; a live client resumes the stream after it. */
  snapshotSeq: z.int(),
  snapshotAttempt: z.int(),
  durationMs: z.int().nullable(),
  createdAt: z.iso.datetime(),
  run: RunSummary.nullable(),
  /** Messages with the same parent and role, oldest first (this one included): the 1/2 switcher. */
  siblingIds: z.array(z.uuid()),
})
export type MessageDto = z.infer<typeof MessageDto>

export const ConversationDto = z.object({
  id: z.uuid(),
  title: z.string(),
  visibility: z.enum(['private', 'org']),
  ownerUserId: z.uuid(),
  projectId: z.uuid().nullable(),
  version: z.int(),
  activeLeafMessageId: z.uuid().nullable(),
  lastMessageAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  /** The run currently queued/running/awaiting approval/cancelling, if any. */
  activeRun: RunSummary.nullable(),
  /** Runs waiting behind the active one, oldest first. */
  waitingRunIds: z.array(z.uuid()),
})
export type ConversationDto = z.infer<typeof ConversationDto>

export const ConversationListItem = ConversationDto.pick({
  id: true,
  title: true,
  visibility: true,
  projectId: true,
  lastMessageAt: true,
  updatedAt: true,
}).extend({
  activeRunStatus: RunStatus.nullable(),
  /** When the active run started, for the sidebar timer. */
  activeRunStartedAt: z.iso.datetime().nullable(),
  /** Title of the latest sub-agent step of the active run ("Running SQL"). */
  activeRunActivity: z.string().nullable(),
})
export type ConversationListItem = z.infer<typeof ConversationListItem>

export const SendMessageResponse = z.object({
  userMessage: MessageDto,
  assistantMessage: MessageDto,
  runId: z.uuid(),
  runStatus: RunStatus,
  streamUrl: z.string(),
})
export type SendMessageResponse = z.infer<typeof SendMessageResponse>

export const MAX_WAITING_RUNS = 3

/** Title from the first user message: about 60 characters, cut at a word boundary. */
export function titleFromText(text: string, max = 60): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  const cut = clean.slice(0, max)
  const space = cut.lastIndexOf(' ')
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`
}

export const ApprovalDecisionBody = z.object({
  decision: z.enum(['approve', 'reject']),
  reason: z.string().trim().min(1).max(500).optional(),
})
export type ApprovalDecisionBody = z.infer<typeof ApprovalDecisionBody>

export const RegenerateBody = z.object({ clientRequestId: z.uuid() })
export const EditMessageBody = SendMessageBody
export const ActiveLeafBody = z.object({ messageId: z.uuid() })

export const SearchHit = z.object({
  conversationId: z.uuid(),
  title: z.string(),
  /** Matching message text with <mark> around hits, or null for a title-only match. */
  snippet: z.string().nullable(),
  updatedAt: z.iso.datetime(),
})
export type SearchHit = z.infer<typeof SearchHit>
