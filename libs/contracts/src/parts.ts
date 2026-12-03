import { z } from 'zod'

/** Sub-agents the agent service reports. Unknown roles are kept as plain strings by the UI. */
export const AgentRole = z.enum(['planner', 'schema_scout', 'sql_analyst', 'chart_builder'])
export type AgentRole = z.infer<typeof AgentRole>

export const StepStatus = z.enum(['running', 'ok', 'error'])

export const ToolCallStatus = z.enum([
  'requested',
  'awaiting_approval',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'rejected',
])
export type ToolCallStatus = z.infer<typeof ToolCallStatus>

export const ToolPhase = z.enum(['validating', 'estimating', 'running'])

export const ResultColumn = z.object({ name: z.string(), type: z.string(), masked: z.boolean() })
export type ResultColumn = z.infer<typeof ResultColumn>

/** JSON scalar cell value as returned by ClickHouse JSON formats (masked where needed). */
export const Cell = z.union([z.string(), z.number(), z.boolean(), z.null()])
export const Row = z.array(Cell)

export const ApprovalReason = z.enum(['pii_columns', 'cost', 'table_outside_allowlist'])
export type ApprovalReason = z.infer<typeof ApprovalReason>

export const ApprovalStatus = z.enum(['pending', 'approved', 'rejected', 'expired'])

export const Estimate = z.object({
  rows: z.number().int().nonnegative(),
  tables: z.array(z.string()),
})

export const TextPart = z.object({ type: z.literal('text'), text: z.string() })

export const StepPart = z.object({
  type: z.literal('step'),
  stepId: z.string(),
  agent: z.string(),
  title: z.string(),
  status: StepStatus,
  summary: z.string().optional(),
})

export const ToolCallPart = z.object({
  type: z.literal('tool_call'),
  toolCallId: z.uuid(),
  stepId: z.string().optional(),
  name: z.literal('run_sql'),
  sql: z.string(),
  purpose: z.string(),
  status: ToolCallStatus,
  phase: ToolPhase.optional(),
  elapsedMs: z.number().int().nonnegative().optional(),
  queryResultId: z.uuid().optional(),
  columns: z.array(ResultColumn).optional(),
  /** At most 20 masked rows, enough to render inline; the full preview lives in query_results. */
  preview: z.array(Row).optional(),
  rowCount: z.number().int().nonnegative().optional(),
  truncated: z.boolean().optional(),
  error: z.object({ code: z.string(), message: z.string() }).optional(),
})

export const ApprovalPart = z.object({
  type: z.literal('approval'),
  approvalId: z.uuid(),
  toolCallId: z.uuid(),
  sql: z.string(),
  reasons: z.array(ApprovalReason),
  estimate: Estimate,
  expiresAt: z.iso.datetime(),
  status: ApprovalStatus,
})

export const MessagePart = z.discriminatedUnion('type', [
  TextPart,
  StepPart,
  ToolCallPart,
  ApprovalPart,
])
export type MessagePart = z.infer<typeof MessagePart>
export type TextPart = z.infer<typeof TextPart>
export type StepPart = z.infer<typeof StepPart>
export type ToolCallPart = z.infer<typeof ToolCallPart>
export type ApprovalPart = z.infer<typeof ApprovalPart>
