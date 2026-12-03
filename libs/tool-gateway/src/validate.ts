import { createHash } from 'node:crypto'

/** Replaces comments and string literals with spaces so keyword checks see only real SQL. */
export function stripLiterals(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:[^'\\]|\\.|'')*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/`(?:[^`\\]|\\.)*`/g, '``')
}

export function normalizeSql(sql: string): string {
  return sql.trim().replace(/;\s*$/, '').replace(/\s+/g, ' ')
}

export function sqlHash(sql: string): string {
  return createHash('sha256').update(normalizeSql(sql)).digest('hex')
}

const TABLE_FUNCTIONS =
  /\b(url|s3|s3Cluster|gcs|azureBlobStorage|remote|remoteSecure|file|mysql|postgresql|jdbc|odbc|hdfs|input|cluster|clusterAllReplicas|executable|dictionary|merge)\s*\(/i

export type StaticCheck = { ok: true } | { ok: false; reasons: string[] }

/**
 * Second layer only, never the boundary: the ClickHouse role (readonly profile, grants, row
 * policies) is what actually stops bad SQL. This layer gives fast, readable rejections.
 */
export function staticCheck(sql: string): StaticCheck {
  const s = stripLiterals(sql).trim().replace(/;\s*$/, '')
  const reasons: string[] = []
  if (s.length === 0) reasons.push('empty statement')
  if (s.includes(';')) reasons.push('only one statement is allowed')
  if (!/^(select|with)\b/i.test(s)) reasons.push('only SELECT queries are allowed')
  if (/\binto\s+outfile\b/i.test(s)) reasons.push('INTO OUTFILE is not allowed')
  if (/\bsettings\b/i.test(s)) reasons.push('SETTINGS clauses are not allowed')
  if (/\bformat\s+[a-z]/i.test(s)) reasons.push('FORMAT clauses are not allowed')
  const fn = TABLE_FUNCTIONS.exec(s)
  if (fn) reasons.push(`table function ${fn[1]}() is not allowed`)
  return reasons.length ? { ok: false, reasons } : { ok: true }
}

/** Lower-cased identifier-like tokens, used by the PII heuristic. */
export function identifierTokens(sql: string): Set<string> {
  return new Set(
    (stripLiterals(sql)
      .toLowerCase()
      .match(/[a-z_][a-z0-9_]*/g) ?? []) as string[],
  )
}
