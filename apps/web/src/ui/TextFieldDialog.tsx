import { Dialog } from '@base-ui/react/dialog'
import { useMutation } from '@tanstack/react-query'
import { type FormEvent, useState } from 'react'
import { Button } from './Button.tsx'
import { cn } from './cn.ts'
import { dialogBackdrop, dialogPopup } from './dialog.ts'

/**
 * A dialog that asks for one line of text (name a project, rename a chat). Mount it only while
 * open, so every open starts from `initial`. Closes when `onSubmit` resolves; shows its error.
 */
export function TextFieldDialog({
  title,
  description,
  label,
  initial = '',
  placeholder,
  maxLength,
  submitLabel,
  pendingLabel,
  onSubmit,
  onClose,
}: {
  title: string
  description?: string
  label: string
  initial?: string
  placeholder?: string
  maxLength: number
  submitLabel: string
  pendingLabel: string
  onSubmit: (value: string) => Promise<unknown>
  onClose: () => void
}) {
  const [value, setValue] = useState(initial)
  const submit = useMutation({ mutationFn: onSubmit, onSuccess: onClose })

  function onFormSubmit(e: FormEvent) {
    e.preventDefault()
    const v = value.trim()
    if (v === initial) onClose()
    else if (v) submit.mutate(v)
  }

  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className={dialogBackdrop} />
        <Dialog.Popup className={cn(dialogPopup, 'top-[24vh] w-[min(440px,calc(100%-32px))] p-5')}>
          <form onSubmit={onFormSubmit} className="flex flex-col gap-4">
            <div className="flex flex-col gap-1">
              <Dialog.Title className="m-0 text-[15px] font-medium">{title}</Dialog.Title>
              {description ? (
                <Dialog.Description className="m-0 text-ui text-fg-3">
                  {description}
                </Dialog.Description>
              ) : null}
            </div>
            <label className="sr-only" htmlFor="text-field-dialog">
              {label}
            </label>
            <input
              id="text-field-dialog"
              // biome-ignore lint/a11y/noAutofocus: the dialog exists to edit this one field
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              maxLength={maxLength}
              placeholder={placeholder}
              className="h-10 rounded-xl border border-line-strong bg-surface px-3.5 text-sm outline-none transition-colors placeholder:text-fg-4 focus:border-line-bright"
            />
            {submit.isError ? (
              <p role="alert" className="m-0 text-ui text-danger">
                {submit.error.message}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <Dialog.Close render={<Button variant="ghost" />}>Cancel</Dialog.Close>
              <Button variant="primary" type="submit" disabled={!value.trim() || submit.isPending}>
                {submit.isPending ? pendingLabel : submitLabel}
              </Button>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
