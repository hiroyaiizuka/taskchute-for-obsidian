import { type Component, TFile, normalizePath, type App } from 'obsidian'
import type { PathManagerLike, TaskChutePluginLike } from '@/types'
import { isFileInFolder, listFilesInFolder } from '@/utils/vaultFiles'
import { isProjectInstructionsFrontmatter } from './instructions/ProjectInstructionsConfig'

type PinnedPlugin = Pick<TaskChutePluginLike, 'settings' | 'saveSettings'>
type OrderSettings = Pick<TaskChutePluginLike['settings'], 'projectOrder' | 'pinnedProjects'>

const projectLists = new WeakMap<App, { plugin: TaskChutePluginLike; listeners: Set<() => void> }>()

export function chatProjectComparator(app: App): ((a: string, b: string) => number) | undefined {
  const source = projectLists.get(app)
  if (!source) return undefined
  const compare = projectComparator(source.plugin.settings)
  const folder = source.plugin.pathManager.getProjectFolderPath()
  const open = new Map<string, boolean>()
  const inList = (path: string): boolean => {
    const cached = open.get(path)
    if (cached !== undefined) return cached
    const file = app.vault.getFileByPath(path)
    const shown = !!file && isFileInFolder(file, folder, { markdownOnly: true }) && isOpenProject(app, file)
    open.set(path, shown)
    return shown
  }
  return (a, b) => Number(inList(b)) - Number(inList(a)) || compare(a, b)
}

export function onProjectOrderChange(app: App, listener: () => void): () => void {
  const listeners = projectLists.get(app)?.listeners
  listeners?.add(listener)
  return () => listeners?.delete(listener)
}

export function notifyProjectOrderChange(app: App): void {
  projectLists.get(app)?.listeners.forEach((listener) => listener())
}

export function projectComparator(settings: OrderSettings): (a: string, b: string) => number {
  const pinned = new Set(normalizePinnedProjects(settings.pinnedProjects))
  const rank = new Map(normalizePinnedProjects(settings.projectOrder).map((path, i) => [path, i]))
  return (a, b) =>
    Number(pinned.has(b)) - Number(pinned.has(a)) ||
    (rank.get(a) ?? -1) - (rank.get(b) ?? -1) ||
    a.localeCompare(b, undefined, { sensitivity: 'base' }) || a.localeCompare(b)
}

export function allProjectPaths(settings: OrderSettings, paths: string[]): string[] {
  return [...new Set([...normalizePinnedProjects(settings.projectOrder), ...paths])].sort(projectComparator(settings))
}

/** Keep saved slots for projects absent on this device or hidden by status. */
export function moveProject(
  settings: OrderSettings, paths: string[], from: string, to: string,
): string[] | null {
  const pinned = new Set(normalizePinnedProjects(settings.pinnedProjects))
  if (from === to || pinned.has(from) !== pinned.has(to)) return null
  const visible = new Set(paths)
  if (!visible.has(from) || !visible.has(to)) return null
  const all = allProjectPaths(settings, paths)
  const ordered = all.filter((path) => visible.has(path))
  const target = ordered.indexOf(to)
  ordered.splice(ordered.indexOf(from), 1)
  ordered.splice(target, 0, from)
  let index = 0
  return all.map((path) => visible.has(path) ? ordered[index++] : path)
}

export function watchPinnedProjects(plugin: TaskChutePluginLike & Pick<Component, 'registerEvent' | 'register'>): void {
  const { vault } = plugin.app
  const source = { plugin, listeners: new Set<() => void>() }
  projectLists.set(plugin.app, source)
  plugin.register(() => {
    if (projectLists.get(plugin.app) === source) projectLists.delete(plugin.app)
  })
  plugin.registerEvent(vault.on('rename', (file, oldPath) => syncPinnedProjectsOnRename(plugin, oldPath, file.path)))
  plugin.registerEvent(vault.on('delete', (file) => syncPinnedProjectsOnDelete(plugin, file.path)))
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
  const moved = new Map<string, string>()
  for (const entry of current) {
    if (entry === from || entry.startsWith(`${from}/`)) {
      moved.set(entry, normalizePath(`${to}${entry.slice(from.length)}`))
    }
  }
  if (!moved.size) return null
  // A deleted destination may still have a slot. Keep the source's position instead.
  const destinations = new Set(moved.values())
  return current
    .filter((entry) => moved.has(entry) || !destinations.has(entry))
    .map((entry) => moved.get(entry) ?? entry)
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

function syncPaths(plugin: PinnedPlugin, pins: string[] | null, order: string[] | null): boolean {
  if (!pins && !order) return false
  if (pins) plugin.settings.pinnedProjects = pins
  if (order) plugin.settings.projectOrder = order
  void plugin.saveSettings().catch((error: unknown) => {
    console.error('[Project] Could not save project paths', error)
  })
  return true
}

export function syncPinnedProjectsOnRename(plugin: PinnedPlugin, oldPath: string, newPath: string): boolean {
  return syncPaths(
    plugin,
    renamePinnedProject(plugin.settings.pinnedProjects, oldPath, newPath),
    renamePinnedProject(plugin.settings.projectOrder, oldPath, newPath),
  )
}

export function syncPinnedProjectsOnDelete(plugin: PinnedPlugin, deletedPath: string): boolean {
  const pins = removePinnedProject(plugin.settings.pinnedProjects, deletedPath)
  // A synced deletion alone must not write this device's entire settings over newer ones.
  if (!pins) return false
  return syncPaths(plugin, pins, removePinnedProject(plugin.settings.projectOrder, deletedPath))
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
  const open = listFilesInFolder(app, folder, { markdownOnly: true }).filter((file) => isOpenProject(app, file))
  return sortProjectsWithPinnedFirst(open, pinnedPaths)
}

function isOpenProject(app: Pick<App, 'metadataCache'>, file: TFile): boolean {
  const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter
  if (isProjectInstructionsFrontmatter(frontmatter)) return false
  const status: unknown = frontmatter?.status
  return typeof status !== 'string' || !['done', 'completed'].includes(status.trim().toLowerCase())
}
