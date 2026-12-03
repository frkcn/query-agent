import type { ApprovalReason } from '@qa/contracts'
import { identifierTokens } from './validate.ts'

export interface EstimateRow {
  database: string
  table: string
  rows: number
}

export interface PolicySource {
  tableAllowlist: string[]
  /** `table.column` entries, e.g. `customers.email`. */
  maskedColumns: string[]
  approvalRowThreshold: number
}

export type Decision = { action: 'run' } | { action: 'approve'; reasons: ApprovalReason[] }

export function estimatedTables(est: EstimateRow[]): string[] {
  return [...new Set(est.map((e) => `${e.database}.${e.table}`))]
}

/**
 * Approval is gateway policy, not agent choice (invariant 9). The PII check is deliberately
 * conservative: a false positive only costs one approval click.
 */
export function decide(sql: string, est: EstimateRow[], ds: PolicySource): Decision {
  const tables = estimatedTables(est)
  const tokens = identifierTokens(sql)
  const reasons: ApprovalReason[] = []

  const pii = ds.maskedColumns.some((tc) => {
    const [table, column] = tc.toLowerCase().split('.')
    return (
      column !== undefined &&
      tokens.has(column) &&
      tables.some((t) => t.toLowerCase().endsWith(`.${table}`))
    )
  })
  if (pii) reasons.push('pii_columns')

  const rows = est.reduce((n, e) => n + e.rows, 0)
  if (rows > ds.approvalRowThreshold) reasons.push('cost')

  if (tables.some((t) => !ds.tableAllowlist.includes(t))) reasons.push('table_outside_allowlist')

  return reasons.length ? { action: 'approve', reasons } : { action: 'run' }
}
