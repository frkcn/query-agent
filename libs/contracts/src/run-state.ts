import type {
  MessageStatus,
  RunError,
  RunEventEnvelope,
  RunStatus,
  UnknownRunEvent,
  Usage,
} from './events.ts'
import type { MessagePart, ToolCallPart } from './parts.ts'

/**
 * View of one run, built only from its events. The worker uses it to build checkpoints and the
 * final message, the browser uses it to render, so "snapshot + tail" resume is exact.
 */
export interface RunViewState {
  runId: string | null
  status: RunStatus | 'unknown'
  attempt: number
  lastSeq: number
  parts: MessagePart[]
  messageStatus?: MessageStatus
  durationMs?: number
  usage?: Usage
  error?: RunError
}

export interface RunSnapshot {
  runId: string
  status?: RunStatus
  attempt: number
  lastSeq: number
  parts: MessagePart[]
}

export function initRunState(snapshot?: RunSnapshot): RunViewState {
  return {
    runId: snapshot?.runId ?? null,
    status: snapshot?.status ?? 'unknown',
    attempt: snapshot?.attempt ?? 0,
    lastSeq: snapshot?.lastSeq ?? 0,
    parts: snapshot?.parts ?? [],
  }
}

/** Index a new text delta goes to: the trailing text part, or a new part after the last one. */
export function nextTextPartIndex(state: RunViewState): number {
  const last = state.parts.at(-1)
  return last?.type === 'text' ? state.parts.length - 1 : state.parts.length
}

function updateToolCall(
  parts: MessagePart[],
  toolCallId: string,
  patch: (p: ToolCallPart) => ToolCallPart,
): MessagePart[] {
  return parts.map((p) => (p.type === 'tool_call' && p.toolCallId === toolCallId ? patch(p) : p))
}

/**
 * Pure reducer. Rules: drop seq <= lastSeq (duplicates after reconnect), drop events from an
 * older attempt (zombie writer), ignore unknown types but advance lastSeq.
 */
export function reduceRunEvent(
  state: RunViewState,
  env: RunEventEnvelope | UnknownRunEvent,
): RunViewState {
  if (env.seq <= state.lastSeq) return state
  if (env.attempt < state.attempt) return { ...state, lastSeq: env.seq }

  const s: RunViewState = {
    ...state,
    runId: state.runId ?? env.runId,
    lastSeq: env.seq,
    attempt: env.attempt,
  }
  if ('unknown' in env) return s
  const parts = s.parts

  switch (env.type) {
    case 'run.started':
      return { ...s, status: 'running' }
    case 'run.attempt_started':
      return {
        ...s,
        status: 'running',
        parts: env.data.resetParts ? [] : parts,
        error: undefined,
        messageStatus: undefined,
      }
    case 'run.status':
      return { ...s, status: env.data.status }
    case 'step.started':
      return {
        ...s,
        parts: [
          ...parts,
          {
            type: 'step',
            stepId: env.data.stepId,
            agent: env.data.agent,
            title: env.data.title,
            status: 'running',
          },
        ],
      }
    case 'step.completed': {
      const { stepId, status, summary } = env.data
      return {
        ...s,
        parts: parts.map((p) =>
          p.type === 'step' && p.stepId === stepId
            ? { ...p, status, ...(summary === undefined ? {} : { summary }) }
            : p,
        ),
      }
    }
    case 'message.delta': {
      const { partIndex, text } = env.data
      const target = parts[partIndex]
      if (target?.type === 'text') {
        const next = parts.slice()
        next[partIndex] = { type: 'text', text: target.text + text }
        return { ...s, parts: next }
      }
      if (partIndex === parts.length) return { ...s, parts: [...parts, { type: 'text', text }] }
      return s
    }
    case 'tool_call.started': {
      const { toolCallId, stepId, name, sql, purpose } = env.data
      const part: ToolCallPart = {
        type: 'tool_call',
        toolCallId,
        name,
        sql,
        purpose,
        status: 'requested',
        ...(stepId === undefined ? {} : { stepId }),
      }
      // A resumed (approved) call starts again under the same id: update it in place.
      if (parts.some((p) => p.type === 'tool_call' && p.toolCallId === toolCallId)) {
        return {
          ...s,
          parts: updateToolCall(parts, toolCallId, (p) => ({ ...p, status: 'requested' })),
        }
      }
      return { ...s, parts: [...parts, part] }
    }
    case 'tool_call.progress': {
      const { toolCallId, phase, elapsedMs } = env.data
      return {
        ...s,
        parts: updateToolCall(parts, toolCallId, (p) => ({
          ...p,
          phase,
          elapsedMs,
          status: phase === 'running' ? 'running' : p.status,
        })),
      }
    }
    case 'tool_call.result': {
      const { toolCallId, ...rest } = env.data
      return {
        ...s,
        parts: updateToolCall(parts, toolCallId, (p) => ({ ...p, ...rest, phase: undefined })),
      }
    }
    case 'approval.requested': {
      const d = env.data
      const withApproval: MessagePart[] = [
        ...updateToolCall(parts, d.toolCallId, (p) => ({ ...p, status: 'awaiting_approval' })),
        {
          type: 'approval',
          approvalId: d.approvalId,
          toolCallId: d.toolCallId,
          sql: d.sql,
          reasons: d.reasons,
          estimate: d.estimate,
          expiresAt: d.expiresAt,
          status: 'pending',
        },
      ]
      return { ...s, parts: withApproval }
    }
    case 'approval.resolved': {
      const { approvalId, decision } = env.data
      let toolCallId: string | undefined
      const next = parts.map((p) => {
        if (p.type !== 'approval' || p.approvalId !== approvalId) return p
        toolCallId = p.toolCallId
        return { ...p, status: decision }
      })
      if (toolCallId === undefined || decision === 'approved') return { ...s, parts: next }
      const toolStatus = decision === 'rejected' ? 'rejected' : 'cancelled'
      return {
        ...s,
        parts: updateToolCall(next, toolCallId, (p) => ({ ...p, status: toolStatus })),
      }
    }
    case 'message.completed':
      return { ...s, messageStatus: env.data.status, durationMs: env.data.durationMs }
    case 'run.completed':
      return { ...s, status: 'completed', usage: env.data.usage, durationMs: env.data.durationMs }
    case 'run.cancelled':
      return { ...s, status: 'cancelled' }
    case 'run.failed':
      return { ...s, status: 'failed', error: env.data }
    case 'run.timed_out':
      return { ...s, status: 'timed_out' }
  }
}

/** Plain text of the assistant answer (text parts only), used for search and history. */
export function textContent(parts: MessagePart[]): string {
  return parts
    .filter((p) => p.type === 'text')
    .map((p) => p.text)
    .join('\n\n')
}
