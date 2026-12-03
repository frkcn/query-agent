import type { ApprovalPart } from '@qa/contracts'
import { useEffect, useRef, useState } from 'react'
import { api } from '../../lib/api.ts'
import { Markdown } from '../../lib/markdown.tsx'
import { Button } from '../../ui/Button.tsx'
import { formatElapsed, useNow } from '../../ui/useNow.ts'

function sentence(a: ApprovalPart): string {
  if (a.reasons.includes('pii_columns'))
    return 'Allow a query that reads contact details? Values stay masked.'
  if (a.reasons.includes('cost')) {
    return `Allow a large query? It scans about ${(a.estimate.rows / 1_000_000).toFixed(1)}M rows.`
  }
  return 'Allow a query on tables outside the allowlist?'
}

const REASON_TEXT = {
  pii_columns: 'reads masked (PII) columns',
  cost: 'large scan',
  table_outside_allowlist: 'table outside the allowlist',
} as const

/**
 * The only amber card on screen (decision 13): one sentence, Allow / Deny, query on demand.
 * Deny can carry a short reason, which the agent receives.
 */
export function ApprovalCard({
  approval,
  canDecide,
}: {
  approval: ApprovalPart
  canDecide: boolean
}) {
  const [open, setOpen] = useState(false)
  const [denying, setDenying] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const now = useNow(true)
  const reasonRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (denying) reasonRef.current?.focus()
  }, [denying])
  const left = Date.parse(approval.expiresAt) - now

  async function decide(decision: 'approve' | 'reject') {
    setBusy(true)
    setError(null)
    try {
      await api.decideApproval(approval.approvalId, decision, reason.trim() || undefined)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send the decision')
      setBusy(false)
    }
  }

  return (
    <div
      data-testid="approval-card"
      className="flex flex-col gap-3 rounded-xl border border-line-strong px-3.5 py-3"
    >
      <div className="flex flex-wrap items-center gap-3">
        <span className="min-w-52 flex-1 text-ui text-fg-dim">{sentence(approval)}</span>
        {canDecide && !denying ? (
          <>
            <Button
              variant="ghost"
              className="h-7"
              disabled={busy}
              onClick={() => setDenying(true)}
            >
              Deny
            </Button>
            <Button
              variant="primary"
              className="h-7"
              disabled={busy}
              onClick={() => void decide('approve')}
            >
              Allow
            </Button>
          </>
        ) : null}
      </div>
      {denying ? (
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            void decide('reject')
          }}
        >
          <input
            ref={reasonRef}
            aria-label="Reason (optional)"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Reason, optional (the agent sees it)"
            className="h-8 flex-1 rounded-lg border border-line-strong bg-transparent px-2.5 text-ui outline-none placeholder:text-fg-4 focus:border-line-focus"
          />
          <Button variant="ghost" className="h-7" disabled={busy} onClick={() => setDenying(false)}>
            Back
          </Button>
          <Button variant="secondary" className="h-7" type="submit" disabled={busy}>
            Deny
          </Button>
        </form>
      ) : null}
      <div className="flex items-center gap-3 text-xs text-fg-3">
        <button
          type="button"
          className="cursor-pointer hover:text-fg"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? 'Hide query' : 'Show query'}
        </button>
        <span className="ml-auto tabular-nums text-fg-4">
          {left > 0 ? `Expires in ${formatElapsed(left)}` : 'Expired'}
        </span>
      </div>
      {open ? (
        <div className="flex flex-col gap-2">
          <Markdown text={`\`\`\`sql\n${approval.sql}\n\`\`\``} />
          <div className="text-xs text-fg-3">
            {approval.reasons.map((r) => REASON_TEXT[r]).join(' · ')} · ~
            {approval.estimate.rows.toLocaleString()} rows · {approval.estimate.tables.join(', ')}
          </div>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="m-0 text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}
