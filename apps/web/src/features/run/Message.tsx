import { Collapsible } from '@base-ui/react/collapsible'
import {
  type ApprovalPart,
  isTerminalRunStatus,
  type MessageDto,
  type MessagePart,
  type RunViewState,
} from '@qa/contracts'
import { Check, ChevronLeft, ChevronRight, Copy, Pencil, RotateCcw } from 'lucide-react'
import { useState } from 'react'
import { api } from '../../lib/api.ts'
import { Markdown } from '../../lib/markdown.tsx'
import { Button } from '../../ui/Button.tsx'
import { RunStatusLine } from '../../ui/RunStatus.tsx'
import { Tooltip } from '../../ui/Tooltip.tsx'
import { formatElapsed, useNow } from '../../ui/useNow.ts'
import { ApprovalCard } from './ApprovalCard.tsx'
import { agentName, StepTimeline } from './StepTimeline.tsx'
import { useRunStream } from './useRunStream.ts'

const answerText = (parts: MessagePart[]) =>
  parts
    .filter((p) => p.type === 'text')
    .map((p) => p.text)
    .join('\n\n')

/** What the run is doing right now, in two or three words. */
function headline(state: RunViewState): string {
  switch (state.status) {
    case 'awaiting_approval':
      return 'Needs approval'
    case 'waiting':
      return 'Waiting for the previous answer'
    case 'queued':
      return 'Queued'
    case 'cancelling':
      return 'Stopping'
  }
  const parts = state.parts
  const last = parts.at(-1)
  if (parts.some((p) => p.type === 'tool_call' && p.status === 'running')) return 'Running SQL'
  const step = [...parts].reverse().find((p) => p.type === 'step' && p.status === 'running')
  if (step?.type === 'step') return `${agentName(step.agent)} · ${step.title}`
  if (last?.type === 'text') return 'Writing answer'
  return 'Thinking'
}

/** "‹ 2/3 ›" between answers (or questions) that share a parent. */
function SiblingSwitcher({ m, onChanged }: { m: MessageDto; onChanged: () => Promise<unknown> }) {
  const i = m.siblingIds.indexOf(m.id)
  if (m.siblingIds.length < 2 || i < 0) return null
  const go = async (j: number) => {
    const target = m.siblingIds[j]
    if (!target) return
    await api.setActiveLeaf(m.conversationId, target)
    await onChanged()
  }
  return (
    <span className="flex items-center text-xs tabular-nums text-fg-3">
      <Button
        variant="icon"
        className="size-7"
        aria-label="Previous version"
        disabled={i === 0}
        onClick={() => void go(i - 1)}
      >
        <ChevronLeft size={14} strokeWidth={1.5} />
      </Button>
      {i + 1}/{m.siblingIds.length}
      <Button
        variant="icon"
        className="size-8 [&_svg]:size-4"
        aria-label="Next version"
        disabled={i === m.siblingIds.length - 1}
        onClick={() => void go(i + 1)}
      >
        <ChevronRight size={14} strokeWidth={1.5} />
      </Button>
    </span>
  )
}

function UserBubble({
  m,
  canWrite,
  onChanged,
}: {
  m: MessageDto
  canWrite: boolean
  onChanged: () => Promise<unknown>
}) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(answerText(m.parts))
  if (editing) {
    return (
      <form
        className="ml-auto flex w-[80%] flex-col gap-2"
        onSubmit={async (e) => {
          e.preventDefault()
          if (!text.trim()) return
          await api.editMessage(m.id, text.trim())
          setEditing(false)
          await onChanged()
        }}
      >
        <textarea
          aria-label="Edit message"
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={3}
          className="resize-none rounded-[18px] border border-line-focus bg-bubble px-4 py-2.5 leading-normal outline-none"
        />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" className="h-7" onClick={() => setEditing(false)}>
            Cancel
          </Button>
          <Button variant="primary" className="h-7" type="submit">
            Send
          </Button>
        </div>
      </form>
    )
  }
  return (
    <div className="group flex flex-col items-end gap-1" data-testid="user-message">
      <p className="m-0 max-w-[80%] whitespace-pre-wrap rounded-[18px] bg-bubble px-4 py-2.5 leading-normal">
        {answerText(m.parts)}
      </p>
      <div className="flex items-center gap-0.5 text-fg-3 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 has-[[aria-label=Previous_version]]:opacity-100">
        <SiblingSwitcher m={m} onChanged={onChanged} />
        {canWrite ? (
          <Tooltip label="Edit">
            <Button
              variant="icon"
              className="size-8 [&_svg]:size-[16px]"
              aria-label="Edit message"
              onClick={() => setEditing(true)}
            >
              <Pencil strokeWidth={1.5} />
            </Button>
          </Tooltip>
        ) : null}
      </div>
    </div>
  )
}

function Answer({ parts, streaming }: { parts: MessagePart[]; streaming?: boolean }) {
  const text = answerText(parts)
  if (!text) return null
  return (
    <div
      data-testid="assistant-text"
      // Dev only: the raw markdown, so e2e tests can check streamed text exactly.
      {...(import.meta.env.DEV ? { 'data-raw': text } : {})}
    >
      <Markdown text={text} streaming={streaming} />
    </div>
  )
}

function Approvals({ parts, canDecide }: { parts: MessagePart[]; canDecide: boolean }) {
  const pending = parts.filter(
    (p): p is ApprovalPart => p.type === 'approval' && p.status === 'pending',
  )
  return pending.map((a) => <ApprovalCard key={a.approvalId} approval={a} canDecide={canDecide} />)
}

function LiveAssistant({
  message,
  canControl,
  canWrite,
}: {
  message: MessageDto
  canControl: boolean
  canWrite: boolean
}) {
  const state = useRunStream(message)
  const startedAt = message.run?.startedAt ? Date.parse(message.run.startedAt) : null
  const now = useNow(true)
  const [stopping, setStopping] = useState(false)
  // The owner stops from the composer's Stop button; others who may stop (admins) get this one.
  const stoppable =
    canControl &&
    !canWrite &&
    ['running', 'queued', 'waiting', 'awaiting_approval', 'unknown'].includes(state.status)

  return (
    <article
      data-testid="assistant"
      data-run-status={state.status}
      data-seq={state.lastSeq}
      className="flex flex-col gap-4"
    >
      <div className="flex items-center gap-3">
        <RunStatusLine
          status={state.status}
          label={headline(state)}
          timer={startedAt ? formatElapsed(now - startedAt) : undefined}
          className="text-ui"
        />
        {stoppable ? (
          <Button
            variant="ghost"
            className="ml-auto h-7"
            disabled={stopping}
            onClick={async () => {
              setStopping(true)
              await api.cancel(message.runId ?? '').catch(() => setStopping(false))
            }}
          >
            Stop
          </Button>
        ) : null}
      </div>
      <StepTimeline parts={state.parts} live />
      <Approvals parts={state.parts} canDecide={canControl} />
      <Answer parts={state.parts} streaming />
    </article>
  )
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  return (
    <Tooltip label={done ? 'Copied' : 'Copy'}>
      <Button
        variant="icon"
        aria-label="Copy answer"
        className="size-9 [&_svg]:size-[18px]"
        onClick={async () => {
          await navigator.clipboard.writeText(text)
          setDone(true)
          setTimeout(() => setDone(false), 1500)
        }}
      >
        {done ? <Check strokeWidth={1.5} /> : <Copy strokeWidth={1.5} />}
      </Button>
    </Tooltip>
  )
}

const ENDINGS: Record<string, string> = {
  cancelled: 'Stopped. The partial answer is kept.',
  timed_out: 'The approval expired, so the run ended.',
}

function DoneAssistant({
  message,
  canWrite,
  onChanged,
}: {
  message: MessageDto
  canWrite: boolean
  onChanged: () => Promise<unknown>
}) {
  const status = message.run?.status ?? 'completed'
  const hasTrace = message.parts.some((p) => p.type === 'step' || p.type === 'tool_call')
  const seconds = Math.max(1, Math.round((message.durationMs ?? 0) / 1000))
  const text = answerText(message.parts)
  return (
    <article data-testid="assistant" data-run-status={status} className="flex flex-col gap-4">
      {hasTrace ? (
        <Collapsible.Root>
          <Collapsible.Trigger className="-ml-2 inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-0.5 text-ui text-fg-3 hover:bg-hover hover:text-fg [&[data-panel-open]>svg]:rotate-90">
            Worked for {seconds}s
            <ChevronRight
              size={12}
              strokeWidth={2}
              className="transition-transform"
              aria-hidden="true"
            />
          </Collapsible.Trigger>
          <Collapsible.Panel className="pt-3">
            <StepTimeline parts={message.parts} />
          </Collapsible.Panel>
        </Collapsible.Root>
      ) : null}
      <Answer parts={message.parts} />
      {ENDINGS[status] ? <p className="m-0 text-ui text-fg-3">{ENDINGS[status]}</p> : null}
      {status === 'failed' && message.run?.error ? (
        <p role="alert" className="m-0 text-ui text-danger">
          {message.run.error.message}
        </p>
      ) : null}
      <div className="-ml-1.5 flex items-center gap-0.5 text-fg-3">
        {text ? <CopyButton text={text} /> : null}
        {canWrite ? (
          <Tooltip label="Retry">
            <Button
              variant="icon"
              aria-label="Retry"
              className="size-9 [&_svg]:size-[18px]"
              onClick={async () => {
                await api.regenerate(message.id)
                await onChanged()
              }}
            >
              <RotateCcw strokeWidth={1.5} />
            </Button>
          </Tooltip>
        ) : null}
        <SiblingSwitcher m={message} onChanged={onChanged} />
      </div>
    </article>
  )
}

export function Message({
  message,
  canControl,
  canWrite,
  onChanged,
}: {
  message: MessageDto
  canControl: boolean
  canWrite: boolean
  onChanged: () => Promise<unknown>
}) {
  if (message.role === 'user')
    return <UserBubble m={message} canWrite={canWrite} onChanged={onChanged} />
  if (message.run && !isTerminalRunStatus(message.run.status)) {
    return (
      <LiveAssistant
        key={message.id}
        message={message}
        canControl={canControl}
        canWrite={canWrite}
      />
    )
  }
  return <DoneAssistant message={message} canWrite={canWrite} onChanged={onChanged} />
}
