import { TFile, type App } from 'obsidian'
import type { TaskInstance } from '@/types'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import { calculateCrossDayDuration } from '@/features/core/services/TaskExecutionService'
import { lastRun, type TaskCard } from './taskBoardModel'

/** The card's run as the row today's list would have for it, for the dialogs and notes that work on one. */
export function cardInstance(app: Pick<App, 'vault' | 'metadataCache'>, card: TaskCard): TaskInstance | null {
  const { run, task } = card
  if (!run) return null
  const file = app.vault.getAbstractFileByPath(task.path)
  const frontmatter = file instanceof TFile ? { ...app.metadataCache.getFileCache(file)?.frontmatter } : {}
  const logged = card.column === 'done' ? lastRun(card) : null
  const startTime = logged
    ? new Date(`${logged.date}T${logged.start || '00:00:00'}`)
    : card.runningSince
      ? new Date(card.runningSince)
      : undefined
  let stopTime: Date | undefined
  if (logged?.stop) {
    stopTime = new Date(`${logged.date}T${logged.stop}`)
    if (startTime && stopTime < startTime) stopTime.setDate(stopTime.getDate() + 1)
  }
  return {
    task: {
      file: file instanceof TFile ? file : null,
      frontmatter,
      path: task.path,
      name: file instanceof TFile ? file.basename : task.name,
      displayTitle: task.name,
      taskId: extractTaskIdFromFrontmatter(frontmatter),
      isRoutine: card.isRoutine,
    },
    instanceId: run.instanceId,
    state: card.column === 'done' ? 'done' : 'running',
    slotKey: 'none',
    startTime,
    stopTime,
    actualTime: stopTime ? Math.floor(calculateCrossDayDuration(startTime, stopTime) / 1000) : undefined,
  }
}
