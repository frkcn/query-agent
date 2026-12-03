import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { Folder, Sparkle, X } from 'lucide-react'
import { useState } from 'react'
import { api, type Me, queryKeys } from '../../lib/api.ts'
import { Composer } from './Composer.tsx'

const SUGGESTIONS: [string, string][] = [
  ['Revenue by month', 'Revenue by month for the last year'],
  ['Revenue chart', '/chart Revenue by month for the last year'],
  ['Explain churn drivers', 'Explain what drives churn in the September cohort'],
  ['Top customers', 'Top customers with their emails'],
]

function greeting(name: string): string {
  const h = new Date().getHours()
  const part =
    h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
  return `${part}, ${name.split(' ')[0]}`
}

/**
 * New chat: greeting and composer centered both ways, starter prompts below. Nothing is created
 * until the first send, so opening it (or a project's +) repeatedly never leaves empty chats.
 */
export function HomePage({ me, projectId }: { me: Me; projectId?: string }) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [draft, setDraft] = useState('')
  const readOnly = me.role === 'viewer'
  const projects = useQuery({
    queryKey: queryKeys.projects,
    queryFn: api.projects,
    enabled: !!projectId,
  })
  const project = projects.data?.items.find((p) => p.id === projectId)

  async function start(text: string) {
    const c = await api.createConversation(projectId)
    await api.send(c.id, text)
    void qc.invalidateQueries({ queryKey: queryKeys.conversations })
    // Load the chat before opening it, so it appears complete instead of flashing empty.
    await Promise.all([
      qc.prefetchQuery({
        queryKey: queryKeys.conversation(c.id),
        queryFn: () => api.conversation(c.id),
      }),
      qc.prefetchQuery({ queryKey: queryKeys.messages(c.id), queryFn: () => api.messages(c.id) }),
    ])
    await navigate({ to: '/c/$conversationId', params: { conversationId: c.id } })
  }

  return (
    <main className="flex flex-1 flex-col items-center justify-center px-4 pt-12 pb-30">
      <div className="flex w-full max-w-[680px] flex-col gap-7">
        <div className="flex items-center justify-center gap-3">
          <Sparkle size={26} strokeWidth={1.5} className="text-accent" aria-hidden="true" />
          <h1 className="m-0 text-center text-3xl font-normal tracking-[-0.02em]">
            {readOnly ? `Welcome, ${me.user.name.split(' ')[0]}` : greeting(me.user.name)}
          </h1>
        </div>
        {readOnly ? (
          <p className="text-center text-fg-3">
            You have read-only access. Chats shared with your organization appear in search.
          </p>
        ) : (
          <>
            {project ? (
              <div className="-mb-4 flex items-center gap-1.5 px-1 text-ui text-fg-3">
                <Folder size={14} strokeWidth={1.5} aria-hidden="true" />
                <span>
                  New chat in <span className="text-fg-2">{project.name}</span>
                </span>
                <Link
                  to="/"
                  aria-label="Start outside the project"
                  className="ml-0.5 flex size-5 items-center justify-center rounded hover:bg-hover hover:text-fg"
                >
                  <X size={13} strokeWidth={1.5} />
                </Link>
              </div>
            ) : null}
            <Composer
              large
              autoFocus
              placeholder="Ask anything about your data…"
              value={draft}
              onValueChange={setDraft}
              onSend={start}
            />
            <div className="flex flex-wrap justify-center gap-2">
              {SUGGESTIONS.map(([label, text]) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => setDraft(text)}
                  className="cursor-pointer rounded-full border border-highlight px-3.5 py-[7px] text-ui text-fg-2 transition-colors hover:border-line-strong hover:bg-row hover:text-fg"
                >
                  {label}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </main>
  )
}
