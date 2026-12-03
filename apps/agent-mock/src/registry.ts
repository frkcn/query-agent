/**
 * In-memory per-run state: the highest attempt seen (agent-side fencing) and the open stream
 * (for cancel). Lost on restart, which is fine: a restart drops every open stream anyway.
 */
export class RunRegistry {
  private readonly maxAttempt = new Map<string, number>()
  private readonly open = new Map<string, AbortController>()

  /** False when `attempt` is older than one already seen for this run. */
  admit(runId: string, attempt: number): boolean {
    const max = this.maxAttempt.get(runId) ?? 0
    if (attempt < max) return false
    this.maxAttempt.set(runId, attempt)
    return true
  }

  /** Opens a stream for the run, aborting any previous one (only one step streams at a time). */
  openStream(runId: string): AbortController {
    this.open.get(runId)?.abort()
    const ac = new AbortController()
    this.open.set(runId, ac)
    return ac
  }

  closeStream(runId: string, ac: AbortController): void {
    if (this.open.get(runId) === ac) this.open.delete(runId)
  }

  cancel(runId: string): boolean {
    const ac = this.open.get(runId)
    ac?.abort()
    this.open.delete(runId)
    return ac !== undefined
  }
}
