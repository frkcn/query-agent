import type { AgentToolResult } from '@qa/contracts'

export interface ScriptContext {
  userText: string
  history: { role: 'user' | 'assistant'; text: string }[]
  attempt: number
}

export type Step =
  | { kind: 'step_start'; agent: string; title: string }
  | { kind: 'step_end'; status?: 'ok' | 'error'; summary?: string }
  | { kind: 'text'; text: string; chunkMs?: number }
  | { kind: 'pause'; ms: number }
  | { kind: 'tool'; sql: string; purpose: string }
  /** Fault injection: close the socket without a terminal event, only on this attempt. */
  | { kind: 'crash'; onAttempt: number }
  /** Fault injection: an unknown event type, then a known type with invalid data. */
  | { kind: 'malformed' }
  /** Fault injection: stop sending anything, pings included, until the client gives up. */
  | { kind: 'silence' }

/**
 * A scenario is a generator. Yielding a `tool` step hands back that call's result once the
 * worker has run it (on a later POST). The runner replays silently up to the last known
 * result, so the script itself never needs to know which POST it is in.
 */
export type Script = (ctx: ScriptContext) => Generator<Step, void, AgentToolResult | undefined>
