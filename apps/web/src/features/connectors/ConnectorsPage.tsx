import { useMutation, useQuery } from '@tanstack/react-query'
import { Database } from 'lucide-react'
import { api, type DataSource, queryKeys } from '../../lib/api.ts'
import { Button } from '../../ui/Button.tsx'
import { cn } from '../../ui/cn.ts'

function Row({ d, first }: { d: DataSource; first: boolean }) {
  const test = useMutation({ mutationFn: () => api.testDataSource(d.id) })
  const result = test.data
  return (
    <li className={cn('flex items-center gap-3.5 px-4 py-3.5', !first && 'border-t border-line')}>
      <span
        aria-hidden="true"
        className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-hover text-fg-2"
      >
        <Database size={16} strokeWidth={1.5} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span>{d.name}</span>
        <span className="truncate text-ui text-fg-3">
          ClickHouse · {d.database} · {d.tableAllowlist.length} tables · read-only
        </span>
      </span>
      <span className="flex items-center gap-1.5 text-xs text-fg-3">
        <span
          aria-hidden="true"
          className={cn(
            'size-1.5 rounded-full',
            result
              ? result.ok
                ? 'bg-ok'
                : 'bg-accent'
              : d.status === 'active'
                ? 'bg-ok'
                : 'bg-line-bright',
          )}
        />
        {result
          ? result.ok
            ? 'Connected'
            : (result.error ?? 'Failed')
          : d.status === 'active'
            ? 'Active'
            : 'Off'}
      </span>
      <Button
        variant="ghost"
        className="h-7"
        disabled={test.isPending}
        onClick={() => test.mutate()}
      >
        {test.isPending ? 'Testing…' : 'Test'}
      </Button>
    </li>
  )
}

export function ConnectorsPage() {
  const ds = useQuery({ queryKey: queryKeys.dataSources, queryFn: api.dataSources })
  return (
    <main className="flex-1 overflow-y-auto px-4 pt-14 pb-8">
      <div className="mx-auto flex max-w-[720px] flex-col gap-6">
        <div className="flex flex-col gap-1.5">
          <h1 className="m-0 text-[22px] font-medium tracking-[-0.01em]">Connectors</h1>
          <p className="m-0 text-ui text-fg-3">
            Sources the agent can query. Every connection is read-only and scoped to your
            organization.
          </p>
        </div>
        <ul className="m-0 list-none rounded-[14px] border border-line p-0">
          {ds.data?.items.map((d, i) => (
            <Row key={d.id} d={d} first={i === 0} />
          ))}
        </ul>
        <p className="m-0 text-xs text-fg-4">
          Masked columns: {ds.data?.items[0]?.maskedColumns.join(', ') || 'none'}. Queries that read
          them, or scan more than {ds.data?.items[0]?.approvalRowThreshold.toLocaleString() ?? '—'}{' '}
          rows, need approval.
        </p>
      </div>
    </main>
  )
}
