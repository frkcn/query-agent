import { QueryClient } from '@tanstack/react-query'
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  redirect,
} from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { LoginPage } from './features/auth/LoginPage.tsx'
import { ConversationPage } from './features/chat/ConversationPage.tsx'
import { HomePage } from './features/chat/HomePage.tsx'
import { ChatsPage } from './features/chats/ChatsPage.tsx'
import { ConnectorsPage } from './features/connectors/ConnectorsPage.tsx'
import { NotFoundPage } from './features/notfound/NotFoundPage.tsx'
import { SearchDialog } from './features/search/SearchDialog.tsx'
import { ResizeHandle, useSidebarWidth } from './features/sidebar/ResizeHandle.tsx'
import { Sidebar } from './features/sidebar/Sidebar.tsx'
import { ApiRequestError, api, queryKeys } from './lib/api.ts'

export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: 5_000 } },
})

const rootRoute = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: () => <Outlet />,
  notFoundComponent: () => <NotFoundPage />,
})

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  component: () => <LoginPage onSignedIn={() => queryClient.clear()} />,
})

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  beforeLoad: async ({ context }) => {
    try {
      const me = await context.queryClient.ensureQueryData({
        queryKey: queryKeys.me,
        queryFn: api.me,
      })
      return { me }
    } catch (e) {
      if (e instanceof ApiRequestError && e.status === 401) throw redirect({ to: '/login' })
      throw e
    }
  },
  component: AppLayout,
})

function AppLayout() {
  const { me } = appRoute.useRouteContext()
  const [searchOpen, setSearchOpen] = useState(false)
  const [sidebarWidth, setSidebarWidth] = useSidebarWidth()
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSearchOpen((o) => !o)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <div className="flex h-full bg-surface">
      <Sidebar me={me} onSearch={() => setSearchOpen(true)} width={sidebarWidth} />
      <ResizeHandle width={sidebarWidth} onChange={setSidebarWidth} />
      <Outlet />
      <SearchDialog open={searchOpen} onOpenChange={setSearchOpen} />
    </div>
  )
}

const indexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/',
  validateSearch: (s: Record<string, unknown>): { project?: string } =>
    typeof s.project === 'string' ? { project: s.project } : {},
  component: function Index() {
    const { project } = indexRoute.useSearch()
    // Not keyed by project: leaving the project (its X) keeps the draft.
    return <HomePage me={appRoute.useRouteContext().me} projectId={project} />
  },
})

const conversationRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/c/$conversationId',
  component: function Conversation() {
    const { conversationId } = conversationRoute.useParams()
    return (
      <ConversationPage
        key={conversationId}
        me={appRoute.useRouteContext().me}
        conversationId={conversationId}
      />
    )
  },
})

const chatsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/chats',
  validateSearch: (s: Record<string, unknown>): { project?: string } =>
    typeof s.project === 'string' ? { project: s.project } : {},
  component: function Chats() {
    const { project } = chatsRoute.useSearch()
    return <ChatsPage key={project ?? 'all'} projectId={project} />
  },
})

const connectorsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/connectors',
  component: ConnectorsPage,
})

const routeTree = rootRoute.addChildren([
  loginRoute,
  appRoute.addChildren([indexRoute, conversationRoute, chatsRoute, connectorsRoute]),
])

export const router = createRouter({ routeTree, context: { queryClient } })

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
