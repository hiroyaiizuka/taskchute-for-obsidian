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
  const today = getToday()
  const onToday = views.getViews().find((view) => view.getCurrentDateString() === today)
  const work = (view: TaskTimerView) => view.changeTaskTimerForRequest(file, change)
  let outcome: TaskTimerChangeOutcome | 'no-view'
  // A note written a moment ago may not be on its list yet.
  if (onToday) await readBackIn(onToday)
  // The person may have moved it to another day meanwhile.
  if (onToday?.getCurrentDateString() === today) {
    outcome = await work(onToday)
  } else {
    outcome = await inBackgroundView(views, ['changeTaskTimerForRequest'], work)
  }
  if (outcome === 'no-view') return 'failed'
  if (outcome !== 'changed') return outcome
  // Asked again: one opened meanwhile may have read what was there before.
  for (const view of views.getViews()) {
    if (view === onToday && view.getCurrentDateString() === today) continue
    try {
      await readBackIn(view)
    } catch (error) {
      // The change is made; a view that could not show it must not undo that.
      console.error('[TaskChute] A list could not read a change back in', error)
    }
  }
  return outcome
}
