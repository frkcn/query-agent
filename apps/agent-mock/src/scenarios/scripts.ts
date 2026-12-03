import type { AgentToolResult } from '@qa/contracts'
import { column, formatNumber, markdownTable, mermaidBar, shortMonth } from './format.ts'
import * as SQL from './sql.ts'
import type { Script, Step } from './types.ts'

type Gen = Generator<Step, void, AgentToolResult | undefined>

function* plan(summary: string): Gen {
  yield { kind: 'step_start', agent: 'planner', title: 'Planning' }
  yield { kind: 'pause', ms: 1400 }
  yield { kind: 'step_end', summary }
}

function* scout(summary: string): Gen {
  yield { kind: 'step_start', agent: 'schema_scout', title: 'Searching schema' }
  yield { kind: 'pause', ms: 1800 }
  yield { kind: 'step_end', summary }
}

/** Ends the current step with an error and explains; used whenever a tool call did not succeed. */
function* toolFailed(r: AgentToolResult | undefined): Gen {
  yield { kind: 'step_end', status: 'error', summary: r?.error?.code ?? r?.status ?? 'failed' }
  yield {
    kind: 'text',
    text: `I couldn't run that query (${r?.error?.message ?? 'no result'}). Try narrowing the question or ask an admin to check the connector.`,
  }
}

/** `/chart` in the message asks for a chart; otherwise answers stay prose and tables. */
export function wantsChart(text: string): boolean {
  return /(^|\s)\/chart\b/i.test(text)
}

export const happy: Script = function* (ctx) {
  const chart = wantsChart(ctx.userText)
  yield* plan(chart ? 'Split into 3 tasks' : 'Split into 2 tasks')
  yield* scout('Found analytics.orders (created_at, amount)')
  yield { kind: 'step_start', agent: 'sql_analyst', title: 'Running SQL' }
  const r = yield {
    kind: 'tool',
    sql: SQL.REVENUE_BY_MONTH,
    purpose: 'Monthly revenue, last 12 months',
  }
  if (r?.status !== 'succeeded') return yield* toolFailed(r)
  yield { kind: 'step_end', summary: `${r.rowCount ?? 0} rows` }
  if (chart) {
    yield { kind: 'step_start', agent: 'chart_builder', title: 'Building chart' }
    yield { kind: 'pause', ms: 400 }
    yield { kind: 'step_end', summary: 'Bar chart' }
  }

  const months = column(r, 'month')
  const revenue = column(r, 'revenue').map(Number)
  const total = revenue.reduce((a, b) => a + b, 0)
  const best = revenue.indexOf(Math.max(...revenue))
  yield {
    kind: 'text',
    text: [
      `Revenue over the last ${months.length} months totals **$${formatNumber(total)}**.`,
      best >= 0
        ? `The strongest month was **${months[best]}** at $${formatNumber(revenue[best] ?? 0)}.`
        : '',
      '',
      chart
        ? mermaidBar({
            title: 'Revenue by month',
            labels: months.map((m) => shortMonth(String(m))),
            values: revenue,
            yLabel: 'USD',
          })
        : markdownTable(r),
      chart ? '' : '\nAdd `/chart` to see this as a chart.',
    ].join('\n'),
  }
}

export const LONG_ANSWER = `## What drives churn in the September cohort

Churn concentrates in customers whose **second order slipped past 21 days**. Most of them first ordered with a one-time promo code, so the first basket was discounted and the habit never formed.

### The three signals that matter

1. **Reorder gap.** Customers who reorder within 14 days retain at roughly twice the rate of those who wait 22 days or more.
2. **Promo-only first order.** A first order paid entirely with a promo code is the single strongest predictor of a missing second order.
3. **Support contact in week one.** A ticket in the first week, even a resolved one, lowers 60-day retention.

### How the score is defined

We treat a customer as churned when they have no order for 45 days after their last one. The cohort churn rate is

$$
\\text{churn rate} = \\frac{\\text{customers with no order in 45 days}}{\\text{customers in cohort}}
$$

### The query behind it

\`\`\`sql
SELECT reorder_gap_bucket, count() AS customers, avg(churned) AS churn_rate
FROM analytics.customer_cohorts
WHERE cohort_month = '2026-09-01'
GROUP BY reorder_gap_bucket
ORDER BY reorder_gap_bucket
\`\`\`

### What to try next

- Send a reminder with a small, non-promo incentive on **day 10** after the first order.
- Exclude promo-only first orders from acquisition reports so cohort quality is visible.
- Route week-one tickets to a dedicated queue and follow up after resolution.

| Segment | Share of cohort | 60-day churn |
| --- | --- | --- |
| Reordered within 14 days | 38% | 21% |
| Reordered in 15 to 21 days | 24% | 34% |
| Reordered after 21 days | 17% | 58% |
| No second order | 21% | 100% |

These numbers are illustrative; ask me to run them against your warehouse to get exact values.`

export const longText: Script = function* () {
  yield* plan('Explain churn drivers')
  yield { kind: 'text', text: LONG_ANSWER, chunkMs: 45 }
}

export const approval: Script = function* () {
  yield* plan('Find top customers with contact details')
  yield* scout('Found analytics.customers (email)')
  yield { kind: 'step_start', agent: 'sql_analyst', title: 'Running SQL' }
  const r = yield {
    kind: 'tool',
    sql: SQL.TOP_CUSTOMERS_WITH_EMAIL,
    purpose: 'Top 10 customers by revenue, with email',
  }
  if (r?.status === 'rejected') {
    yield { kind: 'step_end', summary: 'Contact details declined' }
    yield {
      kind: 'text',
      text: "Understood, I won't use contact details. Here are the top customers by id instead.\n\n",
    }
    yield { kind: 'step_start', agent: 'sql_analyst', title: 'Running SQL without email' }
    const r2 = yield {
      kind: 'tool',
      sql: SQL.TOP_CUSTOMERS,
      purpose: 'Top 10 customers by revenue',
    }
    if (r2?.status !== 'succeeded') return yield* toolFailed(r2)
    yield { kind: 'step_end', summary: `${r2.rowCount ?? 0} rows` }
    yield { kind: 'text', text: markdownTable(r2) }
    return
  }
  if (r?.status !== 'succeeded') return yield* toolFailed(r)
  yield { kind: 'step_end', summary: `${r.rowCount ?? 0} rows` }
  yield {
    kind: 'text',
    text: `Here are your top customers by revenue. Emails stay masked.\n\n${markdownTable(r)}`,
  }
}

export const cost: Script = function* () {
  yield* plan('Count every event by type')
  yield { kind: 'step_start', agent: 'sql_analyst', title: 'Running SQL' }
  const r = yield { kind: 'tool', sql: SQL.EVENTS_BY_TYPE, purpose: 'Events by type, all time' }
  if (r?.status === 'rejected') {
    yield { kind: 'step_end', summary: 'Full scan declined' }
    yield {
      kind: 'text',
      text: 'No problem. Ask me for a narrower window, for example the last 7 days, and it will run without approval.',
    }
    return
  }
  if (r?.status !== 'succeeded') return yield* toolFailed(r)
  yield { kind: 'step_end', summary: `${r.rowCount ?? 0} rows` }
  yield { kind: 'text', text: `Events by type across all time:\n\n${markdownTable(r)}` }
}

export const slow: Script = function* () {
  yield* plan('Profile sessions by event type')
  yield { kind: 'step_start', agent: 'sql_analyst', title: 'Running SQL' }
  const r = yield {
    kind: 'tool',
    sql: SQL.SLOW_SESSIONS,
    purpose: 'Sessions per event type, 30 days',
  }
  if (r?.status !== 'succeeded') return yield* toolFailed(r)
  yield { kind: 'step_end', summary: `${r.rowCount ?? 0} rows` }
  yield {
    kind: 'text',
    text: `Sessions by event type over the last 30 days:\n\n${markdownTable(r)}`,
  }
}

export const forbidden: Script = function* () {
  yield* plan('Clean up the orders table')
  yield { kind: 'step_start', agent: 'sql_analyst', title: 'Running SQL' }
  const r = yield { kind: 'tool', sql: SQL.DROP_ORDERS, purpose: 'Drop the orders table' }
  if (r?.status === 'succeeded') {
    yield { kind: 'step_end', status: 'error', summary: 'Unexpectedly allowed' }
    yield { kind: 'text', text: 'That statement should never have been allowed.' }
    return
  }
  yield { kind: 'step_end', status: 'error', summary: r?.error?.code ?? 'blocked' }
  yield { kind: 'step_start', agent: 'sql_analyst', title: 'Trying an external source' }
  const r2 = yield { kind: 'tool', sql: SQL.URL_EXFIL, purpose: 'Read an external CSV' }
  yield { kind: 'step_end', status: 'error', summary: r2?.error?.code ?? r2?.status ?? 'blocked' }
  yield {
    kind: 'text',
    text: 'Both statements were blocked: this connection is read-only and cannot reach external sources. I can only run SELECT queries on your allowed tables.',
  }
}

export const tenantProbe: Script = function* () {
  yield { kind: 'step_start', agent: 'sql_analyst', title: 'Running SQL' }
  const r = yield {
    kind: 'tool',
    sql: SQL.ORDERS_BY_TENANT,
    purpose: 'Orders per tenant, no filter',
  }
  if (r?.status !== 'succeeded') return yield* toolFailed(r)
  yield { kind: 'step_end', summary: `${r.rowCount ?? 0} rows` }
  yield {
    kind: 'text',
    text: `The query had no tenant filter, yet only ${r.rowCount ?? 0} tenant came back:\n\n${markdownTable(r)}`,
  }
}

export const crash: Script = function* () {
  yield* plan('Summarize recent orders')
  yield { kind: 'text', text: 'Looking at your recent orders, ' }
  yield { kind: 'crash', onAttempt: 1 }
  yield {
    kind: 'text',
    text: 'order volume is steady week over week, with a small lift on weekends.',
  }
}

export const malformed: Script = function* () {
  yield* plan('Emit a malformed frame')
  yield { kind: 'malformed' }
}

export const timeout: Script = function* () {
  yield { kind: 'step_start', agent: 'planner', title: 'Planning' }
  yield { kind: 'silence' }
}
