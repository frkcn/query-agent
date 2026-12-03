import type { ConversationListItem } from '@qa/contracts'
import type { QueryClient } from '@tanstack/react-query'
import type { useNavigate } from '@tanstack/react-router'
import { api, queryKeys } from '../../lib/api.ts'
import { toasts } from '../../ui/Toasts.tsx'

type Navigate = ReturnType<typeof useNavigate>

function refresh(qc: QueryClient, id: string) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: queryKeys.conversations }),
    qc.invalidateQueries({ queryKey: queryKeys.conversation(id) }),
  ])
}

/** Renames a chat, showing the new title in the sidebar at once; the refetch confirms or reverts. */
export async function renameChat(qc: QueryClient, id: string, title: string) {
  qc.setQueryData<{ items: ConversationListItem[]; nextCursor: string | null }>(
    queryKeys.conversations,
    (d) => d && { ...d, items: d.items.map((x) => (x.id === id ? { ...x, title } : x)) },
  )
  try {
    await api.updateConversation(id, { title })
  } finally {
    void refresh(qc, id)
  }
}

/**
 * Soft-deletes a chat (its runs stop) and offers Undo for the server's restore window.
 * `leave`: the chat is open, so go home now and come back to it on Undo.
 */
export async function deleteChat(qc: QueryClient, navigate: Navigate, id: string, leave: boolean) {
  try {
    await api.deleteConversation(id)
  } catch (e) {
    toasts.add({ title: `Could not delete the chat: ${(e as Error).message}` })
    return
  }
  // Only the list: refetching the open chat now would flash its 404 before we leave it.
  void qc.invalidateQueries({ queryKey: queryKeys.conversations })
  if (leave) await navigate({ to: '/' })
  toasts.add({
    title: 'Chat deleted',
    timeout: 5000,
    actionProps: {
      children: 'Undo',
      onClick: async () => {
        try {
          await api.restoreConversation(id)
        } catch (e) {
          toasts.add({ title: `Could not restore the chat: ${(e as Error).message}` })
          return
        }
        await refresh(qc, id)
        if (leave) await navigate({ to: '/c/$conversationId', params: { conversationId: id } })
      },
    },
  })
}
