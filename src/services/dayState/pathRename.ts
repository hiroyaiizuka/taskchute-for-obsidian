import { DayState, HiddenRoutine, MonthlyDayStateFile, RecipeProgressEntry, SlotOverrideEntry } from '@/types'

const isString = (value: unknown): value is string => typeof value === 'string'

// Legacy hidden routines may be stored as plain strings (path only)
type LegacyHiddenRoutineEntry = HiddenRoutine | string

const normalizeString = (value: unknown): string | undefined => {
  if (!isString(value)) return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

const selectRecipeProgressEntry = (
  current: RecipeProgressEntry | undefined,
  incoming: RecipeProgressEntry,
): RecipeProgressEntry => {
  if (!current) return incoming
  const currentUpdatedAt = Number.isFinite(current.updatedAt) ? current.updatedAt : 0
  const incomingUpdatedAt = Number.isFinite(incoming.updatedAt) ? incoming.updatedAt : 0
  return incomingUpdatedAt >= currentUpdatedAt ? incoming : current
}

const renameRecipeProgressKey = (key: string, oldPath: string, newPath: string): string => {
  if (key.startsWith(`task:${oldPath}::`)) {
    return `task:${newPath}::${key.slice(`task:${oldPath}::`.length)}`
  }
  if (key.endsWith(`::${oldPath}`)) {
    return `${key.slice(0, key.length - oldPath.length)}${newPath}`
  }
  return key
}

// With `since`, moves only what was put there from then on, leaves the time slots, and takes no other note's place.
// With `until`, leaves what was put there later. Every change now has its time, so one without is older.
export const renamePathsInDayState = (state: DayState, oldPath: string, newPath: string, since?: number, until = Infinity): boolean => {
  if (!state || oldPath === newPath) {
    return false
  }
  const moves = (...times: Array<number | undefined>) => (!since || times.some((at) => Number(at) >= since)) && !times.some((at) => Number(at) > until)
  const others = since === undefined ? {} : { ...state.orders, ...state.ordersMeta, ...state.recipeProgress }

  let mutated = false

  if (Array.isArray(state.hiddenRoutines)) {
    const legacyEntries = state.hiddenRoutines as LegacyHiddenRoutineEntry[]
    const mapped = legacyEntries.map((entry): HiddenRoutine => {
      if (!entry) return entry as unknown as HiddenRoutine
      if (typeof entry === 'string') {
        const newPath_ = entry === oldPath && moves() ? newPath : entry
        if (newPath_ !== entry) mutated = true
        return { path: newPath_ }
      }
      if (entry.path === oldPath && moves(entry.hiddenAt, entry.restoredAt)) {
        mutated = true
        return { ...entry, path: newPath }
      }
      return entry
    })
    state.hiddenRoutines = mapped.filter((e): e is HiddenRoutine => e != null)
  }

  if (Array.isArray(state.deletedInstances)) {
    state.deletedInstances = state.deletedInstances.map((entry) => {
      if (!entry) return entry
      if (normalizeString(entry.path) === oldPath && moves(entry.deletedAt, entry.restoredAt)) {
        mutated = true
        return { ...entry, path: newPath }
      }
      return entry
    })
  }

  if (Array.isArray(state.duplicatedInstances)) {
    state.duplicatedInstances = state.duplicatedInstances.map((entry) => {
      if (!entry) return entry
      if (normalizeString(entry.originalPath) === oldPath && moves(entry.createdMillis, entry.timestamp)) {
        mutated = true
        return { ...entry, originalPath: newPath }
      }
      return entry
    })
  }

  if (since === undefined && state.slotOverrides && typeof state.slotOverrides === 'object') {
    const updated: Record<string, string> = {}
    for (const [key, value] of Object.entries(state.slotOverrides)) {
      const newKey = key === oldPath && moves(state.slotOverridesMeta?.[key]?.updatedAt) ? newPath : key
      if (newKey !== key) {
        mutated = true
      }
      updated[newKey] = value
    }
    state.slotOverrides = updated
  }

  if (since === undefined && state.slotOverridesMeta && typeof state.slotOverridesMeta === 'object') {
    const updated: Record<string, SlotOverrideEntry> = {}
    for (const key of Object.keys(state.slotOverridesMeta)) {
      const value = state.slotOverridesMeta[key]
      if (!value) continue
      const newKey = key === oldPath && moves(state.slotOverridesMeta?.[key]?.updatedAt) ? newPath : key
      if (newKey !== key) {
        mutated = true
      }
      updated[newKey] = value
    }
    state.slotOverridesMeta = updated
  }

  if (state.orders && typeof state.orders === 'object') {
    const updated: Record<string, number> = {}
    for (const [key, value] of Object.entries(state.orders)) {
      if (!Number.isFinite(value)) continue
      if (key.startsWith(`${oldPath}::`) && moves(state.ordersMeta?.[key]?.updatedAt) && !(`${newPath}${key.slice(oldPath.length)}` in others)) {
        const slot = key.slice(oldPath.length + 2)
        const newKey = `${newPath}::${slot}`
        updated[newKey] = value
        mutated = true
      } else {
        updated[key] = value
      }
    }
    state.orders = updated
  }

  if (state.ordersMeta && typeof state.ordersMeta === 'object') {
    const updated: Record<string, { order: number; updatedAt: number }> = {}
    for (const key of Object.keys(state.ordersMeta)) {
      const value = state.ordersMeta[key]
      if (!value) continue
      if (key.startsWith(`${oldPath}::`) && moves(value.updatedAt) && !(`${newPath}${key.slice(oldPath.length)}` in others)) {
        const slot = key.slice(oldPath.length + 2)
        const newKey = `${newPath}::${slot}`
        updated[newKey] = value
        mutated = true
      } else {
        updated[key] = value
      }
    }
    state.ordersMeta = updated
  }

  if (state.recipeProgress && typeof state.recipeProgress === 'object') {
    const updated: Record<string, RecipeProgressEntry> = {}
    for (const [key, value] of Object.entries(state.recipeProgress)) {
      if (!value) continue
      const renamed = moves(value.updatedAt) ? renameRecipeProgressKey(key, oldPath, newPath) : key
      const newKey = renamed in others || (key.startsWith(`task:${oldPath}::`) && Boolean(state.recipeProgress[renamed]))
        ? key : renamed
      let newValue = value

      if (newKey !== key) {
        mutated = true
      }

      if (normalizeString(value.recipePath) === oldPath && moves(value.updatedAt)) {
        newValue = { ...value, recipePath: newPath }
        mutated = true
      }

      updated[newKey] = selectRecipeProgressEntry(updated[newKey], newValue)
    }
    state.recipeProgress = updated
  }

  return mutated
}

export const renamePathsInMonthlyState = (
  monthly: MonthlyDayStateFile,
  oldPath: string,
  newPath: string,
  ...when: [since?: number, until?: number]
): boolean => {
  if (!monthly || oldPath === newPath) {
    return false
  }
  let mutated = false
  if (monthly.days && typeof monthly.days === 'object') {
    for (const dayState of Object.values(monthly.days)) {
      if (!dayState) continue
      mutated = renamePathsInDayState(dayState, oldPath, newPath, ...when) || mutated
    }
  }
  if (mutated) {
    if (!monthly.metadata) {
      monthly.metadata = { version: '1.0', lastUpdated: new Date().toISOString() }
    } else {
      monthly.metadata.lastUpdated = new Date().toISOString()
    }
  }
  return mutated
}
