import type { AgentEvent, AgentStepRequest, AgentToolResult } from '@qa/contracts'
import { SCENARIOS, selectScenario } from './scenarios/index.ts'

export interface StepOutput {
  emit(event: AgentEvent): void
  /** Writes a frame without validation (fault injection only). */
  raw(type: string, body: unknown): void
  /** Drops the connection without a terminal event. */
  crash(): void
  stopPings(): void
}

/** Fixed, repeating chunk sizes keep streaming deterministic across runs. */
const CHUNK_SIZES = [3, 5, 4, 6]

/*
 * Pacing that reads like a hosted LLM (all scaled by `speed`): every step is one model call, so
 * it waits before its first event (time to first token), then streams ~25-30 tokens/s with an
 * uneven rhythm and a beat after sentences and paragraphs.
 */
const FIRST_TOKEN_MS = 1100
const CHUNK_MS = 45
/** Deterministic jitter, cycled per chunk: same text streams the same way every time. */
const JITTER = [0.7, 1.3, 0.9, 1.6, 0.8, 1.1, 1.0, 0.6]

function chunkDelay(chunk: string, n: number, base: number): number {
  let ms = base * (JITTER[n % JITTER.length] ?? 1)
  if (chunk.includes('\n\n')) ms += 320
  else if (/[.!?]\s*$/.test(chunk)) ms += 220
  else if (/[,;:]\s*$/.test(chunk)) ms += 90
  return ms
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const t = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
    function done() {
      clearTimeout(t)
      signal.removeEventListener('abort', done)
      resolve()
    }
  })
}

function untilAborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve()
    else signal.addEventListener('abort', () => resolve(), { once: true })
  })
}

/**
 * Runs the selected scenario for one step. Resume position is `req.toolResults.length`:
 * everything up to and including the last answered tool call is replayed silently, so step ids
 * and call ids come out the same on every POST.
 */
export async function runStep(
  req: AgentStepRequest,
  out: StepOutput,
  opts: { speed: number; signal: AbortSignal },
): Promise<void> {
  const { signal, speed } = opts
  const script = SCENARIOS[selectScenario(req.input.userText)]
  const gen = script({
    userText: req.input.userText,
    history: req.input.history,
    attempt: req.attempt,
  })
  const results = req.toolResults
  let toolIndex = 0
  let stepCounter = 0
  let openStep: string | undefined
  let outChars = 0
  let input: AgentToolResult | undefined
  const replaying = () => toolIndex < results.length

  // Time to first token, once per step call (replaying earlier steps is instant and silent).
  await sleep(FIRST_TOKEN_MS * speed, signal)

  for (;;) {
    if (signal.aborted) return
    const next = gen.next(input)
    input = undefined
    if (next.done) break
    const step = next.value

    switch (step.kind) {
      case 'step_start': {
        stepCounter += 1
        openStep = `s${stepCounter}`
        if (!replaying()) {
          out.emit({
            type: 'agent.step_started',
            data: { stepId: openStep, agent: step.agent, title: step.title },
          })
        }
        break
      }
      case 'step_end': {
        if (!replaying() && openStep) {
          out.emit({
            type: 'agent.step_completed',
            data: {
              stepId: openStep,
              status: step.status ?? 'ok',
              ...(step.summary === undefined ? {} : { summary: step.summary }),
            },
          })
        }
        openStep = undefined
        break
      }
      case 'pause':
        if (!replaying()) await sleep(step.ms * speed, signal)
        break
      case 'text': {
        if (replaying()) break
        let i = 0
        let n = 0
        while (i < step.text.length) {
          if (signal.aborted) return
          const size = CHUNK_SIZES[n % CHUNK_SIZES.length] ?? 4
          const chunk = step.text.slice(i, i + size)
          out.emit({ type: 'agent.text_delta', data: { text: chunk } })
          outChars += chunk.length
          i += size
          n += 1
          await sleep(chunkDelay(chunk, n, step.chunkMs ?? CHUNK_MS) * speed, signal)
        }
        break
      }
      case 'tool': {
        const callId = `call_${toolIndex + 1}`
        if (replaying()) {
          input = results[toolIndex]
          toolIndex += 1
          break
        }
        out.emit({
          type: 'agent.tool_call',
          data: { callId, name: 'run_sql', args: { sql: step.sql, purpose: step.purpose } },
        })
        return
      }
      case 'crash':
        if (!replaying() && req.attempt === step.onAttempt) {
          out.crash()
          return
        }
        break
      case 'malformed':
        if (replaying()) break
        out.raw('agent.thinking', { type: 'agent.thinking', data: { text: 'hmm' } })
        out.raw('agent.text_delta', { type: 'agent.text_delta', data: { text: 42 } })
        return
      case 'silence':
        if (replaying()) break
        out.stopPings()
        await untilAborted(signal)
        return
    }
  }

  out.emit({
    type: 'agent.done',
    data: {
      usage: {
        inputTokens: Math.ceil(req.input.userText.length / 4) + 120 * (results.length + 1),
        outputTokens: Math.ceil(outChars / 4),
      },
    },
  })
}
