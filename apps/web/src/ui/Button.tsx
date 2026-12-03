import { Button as BaseButton } from '@base-ui/react/button'
import type { ComponentProps } from 'react'
import { cn } from './cn.ts'

const base =
  'inline-flex h-8 cursor-pointer select-none items-center justify-center gap-1.5 px-3 [&_svg]:shrink-0 text-ui font-medium transition-colors data-disabled:cursor-not-allowed data-disabled:opacity-40'

const variants = {
  primary: 'rounded-lg bg-fg text-canvas hover:bg-white',
  secondary: 'rounded-lg border border-line-strong text-fg hover:bg-hover',
  ghost: 'rounded-lg font-normal text-fg-2 hover:bg-hover hover:text-fg',
  icon: 'size-8 rounded-lg px-0 text-fg-3 hover:bg-hover hover:text-fg',
  send: 'size-8 rounded-full px-0 bg-accent text-canvas hover:brightness-110 data-disabled:opacity-40',
} as const

export type ButtonVariant = keyof typeof variants

/** Button styling for elements that must stay what they are, e.g. a router `Link`. */
export function buttonClass(variant: ButtonVariant, className?: string): string {
  return cn(base, variants[variant], className)
}

export function Button({
  variant = 'secondary',
  className,
  ...props
}: ComponentProps<typeof BaseButton> & { variant?: ButtonVariant }) {
  return <BaseButton {...props} className={buttonClass(variant, className as string)} />
}
