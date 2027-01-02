import { TFile, type App, type Plugin } from 'obsidian'
import { extractTaskIdFromFrontmatter as idOf } from './taskIdFields'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { readTaskFrontmatter } from '@/utils/taskFrontmatter'
import type { DayState, RecipeProgressEntry, TaskChutePluginLike } from '@/types'
import type DayStateStoreService from './DayStateStoreService'
import type { PathService } from './PathService'

type Context = Pick<App, 'vault' | 'metadataCache'>
type Move = (base: string) => Promise<void>
const pending = new WeakMap<PathService, Map<string, Map<TFile, Move>>>()

/**
 * Why a path no longer vouches for the note of an ID.
 * - replaced: the note there said it has another ID. Its own word lifts this again.
 * - settled: a rename or a second note with the ID was seen. Nothing lifts this.
 * - copies, moved: these notes have to be read before it is one or the other.
 */
type Dispute = 'replaced' | 'settled' | { copies: TFile[] } | { moved: TFile }
const disputes = new WeakMap<object, Map<string, Map<string | undefined, Dispute>>>()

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

/** Whether a day keeps a time slot under the path beside that of the note's ID: it may be another note's. */
export function separateSlot(app: Pick<App, 'vault'>, day: DayState, path: string, id: string | undefined): boolean {
  return !!id && keepPathSlot(app, id) && day.slotOverrides[path] !== undefined &&
    (day.slotOverrides[id] !== undefined || day.slotOverridesMeta?.[id] !== undefined)
}

function disputesOf(app: Pick<App, 'vault'>, path: string) {
  return disputes.get(app?.vault)?.get(path)
}

function protect(app: Context, path: string, id: string | undefined, why: Dispute) {
  let paths = disputes.get(app.vault)
  if (!paths) disputes.set(app.vault, paths = new Map<string, Map<string | undefined, Dispute>>())
  let owners = paths.get(path)
  if (!owners) paths.set(path, owners = new Map<string | undefined, Dispute>())
  if (owners.get(id) !== 'settled') owners.set(id, why)
}

function lift(app: Context, path: string, id: string) {
  const owners = disputesOf(app, path)
  owners?.delete(id)
  if (owners?.size === 0) disputes.get(app.vault)?.delete(path)
}

// The index can lag behind a note. What the note itself said stands in for the
// index until either of them changes.
type NoteId = { id?: string }
const readings = new WeakMap<TFile, NoteId & { indexed?: string; mtime?: number }>()

function indexedId(app: Context, file: TFile): NoteId | undefined {
  const frontmatter = app.metadataCache?.getFileCache?.(file)?.frontmatter
  return frontmatter && { id: idOf(frontmatter) }
}

function knownId(app: Context, file: TFile): NoteId | undefined {
  const indexed = indexedId(app, file)
  const reading = readings.get(file)
  return reading && reading.indexed === indexed?.id && reading.mtime === file.stat?.mtime ? reading : indexed
}

/** Undefined when the note cannot be read, which says nothing about its ID. */
async function readNote(app: Context, file: TFile): Promise<NoteId | undefined> {
  const indexed = indexedId(app, file)?.id
  const mtime = file.stat?.mtime
  const fields = await readTaskFrontmatter(app, file)
  if (!fields) return
  const reading = { id: idOf(fields), indexed, mtime }
  readings.set(file, reading)
  return reading
}

// The file last seen with an ID at a path. Without an ID in the note, only this tells
// another note under the name (another file) from one that has yet to get its ID.
const holders = new WeakMap<object, Map<string, TFile>>()
const holderKey = (path: string, id: string) => JSON.stringify([path, id])

function rememberHolder(app: Context, path: string, id: string | undefined, file: TFile) {
  if (!id) return
  let files = holders.get(app.vault)
  if (!files) holders.set(app.vault, files = new Map<string, TFile>())
  files.set(holderKey(path, id), file)
}

// Since when a file has had its name, as seen here.
const removed = new WeakMap<object, Map<string, number>>()
type Taken = { file: TFile; at: number; initial: boolean }
const taken = new WeakMap<object, Map<string, Taken>>()

function rememberTaken(app: Pick<App, 'vault'>, file: unknown, initial = false) {
  if (!(file instanceof TFile) || file.extension !== 'md') return
  let names = taken.get(app.vault)
  if (!names) taken.set(app.vault, names = new Map<string, Taken>())
  names.set(file.path, { file, at: Date.now(), initial: initial && !names.has(file.path) })
}

/** Since when a file has had a name; undefined when that was not seen. */
export function takenSince(app: Pick<App, 'vault'>, path: string, file: TFile): number | undefined {
  const seen = taken.get(app.vault)?.get(path)
  return seen?.file === file ? seen.at : undefined
}

/** Whether another file has, or had, a name since this one left it. */
export function usedAgain(app: Pick<App, 'vault'>, path: string, file: TFile): boolean {
  const last = taken.get(app.vault)?.get(path)?.file ?? app.vault.getAbstractFileByPath(path)
  return !!last && last !== file
}

/** Also while no view is open: a note that leaves its name takes its ID with it. */
export function watchNoteIds(plugin: Plugin) {
  const { app } = plugin
  plugin.registerEvent(app.metadataCache.on('deleted', (file, cache) => {
    rememberHolder(app, file.path, idOf(cache?.frontmatter), file)
    const times = removed.get(app.vault) ?? new Map<string, number>()
    times.set(file.path, Date.now())
    removed.set(app.vault, times)
  }))
  plugin.registerEvent(app.vault.on('create', (file) => rememberTaken(app, file, app.workspace?.layoutReady === false)))
  plugin.registerEvent(app.vault.on('rename', (file, old) => {
    rememberTaken(app, file)
    if (file instanceof TFile) rememberHolder(app, old, knownId(app, file)?.id, file)
  }))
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

/** The IDs that notes got while their timer ran here. */
export const lateIds = new WeakMap<TFile, string>()

function noteOfKey(app: Pick<App, 'vault'>, key: string) {
  const path = /^(?:task:)?(.+?\.md)::/.exec(key)?.[1]
  const file = path && app.vault.getAbstractFileByPath(path)
  return file instanceof TFile ? file : undefined
}

/** Where the checks of a row are kept by now: its note may have got an ID since the row was read. */
export function lateKey(app: Context, key: string, file?: TFile | null) {
  const id = file && lateIds.get(file)
  return id && belongs(app, file.path, id) ? key.replace(/^task:.+?\.md(?=::)/, () => `task:${id}`) : key
}

/** What a day keeps under a path is of the note that was there when it was written or first seen. */
export function rememberKeys(app: Pick<App, 'vault'>, keys: string[]) {
  for (const key of keys) {
    const file = noteOfKey(app, key)
    if (file) rememberSlot(app, key, file)
  }
}

export type LateRecipeEdit = { file: TFile; to: string; original: RecipeProgressEntry; next: RecipeProgressEntry; atId?: boolean }

/** Orders and checks follow the ID together. Publish checks only after the month write succeeds. */
export async function followLateIds(app: Context, state: DayState,
  save: (move: (day: DayState) => void) => Promise<unknown>,
  date: string, edits?: ReadonlyMap<string, LateRecipeEdit>) {
  const moves = new Map<string, string>()
  const recipes = new Map<string, { file: TFile; to: string; original: RecipeProgressEntry }>()
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
  const each = (day: DayState, act: (kept: Record<string, unknown>, key: string, to: string) => void) => {
    for (const kept of [day.orders, day.ordersMeta] as Array<Record<string, unknown> | undefined>) {
      for (const [key, to] of moves) if (kept && key in kept && (!(to in kept) || same(kept[to], kept[key]))) act(kept, key, to)
    }
  }
  for (const key of Object.keys({ ...state.orders, ...state.ordersMeta, ...state.recipeProgress })) {
    const file = noteOfKey(app, key)
    if (!file || ambiguousSlot(app, key, file)) continue
    rememberSlot(app, key, file)
    const id = lateIds.get(file)
    if (!id) continue
    const original = state.recipeProgress?.[key]
    if (original) {
      const to = lateKey(app, key, file)
      if (to !== key) {
        const pending = pendingChecks.get(file) ?? new Map<string, string>()
        pendingChecks.set(file, pending)
        if (state.recipeProgress?.[to]) pending.delete(date + to)
        else {
          pending.set(date + to, key)
          recipes.set(key, { file, to, original })
        }
      }
    } else moves.set(key, key.replace(file.path, () => id))
  }
  let found = false
  each(state, (kept, key, to) => { kept[to] = kept[key]; found = true })
  for (const [key, edit] of edits ?? []) {
    if (edit.atId) recipes.set(key, edit)
  }
  if (!found && !recipes.size) return recipes
  try {
    await save(day => {
      each(day, (kept, key, to) => { kept[to] = kept[key]; delete kept[key] })
      const kept = day.recipeProgress
      for (const [key, { file, to, original }] of recipes) {
        const edit = edits?.get(key)
        if (!kept || noteOfKey(app, key) !== file || ambiguousSlot(app, key, file) ||
          lateKey(app, key, file) !== to ||
          (edit?.atId ? kept[key] || !same(kept[to], original) : kept[to] || !same(kept[key], original)) ||
          (edit && (edit.file !== file || edit.to !== to || !same(edit.original, original)))) {
          // mutateSnapshot replays this callback on the live day. A skipped
          // disk move must never become a successful move only in memory.
          recipes.delete(key)
          failedRecipeMoves.add(original)
          continue
        }
        kept[to] = edit?.next ?? kept[key]
        delete kept[key]
      }
    })
    for (const [key, { file, to }] of recipes) {
      if (!state.recipeProgress?.[key]) pendingChecks.get(file)?.delete(date + to)
    }
  } catch (error) {
    console.warn('Could not save what a note kept before it had an ID', error)
    for (const { original } of recipes.values()) failedRecipeMoves.add(original)
    return
  }
  return recipes
}

// Keep a reference to the existing key, never a second writable copy of the checks.
const pendingChecks = new WeakMap<TFile, Map<string, string>>()
export function pendingRecipeKey(file: TFile, date: string, key: string) {
  return pendingChecks.get(file)?.get(date + key)
}

const failedRecipeMoves = new WeakSet<RecipeProgressEntry>()
export function recipeMoveFailed(entry: RecipeProgressEntry) {
  return failedRecipeMoves.has(entry)
}

// A new assignment to a free day at a reused path does not claim other days.
type SlotPaths = Partial<Pick<PathService, 'peekGroupFolderPath'>>
type Assignment = { paths: SlotPaths; base: string; path: string; slot: string; at: number }
const assigned = new WeakMap<TFile, Map<string, Assignment>>()

export function recordAssignment(file: TFile, paths: SlotPaths, base: string, date: string, slot?: string) {
  const days = assigned.get(file) ?? new Map<string, Assignment>()
  if (slot) days.set(date, { paths, base, path: file.path, slot, at: Date.now() })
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
    // The month as another device saved it meanwhile, not as it was read before.
    const same = await plugin.dayStateService.isCurrent?.(date.slice(0, 7)).catch(() => null)
    if (same === null) continue
    if (same === false) store.clear()
    const saved = await store.mutateSnapshot(date, state => {
      const slots = state.slotOverrides
      const meta = state.slotOverridesMeta
      const newer = Number(meta?.[from]?.updatedAt) > entry.at // An older one is not of this note.
      if (newer && plugin.app.vault.getAbstractFileByPath(from)) return // It is of the note that has the name now.
      if (newer && slots[from]) entry.slot = slots[from]
      if (!current() || slots[from] !== entry.slot || slots[to] !== undefined || meta?.[to]) return
      slots[to] = entry.slot
      delete slots[from]
      if (meta?.[from]) {
        meta[to] = meta[from]
        delete meta[from]
      }
    }).catch((error) => void console.warn('Could not move the time slot of a renamed note', error))
    if (saved && current() && saved.slotOverrides[to] === entry.slot && !saved.slotOverrides[from]) entry.path = to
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

export function couldHaveStartedHere(app: Context, file: TFile, start: number) {
  // Obsidian also announces existing files as created when it first loads the vault.
  const seen = taken.get(app.vault)?.get(file.path)
  return !protectedPath(app, file.path) && (removed.get(app.vault)?.get(file.path) ?? 0) < start &&
    (!seen || (seen.file === file && (seen.initial || seen.at <= start)))
}

export function replacedLegacyNote(app: Context, path: string) {
  protect(app, path, undefined, 'settled')
}

export function protectedPath(app: Pick<App, 'vault'>, path: string) {
  return disputesOf(app, path) !== undefined
}

// A path may now name a different task. A missing ID cannot break that tie.
// This only judges by what is known: a lagging index is no reason to remember a conflict.
export function belongs(app: Context, path: string, id?: string, metadataOnly = false) {
  const owners = disputesOf(app, path)
  const file = app?.vault?.getAbstractFileByPath?.(path)
  if (!(file instanceof TFile)) return !owners
  const known = knownId(app, file)
  if (owners) return !!id && known?.id === id && !owners.has(id)
  if (!id && !known?.id) return !competingLogs.has(app.vault)
  // Preserve legacy display metadata on paths without an observed conflict.
  return !known || known.id === id || (metadataOnly && !(id && known.id))
}

/** Whether a note is the one of an ID. Unknown is neither: ask again on the next load. */
export type Owner = 'own' | 'other' | 'unknown'

/** Asks the note where the index cannot confirm the ID, and remembers only what the note said. */
export async function settleOwner(app: Context, path: string, id?: string, metadataOnly = false): Promise<Owner> {
  const file = app?.vault?.getAbstractFileByPath?.(path)
  await settleDispute(app, path, id)
  if (file instanceof TFile) {
    const indexed = indexedId(app, file)?.id
    const holder = id && holders.get(app.vault)?.get(holderKey(path, id))
    const anotherFile = !!holder && holder !== file
    const doubtful = id ? anotherFile || indexed !== id || disputesOf(app, path)?.get(id) === 'replaced'
      : !!indexed && !metadataOnly
    if (doubtful) {
      const note = await readNote(app, file)
      if (app.vault.getAbstractFileByPath(path) !== file) return 'unknown'
      if (!note || (id && !note.id)) {
        // A note without an ID may still get this one, by sync or from the index of another device.
        if (note && anotherFile) protect(app, path, id, 'replaced')
        else if (!disputesOf(app, path)?.has(id)) return 'unknown'
      } else if (note.id !== id) protect(app, path, id, 'replaced')
      else if (id && disputesOf(app, path)?.get(id) === 'replaced') lift(app, path, id)
    }
    const known = knownId(app, file)?.id
    if (known === id) rememberHolder(app, path, id, file)
    // Nothing will ever tell whose run it is. The other rows of the path have to know.
    if (!id && !known && competingLogs.has(app.vault)) protect(app, path, id, 'settled')
  }
  if (typeof disputesOf(app, path)?.get(id) === 'object') return 'unknown'
  return belongs(app, path, id, metadataOnly) ? 'own' : 'other'
}

/** Reads the notes a dispute waits for. It stays open while one that matters cannot be read. */
async function settleDispute(app: Context, path: string, id?: string) {
  const why = disputesOf(app, path)?.get(id)
  if (!id || typeof why !== 'object') return
  if ('copies' in why) {
    const notes = await Promise.all(why.copies.map(file => readNote(app, file)))
    const same = notes.filter(note => note?.id === id).length
    if (same > 1) protect(app, path, id, 'settled')
    else if (same + notes.filter(note => !note).length < 2) lift(app, path, id)
    return
  }
  const note = await readNote(app, why.moved)
  if (note?.id && note.id !== id) protect(app, path, id, 'replaced')
  // The row of the renamed note is found by the ID in the index.
  else if (note?.id && indexedId(app, why.moved)?.id === id) lift(app, path, id)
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
    const byId = new Map<string, TFile[]>()
    for (const file of listFilesInFolder(app, task, { markdownOnly: true })) {
      const id = knownId(app, file)?.id
      // An explicit choice cannot identify a legacy run.
      if (conflict) protect(app, file.path, undefined, 'settled')
      if (id) byId.set(id, [...byId.get(id) ?? [], file])
    }
    for (const [id, copies] of byId) {
      if (copies.length > 1) for (const { path } of copies) protect(app, path, id, { copies })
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
const completed = new WeakMap<object, Map<string, () => TFile | null | undefined>>()

export function rememberRun(plugin: TaskChutePluginLike, file: TFile, date: string, instance: string, base: string, active: () => boolean) {
  const paths = plugin.pathManager
  const { vault } = plugin.app
  const runs = completed.get(vault) ?? new Map<string, () => TFile | null | undefined>()
  const original = new WeakRef(file)
  runs.set(JSON.stringify([date, instance]), () => {
    if (plugin.pathManager !== paths || !active() || paths.peekGroupFolderPath?.('log') !== base ||
        (paths as PathService).canVerify?.() === false) return
    return original.deref() ?? null
  })
  completed.set(vault, runs)
}

export function forgetRun(app: Pick<App, 'vault'>, date: string, instance: string) {
  completed.get(app.vault)?.delete(JSON.stringify([date, instance]))
}

/** A collected original (null) still rules out a replacement. Undefined means no local evidence. */
export function startedNote(app: { vault: object }, date?: string, instance?: string) {
  return completed.get(app.vault)?.get(JSON.stringify([date, instance]))?.()
}

export function linkedRun(app: Context, path: string, date?: string, instance?: string) {
  if (!instance || !date) return false
  const file = app?.vault?.getAbstractFileByPath?.(path)
  return file instanceof TFile && startedNote(app, date, instance) === file
}

export type RenameMatch = (id?: string, date?: string, instance?: string) => boolean

export async function trackRename(plugin: TaskChutePluginLike, file: TFile, old: string,
  cachedId: string | undefined, store: DayStateStoreService, apply: (to: string, match: RenameMatch) => Promise<void>) {
  const pm = plugin.pathManager as PathService
  const app = plugin.app
  const vault = app.vault
  const leftAt = Date.now()
  if (pm.canVerify?.() === false) return
  const note = await readNote(app, file)
  const id = note ? note.id : cachedId
  const base = pm.peekGroupFolderPath?.('log')
  if (pm.canVerify?.() === false) return
  if (base === null) {
    const taskRoot = pm.peekGroupFolderPath('task')
    if (!taskRoot || !old.startsWith(taskRoot + '/')) return
    protect(app, old, id, 'settled')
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
        file.path === to && vault.getAbstractFileByPath(to) === file && knownId(app, file)?.id === id
      if (!current()) return
      const now = await readNote(app, file)
      if (!now || now.id !== id || !current()) return
      const again = usedAgain(app, old, file)
      const shared = ambiguousSlot(app, to, file) // Another note's day may still be under the name it got.
      if (!ambiguousSlot(app, old, file) && !(again && shared)) {
        const separate = shared || (id && separateSlot(app, await plugin.dayStateService.loadDay(new Date()), old, id))
        await store.renameTaskPath(old, to, separate ? 0 : undefined, ...(again ? [leftAt] : []))
      } else if (!shared) await moveAssignedSlots(plugin, store, file, old, to)
      if (!id || !current()) return
      const hits = listFilesInFolder(app, taskRoot, { markdownOnly: true }).filter(f => knownId(app, f)?.id === id)
      if (hits.length !== 1 || hits[0] !== file) return
      await apply(to, saved => saved === id && !!current())
    })
    return
  }
  const dest = file.path
  if (!id && competingLogs.has(vault)) protect(app, old, id, 'settled')
  if (id && protectedPath(app, old)) {
    const copies = listFilesInFolder(app, pm.peekGroupFolderPath?.('task'), { markdownOnly: true })
      .filter(other => other === file || knownId(app, other)?.id === id)
    if (copies.length > 1) {
      protect(app, old, id, { copies })
      await settleDispute(app, old, id)
      if (disputesOf(app, old)?.has(id)) return
    } else if (note && disputesOf(app, old)?.get(id) === 'replaced') lift(app, old, id)
  }
  await apply(dest, (saved, date, instance) => {
    if (pm.canVerify?.() === false || pm.peekGroupFolderPath?.('log') !== base) return false
    // Renamed again meanwhile: that rename waits for this one, and takes what this one puts under the free name.
    const here = vault.getAbstractFileByPath?.(dest) ?? (file.path !== dest && vault.getAbstractFileByPath?.(file.path))
    if (file.path !== dest && here !== file && !(id && saved === id)) return false
    if (!saved && !id && here === file && linkedRun(app, file.path, date, instance)) return true
    // Only the log supplies a date. An unlinked timer still needs matching IDs.
    if (date && id && legacyHistory(app, saved) && !protectedPath(app, old) &&
      here === file && !vault.getAbstractFileByPath(old)) return true
    if (saved !== id && (saved || id)) {
      // The rename is certain. Whose note it was is not, while it cannot be read or has no ID.
      protect(app, old, saved, note && (id || !saved) ? 'replaced' : { moved: file })
      return false
    }
    const owners = disputesOf(app, old)
    return !owners || (!!saved && saved === id && !owners.has(saved))
  })
}
