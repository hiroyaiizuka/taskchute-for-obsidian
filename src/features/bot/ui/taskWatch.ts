import type { BotRunner } from '../BotRunner'
import type { BotStore } from '../BotStore'

/** A schedule whose AI stopped to ask. */
export interface WaitingTask {
  botId: string
  jobId: string
  jobName: string
  chatRunId: string
  /** What it asks to be allowed; empty when it is something else. */
  detail: string
}

/** What the runner tells of the schedules that do the work. */
export interface TaskWatch {
  taskState?(botId: string, jobId: string): { status: 'running' | 'waiting'; chatRunId: string | null; detail: string } | null
  waitingTasks?(botId?: string): readonly WaitingTask[]
  waitingCount?(botId?: string): number
}

/** What waits for the user, of one Bot or of all: questions, and tasks that stopped to ask. */
export function waitingCount({ store, runner }: { store: Pick<BotStore, 'waiting'>; runner?: Partial<Pick<BotRunner, 'host'>> & TaskWatch }, botId?: string): number {
  return runner?.waitingCount?.(botId) ?? store.waiting(botId)
}
