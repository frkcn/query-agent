import {
  type ApprovalPart,
  type MessageDto,
  newId,
  type RunSummary,
  type SendMessageResponse,
  type ToolCallPart,
} from '@qa/contracts'
import type { Stack } from './stack.ts'

export const ALICE = 'alice@acme.test'
export const DAVE = 'dave@acme.test'
export const CAROL = 'carol@acme.test'
export const BOB = 'bob@globex.test'

const TERMINAL = ['completed', 'failed', 'cancelled', 'timed_out']
export const isTerminal = (r: RunSummary) => TERMINAL.includes(r.status)

export async function startRun(s: Stack, text: string, email = ALICE) {
  const c = await s.call<{ id: string }>(email, 'POST', '/api/conversations', {})
  const sent = await s.call<SendMessageResponse>(
    email,
    'POST',
    `/api/conversations/${c.body.id}/messages`,
    { clientMessageId: newId(), text },
  )
  if (sent.status !== 202) throw new Error(`send failed ${sent.status}`)
  return { conversationId: c.body.id, runId: sent.body.runId }
}

export async function waitForRun(
  s: Stack,
  runId: string,
  done: (r: RunSummary) => boolean = isTerminal,
  timeoutMs = 30_000,
  email = ALICE,
): Promise<RunSummary> {
  const until = Date.now() + timeoutMs
  for (;;) {
    const r = (await s.call<RunSummary>(email, 'GET', `/api/runs/${runId}`)).body
    if (done(r)) return r
    if (Date.now() > until) throw new Error(`run ${runId} stuck in ${r.status}`)
    await new Promise((res) => setTimeout(res, 50))
  }
}

export async function lastAnswer(s: Stack, conversationId: string): Promise<MessageDto> {
  const r = await s.call<{ items: MessageDto[] }>(
    ALICE,
    'GET',
    `/api/conversations/${conversationId}/messages`,
  )
  const m = r.body.items.at(-1)
  if (!m) throw new Error('no messages')
  return m
}

export const toolParts = (m: MessageDto) =>
  m.parts.filter((p): p is ToolCallPart => p.type === 'tool_call')
export const approvalParts = (m: MessageDto) =>
  m.parts.filter((p): p is ApprovalPart => p.type === 'approval')

/** Waits until the run pauses for approval and returns the pending approval id. */
export async function pendingApproval(s: Stack, conversationId: string, runId: string) {
  await waitForRun(s, runId, (r) => r.status === 'awaiting_approval')
  const approval = approvalParts(await lastAnswer(s, conversationId)).find(
    (a) => a.status === 'pending',
  )
  if (!approval) throw new Error('no pending approval part')
  return approval
}
