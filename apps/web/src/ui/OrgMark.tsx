import { cn } from './cn.ts'
import { pickBySeed } from './seed.ts'

/** Soft washes in the sign-in watercolor's pigments: paper light at the top-left, pigment below. */
const WASHES = [
  'from-paper to-wash-ochre',
  'from-paper to-wash-blue',
  'from-paper to-wash-rose',
  'from-paper to-wash-sage',
] as const

/** The org's initial on a small wash of one of the sign-in watercolor's pigments. */
export function OrgMark({
  seed,
  name,
  className,
}: {
  seed: string
  name: string
  className?: string
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex size-[22px] shrink-0 items-center justify-center rounded-md bg-radial-[at_28%_22%] from-0% to-80% text-xs leading-none font-semibold text-canvas',
        WASHES[pickBySeed(seed, WASHES.length)],
        className,
      )}
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
  )
}
