import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import { api, queryKeys } from '../../lib/api.ts'
import { buttonClass } from '../../ui/Button.tsx'
import { cn } from '../../ui/cn.ts'
import { Watercolor } from '../auth/Watercolor.tsx'

/**
 * 404: the sign-in watercolor in a wide frame, with the numerals pressed into the wash.
 * Full-screen for unknown URLs; `embedded` fills the chat pane when a chat is missing.
 */
export function NotFoundPage({
  embedded = false,
  title = 'This page drifted off.',
  detail = 'The link may be old, or what it pointed to was moved or deleted.',
}: {
  embedded?: boolean
  title?: string
  detail?: string
}) {
  // Signed out (401) sends the way back to sign-in; no retries, it is only a hint.
  const me = useQuery({
    queryKey: queryKeys.me,
    queryFn: api.me,
    retry: false,
    enabled: !embedded,
  })
  const signedIn = embedded || me.isSuccess

  return (
    <main
      className={cn(
        'flex items-center justify-center bg-canvas px-4 py-10',
        embedded ? 'min-w-0 flex-1 bg-surface' : 'min-h-full',
      )}
    >
      <div className="flex w-full max-w-[640px] flex-col gap-8">
        <div className="relative overflow-hidden rounded-[18px]">
          <Watercolor className="block aspect-[16/10] w-full" />
          {/* Ink on wet paper: multiply lets the wash show through the strokes. */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 flex items-center justify-center text-[clamp(88px,24vw,196px)] leading-none font-extralight tracking-[-0.06em] text-canvas/80 mix-blend-multiply select-none"
          >
            404
          </span>
        </div>

        <div className="flex flex-col gap-5 px-1">
          <div className="flex flex-col gap-2">
            <h1 className="m-0 text-[28px] leading-tight font-light tracking-[-0.02em]">
              <span className="sr-only">404. </span>
              {title}
            </h1>
            <p className="m-0 text-[15px] leading-6 text-fg-2">{detail}</p>
          </div>
          <Link
            to={signedIn ? '/' : '/login'}
            className={buttonClass('primary', 'h-9 gap-2 self-start px-3.5')}
          >
            <ArrowLeft size={15} strokeWidth={1.5} aria-hidden="true" />
            {signedIn ? 'Back to chats' : 'Go to sign in'}
          </Link>
        </div>
      </div>
    </main>
  )
}
