import { type AgentToolResult, newId } from '@qa/contracts'
import type { RunEventWriter } from '@qa/events'

/** The run's creator left the org (or lost access) mid-run: the run fails, it is not retried. */
export class ToolAccessError extends Error {
  override name = 'ToolAccessError'
}

export interface ToolCallRequest {
  callId: string
  sql: string
  purpose: string
  stepId?: string
}

export interface ToolContext {
  writer: RunEventWriter
  runId: string
  conversationId: string
  orgId: string
  userId: string
  messageId: string
  attempt: number
  signal: AbortSignal
}

/**
 * `result`: give it to the agent and continue. `paused`: the run moved to awaiting_approval and
 * released its worker slot; a decision re-queues it.
 */
export type ToolOutcome = { kind: 'result'; result: AgentToolResult } | { kind: 'paused' }

/** Runs one tool call for the agent: emits tool_call.* events, returns what the agent sees. */
export interface ToolRunner {
  run(ctx: ToolContext, call: ToolCallRequest): Promise<ToolOutcome>
}

/** For tests that do not need a warehouse: every query "succeeds" with no rows. */
export const stubTools: ToolRunner = {
  async run(ctx, call) {
    const toolCallId = newId()
    await ctx.writer.emit('tool_call.started', {
      toolCallId,
      name: 'run_sql',
      sql: call.sql,
      purpose: call.purpose,
      ...(call.stepId ? { stepId: call.stepId } : {}),
    })
    await ctx.writer.emit('tool_call.result', {
      toolCallId,
      status: 'succeeded',
      columns: [],
      preview: [],
      rowCount: 0,
      truncated: false,
    })
    return {
      kind: 'result',
      result: {
        callId: call.callId,
        name: 'run_sql',
        status: 'succeeded',
        columns: [],
        rows: [],
        rowCount: 0,
      },
    }
  },
}
