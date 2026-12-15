import type { DataAdapter, Vault } from 'obsidian'
import { FOLDER_NAME_PAIRS } from '@/services/folderNames'
import { PathService } from '@/services/PathService'
import type { V2TimerFile } from '@/features/core/services/RunningTasksService'

// The released log writer retains the old group's AI/Logs path even if
// settings fail to load or the task now lives in a different folder.
// A contradictory value (null) must not fall back to a task path.
export function releasedTimerGroup(writer: object): string | undefined | null {
  try {
    const { deps } = writer as { deps?: { pathManager?: { getAiLogsPath(): string } } }
    if (!deps?.pathManager) return
    const path = deps.pathManager.getAiLogsPath()
    const suffix = '/' + PathService.SUBDIR.aiLogs
    const root = path.slice(0, -suffix.length)
    if (!path.endsWith(suffix) || root.split('/').some((part) => !part || part === '.' || part === '..')) return null
    return root === PathService.GROUP || root.endsWith('/' + PathService.GROUP) ? root : null
  } catch { return null }
}

function taskGroup(taskPath: string): string | undefined {
  const parts = taskPath.split('/')
  const names = FOLDER_NAME_PAIRS.task
  let root: string | undefined
  for (const [index, part] of parts.entries()) {
    if (!part || part === '.' || part === '..') return
    if (part !== PathService.GROUP || (parts[index + 1] !== names.singular && parts[index + 1] !== names.plural)) continue
    if (root) return
    root = parts.slice(0, index + 1).join('/')
  }
  return root
}

// The released writer identifies the group, not the Log/Logs choice.
// A successor's settings cannot disambiguate two existing boards.
export function legacyTimerFile(vault: Vault, group: string | undefined | null, taskPath?: string): V2TimerFile | undefined {
  const root = group === undefined && taskPath ? taskGroup(taskPath) : group
  if (!root) return
  try {
    const files = Object.values(FOLDER_NAME_PAIRS.log)
      .map((folder) => `${root}/${folder}/running-task.json`)
      .filter((path) => vault.getAbstractFileByPath(path)?.path === path)
    if (files.length === 1) return { adapter: vault.adapter, path: files[0] }
  } catch { /* A missing index cannot establish which board belongs to v2. */ }
}

export function matchesTimerFile(vault: Vault, group: string | undefined | null, file: V2TimerFile): boolean {
  if (file.adapter !== vault.adapter || group === null) return false
  // Even without a log writer, the configured path must not silently
  // select a different board when both spellings exist.
  const folders = file.path.split('/').slice(0, -2)
  const root = group ?? (folders[folders.length - 1] === PathService.GROUP ? folders.join('/') : undefined)
  return !root || legacyTimerFile(vault, root)?.path === file.path
}

interface Watch {
  path: string
  accept: (raw: string) => void
}

interface Observation {
  watches: Map<symbol, Watch>
  restore: () => void
}

const observations = new WeakMap<DataAdapter, Observation>()

// Published v2 views serialize deletion behind previously accepted writes in
// a private queue. Only the read made by that bundle can see its committed
// input. Share a single, temporary instance method across overlapping tokens.
function install(adapter: DataAdapter): Observation | undefined {
  const own = Object.getOwnPropertyDescriptor(adapter, 'read')
  if (own && (!('value' in own) || (!own.writable && !own.configurable))) return
  const original = Reflect.get(adapter, 'read')
  if (typeof original !== 'function') return
  const watches = new Map<symbol, Watch>()
  const installed = () => Object.getOwnPropertyDescriptor(adapter, 'read')?.value === read
  function read(this: DataAdapter, ...args: Parameters<DataAdapter['read']>) {
    const result = original.apply(this, args)
    if (this !== adapter || !watches.size) return result
    try {
      for (const [id, { path }] of watches) {
        if (args[0] !== path || !installed()) continue
        // The caller receives its original promise, including any rejection.
        // A late result or a wrapper retained by another plugin must be inert.
        void result.then((raw) => {
          if (installed()) watches.get(id)?.accept(raw)
        }).catch(() => { /* A failed or unrecognised read provides no evidence. */ })
      }
    } catch { /* Even a nonstandard return value belongs to the caller. */ }
    return result
  }
  Object.defineProperty(adapter, 'read', own
    ? { ...own, value: read }
    : { configurable: true, writable: true, value: read })
  return {
    watches,
    restore: () => {
      if (!installed()) return
      if (own) Object.defineProperty(adapter, 'read', own)
      else Reflect.deleteProperty(adapter, 'read')
    },
  }
}

export function observeV2TimerRead({ adapter, path }: V2TimerFile, accept: Watch['accept']): (() => void) | undefined {
  const observation = observations.get(adapter) ?? install(adapter)
  if (!observation) return
  observations.set(adapter, observation)
  const id = Symbol()
  observation.watches.set(id, { path, accept })
  return () => {
    if (!observation.watches.delete(id) || observation.watches.size) return
    observations.delete(adapter)
    try { observation.restore() } catch { /* A locked replacement is now inert. */ }
  }
}
