import type { DayStateServiceAPI, TaskChutePluginLike } from '@/types'

interface SyncedDaysPlugin extends Pick<TaskChutePluginLike, 'dayStateService'> {
  taskChuteViews?: { getViews(): readonly unknown[] }
}

/**
 * Takes in what another device saved in these days' months, or saving a day
 * would write the months as they were over it. An open list does that itself,
 * and has to be the one that does: it draws its rows again from what changed.
 */
export async function readSyncedDays(plugin: SyncedDaysPlugin, days: Iterable<string>): Promise<void> {
  if ((plugin.taskChuteViews?.getViews().length ?? 0) > 0) return
  const service = plugin.dayStateService as DayStateServiceAPI & {
    mergeExternalChange?: (monthKey: string) => Promise<unknown>
  }
  for (const month of new Set(Array.from(days, (day) => day.slice(0, 7)))) await service.mergeExternalChange?.(month)
}
