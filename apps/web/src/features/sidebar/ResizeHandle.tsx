import { type KeyboardEvent, type PointerEvent, useEffect, useState } from 'react'

const MIN = 220
const MAX = 420
const DEFAULT = 264
const KEY = 'qa.sidebarWidth'

function stored(): number {
  try {
    const v = Number(localStorage.getItem(KEY))
    return v >= MIN && v <= MAX ? v : DEFAULT
  } catch {
    return DEFAULT
  }
}

/** Sidebar width, remembered per browser. */
export function useSidebarWidth() {
  const [width, setWidth] = useState(stored)
  useEffect(() => {
    try {
      localStorage.setItem(KEY, String(width))
    } catch {
      // Storage may be unavailable (private mode); the width just isn't remembered.
    }
  }, [width])
  return [width, (w: number) => setWidth(Math.min(MAX, Math.max(MIN, Math.round(w))))] as const
}

/** The sidebar's right edge: drag, or focus it and use the arrow keys. */
export function ResizeHandle({
  width,
  onChange,
}: {
  width: number
  onChange: (w: number) => void
}) {
  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    e.preventDefault()
    const startX = e.clientX
    const startW = width
    const move = (ev: globalThis.PointerEvent) => onChange(startW + ev.clientX - startX)
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      document.body.style.cursor = ''
    }
    document.body.style.cursor = 'col-resize'
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'ArrowLeft') onChange(width - 16)
    if (e.key === 'ArrowRight') onChange(width + 16)
  }
  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable separator is the ARIA pattern for a resizable splitter
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuemin={MIN}
      aria-valuemax={MAX}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={() => onChange(DEFAULT)}
      className="group relative w-px shrink-0 cursor-col-resize bg-line outline-none focus-visible:bg-fg-3"
    >
      <span className="absolute inset-y-0 -left-1.5 w-3 transition-colors group-hover:bg-line-strong/60" />
    </div>
  )
}
