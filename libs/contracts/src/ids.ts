import { v7 } from 'uuid'
import { z } from 'zod'

/** Time-sortable UUIDv7, generated in the app (Postgres 17 has no native uuidv7). */
export function newId(): string {
  return v7()
}

export const Uuid = z.uuid()
