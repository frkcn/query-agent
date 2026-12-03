import { Dialog } from '@base-ui/react/dialog'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { MessageSquare, Search } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { api, queryKeys } from '../../lib/api.ts'
import { cn } from '../../ui/cn.ts'
import { dialogBackdrop, dialogPopup } from '../../ui/dialog.ts'
import { Kbd } from '../../ui/Kbd.tsx'
import { RunStatusLine } from '../../ui/RunStatus.tsx'

/** Renders ts_headline output as text: <mark> pairs become highlights, nothing is parsed as HTML. */
function Snippet({ text }: { text: string }) {
  const pieces = text.split(/(<mark>[\s\S]*?<\/mark>)/g)
  return (
    <span className="truncate text-xs text-fg-3">
      {pieces.map((p, i) =>
        p.startsWith('<mark>') ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: static split of one string
          <mark key={i} className="bg-transparent text-fg">
            {p.slice(6, -7)}
          </mark>
        ) : (
          p
        ),
      )}
    </span>
  )
}

/** ⌘K: recent chats; typing searches titles and message text on the server. */
export function SearchDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
}) {
  const navigate = useNavigate()
  const [q, setQ] = useState('')
  const chats = useQuery({
    queryKey: queryKeys.conversations,
    queryFn: api.conversations,
    enabled: open,
  })
  const [debounced, setDebounced] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 200)
    return () => clearTimeout(t)
  }, [q])
  const hits = useQuery({
    queryKey: ['search', debounced],
    queryFn: () => api.search(debounced),
    enabled: open && debounced.length > 0,
  })
  const items = useMemo(() => {
    if (!debounced) {
      return (chats.data?.items ?? []).slice(0, 8).map((c) => ({
        id: c.id,
        title: c.title,
        snippet: null as string | null,
        status: c.activeRunStatus,
      }))
    }
    return (hits.data?.items ?? []).map((h) => ({
      id: h.conversationId,
      title: h.title,
      snippet: h.snippet,
      status: null,
    }))
  }, [chats.data, hits.data, debounced])
  const [active, setActive] = useState(0)

  function go(id: string) {
    onOpenChange(false)
    setQ('')
    void navigate({ to: '/c/$conversationId', params: { conversationId: id } })
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className={dialogBackdrop} />
        <Dialog.Popup
          className={cn(dialogPopup, 'top-30 w-[min(600px,calc(100%-32px))] overflow-hidden')}
        >
          <Dialog.Title className="sr-only">Search chats</Dialog.Title>
          <div className="flex items-center gap-2.5 border-b border-highlight px-4 py-3.5">
            <Search size={16} strokeWidth={1.5} className="text-fg-3" aria-hidden="true" />
            <input
              aria-label="Search chats"
              placeholder="Search chats"
              value={q}
              onChange={(e) => {
                setQ(e.target.value)
                setActive(0)
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') setActive((a) => Math.min(a + 1, items.length - 1))
                if (e.key === 'ArrowUp') setActive((a) => Math.max(a - 1, 0))
                if (e.key === 'Enter' && items[active]) go(items[active].id)
              }}
              className="min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-fg-4"
            />
            <Kbd>Esc</Kbd>
          </div>
          <div className="max-h-[420px] overflow-auto p-1.5" role="listbox" aria-label="Chats">
            {items.length === 0 ? (
              <p className="m-0 px-2.5 py-7 text-center text-fg-3">
                {hits.isFetching ? 'Searching…' : `No chats match “${q}”`}
              </p>
            ) : (
              items.map((c, i) => (
                <button
                  type="button"
                  role="option"
                  aria-selected={i === active}
                  key={c.id}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => go(c.id)}
                  className="flex w-full cursor-pointer items-center gap-3 rounded-[10px] px-2.5 py-2.5 text-left aria-selected:bg-hover"
                >
                  <MessageSquare
                    size={15}
                    strokeWidth={1.5}
                    className="text-fg-3"
                    aria-hidden="true"
                  />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate">{c.title}</span>
                    {c.snippet ? <Snippet text={c.snippet} /> : null}
                  </span>
                  {c.status ? <RunStatusLine status={c.status} /> : null}
                </button>
              ))
            )}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
