import {
  ControlEvent,
  parseRunEvent,
  type RunEventEnvelope,
  type UnknownRunEvent,
} from '@qa/contracts'
import { createParser } from 'eventsource-parser'

const BACKOFF_MS = [500, 1000, 2000, 5000]
/** Server heartbeats every 15 s; silence for this long means a dead connection. */
const STALE_MS = 35_000

export interface RunStreamHandlers {
  /** Current cursor; sent as `Last-Event-ID: runId:seq` on every (re)connect. */
  lastSeq: () => number
  onEvent: (env: RunEventEnvelope | UnknownRunEvent) => void
  /** The run is over (204, or a terminal event was delivered and the server closed). */
  onDone: () => void
  /** Our cursor fell out of Redis retention: reload the snapshot, then stream again. */
  onResync: () => void
}

/**
 * fetch-based SSE client (EventSource cannot send our headers or control retries). Reconnects
 * with backoff and resumes from the reducer's lastSeq, so reloads and network drops never
 * duplicate or lose text. Aborting `signal` closes the connection only; it never cancels the run.
 */
export async function openRunStream(
  runId: string,
  h: RunStreamHandlers,
  signal: AbortSignal,
): Promise<void> {
  let failures = 0
  while (!signal.aborted) {
    const conn = new AbortController()
    const onAbort = () => conn.abort()
    signal.addEventListener('abort', onAbort, { once: true })
    let stale = setTimeout(() => conn.abort(), STALE_MS)
    let finished = false
    try {
      const res = await fetch(`/api/runs/${runId}/events`, {
        headers: { accept: 'text/event-stream', 'last-event-id': `${runId}:${h.lastSeq()}` },
        credentials: 'same-origin',
        signal: conn.signal,
      })
      if (res.status === 204) {
        h.onDone()
        return
      }
      if (!res.ok || !res.body) throw new Error(`stream ${res.status}`)
      failures = 0
      let resync = false
      const parser = createParser({
        onEvent(e) {
          if (e.id) {
            h.onEvent(parseRunEvent(JSON.parse(e.data)))
            return
          }
          const control = ControlEvent.safeParse(JSON.parse(e.data))
          if (control.success && control.data.type === 'resync') resync = true
        },
      })
      const decoder = new TextDecoder()
      for await (const chunk of res.body) {
        clearTimeout(stale)
        stale = setTimeout(() => conn.abort(), STALE_MS)
        parser.feed(decoder.decode(chunk, { stream: true }))
      }
      if (resync) {
        h.onResync()
        return
      }
      // The server closes after the terminal event. Reconnect once more: it answers 204.
      finished = true
    } catch {
      if (signal.aborted) return
    } finally {
      clearTimeout(stale)
      signal.removeEventListener('abort', onAbort)
    }
    if (!finished) {
      const wait = BACKOFF_MS[Math.min(failures, BACKOFF_MS.length - 1)] ?? 5000
      failures += 1
      await new Promise((r) => setTimeout(r, wait))
    }
  }
}
