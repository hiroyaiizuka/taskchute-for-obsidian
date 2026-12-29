import { TFile, type App } from 'obsidian'
import { extractTaskIdFromFrontmatter as idOf } from './TaskIdManager'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { readTaskFrontmatter } from '@/utils/taskFrontmatter'
import type { TaskChutePluginLike } from '@/types'
import type DayStateStoreService from './DayStateStoreService'
import type { PathService } from './PathService'

type Context = Pick<App, 'vault' | 'metadataCache'>
type Move = (base: string) => Promise<void>
const pending = new WeakMap<PathService, Map<string, Map<TFile, Move>>>()
const protectedPaths = new WeakMap<object, Map<string, Set<string | undefined>>>()

// The saved folder name says nothing about an unkeyed timer at a reused path.
const competingLogs = new WeakSet<object>()
export function noteLogConflict(app: Pick<App, 'vault'>, conflict: boolean) {
  if (!app?.vault) return
  if (conflict) competingLogs.add(app.vault)
  else competingLogs.delete(app.vault)
}

// A choice of log folder does not identify the original owner of a legacy slot.
export function keepPathSlot(app: Pick<App, 'vault'>, taskId?: string): boolean {
  return !!taskId && competingLogs.has(app?.vault)
}

function protect(app: Context, path: string, id?: string) {
  let paths = protectedPaths.get(app.vault)
  if (!paths) protectedPaths.set(app.vault, paths = new Map<string, Set<string | undefined>>())
  let owners = paths.get(path)
  if (!owners) paths.set(path, owners = new Set<string | undefined>())
  owners.add(id)
}

// A folder choice is unrelated to the owner of a path-only slot. Keep the
// file that was assigned the slot or moved before a folder could be chosen.
const slotOwners = new WeakMap<object, Map<string, TFile>>()

export function rememberSlot(app: Pick<App, 'vault'>, path: string, file: TFile) {
  if (!app?.vault) return
  let owners = slotOwners.get(app.vault)
  if (!owners) slotOwners.set(app.vault, owners = new Map<string, TFile>())
  owners.set(path, file)
}

export function ambiguousSlot(app: Pick<App, 'vault'>, path: string, file?: TFile) {
  const owner = slotOwners.get(app?.vault)?.get(path)
  return !!owner && owner !== (file ?? app.vault.getAbstractFileByPath(path))
}

// A new assignment to a free day at a reused path does not claim other days.
type SlotPaths = Partial<Pick<PathService, 'peekGroupFolderPath'>>
type Assignment = { paths: SlotPaths; base: string; path: string; slot: string }
const assigned = new WeakMap<TFile, Map<string, Assignment>>()

export function recordAssignment(file: TFile, paths: SlotPaths, base: string, date: string, slot?: string) {
  const days = assigned.get(file) ?? new Map<string, Assignment>()
  if (slot) days.set(date, { paths, base, path: file.path, slot })
  else days.delete(date)
  assigned.set(file, days)
}

export function slotPathForDay(app: Pick<App, 'vault'>, paths: SlotPaths, date: string, path: string) {
  if (!ambiguousSlot(app, path)) return path
  const file = app.vault.getAbstractFileByPath(path)
  const own = file instanceof TFile && assigned.get(file)?.get(date)
  return own && own.path === path && own.paths === paths && own.base === paths.peekGroupFolderPath?.('log') ? path : ''
}

export async function moveAssignedSlots(plugin: TaskChutePluginLike, store: DayStateStoreService,
  file: TFile, from: string, to: string) {
  const paths = plugin.pathManager
  const days = assigned.get(file)
  if (!days) return
  for (const [date, entry] of days) {
    const current = () => entry.path === from && days.get(date) === entry &&
      entry.paths === paths && plugin.pathManager === paths && paths.peekGroupFolderPath?.('log') === entry.base &&
      file.path === to && plugin.app.vault.getAbstractFileByPath(to) === file
    if (!current()) continue
    const saved = await store.mutateSnapshot(date, state => {
      const slots = state.slotOverrides
      const meta = state.slotOverridesMeta
      if (!current() || slots[from] !== entry.slot || slots[to] !== undefined || meta?.[to]) return
      slots[to] = entry.slot
      delete slots[from]
      if (meta?.[from]) {
        meta[to] = meta[from]
        delete meta[from]
      }
    })
    if (current() && saved.slotOverrides[to] === entry.slot && !saved.slotOverrides[from]) entry.path = to
  }
}

export function moveSlotOwner(app: Pick<App, 'vault'>, from: string, to: string) {
  const owners = slotOwners.get(app?.vault)
  const file = owners?.get(from)
  if (owners && file) {
    owners.delete(from)
    owners.set(to, file)
    assigned.get(file)?.forEach(entry => { if (entry.path === from) entry.path = to })
  }
}

export function protectedPath(app: Pick<App, 'vault'>, path: string) {
  return protectedPaths.get(app?.vault)?.has(path) === true
}

// A path may now name a different task. A missing ID cannot break that tie.
export function belongs(app: Context, path: string, id?: string, metadataOnly = false) {
  const file = app?.vault?.getAbstractFileByPath?.(path)
  if (!(file instanceof TFile)) return !protectedPath(app, path)
  const frontmatter = app.metadataCache?.getFileCache?.(file)?.frontmatter
  const current = idOf(frontmatter)
  if (!id && !current && competingLogs.has(app.vault)) protect(app, path)
  // Preserve legacy display metadata on paths without an observed conflict.
  if (current !== id && frontmatter && (!metadataOnly || (id && current))) protect(app, path, id)
  const owners = protectedPaths.get(app.vault)?.get(path)
  return !owners || (!!id && current === id && !owners.has(id))
}

// A note can acquire an ID after its runs. This exception is for history only,
// never for a timer or for a path with competing owners.
function legacyHistory(app: Context, id?: string) {
  return !id && !competingLogs.has(app.vault)
}

export function unverifiedRun(app: Context, id?: string) {
  return !id && competingLogs.has(app.vault)
}

export function runBelongs(app: Context, path: string, id?: string) {
  // Reading a card is not evidence that a path changed hands.
  return !unverifiedRun(app, id) && belongs(app, path, id, legacyHistory(app, id))
}

export function discardMoves(pm: PathService) {
  pending.delete(pm)
}

// A cold view has no observed moves. Duplicate IDs are evidence of a conflict,
// never permission to relink either copy.
export async function selectedLog(pm: PathService, base: string, app: App, conflict: boolean) {
  if (!pm.canVerify() || pm.peekGroupFolderPath('log') !== base) return
  const task = pm.peekGroupFolderPath('task')
  if (task && app?.vault && app.metadataCache) {
    const byId = new Map<string, string>()
    for (const file of listFilesInFolder(app, task, { markdownOnly: true })) {
      const id = idOf(app.metadataCache.getFileCache(file)?.frontmatter)
      // An explicit choice cannot identify a legacy run.
      if (conflict) protect(app, file.path)
      if (!id) continue
      const previous = byId.get(id)
      if (previous && previous !== file.path) {
        protect(app, previous, id)
        protect(app, file.path, id)
      }
      byId.set(id, file.path)
    }
  }
  const moves = pending.get(pm)
  if (!moves) return
  for (const group of moves.values()) {
    for (const move of group.values()) {
      if (pending.get(pm) !== moves || !pm.canVerify() || pm.peekGroupFolderPath('log') !== base) return
      try { await move(base) } catch (error) { console.warn('Could not apply observed rename', error) }
    }
  }
  if (pending.get(pm) === moves) pending.delete(pm)
}

// The log identifies a run by date and instance. Only an accepted local stop
// links that key to the same file object, never to a later occupant of its path.
const completed = new WeakMap<TFile, Map<string, () => boolean>>()

export function rememberRun(plugin: TaskChutePluginLike, file: TFile, date: string, instance: string, base: string, active: () => boolean) {
  const paths = plugin.pathManager
  const runs = completed.get(file) ?? new Map<string, () => boolean>()
  runs.set(JSON.stringify([date, instance]), () => plugin.pathManager === paths && active() &&
    paths.peekGroupFolderPath?.('log') === base && (paths as PathService).canVerify?.() !== false)
  completed.set(file, runs)
}

export function linkedRun(app: Context, path: string, date?: string, instance?: string) {
  if (!instance || !date) return false
  const file = app?.vault?.getAbstractFileByPath?.(path)
  return file instanceof TFile && completed.get(file)?.get(JSON.stringify([date, instance]))?.() === true
}

export type RenameMatch = (id?: string, date?: string, instance?: string) => boolean

export async function trackRename(plugin: TaskChutePluginLike, file: TFile, old: string,
  id: string | undefined, store: DayStateStoreService, apply: (to: string, match: RenameMatch) => Promise<void>) {
  const pm = plugin.pathManager as PathService
  const app = plugin.app
  const vault = app.vault
  const base = pm.peekGroupFolderPath?.('log')
  if (pm.canVerify?.() === false) return
  if (base === null) {
    const taskRoot = pm.peekGroupFolderPath('task')
    if (!taskRoot || !old.startsWith(taskRoot + '/')) return
    protect(app, old, id)
    if (!ambiguousSlot(app, old, file)) rememberSlot(app, old, file)
    if (!id && !assigned.has(file)) return
    const { singularPath, pluralPath } = pm.getCandidateFolderPaths('log')
    let moves = pending.get(pm)
    if (!moves) pending.set(pm, moves = new Map<string, Map<TFile, Move>>())
    let group = moves.get(old)
    if (!group) moves.set(old, group = new Map<TFile, Move>())
    group.set(file, async selected => {
      if (selected !== singularPath && selected !== pluralPath) return
      const to = file.path
      if (!to.startsWith(taskRoot + '/')) return
      const folder = vault.getAbstractFileByPath(selected)
      const current = () => pending.get(pm) === moves && pm === plugin.pathManager && app.vault === vault &&
        pm.canVerify() && pm.peekGroupFolderPath('task') === taskRoot && pm.peekGroupFolderPath('log') === selected &&
        folder && vault.getAbstractFileByPath(selected) === folder &&
        file.path === to && vault.getAbstractFileByPath(to) === file && idOf(app.metadataCache.getFileCache(file)?.frontmatter) === id
      if (!current() || idOf(await readTaskFrontmatter(app, file)) !== id || !current()) return
      if (!ambiguousSlot(app, to, file)) await moveAssignedSlots(plugin, store, file, old, to)
      if (!id || !current()) return
      const hits = listFilesInFolder(app, taskRoot, { markdownOnly: true }).filter(f => idOf(app.metadataCache.getFileCache(f)?.frontmatter) === id)
      if (hits.length !== 1 || hits[0] !== file) return
      await apply(to, saved => saved === id && !!current())
    })
    return
  }
  const dest = file.path
  if (!id && competingLogs.has(vault)) protect(app, old)
  if (id && protectedPath(app, old) && app.vault.getMarkdownFiles?.().some(other =>
    other !== file && idOf(app.metadataCache.getFileCache(other)?.frontmatter) === id)) {
    protect(app, old, id)
    return
  }
  await apply(dest, (saved, date, instance) => {
    if (pm.canVerify?.() === false || pm.peekGroupFolderPath?.('log') !== base || file.path !== dest) return false
    if (!saved && !id && vault.getAbstractFileByPath?.(dest) === file && linkedRun(app, dest, date, instance)) return true
    // Only the log supplies a date. An unlinked timer still needs matching IDs.
    if (date && id && legacyHistory(app, saved) && !protectedPath(app, old) &&
      vault.getAbstractFileByPath(dest) === file && !vault.getAbstractFileByPath(old)) return true
    if (saved !== id && (saved || id)) protect(app, old, saved)
    const owners = protectedPaths.get(vault)?.get(old)
    return !owners || (!!saved && saved === id && !owners.has(saved))
  })
}
