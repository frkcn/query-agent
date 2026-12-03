import type { RunStatus } from '@qa/contracts'
import { cn } from './cn.ts'

type Kind = 'working' | 'approval' | 'queued' | 'done' | 'stopped' | 'failed'

export function statusKind(s: RunStatus | 'unknown'): Kind {
  switch (s) {
    case 'running':
    case 'cancelling':
    case 'unknown':
      return 'working'
    case 'awaiting_approval':
      return 'approval'
    case 'queued':
    case 'waiting':
      return 'queued'
    case 'completed':
      return 'done'
    case 'failed':
      return 'failed'
    default:
      return 'stopped'
  }
}

export function defaultLabel(s: RunStatus | 'unknown'): string {
  switch (s) {
    case 'cancelling':
      return 'Stopping'
    case 'awaiting_approval':
      return 'Needs approval'
    case 'queued':
      return 'Queued'
    case 'waiting':
      return 'Waiting'
    case 'completed':
      return 'Done'
    case 'failed':
      return 'Failed'
    case 'cancelled':
      return 'Stopped'
    case 'timed_out':
      return 'Timed out'
    default:
      return 'Working'
  }
}

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-block size-2 shrink-0 animate-spin rounded-full border-[1.25px] border-line-focus border-t-accent',
        className,
      )}
    />
  )
}

const DOT: Record<Exclude<Kind, 'working'>, string> = {
  approval: 'bg-accent',
  queued: 'border border-fg-4',
  done: 'bg-ok',
  stopped: 'bg-fg-4',
  failed: 'bg-danger',
}

/** One-line status: spinner + shimmering label while working, a quiet dot otherwise. */
export function RunStatusLine({
  status,
  label,
  timer,
  className,
}: {
  status: RunStatus | 'unknown'
  label?: string | null
  timer?: string
  className?: string
}) {
  const kind = statusKind(status)
  const text = label ?? defaultLabel(status)
  return (
    <span className={cn('flex min-w-0 items-center gap-1.5 text-xs tabular-nums', className)}>
      {kind === 'working' ? (
        <Spinner />
      ) : (
        <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', DOT[kind])} />
      )}
      <span
        className={cn(
          'truncate',
          kind === 'working' && 'shimmer',
          kind === 'approval' && 'text-accent',
          kind !== 'working' && kind !== 'approval' && 'text-fg-3',
        )}
      >
        {text}
      </span>
      {timer ? <span className="ml-auto pl-2 text-fg-4">{timer}</span> : null}
    </span>
  )
}
