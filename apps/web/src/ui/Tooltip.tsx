import { Tooltip as T } from '@base-ui/react/tooltip'
import type { ReactElement } from 'react'

/** Small label on hover/focus; wraps an existing element via Base UI's render prop. */
export function Tooltip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <T.Root>
      <T.Trigger render={children} />
      <T.Portal>
        <T.Positioner sideOffset={6}>
          <T.Popup className="rounded-md bg-control px-2 py-1 text-xs text-fg shadow-lg">
            {label}
          </T.Popup>
        </T.Positioner>
      </T.Portal>
    </T.Root>
  )
}
