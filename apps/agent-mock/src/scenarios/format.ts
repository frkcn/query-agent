import type { AgentToolResult } from '@qa/contracts'

type Cell = string | number | boolean | null

export function column(result: AgentToolResult, name: string): Cell[] {
  const idx = result.columns?.findIndex((c) => c.name === name) ?? -1
  if (idx < 0) return []
  return (result.rows ?? []).map((r) => r[idx] ?? null)
}

export function markdownTable(result: AgentToolResult): string {
  const cols = result.columns ?? []
  if (cols.length === 0) return '_No columns returned._'
  const head = `| ${cols.map((c) => c.name).join(' | ')} |`
  const sep = `| ${cols.map(() => '---').join(' | ')} |`
  const body = (result.rows ?? []).map((r) => `| ${r.map((v) => String(v ?? '')).join(' | ')} |`)
  return [head, sep, ...body].join('\n')
}

/** A mermaid xychart-beta bar chart, rendered by streamdown's mermaid plugin. */
export function mermaidBar(opts: {
  title: string
  labels: Cell[]
  values: Cell[]
  yLabel: string
}): string {
  const labels = opts.labels.map((l) => JSON.stringify(String(l))).join(', ')
  const nums = opts.values.map((v) => Number(v) || 0)
  const values = nums.join(', ')
  // Start the axis at 0 so small differences are not exaggerated.
  const top = Math.max(...nums, 0)
  const step = 10 ** Math.max(0, Math.floor(Math.log10(top || 1)) - 1)
  const max = Math.ceil((top * 1.1) / step) * step
  return [
    '```mermaid',
    'xychart-beta',
    `    title ${JSON.stringify(opts.title)}`,
    `    x-axis [${labels}]`,
    `    y-axis ${JSON.stringify(opts.yLabel)} 0 --> ${max}`,
    `    bar [${values}]`,
    '```',
  ].join('\n')
}

export function formatNumber(n: number): string {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(n)
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `2025-11` -> `Nov 25`, so chart labels do not collide. */
export function shortMonth(ym: string): string {
  const [y, m] = ym.split('-')
  const name = MONTHS[Number(m) - 1]
  return name && y ? `${name} ${y.slice(2)}` : ym
}
