import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Folder, MessageSquare } from 'lucide-react'
import { api, queryKeys } from '../../lib/api.ts'
import { Button } from '../../ui/Button.tsx'
import { RunStatusLine } from '../../ui/RunStatus.tsx'

const ago = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
function relative(iso: string): string {
  const s = (Date.parse(iso) - Date.now()) / 1000
  if (s > -60) return 'just now'
  if (s > -3600) return ago.format(Math.round(s / 60), 'minute')
  if (s > -86_400) return ago.format(Math.round(s / 3600), 'hour')
  return ago.format(Math.round(s / 86_400), 'day')
}

/** Every chat (or one project's), newest first, loaded a page at a time. */
export function ChatsPage({ projectId }: { projectId?: string }) {
  const projects = useQuery({ queryKey: queryKeys.projects, queryFn: api.projects })
  const project = projects.data?.items.find((p) => p.id === projectId)
  const pages = useInfiniteQuery({
    queryKey: ['chats', projectId ?? 'all'],
    queryFn: ({ pageParam }) => api.conversationsPage({ cursor: pageParam, projectId }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  })
  const chats = pages.data?.pages.flatMap((p) => p.items) ?? []
  const projectName = new Map(projects.data?.items.map((p) => [p.id, p.name]))

  return (
    <main className="flex-1 overflow-y-auto px-6 pt-14 pb-10">
      <div className="mx-auto flex max-w-[760px] flex-col gap-6">
        <div className="flex flex-col gap-1.5">
          <h1 className="m-0 flex items-center gap-2 text-[22px] font-medium tracking-[-0.01em]">
            {project ? (
              <>
                <Folder size={20} strokeWidth={1.5} className="text-fg-3" aria-hidden="true" />
                {project.name}
              </>
            ) : (
              'Chats'
            )}
          </h1>
          <p className="m-0 text-ui text-fg-3">
            {project ? 'Chats in this project.' : 'All your chats, newest first.'}
          </p>
        </div>

        <ul className="m-0 list-none rounded-[14px] border border-line p-0">
          {chats.map((c, i) => (
            <li key={c.id} className={i === 0 ? '' : 'border-t border-line'}>
              <Link
                to="/c/$conversationId"
                params={{ conversationId: c.id }}
                className="flex items-center gap-3.5 px-4 py-3 hover:bg-row"
              >
                <MessageSquare
                  size={16}
                  strokeWidth={1.5}
                  className="shrink-0 text-fg-3"
                  aria-hidden="true"
                />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate">{c.title}</span>
                  <span className="truncate text-xs text-fg-3">
                    {c.projectId && !project
                      ? `${projectName.get(c.projectId) ?? 'Project'} · `
                      : ''}
                    {relative(c.updatedAt)}
                  </span>
                </span>
                {c.activeRunStatus ? <RunStatusLine status={c.activeRunStatus} /> : null}
              </Link>
            </li>
          ))}
          {chats.length === 0 && !pages.isLoading ? (
            <li className="px-4 py-8 text-center text-fg-3">No chats yet.</li>
          ) : null}
        </ul>

        {pages.hasNextPage ? (
          <Button
            variant="secondary"
            className="self-center"
            disabled={pages.isFetchingNextPage}
            onClick={() => void pages.fetchNextPage()}
          >
            {pages.isFetchingNextPage ? 'Loading…' : 'Load more'}
          </Button>
        ) : null}
      </div>
    </main>
  )
}
