import { useState } from 'react'
import { cn } from './cn.ts'
import { pickBySeed } from './seed.ts'

/** Crops of public-domain Van Gogh portraits in public/avatars (sources in CREDITS.md there). */
const PORTRAITS = 10

function initials(name: string): string {
  return name
    .split(' ')
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
}

/** A painted portrait chosen from the user's id; initials if the image cannot load. */
export function Avatar({
  seed,
  name,
  className,
}: {
  seed: string
  name: string
  className?: string
}) {
  const [failed, setFailed] = useState(false)
  const n = pickBySeed(seed, PORTRAITS)
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-full bg-control text-[10px] font-semibold text-fg-dim',
        className,
      )}
    >
      {failed ? (
        initials(name)
      ) : (
        <img
          src={`/avatars/${String(n + 1).padStart(2, '0')}.webp`}
          alt=""
          className="size-full object-cover"
          onError={() => setFailed(true)}
        />
      )}
    </span>
  )
}
