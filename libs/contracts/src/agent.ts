import { z } from 'zod'
import { Usage } from './events.ts'
import { ResultColumn, Row } from './parts.ts'

/**
 * Worker <-> agent service protocol (plan §4.2). The worker POSTs one step; the agent streams
 * SSE frames back; each step ends in exactly one terminal event (tool_call, done or error).
 * The agent is stateless between steps: the next POST carries every tool result so far.
 */

export const AgentToolResult = z.object({
  callId: z.string(),
  name: z.literal('run_sql'),
  status: z.enum(['succeeded', 'failed', 'rejected']),
  columns: z.array(ResultColumn).optional(),
  /** At most 20 masked rows. */
  rows: z.array(Row).max(20).optional(),
  rowCount: z.int().nonnegative().optional(),
  error: z.object({ code: z.string(), message: z.string() }).optional(),
  /** Why a user rejected the call, when they gave one. */
  reason: z.string().optional(),
})
export type AgentToolResult = z.infer<typeof AgentToolResult>

export const AgentStepRequest = z.object({
  v: z.literal(1),
  runId: z.uuid(),
  conversationId: z.uuid(),
  attempt: z.int().positive(),
  input: z.object({
    userText: z.string(),
    history: z.array(z.object({ role: z.enum(['user', 'assistant']), text: z.string() })),
  }),
  toolResults: z.array(AgentToolResult),
})
export type AgentStepRequest = z.infer<typeof AgentStepRequest>

export const AgentCancelRequest = z.object({ attempt: z.int().positive() })

export const AGENT_EVENT_DATA = {
  'agent.ping': z.object({}),
  'agent.step_started': z.object({ stepId: z.string(), agent: z.string(), title: z.string() }),
  'agent.step_completed': z.object({
    stepId: z.string(),
    status: z.enum(['ok', 'error']),
    summary: z.string().optional(),
  }),
  'agent.text_delta': z.object({ text: z.string() }),
  'agent.tool_call': z.object({
    callId: z.string(),
    name: z.literal('run_sql'),
    args: z.object({ sql: z.string(), purpose: z.string() }),
  }),
  'agent.done': z.object({ usage: Usage }),
  'agent.error': z.object({ code: z.string(), message: z.string(), retryable: z.boolean() }),
} as const

export type AgentEventType = keyof typeof AGENT_EVENT_DATA
export const AGENT_TERMINAL_EVENTS: ReadonlySet<AgentEventType> = new Set([
  'agent.tool_call',
  'agent.done',
  'agent.error',
])

export type AgentEvent = {
  [T in AgentEventType]: { type: T; data: z.infer<(typeof AGENT_EVENT_DATA)[T]> }
}[AgentEventType]

export type ParsedAgentFrame =
  | { kind: 'event'; event: AgentEvent }
  | { kind: 'unknown'; type: string }
  | { kind: 'invalid'; type: string; issues: string }

/** SSE frame: `event: <type>` and `data: {"type": ..., "data": {...}}`. */
export function parseAgentFrame(type: string, json: string): ParsedAgentFrame {
  if (!(type in AGENT_EVENT_DATA)) return { kind: 'unknown', type }
  let body: unknown
  try {
    body = JSON.parse(json)
  } catch {
    return { kind: 'invalid', type, issues: 'data is not JSON' }
  }
  const schema = z.object({
    type: z.literal(type),
    data: AGENT_EVENT_DATA[type as AgentEventType],
  })
  const parsed = schema.safeParse(body)
  if (!parsed.success) return { kind: 'invalid', type, issues: parsed.error.message }
  return { kind: 'event', event: parsed.data as AgentEvent }
}

export const ServiceTokenClaims = z.object({
  orgId: z.uuid(),
  runId: z.uuid(),
  attempt: z.int().positive(),
})
export type ServiceTokenClaims = z.infer<typeof ServiceTokenClaims>
