import type { ControlEvent, RunEventEnvelope } from '@qa/contracts'

/** SSE frame for a run event. `id` is `runId:seq`, so a stale Last-Event-ID is detectable. */
export function formatSseEvent(env: RunEventEnvelope): string {
  return `id: ${env.runId}:${env.seq}\nevent: ${env.type}\ndata: ${JSON.stringify(env)}\n\n`
}

/** Control frames (heartbeat, resync) carry no id, so they never move the client cursor. */
export function formatSseControl(evt: ControlEvent): string {
  return `event: ${evt.type}\ndata: ${JSON.stringify(evt)}\n\n`
}

/** Seq from `Last-Event-ID: <runId>:<seq>`. An id from another run counts as no id. */
export function parseLastEventId(header: string | undefined, runId: string): number | null {
  if (!header) return null
  const i = header.lastIndexOf(':')
  if (i < 0 || header.slice(0, i) !== runId) return null
  const seq = Number(header.slice(i + 1))
  return Number.isInteger(seq) && seq >= 0 ? seq : null
}
