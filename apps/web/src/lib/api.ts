import type {
  ConversationDto,
  ConversationListItem,
  MessageDto,
  ProjectDto,
  SearchHit,
  SendMessageResponse,
} from '@qa/contracts'

export interface DataSource {
  id: string
  name: string
  kind: string
  status: string
  database: string
  tableAllowlist: string[]
  maskedColumns: string[]
  approvalRowThreshold: number
}

export interface QueryResultDto {
  id: string
  sql: string
  columns: { name: string; type: string; masked: boolean }[]
  preview: (string | number | boolean | null)[][]
  rowCount: number
  truncated: boolean
}

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: unknown,
  ) {
    super(message)
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await res.text()
  const json = text ? (JSON.parse(text) as unknown) : undefined
  if (!res.ok) {
    const err = (json as { error?: { code?: string; message?: string } } | undefined)?.error
    throw new ApiRequestError(
      res.status,
      err?.code ?? 'internal',
      err?.message ?? res.statusText,
      json,
    )
  }
  return json as T
}

const RETRY_DELAYS_MS = [500, 1000, 2000]

/**
 * For commands that carry an idempotency key (send, edit, regenerate). The caller creates the key
 * once and every retry reuses it, so when a response is lost on the network the request can be
 * sent again without creating a second message: the server recognizes the key and returns the
 * same run. Retries network errors and 5xx only; a 4xx (409 queue full, 422…) is final.
 */
async function withRetries<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn()
    } catch (e) {
      const retryable = !(e instanceof ApiRequestError) || e.status >= 500
      const wait = RETRY_DELAYS_MS[attempt]
      if (!retryable || wait === undefined) throw e
      await new Promise((r) => setTimeout(r, wait))
    }
  }
}

export interface Me {
  user: { id: string; name: string; email: string }
  org: { id: string; name: string; slug: string } | undefined
  role: 'viewer' | 'member' | 'admin' | 'owner'
}

export const api = {
  me: () => request<Me>('GET', '/me'),
  conversations: () =>
    request<{ items: ConversationListItem[]; nextCursor: string | null }>(
      'GET',
      '/conversations?limit=100',
    ),
  conversationsPage: (opts: { cursor?: string | null; projectId?: string }) => {
    const q = new URLSearchParams({ limit: '30' })
    if (opts.cursor) q.set('cursor', opts.cursor)
    if (opts.projectId) q.set('projectId', opts.projectId)
    return request<{ items: ConversationListItem[]; nextCursor: string | null }>(
      'GET',
      `/conversations?${q}`,
    )
  },
  search: (q: string) =>
    request<{ items: SearchHit[] }>('GET', `/search?q=${encodeURIComponent(q)}`),
  deleteConversation: (id: string) => request<void>('DELETE', `/conversations/${id}`),
  restoreConversation: (id: string) =>
    request<ConversationDto>('POST', `/conversations/${id}/restore`),
  regenerate: (messageId: string) => {
    const clientRequestId = crypto.randomUUID()
    return withRetries(() =>
      request<{ runId: string }>('POST', `/messages/${messageId}/regenerate`, { clientRequestId }),
    )
  },
  editMessage: (messageId: string, text: string) => {
    const clientMessageId = crypto.randomUUID()
    return withRetries(() =>
      request<{ runId: string }>('POST', `/messages/${messageId}/edit`, { clientMessageId, text }),
    )
  },
  setActiveLeaf: (conversationId: string, messageId: string) =>
    request<{ activeLeafMessageId: string }>(
      'PUT',
      `/conversations/${conversationId}/active-leaf`,
      {
        messageId,
      },
    ),
  conversation: (id: string) => request<ConversationDto>('GET', `/conversations/${id}`),
  messages: (id: string) =>
    request<{ items: MessageDto[] }>('GET', `/conversations/${id}/messages`),
  createConversation: (projectId?: string) =>
    request<ConversationDto>('POST', '/conversations', projectId ? { projectId } : {}),
  updateConversation: (
    id: string,
    patch: { title?: string; projectId?: string | null; visibility?: 'private' | 'org' },
  ) => request<ConversationDto>('PATCH', `/conversations/${id}`, patch),
  projects: () => request<{ items: ProjectDto[] }>('GET', '/projects'),
  createProject: (name: string) => request<ProjectDto>('POST', '/projects', { name }),
  cancel: (runId: string) => request<{ status: string }>('POST', `/runs/${runId}/cancel`),
  decideApproval: (approvalId: string, decision: 'approve' | 'reject', reason?: string) =>
    request<{ status: string }>('POST', `/approvals/${approvalId}`, {
      decision,
      ...(reason ? { reason } : {}),
    }),
  dataSources: () => request<{ items: DataSource[] }>('GET', '/data-sources'),
  testDataSource: (id: string) =>
    request<{ ok: boolean; error?: string }>('POST', `/data-sources/${id}/test`),
  queryResult: (id: string) => request<QueryResultDto>('GET', `/query-results/${id}`),
  send: (conversationId: string, text: string) => {
    const clientMessageId = crypto.randomUUID()
    return withRetries(() =>
      request<SendMessageResponse>('POST', `/conversations/${conversationId}/messages`, {
        clientMessageId,
        text,
      }),
    )
  },
}

export const queryKeys = {
  me: ['me'] as const,
  conversations: ['conversations'] as const,
  projects: ['projects'] as const,
  dataSources: ['data-sources'] as const,
  conversation: (id: string) => ['conversation', id] as const,
  messages: (id: string) => ['conversation', id, 'messages'] as const,
}
