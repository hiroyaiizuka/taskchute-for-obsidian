import type { TFile } from 'obsidian'
import { inBackgroundView, readBackIn, type BackgroundViewSource } from '@/app/taskchute/inBackgroundView'
import { getToday } from '@/utils/date'
import type { TaskTimerChange, TaskTimerChangeOutcome } from './RequestedTaskChange'

/** What a TaskChute view offers for changing a task's timer from another screen. */
export interface TaskTimerView {
  getCurrentDateString(): string
  reloadTasksAndRestore(options?: { runBoundaryCheck?: boolean; queueIfInProgress?: boolean }): Promise<void>
  changeTaskTimerForRequest(file: TFile, change: TaskTimerChange): Promise<TaskTimerChangeOutcome>
}

export interface TaskTimerViews extends BackgroundViewSource<TaskTimerView, 'changeTaskTimerForRequest'> {
  getViews(): readonly TaskTimerView[]
}

/** The last change asked for, per plugin: two cards moved in a row must not work on each other's rows. */
const lastChange = new WeakMap<TaskTimerViews, Promise<unknown>>()

/**
 * Starts, stops or undoes a task from a screen other than today's list
 * (LEV-424): in the TaskChute view on today when one is open, else in one of
 * its own in the background. The other open views then read the change in.
 */
export function changeTaskTimer(
  views: TaskTimerViews,
  file: TFile,
  change: TaskTimerChange,
): Promise<TaskTimerChangeOutcome> {
  const run = (lastChange.get(views) ?? Promise.resolve()).then(() => changeNow(views, file, change))
  lastChange.set(views, run.catch(() => undefined))
  return run
}

async function changeNow(
  views: TaskTimerViews,
  file: TFile,
  change: TaskTimerChange,
): Promise<TaskTimerChangeOutcome> {
  const open = views.getViews()
  const today = getToday()
  const onToday = open.find((view) => view.getCurrentDateString() === today)
  const work = (view: TaskTimerView) => view.changeTaskTimerForRequest(file, change)
  let outcome: TaskTimerChangeOutcome | 'no-view'
  if (onToday) {
    // A note written a moment ago may not be on its list yet.
    await readBackIn(onToday)
    outcome = await work(onToday)
  } else {
    outcome = await inBackgroundView(views, ['changeTaskTimerForRequest'], work)
  }
  if (outcome === 'no-view') return 'failed'
  if (outcome !== 'changed') return outcome
  for (const view of open) {
    if (view !== onToday) await readBackIn(view)
  }
  return outcome
}
