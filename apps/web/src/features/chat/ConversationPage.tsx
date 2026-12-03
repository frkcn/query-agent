import { Menu } from '@base-ui/react/menu'
import { isTerminalRunStatus } from '@qa/contracts'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Ellipsis, Folder, Globe, Lock, Pencil, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { ApiRequestError, api, type Me, queryKeys } from '../../lib/api.ts'
import { Button } from '../../ui/Button.tsx'
import { menuItem as item, menuPopup } from '../../ui/menu.ts'
import { TextFieldDialog } from '../../ui/TextFieldDialog.tsx'
import { useStickToBottom } from '../../ui/useStickToBottom.ts'
import { NotFoundPage } from '../notfound/NotFoundPage.tsx'
import { Message } from '../run/Message.tsx'
import { Composer } from './Composer.tsx'
import { deleteChat, renameChat } from './chatActions.ts'

export function ConversationPage({ me, conversationId }: { me: Me; conversationId: string }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const conversation = useQuery({
    queryKey: queryKeys.conversation(conversationId),
    queryFn: () => api.conversation(conversationId),
  })
  const msgs = useQuery({
    queryKey: queryKeys.messages(conversationId),
    queryFn: () => api.messages(conversationId),
  })
  const projects = useQuery({ queryKey: queryKeys.projects, queryFn: api.projects })
  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: queryKeys.conversation(conversationId) }),
      qc.invalidateQueries({ queryKey: queryKeys.conversations }),
    ])
  const send = useMutation({
    mutationFn: (text: string) => api.send(conversationId, text),
    onSettled: refresh,
  })
  const update = useMutation({
    mutationFn: (patch: Parameters<typeof api.updateConversation>[1]) =>
      api.updateConversation(conversationId, patch),
    onSettled: refresh,
  })

  const [renaming, setRenaming] = useState(false)

  const c = conversation.data
  const isOwner = c?.ownerUserId === me.user.id
  const canWrite = isOwner && me.role !== 'viewer'
  // The run creator (= owner) or an admin who can see the chat may stop or approve.
  const canControl = isOwner || me.role === 'admin' || me.role === 'owner'

  // Follow the streaming answer while the reader is at the bottom; a new message re-pins.
  const { scrollRef, contentRef, repin } = useStickToBottom()
  const count = msgs.data?.items.length ?? 0
  // The run streaming in this chat, if any: the composer's Send turns into Stop for it.
  const activeRunId = msgs.data?.items.find(
    (m) => m.run && !isTerminalRunStatus(m.run.status),
  )?.runId
  useEffect(() => {
    if (count) repin()
  }, [count, repin])

  if (conversation.error instanceof ApiRequestError && conversation.error.status === 404) {
    return (
      <NotFoundPage
        embedded
        title="This chat isn't here."
        detail="It does not exist or is not shared with you."
      />
    )
  }

  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <header className="flex items-center gap-2 px-6 py-3">
        <h1 className="m-0 truncate text-sm font-medium text-fg-dim">{c?.title ?? ''}</h1>
        {c?.visibility === 'org' ? (
          <span className="flex items-center gap-1 text-xs text-fg-3">
            <Globe size={12} strokeWidth={1.5} aria-hidden="true" /> Shared
          </span>
        ) : null}
        {canWrite && c ? (
          <Menu.Root>
            <Menu.Trigger
              render={<Button variant="icon" className="ml-auto" aria-label="Chat options" />}
            >
              <Ellipsis size={16} strokeWidth={1.5} />
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner align="end" sideOffset={6}>
                <Menu.Popup className={`min-w-56 ${menuPopup}`}>
                  <Menu.Item className={item} onClick={() => setRenaming(true)}>
                    <Pencil size={14} strokeWidth={1.5} /> Rename
                  </Menu.Item>
                  <Menu.Item
                    className={item}
                    onClick={() =>
                      update.mutate({ visibility: c.visibility === 'org' ? 'private' : 'org' })
                    }
                  >
                    {c.visibility === 'org' ? (
                      <>
                        <Lock size={14} strokeWidth={1.5} /> Make private
                      </>
                    ) : (
                      <>
                        <Globe size={14} strokeWidth={1.5} /> Share with organization
                      </>
                    )}
                  </Menu.Item>
                  <Menu.Separator className="my-1 h-px bg-line-strong" />
                  <div className="px-2.5 pt-1 pb-1 text-xs text-fg-3">Move to project</div>
                  {projects.data?.items.map((p) => (
                    <Menu.Item
                      key={p.id}
                      className={item}
                      disabled={c.projectId === p.id}
                      onClick={() => update.mutate({ projectId: p.id })}
                    >
                      <Folder size={14} strokeWidth={1.5} /> {p.name}
                    </Menu.Item>
                  ))}
                  {c.projectId ? (
                    <Menu.Item className={item} onClick={() => update.mutate({ projectId: null })}>
                      Remove from project
                    </Menu.Item>
                  ) : null}
                  <Menu.Separator className="my-1 h-px bg-line-strong" />
                  <Menu.Item
                    className={`${item} text-danger`}
                    onClick={() => void deleteChat(qc, navigate, c.id, true)}
                  >
                    <Trash2 size={14} strokeWidth={1.5} /> Delete
                  </Menu.Item>
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
        ) : null}
      </header>
      {c && renaming ? (
        <TextFieldDialog
          title="Rename chat"
          label="Chat title"
          initial={c.title}
          maxLength={200}
          submitLabel="Save"
          pendingLabel="Saving…"
          onSubmit={(title) => renameChat(qc, c.id, title)}
          onClose={() => setRenaming(false)}
        />
      ) : null}

      <div
        ref={scrollRef}
        data-testid="chat-scroller"
        className="flex-1 overflow-y-auto px-6 pt-6 pb-3"
      >
        <div ref={contentRef} className="mx-auto flex max-w-[700px] flex-col gap-7">
          {msgs.data?.items.map((m) => (
            <Message
              key={`${m.id}:${m.run?.status ?? ''}`}
              message={m}
              canControl={canControl}
              canWrite={canWrite}
              onChanged={refresh}
            />
          ))}
        </div>
      </div>

      {canWrite ? (
        <div className="px-6 pt-3 pb-6">
          <div className="mx-auto max-w-[700px]">
            <Composer
              onSend={async (t) => void (await send.mutateAsync(t))}
              onStop={
                activeRunId
                  ? async () => {
                      await api.cancel(activeRunId)
                    }
                  : undefined
              }
            />
            {send.error ? (
              <p role="alert" className="mt-2 mb-0 text-xs text-danger">
                {send.error.message}
              </p>
            ) : null}
          </div>
        </div>
      ) : c ? (
        <p className="pb-6 text-center text-xs text-fg-3">Read-only: only the creator can reply.</p>
      ) : null}
    </main>
  )
}
