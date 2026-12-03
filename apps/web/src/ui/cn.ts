import { extendTailwindMerge } from 'tailwind-merge'

/** Knows our custom text size (`text-ui`) so it is not mistaken for a color. */
const merge = extendTailwindMerge({
  extend: { classGroups: { 'font-size': [{ text: ['ui'] }] } },
})

/** Joins class names; when two classes set the same property, the later one wins. */
export function cn(...parts: (string | false | null | undefined)[]): string {
  return merge(parts.filter(Boolean).join(' '))
}
