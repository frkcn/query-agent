/**
 * Demo: kill -9 the worker process that holds a run's lease (dev machine only).
 *   pnpm demo:kill-worker <runId>
 *   pnpm demo:kill-worker            (the most recently started running run)
 * Reads runs.worker_id ("hostname:pid") as the postgres superuser, which bypasses RLS on purpose:
 * this is an operator tool, not app code.
 */
import pg from 'pg'

const client = new pg.Client({
  connectionString:
    process.env.DATABASE_URL_SUPER ?? 'postgres://postgres:postgres_dev@localhost:55432/queryagent',
})
await client.connect()
const runId =
  process.argv[2] ??
  (
    await client.query<{ id: string }>(
      "select id from runs where status = 'running' order by started_at desc nulls last limit 1",
    )
  ).rows[0]?.id
if (!runId) throw new Error('no running run; start one first, or pass a runId')
const { rows } = await client.query<{ worker_id: string | null; status: string; attempt: number }>(
  'select worker_id, status, attempt from runs where id = $1',
  [runId],
)
await client.end()
const run = rows[0]
if (!run?.worker_id) throw new Error(`run is ${run?.status ?? 'missing'}; no worker holds it`)
const pid = Number(run.worker_id.split(':').at(-1))
process.kill(pid, 'SIGKILL')
console.log(`killed worker ${run.worker_id} (run ${runId}, ${run.status}, attempt ${run.attempt})`)
