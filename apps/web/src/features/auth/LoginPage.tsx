import { useNavigate } from '@tanstack/react-router'
import { type FormEvent, useState } from 'react'
import { authClient } from '../../lib/auth-client.ts'
import { BrandMark } from '../../ui/BrandMark.tsx'
import { Button } from '../../ui/Button.tsx'
import { Watercolor } from './Watercolor.tsx'

const input =
  'h-10 rounded-xl border border-line-strong bg-raised px-3.5 text-sm outline-none transition-colors placeholder:text-fg-4 focus:border-line-bright'

/** Sign-in: a calm dark column with the form, a slow watercolor beside it. */
export function LoginPage({ onSignedIn }: { onSignedIn: () => void }) {
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const f = new FormData(e.currentTarget)
    const res = await authClient.signIn.email({
      email: String(f.get('email')),
      password: String(f.get('password')),
    })
    setBusy(false)
    if (res.error) setError(res.error.message ?? 'Sign-in failed')
    else {
      onSignedIn()
      await navigate({ to: '/' })
    }
  }

  return (
    <main className="flex min-h-full items-center justify-center bg-canvas px-6 py-10">
      <div className="grid w-full max-w-[1360px] items-center gap-16 lg:grid-cols-2">
        {/* One 400px column: brand, headline and form share the same edges. */}
        <section className="mx-auto flex w-full max-w-[400px] flex-col gap-8">
          <header className="flex flex-col gap-5">
            <div className="flex items-center gap-2.5">
              <BrandMark className="size-7 rounded-lg text-sm" />
              <span className="text-sm font-medium text-fg-2">Query Agent</span>
            </div>
            <div className="flex flex-col gap-3">
              <h1 className="m-0 text-[62px] leading-[1.02] font-light tracking-[-0.035em]">
                Clear answers,
                <br />
                calmly found.
              </h1>
              <p className="m-0 text-[19px] leading-7 text-fg-2">
                Ask your warehouse in plain words.
                <br />
                Read-only, checked, and yours to stop.
              </p>
            </div>
          </header>

          <form
            onSubmit={onSubmit}
            className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-5"
          >
            <label className="sr-only" htmlFor="login-email">
              Email
            </label>
            <input
              id="login-email"
              name="email"
              type="email"
              autoComplete="username"
              placeholder="Email"
              defaultValue={__DEMO_LOGIN__?.email}
              required
              className={input}
            />
            <label className="sr-only" htmlFor="login-password">
              Password
            </label>
            <input
              id="login-password"
              name="password"
              type="password"
              autoComplete="current-password"
              placeholder="Password"
              defaultValue={__DEMO_LOGIN__?.password}
              required
              className={input}
            />
            <Button
              variant="primary"
              type="submit"
              className="mt-1 h-10 rounded-xl text-sm"
              disabled={busy}
            >
              {busy ? 'Signing in…' : 'Sign in'}
            </Button>
            {error ? (
              <p role="alert" className="m-0 text-center text-ui text-danger">
                {error}
              </p>
            ) : null}
          </form>
          <p className="m-0 text-xs text-fg-4">
            Accounts are created by your organization's admin.
          </p>
        </section>

        <div className="hidden justify-center lg:flex">
          <Watercolor className="aspect-[4/5] h-[min(82vh,890px)] max-w-full rounded-[18px]" />
        </div>
      </div>
    </main>
  )
}
