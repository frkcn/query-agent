import type { Db } from '@qa/db'
import type { CancelBus, RunQueue, RunStreamStore } from '@qa/events'
import type { Logger } from '@qa/obs'
import type { ToolRunner } from './tools.ts'

export interface WorkerConfig {
  workerId: string
  agentUrl: string
  serviceSecret: string
  leaseMs: number
  agentIdleMs: number
  checkpointMs: number
  maxAttempts: number
  maxAgentSteps: number
}

export interface WorkerDeps {
  db: Db
  store: RunStreamStore
  queue: RunQueue
  cancelBus: CancelBus
  tools: ToolRunner
  log: Logger
  config: WorkerConfig
}
