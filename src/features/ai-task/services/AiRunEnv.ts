/**
 * Tells the process of an AI task which task it works on and which run of it
 * this is, so the tco CLI can report back for the right run.
 *
 * Only a task's own run gets these. NodeProcessGateway.getBaseEnv removes
 * whatever Obsidian itself inherited, so every other process has neither.
 */

import type { AiRunRecord } from '../types'
import { currentRunId } from './aiRunTurns'

export const TASK_ID_ENV = 'TCO_TASK_ID'
export const RUN_ID_ENV = 'TCO_RUN_ID'

export function buildAiRunEnv(
  record: Pick<AiRunRecord, 'id' | 'taskId' | 'turns'>,
): Record<string, string> {
  return {
    ...(record.taskId === undefined ? {} : { [TASK_ID_ENV]: record.taskId }),
    [RUN_ID_ENV]: currentRunId(record),
  }
}
