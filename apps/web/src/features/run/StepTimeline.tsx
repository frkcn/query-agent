import { Collapsible } from '@base-ui/react/collapsible'
import type { MessagePart, StepPart, ToolCallPart } from '@qa/contracts'
import { ChevronRight } from 'lucide-react'
import { Markdown } from '../../lib/markdown.tsx'
import { cn } from '../../ui/cn.ts'
import { formatElapsed } from '../../ui/useNow.ts'

const AGENT_NAMES: Record<string, string> = {
  planner: 'Planner',
  schema_scout: 'Schema scout',
  sql_analyst: 'SQL analyst',
  chart_builder: 'Chart builder',
}
export const agentName = (a: string) => AGENT_NAMES[a] ?? a

function Dot({ state }: { state: 'running' | 'ok' | 'error' | 'waiting' }) {
  if (state === 'running') {
    return (
      <span
        aria-hidden="true"
        className="absolute top-[5px] left-0 size-2 animate-spin rounded-full border-[1.25px] border-line-focus border-t-accent"
      />
    )
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        'absolute top-[5px] left-0 size-2 rounded-full',
        state === 'ok' && 'bg-fg-4',
        state === 'error' && 'bg-danger',
        state === 'waiting' && 'border border-line-focus',
      )}
    />
  )
}

const TOOL_LABEL: Partial<Record<ToolCallPart['status'], string>> = {
  requested: 'Checking query',
  awaiting_approval: 'Needs approval',
  running: 'Running query',
  failed: 'Query failed',
  cancelled: 'Query stopped',
  rejected: 'Query declined',
}

function toolSummary(t: ToolCallPart): string {
  if (t.status === 'succeeded') {
    return `${t.purpose} · ${(t.rowCount ?? 0).toLocaleString()} rows${t.truncated ? ' (truncated)' : ''}`
  }
  if (t.status === 'running' && t.elapsedMs) return `Running query · ${formatElapsed(t.elapsedMs)}`
  if (t.error) return `${TOOL_LABEL[t.status] ?? t.status}: ${t.error.code}`
  return TOOL_LABEL[t.status] ?? t.status
}

/** One SQL call under its step: summary line, expands to the query and a small preview. */
function ToolCallRow({ t }: { t: ToolCallPart }) {
  return (
    <Collapsible.Root className="mt-1.5">
      <Collapsible.Trigger className="group flex cursor-pointer items-center gap-1.5 text-xs text-fg-3 hover:text-fg [&[data-panel-open]>svg]:rotate-90">
        <ChevronRight
          size={12}
          strokeWidth={2}
          className="transition-transform"
          aria-hidden="true"
        />
        <span
          className={cn(
            t.status === 'running' && 'shimmer',
            t.status === 'awaiting_approval' && 'text-accent',
          )}
        >
          {toolSummary(t)}
        </span>
      </Collapsible.Trigger>
      {t.status === 'running' ? (
        <div className="mt-2 h-0.5 w-56 overflow-hidden rounded-full bg-line" aria-hidden="true">
          <div className="h-full w-1/3 animate-slide rounded-full bg-accent" />
        </div>
      ) : null}
      <Collapsible.Panel className="mt-2 flex flex-col gap-2">
        <Markdown text={`\`\`\`sql\n${t.sql}\n\`\`\``} />
        {t.columns && t.preview && t.preview.length > 0 ? (
          <div className="max-h-64 overflow-auto rounded-lg border border-line">
            <table className="w-full border-collapse text-xs tabular-nums">
              <thead className="sticky top-0 bg-raised text-fg-3">
                <tr>
                  {t.columns.map((c) => (
                    <th key={c.name} className="px-2.5 py-1.5 text-left font-medium">
                      {c.name}
                      {c.masked ? <span className="ml-1 text-fg-4">(masked)</span> : null}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {t.preview.map((row, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: preview rows have no identity
                  <tr key={i} className="border-t border-line">
                    {row.map((v, j) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: cells are positional
                      <td key={j} className="px-2.5 py-1.5 text-fg-2">
                        {v === null ? '—' : String(v)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </Collapsible.Panel>
    </Collapsible.Root>
  )
}

type Item = { step: StepPart; tools: ToolCallPart[] } | { step: null; tools: ToolCallPart[] }

function group(parts: MessagePart[]): Item[] {
  const items: Item[] = []
  const byStep = new Map<string, Item>()
  for (const p of parts) {
    if (p.type === 'step') {
      const item = { step: p, tools: [] as ToolCallPart[] }
      byStep.set(p.stepId, item)
      items.push(item)
    } else if (p.type === 'tool_call') {
      const owner = p.stepId ? byStep.get(p.stepId) : undefined
      if (owner) owner.tools.push(p)
      else items.push({ step: null, tools: [p] })
    }
  }
  return items
}

/** Sub-agent steps as a hairline timeline: one dot per step, SQL calls nested under theirs. */
export function StepTimeline({ parts, live }: { parts: MessagePart[]; live?: boolean }) {
  const items = group(parts)
  if (items.length === 0) return null
  return (
    <ol className="m-0 list-none p-0 text-ui" data-testid="steps">
      {items.map((it, i) => {
        const state = it.step
          ? it.step.status === 'running' && !live
            ? 'ok'
            : it.step.status
          : it.tools.some((t) => t.status === 'running')
            ? 'running'
            : 'ok'
        return (
          <li
            key={it.step?.stepId ?? it.tools[0]?.toolCallId ?? i}
            data-step-status={state}
            className="relative pb-3.5 pl-[22px] before:absolute before:top-[15px] before:bottom-px before:left-[3.25px] before:w-[1.5px] before:bg-line-bright last:pb-0 last:before:hidden"
          >
            <Dot state={state} />
            {it.step ? (
              <div className="flex flex-wrap gap-x-2">
                <span className={state === 'running' ? 'text-fg' : 'text-fg-dim'}>
                  {agentName(it.step.agent)}
                </span>
                <span className={cn('text-fg-3', state === 'running' && 'shimmer')}>
                  {it.step.summary ?? it.step.title}
                </span>
              </div>
            ) : null}
            {it.tools.map((t) => (
              <ToolCallRow key={t.toolCallId} t={t} />
            ))}
          </li>
        )
      })}
    </ol>
  )
}
