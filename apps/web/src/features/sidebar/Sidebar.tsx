import { Menu } from '@base-ui/react/menu'
import type { ConversationListItem, ProjectDto } from '@qa/contracts'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams, useRouterState } from '@tanstack/react-router'
import {
  Database,
  EllipsisVertical,
  Folder,
  FolderOpen,
  FolderPlus,
  LogOut,
  Pencil,
  Plus,
  Search,
  Trash2,
} from 'lucide-react'
import { memo, type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { api, type Me, queryKeys } from '../../lib/api.ts'
import { authClient } from '../../lib/auth-client.ts'
import { Avatar } from '../../ui/Avatar.tsx'
import { BrandMark } from '../../ui/BrandMark.tsx'
import { cn } from '../../ui/cn.ts'
import { Kbd } from '../../ui/Kbd.tsx'
import { menuItem, menuPopup } from '../../ui/menu.ts'
import { OrgMark } from '../../ui/OrgMark.tsx'
import { RunStatusLine } from '../../ui/RunStatus.tsx'
import { TextFieldDialog } from '../../ui/TextFieldDialog.tsx'
import { toasts } from '../../ui/Toasts.tsx'
import { formatElapsed, useNow } from '../../ui/useNow.ts'
import { deleteChat, renameChat } from '../chat/chatActions.ts'

const ICON = { size: 16, strokeWidth: 1.5 } as const

/** The sidebar shows the newest chats; "See more" opens the full list. */
const PER_PROJECT = 4
const MAX_PROJECTS = 5
const RECENTS = 20

function SeeMore({
  to,
  search,
  count,
}: {
  to: '/chats'
  search?: { project?: string }
  count: number
}) {
  return (
    <Link
      to={to}
      search={search ?? {}}
      className="block rounded-lg px-2 py-1 text-xs text-fg-3 hover:bg-row hover:text-fg"
    >
      See more{count > 0 ? ` (${count})` : ''}
    </Link>
  )
}

function NavRow({
  icon,
  children,
  active,
  onClick,
  to,
  trailing,
}: {
  icon: ReactNode
  children: ReactNode
  active?: boolean
  onClick?: () => void
  to?: '/' | '/connectors'
  trailing?: ReactNode
}) {
  const cls = cn(
    'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-[7px] text-ui text-fg-dim hover:bg-row [&_svg]:text-fg-3 hover:[&_svg]:text-fg',
    active && 'bg-hover text-white',
  )
  const body = (
    <>
      <span className="flex size-[18px] items-center justify-center">{icon}</span>
      <span className="flex-1 text-left">{children}</span>
      {trailing}
    </>
  )
  if (to) {
    return (
      <Link to={to} className={cls} aria-current={active ? 'page' : undefined}>
        {body}
      </Link>
    )
  }
  return (
    <button type="button" className={cls} onClick={onClick}>
      {body}
    </button>
  )
}

/** A live chat's status line. It owns the 1s timer, so only live rows re-render each tick. */
function LiveStatus({ c }: { c: ConversationListItem }) {
  const now = useNow(true)
  if (!c.activeRunStatus) return null
  return (
    <RunStatusLine
      status={c.activeRunStatus}
      label={c.activeRunStatus === 'running' ? (c.activeRunActivity ?? 'Working') : null}
      timer={
        c.activeRunStartedAt ? formatElapsed(now - Date.parse(c.activeRunStartedAt)) : undefined
      }
    />
  )
}

/**
 * A chat in the sidebar: title, a live status line while a run is active, and a ⋮ menu.
 * Memoized: the list's structural sharing keeps unchanged rows the same object across polls.
 */
const ChatItem = memo(function ChatItem({
  c,
  active,
  canWrite,
}: {
  c: ConversationListItem
  active: boolean
  canWrite: boolean
}) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const live = c.activeRunStatus !== null
  const [editing, setEditing] = useState(false)
  // Read by the menu as it closes: while renaming, focus belongs to the title input.
  const editingRef = useRef(false)

  // Blur is the one place an edit ends: Enter blurs, Escape restores the title and blurs.
  function commit(raw: string) {
    editingRef.current = false
    setEditing(false)
    const title = raw.trim()
    if (!title || title === c.title) return
    renameChat(qc, c.id, title).catch((e: Error) =>
      toasts.add({ title: `Could not rename the chat: ${e.message}` }),
    )
  }

  if (editing) {
    return (
      <form
        className="rounded-lg bg-hover px-2 py-1.5"
        onSubmit={(e) => {
          e.preventDefault()
          ;(e.currentTarget.elements[0] as HTMLInputElement).blur()
        }}
      >
        <label className="sr-only" htmlFor={`rename-${c.id}`}>
          Chat title
        </label>
        <input
          id={`rename-${c.id}`}
          // biome-ignore lint/a11y/noAutofocus: the field appears because the user chose Rename
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          defaultValue={c.title}
          maxLength={200}
          onBlur={(e) => commit(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault()
              e.currentTarget.value = c.title
              e.currentTarget.blur()
            }
          }}
          className="w-full bg-transparent text-ui text-white outline-none"
        />
      </form>
    )
  }

  return (
    <div className="group/chat relative">
      <Link
        to="/c/$conversationId"
        params={{ conversationId: c.id }}
        aria-current={active ? 'page' : undefined}
        className={cn(
          'flex flex-col gap-0.5 rounded-lg px-2 py-1.5 text-ui text-fg-dim hover:bg-row',
          active && 'bg-hover text-white hover:bg-hover',
          canWrite && 'group-hover/chat:bg-row group-hover/chat:pr-8',
          canWrite && active && 'group-hover/chat:bg-hover',
        )}
      >
        <span className="truncate">{c.title}</span>
        {live ? <LiveStatus c={c} /> : null}
      </Link>
      {canWrite ? (
        <Menu.Root>
          <Menu.Trigger
            aria-label={`Options for ${c.title}`}
            className="absolute top-1 right-1 flex size-6 cursor-pointer items-center justify-center rounded-md text-fg-3 opacity-0 group-hover/chat:opacity-100 hover:bg-control hover:text-fg focus-visible:opacity-100 data-popup-open:bg-control data-popup-open:text-fg data-popup-open:opacity-100"
          >
            <EllipsisVertical size={15} strokeWidth={1.5} />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner side="bottom" align="start" sideOffset={4}>
              <Menu.Popup
                finalFocus={() => !editingRef.current}
                className={`min-w-44 ${menuPopup}`}
              >
                <Menu.Item
                  className={menuItem}
                  onClick={() => {
                    editingRef.current = true
                    setEditing(true)
                  }}
                >
                  <Pencil size={14} strokeWidth={1.5} /> Rename
                </Menu.Item>
                <Menu.Item
                  className={cn(menuItem, 'text-danger')}
                  onClick={() => void deleteChat(qc, navigate, c.id, active)}
                >
                  <Trash2 size={14} strokeWidth={1.5} /> Delete
                </Menu.Item>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      ) : null}
    </div>
  )
})

/**
 * Whether a scroller has content hidden above and below, so the fixed header and footer can
 * draw a divider only when something is actually scrolled under them. `onScroll` also flags the
 * scroller as scrolling for a moment; CSS shows the scrollbar thumb then.
 */
function useScrollEdges() {
  const ref = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [edges, setEdges] = useState({ above: false, below: false })
  const measure = useCallback(() => {
    const el = ref.current
    if (!el) return
    const above = el.scrollTop > 0
    const below = el.scrollTop + el.clientHeight < el.scrollHeight - 1
    setEdges((e) => (e.above === above && e.below === below ? e : { above, below }))
  }, [])
  useEffect(() => {
    const el = ref.current
    if (!el) return
    // Size changes (window, sidebar width) and content changes (chats load, folders toggle).
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    const mo = new MutationObserver(measure)
    mo.observe(el, { childList: true, subtree: true })
    return () => {
      ro.disconnect()
      mo.disconnect()
    }
  }, [measure])
  function onScroll() {
    const el = ref.current
    if (!el) return
    el.dataset.scrolling = ''
    clearTimeout(timer.current)
    timer.current = setTimeout(() => delete el.dataset.scrolling, 900)
    measure()
  }
  return { ref, edges, onScroll }
}

/** Which projects are collapsed, remembered per browser. */
const COLLAPSED_KEY = 'qa.collapsedProjects'
function useCollapsedProjects() {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]') as string[])
    } catch {
      return new Set()
    }
  })
  function set(id: string, isCollapsed: boolean) {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (isCollapsed) next.add(id)
      else next.delete(id)
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]))
      } catch {}
      return next
    })
  }
  return [collapsed, set] as const
}

/** Hairline tree: a 1px rail with a soft curve into each child. */
function Tree({ children }: { children: ReactNode }) {
  return (
    <ul className="ml-[17px] list-none p-0 [&>li]:relative [&>li]:pl-4 [&>li]:before:absolute [&>li]:before:top-0 [&>li]:before:left-0 [&>li]:before:h-4 [&>li]:before:w-2.5 [&>li]:before:rounded-bl-lg [&>li]:before:border-b-[1.5px] [&>li]:before:border-l-[1.5px] [&>li]:before:border-line-bright [&>li]:after:absolute [&>li]:after:inset-y-0 [&>li]:after:left-0 [&>li]:after:border-l-[1.5px] [&>li]:after:border-line-bright [&>li:last-child]:after:hidden">
      {children}
    </ul>
  )
}

export function Sidebar({ me, onSearch, width }: { me: Me; onSearch: () => void; width: number }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const params = useParams({ strict: false }) as { conversationId?: string }
  const chats = useQuery({
    queryKey: queryKeys.conversations,
    queryFn: api.conversations,
    // Live statuses come from polling while anything is active (cheap, one query).
    refetchInterval: (q) =>
      q.state.data?.items.some((c) => c.activeRunStatus !== null) ? 2000 : false,
  })
  const projects = useQuery({ queryKey: queryKeys.projects, queryFn: api.projects })
  const path = useRouterState({ select: (st) => st.location.pathname })

  const byProject = new Map<string, ConversationListItem[]>()
  const recents: ConversationListItem[] = []
  for (const c of chats.data?.items ?? []) {
    if (!c.projectId) recents.push(c)
    else if (byProject.has(c.projectId)) byProject.get(c.projectId)?.push(c)
    else byProject.set(c.projectId, [c])
  }

  const canWrite = me.role !== 'viewer'
  const [collapsed, setCollapsed] = useCollapsedProjects()
  const [projectDialog, setProjectDialog] = useState(false)

  const scroller = useScrollEdges()

  // Like New chat: open an empty composer for the project; the chat is created on first send.
  function newChatIn(p: ProjectDto) {
    setCollapsed(p.id, false)
    void navigate({ to: '/', search: { project: p.id } })
  }

  return (
    <nav
      aria-label="Workspace"
      style={{ width }}
      className="flex h-full shrink-0 flex-col overflow-hidden bg-canvas px-2.5 pt-4 pb-2"
    >
      <div
        className={cn(
          '-mx-2.5 flex items-center gap-2.5 border-b border-transparent px-[18px] pt-1 pb-4 transition-colors',
          scroller.edges.above && 'border-line-strong',
        )}
      >
        {me.org ? <OrgMark seed={me.org.id} name={me.org.name} /> : <BrandMark />}
        <span className="text-sm font-semibold">{me.org?.name ?? 'Query Agent'}</span>
      </div>

      {/* Only the middle scrolls; its scrollbar shows while scrolling, then fades out. */}
      <div
        ref={scroller.ref}
        onScroll={scroller.onScroll}
        className="scroll-autohide -mx-2.5 flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-2.5"
      >
        <NavRow icon={<Plus {...ICON} />} to="/" active={path === '/'}>
          New chat
        </NavRow>
        <NavRow icon={<Search {...ICON} />} onClick={onSearch} trailing={<Kbd>⌘K</Kbd>}>
          Search
        </NavRow>
        <NavRow icon={<Database {...ICON} />} to="/connectors" active={path === '/connectors'}>
          Connectors
        </NavRow>

        <div className="flex items-center px-2 pt-5 pb-1.5 text-xs text-fg-3">
          <span className="flex-1">Projects</span>
          {canWrite ? (
            <button
              type="button"
              aria-label="New project"
              onClick={() => setProjectDialog(true)}
              className="cursor-pointer rounded p-0.5 hover:bg-hover hover:text-fg"
            >
              <FolderPlus size={14} strokeWidth={1.5} />
            </button>
          ) : null}
        </div>
        {/* The API lists newest first, so a project you just made is always in view. */}
        {(projects.data?.items ?? []).slice(0, MAX_PROJECTS).map((p: ProjectDto) => {
          const open = !collapsed.has(p.id)
          const inProject = byProject.get(p.id) ?? []
          return (
            <div key={p.id} className="mb-1">
              <div className="group/project relative">
                <button
                  type="button"
                  aria-expanded={open}
                  className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-[7px] text-ui text-fg group-hover/project:bg-row [&_svg]:text-fg-3"
                  onClick={() => setCollapsed(p.id, open)}
                >
                  <span className="flex size-[18px] items-center justify-center">
                    {open ? <FolderOpen {...ICON} /> : <Folder {...ICON} />}
                  </span>
                  <span className={cn('truncate', canWrite && 'group-hover/project:pr-6')}>
                    {p.name}
                  </span>
                </button>
                {canWrite ? (
                  <button
                    type="button"
                    aria-label={`New chat in ${p.name}`}
                    onClick={() => newChatIn(p)}
                    className="absolute top-1/2 right-1.5 flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-fg-3 opacity-0 group-hover/project:opacity-100 hover:bg-control hover:text-fg focus-visible:opacity-100"
                  >
                    <Plus size={15} strokeWidth={1.5} />
                  </button>
                ) : null}
              </div>
              {open && inProject.length ? (
                <Tree>
                  {inProject.slice(0, PER_PROJECT).map((c) => (
                    <li key={c.id}>
                      <ChatItem c={c} active={params.conversationId === c.id} canWrite={canWrite} />
                    </li>
                  ))}
                </Tree>
              ) : null}
              {open && inProject.length > PER_PROJECT ? (
                <div className="ml-[33px]">
                  <SeeMore
                    to="/chats"
                    search={{ project: p.id }}
                    count={inProject.length - PER_PROJECT}
                  />
                </div>
              ) : null}
            </div>
          )
        })}

        {recents.length ? (
          <>
            <div className="px-2 pt-5 pb-1.5 text-xs text-fg-3">Recents</div>
            {recents.slice(0, RECENTS).map((c) => (
              <ChatItem
                key={c.id}
                c={c}
                active={params.conversationId === c.id}
                canWrite={canWrite}
              />
            ))}
          </>
        ) : null}
        {/* Also the way to projects past MAX_PROJECTS, so it shows even with no recents. */}
        {recents.length > RECENTS || (projects.data?.items.length ?? 0) > MAX_PROJECTS ? (
          <SeeMore to="/chats" count={Math.max(0, recents.length - RECENTS)} />
        ) : null}
      </div>

      <div
        className={cn(
          '-mx-2.5 shrink-0 border-t border-transparent px-2.5 pt-1.5 transition-colors',
          scroller.edges.below && 'border-line-strong',
        )}
      >
        <Menu.Root>
          <Menu.Trigger className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-ui hover:bg-row">
            <Avatar seed={me.user.id} name={me.user.name} />
            <span className="flex-1 truncate text-left">{me.user.name}</span>
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner side="top" align="start" sideOffset={6}>
              <Menu.Popup className={`min-w-56 ${menuPopup}`}>
                <div className="px-2.5 py-2 text-xs text-fg-3">
                  {me.user.email} · {me.role}
                </div>
                <Menu.Item
                  className={menuItem}
                  onClick={async () => {
                    await authClient.signOut()
                    qc.clear()
                    await navigate({ to: '/login' })
                  }}
                >
                  <LogOut size={14} strokeWidth={1.5} /> Sign out
                </Menu.Item>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      </div>
      {projectDialog ? (
        <TextFieldDialog
          title="New project"
          description="Keep related chats together."
          label="Project name"
          placeholder="e.g. Retention Q4"
          maxLength={80}
          submitLabel="Create project"
          pendingLabel="Creating…"
          onSubmit={async (name) => {
            const p = await api.createProject(name)
            await qc.invalidateQueries({ queryKey: queryKeys.projects })
            setCollapsed(p.id, false)
          }}
          onClose={() => setProjectDialog(false)}
        />
      ) : null}
    </nav>
  )
}
