import { cn } from './cn.ts'

/** The Query Agent "Q" tile. Size it with className (e.g. `size-7 rounded-lg text-sm`). */
export function BrandMark({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'flex size-[22px] shrink-0 items-center justify-center rounded-md bg-fg text-xs font-semibold text-canvas',
        className,
      )}
    >
      Q
    </div>
  )
}
