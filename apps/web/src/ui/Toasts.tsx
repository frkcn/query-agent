import { Toast } from '@base-ui/react/toast'
import type { ReactNode } from 'react'

/** App-wide toast manager, usable outside React components (e.g. after a mutation). */
export const toasts = Toast.createToastManager()

function ToastList() {
  const { toasts: list } = Toast.useToastManager()
  return list.map((t) => (
    <Toast.Root
      key={t.id}
      toast={t}
      className="flex items-center gap-3 rounded-xl border border-line-strong bg-raised px-3.5 py-2.5 text-ui shadow-2xl transition-all data-ending-style:opacity-0 data-starting-style:translate-y-2 data-starting-style:opacity-0"
    >
      <Toast.Content className="flex items-center gap-3">
        <span aria-hidden="true" className="size-1.5 rounded-full bg-fg-4" />
        <Toast.Title className="m-0 text-ui font-normal" />
        {t.actionProps ? (
          <Toast.Action className="cursor-pointer rounded-md px-2 py-1 font-medium text-fg hover:bg-hover" />
        ) : null}
      </Toast.Content>
    </Toast.Root>
  ))
}

export function ToastProvider({ children }: { children: ReactNode }) {
  return (
    <Toast.Provider toastManager={toasts}>
      {children}
      <Toast.Portal>
        <Toast.Viewport className="fixed right-4 bottom-4 z-50 flex flex-col gap-2">
          <ToastList />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  )
}
