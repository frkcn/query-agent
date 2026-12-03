type Cell = string | number | boolean | null

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

export function maskValue(v: Cell): Cell {
  if (v === null) return null
  const s = String(v)
  if (EMAIL.test(s)) {
    const [user = '', domain = ''] = s.split('@')
    return `${user.slice(0, 1)}***@${domain}`
  }
  const digits = s.replace(/\D/g, '')
  if (digits.length >= 7) return `***-***-${digits.slice(-4)}`
  return '***'
}

/**
 * Masks result columns whose name is a masked column (`email` for `customers.email`), and any
 * value that looks like an email in any column (an alias must not unmask PII).
 */
export function maskRows(
  columns: { name: string }[],
  rows: Cell[][],
  maskedColumns: string[],
): { rows: Cell[][]; masked: boolean[] } {
  const names = new Set(maskedColumns.map((tc) => tc.split('.').at(-1)?.toLowerCase()))
  const masked = columns.map((c) => names.has(c.name.toLowerCase()))
  const out = rows.map((r) =>
    r.map((v, i) => {
      if (masked[i]) return maskValue(v)
      if (typeof v === 'string' && EMAIL.test(v)) {
        masked[i] = true
        return maskValue(v)
      }
      return v
    }),
  )
  return { rows: out, masked }
}
