import { z } from 'zod'
import { AgentRole, ApprovalReason, Estimate, ResultColumn, Row, ToolPhase } from './parts.ts'

export const RunStatus = z.enum([
  /** Behind another active run in the same conversation (double-send queue). */
  'waiting',
  'queued',
  'running',
  'awaiting_approval',
  'cancelling',
  'completed',
  'failed',
  'cancelled',
  'timed_out',
])
export type RunStatus = z.infer<typeof RunStatus>

export const TERMINAL_RUN_STATUSES = ['completed', 'failed', 'cancelled', 'timed_out'] as const
export const ACTIVE_RUN_STATUSES = ['queued', 'running', 'awaiting_approval', 'cancelling'] as const

export function isTerminalRunStatus(s: string): boolean {
  return (TERMINAL_RUN_STATUSES as readonly string[]).includes(s)
}

export const MessageStatus = z.enum(['pending', 'streaming', 'complete', 'cancelled', 'error'])
export type MessageStatus = z.infer<typeof MessageStatus>

export const Usage = z.object({
  inputTokens: z.int().nonnegative(),
  outputTokens: z.int().nonnegative(),
})
export type Usage = z.infer<typeof Usage>

export const RunError = z.object({ code: z.string(), message: z.string(), retryable: z.boolean() })
export type RunError = z.infer<typeof RunError>

/** Payload schema per browser-facing event type (design doc event table, plan §4.1). */
export const RUN_EVENT_DATA = {
  'run.started': z.object({ userMessageId: z.uuid(), assistantMessageId: z.uuid() }),
  /** A new attempt; `resetParts` tells clients to discard output from the previous attempt. */
  'run.attempt_started': z.object({
    reason: z.enum(['failover', 'retry', 'resume']),
    resetParts: z.boolean(),
  }),
  'run.status': z.object({
    status: z.enum(['waiting', 'queued', 'running', 'awaiting_approval', 'cancelling']),
  }),
  'step.started': z.object({
    stepId: z.string(),
    agent: z.union([AgentRole, z.string()]),
    title: z.string(),
  }),
  'step.completed': z.object({
    stepId: z.string(),
    status: z.enum(['ok', 'error']),
    summary: z.string().optional(),
  }),
  'message.delta': z.object({ partIndex: z.int().nonnegative(), text: z.string() }),
  'tool_call.started': z.object({
    toolCallId: z.uuid(),
    stepId: z.string().optional(),
    name: z.literal('run_sql'),
    sql: z.string(),
    purpose: z.string(),
  }),
  'tool_call.progress': z.object({
    toolCallId: z.uuid(),
    phase: ToolPhase,
    elapsedMs: z.int().nonnegative(),
  }),
  'tool_call.result': z.object({
    toolCallId: z.uuid(),
    status: z.enum(['succeeded', 'failed', 'cancelled', 'rejected']),
    queryResultId: z.uuid().optional(),
    columns: z.array(ResultColumn).optional(),
    preview: z.array(Row).max(20).optional(),
    rowCount: z.int().nonnegative().optional(),
    truncated: z.boolean().optional(),
    error: z.object({ code: z.string(), message: z.string() }).optional(),
  }),
  'approval.requested': z.object({
    approvalId: z.uuid(),
    toolCallId: z.uuid(),
    sql: z.string(),
    reasons: z.array(ApprovalReason).min(1),
    estimate: Estimate,
    expiresAt: z.iso.datetime(),
  }),
  'approval.resolved': z.object({
    approvalId: z.uuid(),
    decision: z.enum(['approved', 'rejected', 'expired']),
    by: z.uuid().nullable(),
    reason: z.string().optional(),
  }),
  'message.completed': z.object({
    messageId: z.uuid(),
    status: MessageStatus,
    durationMs: z.int().nonnegative(),
  }),
  'run.completed': z.object({ usage: Usage, durationMs: z.int().nonnegative() }),
  'run.cancelled': z.object({ by: z.uuid().nullable(), partialSaved: z.boolean() }),
  'run.failed': RunError,
  'run.timed_out': z.object({ reason: z.literal('approval_expired') }),
} as const

export type RunEventType = keyof typeof RUN_EVENT_DATA
export const RUN_EVENT_TYPES = Object.keys(RUN_EVENT_DATA) as RunEventType[]

/** Live-only events: kept in the Redis stream, compacted into the message, never in run_events. */
export const LIVE_ONLY_EVENT_TYPES: ReadonlySet<RunEventType> = new Set([
  'message.delta',
  'tool_call.progress',
])
export const TERMINAL_EVENT_TYPES: ReadonlySet<RunEventType> = new Set([
  'run.completed',
  'run.cancelled',
  'run.failed',
  'run.timed_out',
])

export function isDurableEventType(t: RunEventType): boolean {
  return !LIVE_ONLY_EVENT_TYPES.has(t)
}

const EnvelopeBase = z.object({
  v: z.literal(1),
  runId: z.uuid(),
  conversationId: z.uuid(),
  messageId: z.uuid(),
  attempt: z.int().nonnegative(),
  seq: z.int().positive(),
  ts: z.iso.datetime(),
})

function envelopeOf<T extends RunEventType>(type: T) {
  return EnvelopeBase.extend({ type: z.literal(type), data: RUN_EVENT_DATA[type] })
}

export const RunEventEnvelope = z.discriminatedUnion(
  'type',
  RUN_EVENT_TYPES.map(envelopeOf) as unknown as [
    ReturnType<typeof envelopeOf<RunEventType>>,
    ...ReturnType<typeof envelopeOf<RunEventType>>[],
  ],
)

export type RunEventData<T extends RunEventType> = z.infer<(typeof RUN_EVENT_DATA)[T]>
export type RunEventEnvelope = {
  [T in RunEventType]: z.infer<typeof EnvelopeBase> & { type: T; data: RunEventData<T> }
}[RunEventType]
export type RunEventOf<T extends RunEventType> = Extract<RunEventEnvelope, { type: T }>

/** An event with a type this client does not know. It still advances lastSeq. */
export type UnknownRunEvent = z.infer<typeof EnvelopeBase> & {
  type: string
  data: unknown
  unknown: true
}

const LooseEnvelope = EnvelopeBase.extend({ type: z.string(), data: z.unknown() })

/**
 * Parses an envelope, keeping unknown types (forward compatibility) and rejecting known types
 * with invalid data (that is a protocol bug, not a newer server).
 */
export function parseRunEvent(input: unknown): RunEventEnvelope | UnknownRunEvent {
  const loose = LooseEnvelope.parse(input)
  if (!(loose.type in RUN_EVENT_DATA)) return { ...loose, unknown: true }
  return RunEventEnvelope.parse(input) as RunEventEnvelope
}

/** Control frames carry no id and no seq and are never stored. */
export const ControlEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('heartbeat') }),
  z.object({ type: z.literal('resync'), reason: z.enum(['retention', 'stream_missing']) }),
])
export type ControlEvent = z.infer<typeof ControlEvent>
