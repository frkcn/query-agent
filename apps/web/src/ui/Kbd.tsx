export function Kbd({ children }: { children: string }) {
  return (
    <kbd className="rounded-[5px] border border-line-strong px-1.5 font-sans text-[11px] text-fg-3">
      {children}
    </kbd>
  )
}
