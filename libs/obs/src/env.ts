import type { z } from 'zod'

/** Parses process.env with a zod schema; prints every problem and exits on failure. */
export function loadEnv<S extends z.ZodType>(schema: S): z.infer<S> {
  const parsed = schema.safeParse(process.env)
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      console.error(`env ${issue.path.join('.')}: ${issue.message}`)
    }
    process.exit(1)
  }
  return parsed.data
}
