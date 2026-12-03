import { useQuery } from '@tanstack/react-query'
import { ArrowUp, ChartColumn, Database, Square } from 'lucide-react'
import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import { api, queryKeys } from '../../lib/api.ts'
import { Button } from '../../ui/Button.tsx'
import { cn } from '../../ui/cn.ts'

/** Slash commands: skills the agent runs only when asked. */
const COMMANDS = [
  { name: '/chart', hint: 'Draw a chart from the query result', icon: ChartColumn },
] as const

/**
 * Message box. Enter sends, Shift+Enter adds a line. While a run is active it still sends: the
 * message waits behind the run (decision 11).
 */
export function Composer({
  onSend,
  placeholder = 'Reply…',
  large,
  value,
  onValueChange,
  autoFocus,
  onStop,
}: {
  onSend: (text: string) => Promise<void>
  /** While a run is active: an empty box turns Send into Stop (typing still queues a message). */
  onStop?: () => Promise<void>
  placeholder?: string
  large?: boolean
  value?: string
  onValueChange?: (v: string) => void
  autoFocus?: boolean
}) {
  const [stopping, setStopping] = useState(false)
  const [own, setOwn] = useState('')
  const text = value ?? own
  const setText = onValueChange ?? setOwn
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)
  const ds = useQuery({ queryKey: queryKeys.dataSources, queryFn: api.dataSources })

  useEffect(() => {
    if (autoFocus) ref.current?.focus()
  }, [autoFocus])

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure whenever the text changes
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`
  }, [text])

  // The menu opens while the message is just a slash word, e.g. "/" or "/ch".
  const slash = /^\/\w*$/.test(text) ? text.toLowerCase() : null
  const matches = slash === null ? [] : COMMANDS.filter((c) => c.name.startsWith(slash))
  const [picked, setPicked] = useState(0)
  const menuOpen = matches.length > 0
  const choose = (name: string) => {
    setText(`${name} `)
    ref.current?.focus()
  }
  const usedCommand = COMMANDS.find((c) => new RegExp(`(^|\\s)\\${c.name}\\b`).test(text))

  const canSend = text.trim().length > 0 && !busy
  async function send() {
    if (!canSend) return
    const t = text.trim()
    setBusy(true)
    try {
      await onSend(t)
      setText('')
    } finally {
      setBusy(false)
      ref.current?.focus()
    }
  }
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (menuOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setPicked((i) => (i + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length)
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        const c = matches[picked] ?? matches[0]
        if (c) choose(c.name)
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void send()
    }
  }

  return (
    <div
      className={cn(
        'relative flex flex-col rounded-composer border border-control bg-raised transition-colors focus-within:border-line-focus',
        large && 'shadow-[0_10px_40px_rgba(0,0,0,0.35)]',
      )}
    >
      {menuOpen ? (
        <div
          role="listbox"
          aria-label="Commands"
          className="absolute right-0 bottom-full left-0 mb-2 rounded-xl border border-line-strong bg-hover p-1 shadow-2xl"
        >
          {matches.map((c, i) => (
            <button
              key={c.name}
              type="button"
              role="option"
              aria-selected={i === picked}
              onMouseEnter={() => setPicked(i)}
              onMouseDown={(e) => {
                e.preventDefault()
                choose(c.name)
              }}
              className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-ui aria-selected:bg-highlight"
            >
              <c.icon size={16} strokeWidth={1.5} className="text-accent" aria-hidden="true" />
              <span className="text-fg">{c.name}</span>
              <span className="text-fg-3">{c.hint}</span>
            </button>
          ))}
        </div>
      ) : null}
      <textarea
        ref={ref}
        aria-label="Message"
        rows={large ? 3 : 2}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        className={cn(
          'resize-none bg-transparent px-5 pt-4 pb-1 leading-normal text-fg outline-none placeholder:text-fg-4',
          large ? 'min-h-[72px] text-[15px]' : 'min-h-11 text-sm',
        )}
      />
      <div className="flex items-center gap-1 px-2.5 pt-2 pb-2.5">
        {ds.data?.items[0] ? (
          <span className="flex h-8 items-center gap-1.5 px-2.5 text-ui text-fg-2">
            <Database size={15} strokeWidth={1.5} aria-hidden="true" />
            {ds.data.items[0].name}
          </span>
        ) : null}
        {usedCommand ? (
          <span className="flex h-7 items-center gap-1.5 rounded-full border border-line-strong px-2.5 text-xs text-fg-2">
            <usedCommand.icon
              size={13}
              strokeWidth={1.5}
              className="text-accent"
              aria-hidden="true"
            />
            Chart
          </span>
        ) : null}
        {onStop && !text.trim() ? (
          <Button
            variant="send"
            className="ml-auto"
            aria-label="Stop"
            disabled={stopping}
            onClick={async () => {
              setStopping(true)
              await onStop().catch(() => setStopping(false))
            }}
          >
            <Square size={12} strokeWidth={0} fill="currentColor" aria-hidden="true" />
          </Button>
        ) : (
          <Button
            variant="send"
            className="ml-auto"
            aria-label="Send"
            disabled={!canSend}
            onClick={() => void send()}
          >
            <ArrowUp size={16} strokeWidth={2} aria-hidden="true" />
          </Button>
        )}
      </div>
    </div>
  )
}
