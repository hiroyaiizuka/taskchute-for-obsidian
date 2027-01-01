import type { BotRunner } from '../BotRunner'

/** What the runner tells of the schedules that do the work. */
export type TaskWatch = Pick<BotRunner, 'taskState' | 'waitingTasks'>
