import { type AgentStepRequest, type ParsedAgentFrame, parseAgentFrame } from '@qa/contracts'
import { createParser } from 'eventsource-parser'

/** The stream ended (or the socket dropped) without a terminal event: the agent crashed. */
export class AgentStreamBrokenError extends Error {
  override name = 'AgentStreamBrokenError'
}
/** No frame at all (pings included) for idleMs. */
export class AgentTimeoutError extends Error {
  override name = 'AgentTimeoutError'
}
/** The agent refused the step; 409 means a newer attempt exists (we are a zombie). */
export class AgentHttpError extends Error {
  override name = 'AgentHttpError'
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`agent responded ${status}: ${body.slice(0, 200)}`)
  }
}

/**
 * POSTs one agent step and yields its SSE frames. The idle timer resets on any frame. Throws
 * AgentTimeoutError, AgentStreamBrokenError or AgentHttpError; returns normally only after the
 * caller stops iterating (it stops at the terminal event).
 */
export async function* streamAgentStep(opts: {
  agentUrl: string
  token: string
  body: AgentStepRequest
  signal: AbortSignal
  idleMs: number
  traceparent?: string
}): AsyncGenerator<ParsedAgentFrame> {
  const idle = new AbortController()
  let timer = setTimeout(() => idle.abort(), opts.idleMs)
  const resetIdle = () => {
    clearTimeout(timer)
    timer = setTimeout(() => idle.abort(), opts.idleMs)
  }
  const signal = AbortSignal.any([opts.signal, idle.signal])

  try {
    let res: Response
    try {
      res = await fetch(`${opts.agentUrl}/v1/runs/${opts.body.runId}/steps`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${opts.token}`,
          'content-type': 'application/json',
          accept: 'text/event-stream',
          ...(opts.traceparent ? { traceparent: opts.traceparent } : {}),
        },
        body: JSON.stringify(opts.body),
        signal,
      })
    } catch (e) {
      if (idle.signal.aborted) throw new AgentTimeoutError('agent did not respond')
      if (opts.signal.aborted) throw e
      throw new AgentStreamBrokenError(`agent unreachable: ${(e as Error).message}`)
    }
    if (res.status !== 200 || !res.body) throw new AgentHttpError(res.status, await res.text())

    const pending: ParsedAgentFrame[] = []
    const parser = createParser({
      onEvent(e) {
        pending.push(parseAgentFrame(e.event ?? 'message', e.data))
      },
    })
    const decoder = new TextDecoder()
    try {
      for await (const chunk of res.body) {
        resetIdle()
        parser.feed(decoder.decode(chunk, { stream: true }))
        while (pending.length > 0) {
          const frame = pending.shift()
          if (frame) yield frame
        }
      }
    } catch (e) {
      if (idle.signal.aborted) throw new AgentTimeoutError(`no frame for ${opts.idleMs}ms`)
      if (opts.signal.aborted) throw e
      throw new AgentStreamBrokenError(`agent stream dropped: ${(e as Error).message}`)
    }
    throw new AgentStreamBrokenError('agent stream ended without a terminal event')
  } finally {
    clearTimeout(timer)
  }
}
