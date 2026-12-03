import {
  initRunState,
  isTerminalRunStatus,
  type MessageDto,
  type RunEventEnvelope,
  type RunEventType,
  type RunViewState,
  reduceRunEvent,
  TERMINAL_EVENT_TYPES,
  type UnknownRunEvent,
} from '@qa/contracts'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useReducer, useRef, useState } from 'react'
import { api, queryKeys } from '../../lib/api.ts'
import { openRunStream } from '../../lib/sse.ts'

type Action =
  | { kind: 'event'; env: RunEventEnvelope | UnknownRunEvent }
  | { kind: 'reset'; state: RunViewState }

function reducer(state: RunViewState, a: Action): RunViewState {
  return a.kind === 'reset' ? a.state : reduceRunEvent(state, a.env)
}

function fromMessage(m: MessageDto): RunViewState {
  return initRunState({
    runId: m.runId ?? '',
    attempt: m.snapshotAttempt,
    lastSeq: m.snapshotSeq,
    parts: m.parts,
    ...(m.run ? { status: m.run.status } : {}),
  })
}

/** Pause before reopening after a resync, so a stream that is still settling isn't hammered. */
const RESYNC_DELAY_MS = 1000

/**
 * Live state of one assistant message: starts from the stored snapshot, then tails the stream
 * after its seq. Unmounting closes the connection; it never cancels the run.
 *
 * On `resync` (the events after our cursor are no longer in Redis) it reloads the saved message,
 * restarts the state from that snapshot and opens the stream again from the snapshot's seq.
 */
export function useRunStream(message: MessageDto): RunViewState {
  const qc = useQueryClient()
  const [state, dispatch] = useReducer(reducer, message, fromMessage)
  const lastSeq = useRef(state.lastSeq)
  lastSeq.current = state.lastSeq
  // Bumped after a resync to open a fresh stream from the new snapshot.
  const [generation, setGeneration] = useState(0)

  const runId = message.runId
  const live = message.run !== null && !isTerminalRunStatus(message.run.status)

  // biome-ignore lint/correctness/useExhaustiveDependencies: `generation` reopens the stream after a resync
  useEffect(() => {
    if (!runId || !live) return
    const ac = new AbortController()
    const refresh = () => {
      void qc.invalidateQueries({ queryKey: queryKeys.conversation(message.conversationId) })
      void qc.invalidateQueries({ queryKey: queryKeys.conversations })
    }
    void openRunStream(
      runId,
      {
        lastSeq: () => lastSeq.current,
        onEvent: (env) => {
          dispatch({ kind: 'event', env })
          if (TERMINAL_EVENT_TYPES.has(env.type as RunEventType)) refresh()
        },
        onDone: refresh,
        onResync: async () => {
          const conversationId = message.conversationId
          const fresh = await qc
            .fetchQuery({
              queryKey: queryKeys.messages(conversationId),
              queryFn: () => api.messages(conversationId),
              staleTime: 0,
            })
            .then((d) => d.items.find((m) => m.id === message.id))
            .catch(() => undefined)
          if (ac.signal.aborted) return
          if (fresh) {
            dispatch({ kind: 'reset', state: fromMessage(fresh) })
            lastSeq.current = fresh.snapshotSeq
          }
          refresh()
          await new Promise((r) => setTimeout(r, RESYNC_DELAY_MS))
          if (!ac.signal.aborted) setGeneration((g) => g + 1)
        },
      },
      ac.signal,
    )
    return () => ac.abort()
  }, [runId, live, message.conversationId, message.id, qc, generation])

  return state
}
