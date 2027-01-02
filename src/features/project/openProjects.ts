import { type Component, TFile, normalizePath, type App } from 'obsidian'
import type { PathService } from '@/services/PathService'
import type { PathManagerLike, TaskChutePluginLike } from '@/types'
import { isFileInFolder, listFilesInFolder } from '@/utils/vaultFiles'
import { isProjectInstructionsFrontmatter } from './instructions/ProjectInstructionsConfig'
import { isProjectMetadataReady, notifyProjectOrderChanged, projectOrder } from './projectOrder'

type PinnedPlugin = Pick<TaskChutePluginLike, 'settings' | 'saveSettings'>

export function watchPinnedProjects(
  plugin: TaskChutePluginLike & Pick<Component, 'register' | 'registerEvent'>,
): void {
  const { vault, metadataCache } = plugin.app
  const paths: Partial<PathService> = plugin.pathManager
  const order = projectOrder(plugin.app)
  const rememberPins = (): void => {
    order.rememberStored(normalizePinnedProjects(plugin.settings.pinnedProjects))
  }
  let ready = false
  let active = true
  let layoutReady = false
  let metadataResolved = false
  let checkStartup: (() => void) | null = null
  let stopStartup: (() => void) | null = null
  order.setStartupPending(true)
  rememberPins()
  const hasProjectFolder = (): boolean => Boolean(plugin.pathManager.getProjectFolderPath())
  const allProjectFilesReady = (): boolean => {
    if ((metadataCache as { resolved?: boolean }).resolved === false) return false
    const folder = plugin.pathManager.getProjectFolderPath()
    if (!folder) return false
    return listFilesInFolder(plugin.app, folder, { markdownOnly: true }).every((file) =>
      isProjectMetadataReady(plugin.app, file),
    )
  }
  const finish = (fromAsync: boolean): void => {
    if (!active || ready) return
    order.setStartupPending(false)
    order.arrange(listOpenProjects(plugin.app, plugin.pathManager), new Set(), [])
    rememberPins()
    ready = true
    if (fromAsync) notifyProjectOrderChanged(plugin.app)
  }
  const onProjectFolderChanged = (kind: string): void => {
    if (!active || !layoutReady || kind !== 'project' || !hasProjectFolder()) return
    if (!ready) {
      if (metadataResolved || allProjectFilesReady()) {
        stopStartup?.()
        finish(true)
      } else {
        rememberPins()
        notifyProjectOrderChanged(plugin.app)
      }
      return
    }
    order.arrange(listOpenProjects(plugin.app, plugin.pathManager), new Set(), [])
    rememberPins()
    notifyProjectOrderChanged(plugin.app)
  }
  const unwatchVerified = paths.onFolderVerified?.(onProjectFolderChanged)
  const unwatchChosen = paths.onFolderChosen?.(onProjectFolderChanged)
  plugin.register(() => {
    active = false
    checkStartup = null
    stopStartup = null
    unwatchVerified?.()
    unwatchChosen?.()
    order.setStartupPending(false)
  })
  plugin.app.workspace.onLayoutReady(() => {
    if (!active) return
    layoutReady = true
    rememberPins()
    if (allProjectFilesReady()) {
      finish(false)
      return
    }
    let stopped = false
    const onResolved = (): void => {
      if (!active || ready || (metadataCache as { resolved?: boolean }).resolved === false) return
      metadataResolved = true
      if (!hasProjectFolder()) return
      stop()
      finish(true)
    }
    const check = (): void => {
      if (!active || ready || !hasProjectFolder() || (!metadataResolved && !allProjectFilesReady())) return
      stop()
      finish(true)
    }
    const resolvedRef = metadataCache.on('resolved', onResolved)
    const changedRef = metadataCache.on('changed', check)
    const stop = (): void => {
      if (stopped) return
      stopped = true
      checkStartup = null
      stopStartup = null
      metadataCache.offref(resolvedRef)
      metadataCache.offref(changedRef)
    }
    checkStartup = check
    stopStartup = stop
    plugin.register(stop)
  })
  const inProjectFolder = (file: TFile): boolean =>
    isFileInFolder(file, plugin.pathManager.getProjectFolderPath(), { markdownOnly: true })
  plugin.registerEvent(
    vault.on('create', (file) => {
      if (!ready || !(file instanceof TFile) || !inProjectFolder(file)) return
      if (isProjectMetadataReady(plugin.app, file)) {
        if (listOpenProjects(plugin.app, plugin.pathManager).includes(file)) {
          order.created(file)
          notifyProjectOrderChanged(plugin.app)
        } else {
          order.rememberFile(file)
        }
        return
      }
      order.deferCreate(file)
    }),
  )
  plugin.registerEvent(
    metadataCache.on('changed', (changedFile) => {
      if (!order.takePending(changedFile)) return
      if (inProjectFolder(changedFile) && listOpenProjects(plugin.app, plugin.pathManager).includes(changedFile)) {
        order.created(changedFile)
        notifyProjectOrderChanged(plugin.app)
      } else if (vault.getFileByPath(changedFile.path) === changedFile) {
        order.rememberFile(changedFile)
      }
    }),
  )
  plugin.registerEvent(
    vault.on('rename', (file, oldPath) => {
      let moved = true
      if (file instanceof TFile) {
        moved = order.rename(oldPath, file)
      } else {
        order.changePath(oldPath, file.path)
      }
      if (moved) syncPinnedProjectsOnRename(plugin, oldPath, file.path)
      checkStartup?.()
    }),
  )
  plugin.registerEvent(
    vault.on('delete', (file) => {
      if (file instanceof TFile) order.dropPending(file)
      order.changePath(file.path)
      syncPinnedProjectsOnDelete(plugin, file.path)
      checkStartup?.()
    }),
  )
}

/** Deduplicated, normalized vault paths from stored pinned-project settings. */
export function normalizePinnedProjects(pinnedPaths: readonly unknown[] | undefined): string[] {
  if (!Array.isArray(pinnedPaths)) return []
  const seen = new Set<string>()
  const normalized: string[] = []
  for (const entry of pinnedPaths) {
    if (typeof entry !== 'string') continue
    const trimmed = entry.trim()
    if (!trimmed) continue
    const clean = normalizePath(trimmed)
    if (seen.has(clean)) continue
    seen.add(clean)
    normalized.push(clean)
  }
  return normalized
}

export function isProjectPinned(pinnedPaths: readonly string[] | undefined, projectPath: string): boolean {
  const target = normalizePath(projectPath)
  return normalizePinnedProjects(pinnedPaths).includes(target)
}

export function togglePinnedProject(pinnedPaths: readonly string[] | undefined, projectPath: string): string[] {
  const target = normalizePath(projectPath)
  const current = normalizePinnedProjects(pinnedPaths)
  return current.includes(target) ? current.filter((path) => path !== target) : [...current, target]
}

/** Drops paths whose file no longer exists in the vault. */
export function pruneMissingPinnedProjects(
  app: Pick<App, 'vault'>,
  pinnedPaths: readonly string[] | undefined,
): string[] {
  return normalizePinnedProjects(pinnedPaths).filter(
    (path) => app.vault.getAbstractFileByPath(path) instanceof TFile,
  )
}

/** Rewrites a pinned path after a file or folder rename; null when nothing matched. */
export function renamePinnedProject(
  pinnedPaths: readonly string[] | undefined,
  oldPath: string,
  newPath: string,
): string[] | null {
  const current = normalizePinnedProjects(pinnedPaths)
  const from = normalizePath(oldPath)
  const to = normalizePath(newPath)
  if (!from || !to || from === to) return null
  let changed = false
  const mapped = current.map((entry) => {
    if (entry === from) {
      changed = true
      return to
    }
    if (entry.startsWith(`${from}/`)) {
      changed = true
      return normalizePath(`${to}${entry.slice(from.length)}`)
    }
    return entry
  })
  return changed ? normalizePinnedProjects(mapped) : null
}

/** Removes a deleted file or folder from pinned paths; null when nothing matched. */
export function removePinnedProject(
  pinnedPaths: readonly string[] | undefined,
  deletedPath: string,
): string[] | null {
  const current = normalizePinnedProjects(pinnedPaths)
  const target = normalizePath(deletedPath)
  if (!target) return null
  const next = current.filter((entry) => entry !== target && !entry.startsWith(`${target}/`))
  return next.length === current.length ? null : next
}

/** The pinned projects and those off the list follow their notes the same way, and are saved once. */
function syncPaths(
  plugin: PinnedPlugin, follow: (paths: readonly string[] | undefined) => string[] | null, failure: string,
): boolean {
  let changed = false
  for (const key of ['pinnedProjects', 'hiddenProjects'] as const) {
    const next = follow(plugin.settings[key])
    if (!next) continue
    plugin.settings[key] = next
    changed = true
  }
  if (!changed) return false
  void plugin.saveSettings().catch((error: unknown) => console.error(failure, error))
  return true
}

/** Updates the settings synchronously if `oldPath` was pinned or off the list, then persists. */
export function syncPinnedProjectsOnRename(plugin: PinnedPlugin, oldPath: string, newPath: string): boolean {
  return syncPaths(plugin, (paths) => renamePinnedProject(paths, oldPath, newPath), '[Project] Could not save renamed project')
}

/** Updates the settings synchronously if `deletedPath` was pinned or off the list, then persists. */
export function syncPinnedProjectsOnDelete(plugin: PinnedPlugin, deletedPath: string): boolean {
  return syncPaths(plugin, (paths) => removePinnedProject(paths, deletedPath), '[Project] Could not save deleted project')
}

/** Orders pinned projects ahead of unpinned ones, keeping alphabetical order within each group. */
export function sortProjectsWithPinnedFirst<T extends Pick<TFile, 'path'>>(
  files: readonly T[],
  pinnedPaths: readonly string[] | undefined,
): T[] {
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path, undefined, { sensitivity: 'base' }))
  const pinnedSet = new Set(normalizePinnedProjects(pinnedPaths))
  if (pinnedSet.size === 0) return sorted
  const pinned: T[] = []
  const unpinned: T[] = []
  for (const file of sorted) {
    if (pinnedSet.has(normalizePath(file.path))) pinned.push(file)
    else unpinned.push(file)
  }
  return [...pinned, ...unpinned]
}

/** The projects that are not done, to choose from (with pinned ones on top when `pinnedPaths` is given). */
export function listOpenProjects(
  app: Pick<App, 'vault' | 'metadataCache'>,
  pathManager: Pick<PathManagerLike, 'getProjectFolderPath'>,
  pinnedPaths?: readonly string[],
): TFile[] {
  const folder = pathManager.getProjectFolderPath()
  if (!folder) return []
  const open = listFilesInFolder(app, folder, { markdownOnly: true }).filter((file) => {
    const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter
    if (isProjectInstructionsFrontmatter(frontmatter)) return false
    const status: unknown = frontmatter?.status
    return typeof status !== 'string' || !['done', 'completed'].includes(status.trim().toLowerCase())
  })
  return sortProjectsWithPinnedFirst(open, pinnedPaths)
}
