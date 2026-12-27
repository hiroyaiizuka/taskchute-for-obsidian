import type { App } from 'obsidian'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import { listFilesInFolder } from '@/utils/vaultFiles'
import type { AiRunRecord, AiRunStatus } from '../types'
import { CLI_ENDED_AT } from './cliExit'

/** The note a start, a reservation or a run was made from; its path follows a rename until the AI ends. */
export interface TaskRunOwner {
  taskPath: string
  readonly taskId?: string
  /** The task row it was started from, when known. */
  readonly instanceId?: string
}

export const ACTIVE_STATUSES: ReadonlySet<AiRunStatus> = new Set(['starting', 'running', 'stopping'])

/**
 * Whether a run still holds its task. A goal or project session's task ended
 * with its CLI (LEV-607); what runs on in its terminal is a shell.
 */
export function holdsTask(run: Pick<AiRunRecord, 'status' | typeof CLI_ENDED_AT>): boolean {
  return ACTIVE_STATUSES.has(run.status) && run[CLI_ENDED_AT] === undefined
}

/** Whether a later run goes on with the timer of this one. */
export function isTimerTakenOver(run: AiRunRecord, runs: readonly AiRunRecord[]): boolean {
  return runs.some((other) => other.instanceId === run.instanceId && other.startedAt > run.startedAt)
}

/**
 * Whether `timer` is the one a run was started with, and still its own. The
 * same row timed again has the same id, but later than the run was cut off.
 * That is dated when Obsidian was opened again, so a timer another device
 * started while it was closed counts as the run's own. An earlier release may
 * not have saved the date.
 */
export function isTimerOfRun(
  timer: { instanceId?: string; startTime: string },
  run: AiRunRecord,
  runs: readonly AiRunRecord[],
): boolean {
  if (run.instanceId === undefined || timer.instanceId !== run.instanceId || isTimerTakenOver(run, runs)) return false
  return run.status !== 'interrupted' || Date.parse(timer.startTime) <= (run.endedAt ?? run.startedAt)
}

let startsOnTheWay = 0

/** Whether a chat is about to go on in a new run, or a row to start: no run and no reservation tells of it yet. */
export const isStartOnTheWay = (): boolean => startsOnTheWay > 0

export async function whileStarting<T>(start: () => Promise<T>): Promise<T> {
  startsOnTheWay += 1
  try {
    return await start()
  } finally {
    startsOnTheWay -= 1
  }
}

/**
 * Whether the note at `taskPath` is the one `owner` was made from, renamed
 * since or not. A copy of a note has the same taskId, so the taskId counts
 * only once the old path is empty and no third note has it. A note Obsidian
 * has not read yet may be that third note.
 */
export function isOwnedByTaskNote(
  app: Pick<App, 'vault' | 'metadataCache'>,
  taskFolderPath: string | undefined,
  owner: TaskRunOwner,
  taskPath: string,
): boolean {
  if (owner.taskPath === taskPath) return true
  const { taskId } = owner
  if (taskId === undefined || app.vault.getAbstractFileByPath(owner.taskPath)) return false
  const notes = listFilesInFolder(app, taskFolderPath, { markdownOnly: true }).map((file) => ({
    path: file.path,
    cache: app.metadataCache.getFileCache(file),
  }))
  if (notes.some(({ cache }) => !cache)) return false
  const owners = notes.filter(({ cache }) => extractTaskIdFromFrontmatter(cache?.frontmatter) === taskId)
  return owners.length === 1 && owners[0].path === taskPath
}

/** The AI at work for the task, whichever note with its taskId started it. */
export function findActiveRunByTaskId(
  runs: readonly AiRunRecord[],
  taskId: string | null | undefined,
): AiRunRecord | undefined {
  if (!taskId) return undefined
  return runs.find((run) => run.taskId === taskId && holdsTask(run))
}
