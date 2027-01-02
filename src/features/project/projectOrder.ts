import { Notice, type App, type TFile } from 'obsidian'
import { t } from '@/i18n'

const key = 'taskchute-plus.project-order.v1'
const orders = new WeakMap<App, ProjectOrder>()
const orderListeners = new WeakMap<App, Set<() => void>>()

export function onProjectOrderChanged(app: App, redraw: () => void): () => void {
  const listeners = orderListeners.get(app) ?? new Set<() => void>()
  orderListeners.set(app, listeners)
  listeners.add(redraw)
  return () => listeners.delete(redraw)
}

export function notifyProjectOrderChanged(app: App): void {
  orderListeners.get(app)?.forEach((redraw) => redraw())
}

export function isProjectMetadataReady(app: Pick<App, 'metadataCache'>, file: TFile): boolean {
  const { metadataCache } = app
  return (
    (metadataCache as { resolved?: boolean }).resolved !== false &&
    (metadataCache.getFileCache(file) != null || file.stat?.size === 0)
  )
}

export function projectOrder(app: App): ProjectOrder {
  let order = orders.get(app)
  if (!order) {
    order = new ProjectOrder(app)
    orders.set(app, order)
  }
  return order
}

function read(app: App): string[] | undefined {
  try {
    const value: unknown = app.loadLocalStorage(key)
    if (value == null) return []
    if (
      Array.isArray(value) &&
      value.every((path): path is string => typeof path === 'string' && path.length > 0) &&
      new Set(value).size === value.length
    ) {
      return value
    }
  } catch {
    return undefined
  }
  return undefined
}

class ProjectOrder {
  private saved: string[] | undefined
  private paths: string[]
  private startupPending = false
  private readonly seen = new Map<string, TFile>()
  private readonly replaced = new Set<string>()
  private readonly held = new Set<string>()
  private readonly pending = new Set<TFile>()

  constructor(private readonly app: App) {
    this.saved = read(app)
    this.paths = this.saved ? [...this.saved] : []
  }

  private save(next: readonly string[]): boolean {
    const stored = read(this.app)
    if (this.saved && stored && stored.length === this.saved.length && stored.every((p, i) => p === this.saved?.[i])) {
      const copy = [...next]
      try {
        this.app.saveLocalStorage(key, copy)
        this.saved = copy
        return true
      } catch {
        new Notice(t('bot.saveFailed', 'Could not save it.'))
        return false
      }
    }
    new Notice(t('bot.saveFailed', 'Could not save it.'))
    return false
  }

  setStartupPending(pending: boolean): void {
    this.startupPending = pending
  }

  rememberFile(file: TFile): void {
    const previous = this.seen.get(file.path)
    if (previous && previous !== file) this.replaced.add(file.path)
    this.seen.set(file.path, file)
  }

  rememberStored(pins: readonly string[]): void {
    for (const path of new Set([...(this.saved ?? []), ...pins])) {
      const file = this.app.vault.getFileByPath(path)
      if (file) this.rememberFile(file)
    }
  }

  deferCreate(file: TFile): void {
    this.rememberFile(file)
    this.pending.add(file)
  }

  takePending(file: TFile): boolean {
    return this.pending.delete(file)
  }

  dropPending(file: TFile): void {
    this.pending.delete(file)
  }

  arrange(files: TFile[], pins: Set<string>, extra: readonly string[]) {
    const known = new Set(this.paths)
    const fresh: string[] = []
    for (const file of files) {
      this.rememberFile(file)
      if (
        this.startupPending ||
        known.has(file.path) ||
        this.held.has(file.path) ||
        this.pending.has(file) ||
        !isProjectMetadataReady(this.app, file)
      ) {
        continue
      }
      known.add(file.path)
      fresh.push(file.path)
    }
    if (fresh.length > 0) {
      fresh.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
      this.paths = [...this.paths, ...fresh]
    }
    const extraFresh: string[] = []
    for (const path of extra) {
      const file = this.app.vault.getFileByPath(path)
      if (!file) continue
      this.rememberFile(file)
      if (
        this.startupPending ||
        known.has(path) ||
        this.held.has(path) ||
        this.pending.has(file) ||
        !isProjectMetadataReady(this.app, file)
      ) {
        continue
      }
      known.add(path)
      extraFresh.push(path)
    }
    if (extraFresh.length > 0) {
      extraFresh.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
      this.paths = [...this.paths, ...extraFresh]
    }
    for (const path of this.replaced) pins.delete(path)
    const rank = new Map(this.paths.map((path, i) => [path, i]))
    const section = (path: string) => (pins.has(path) ? 0 : this.held.has(path) ? 2 : 1)
    const compare = (a: string, b: string) =>
      section(a) - section(b) ||
      (rank.get(a) ?? rank.size) - (rank.get(b) ?? rank.size) ||
      a.localeCompare(b, undefined, { sensitivity: 'base' })
    return { files: files.sort((a, b) => compare(a.path, b.path)), pins, compare }
  }

  confirmPin(path: string): void {
    this.replaced.delete(path)
  }

  created(file: TFile): void {
    this.pending.delete(file)
    this.rememberFile(file)
    if (this.paths.includes(file.path) || this.held.has(file.path)) return
    this.paths = [file.path, ...this.paths]
    this.save(this.paths)
  }

  rename(oldPath: string, file: TFile): boolean {
    const previous = this.seen.get(oldPath)
    const next = file.path
    if (oldPath === next || (!previous && this.seen.get(next) === file)) return false
    if (previous !== file || this.replaced.has(oldPath)) {
      if (!this.paths.includes(oldPath) && !this.paths.includes(next)) return false
      this.replaced.add(oldPath)
      this.replaced.add(next)
      this.held.add(oldPath)
      this.held.add(next)
      return false
    }
    if (this.paths.includes(next) || this.held.has(oldPath)) {
      this.seen.delete(oldPath)
      this.seen.set(next, file)
      this.held.add(oldPath)
      this.held.add(next)
      return true
    }
    this.changePath(oldPath, next)
    return true
  }

  changePath(from: string, to?: string): void {
    const affected = (p: string) => p === from || p.startsWith(from + '/')
    if (!to) {
      for (const file of [...this.pending]) {
        if (affected(file.path)) this.pending.delete(file)
      }
    }
    if (!this.paths.some(affected) && ![...this.seen.keys()].some(affected)) return
    const changed = this.paths.flatMap((p) => (!affected(p) ? [p] : to ? [to + p.slice(from.length)] : []))
    if (new Set(changed).size !== changed.length) return
    for (const [path, file] of [...this.seen]) {
      if (!affected(path)) continue
      this.seen.delete(path)
      if (to) this.seen.set(to + path.slice(from.length), file)
    }
    for (const path of [...this.replaced]) {
      if (!affected(path)) continue
      this.replaced.delete(path)
      if (to) this.replaced.add(to + path.slice(from.length))
    }
    this.paths = changed
    if (this.saved?.some(affected)) this.save(changed)
  }

  movable(path: string): boolean {
    return !this.startupPending && !this.held.has(path) && this.paths.includes(path) && !!this.app.vault.getFileByPath(path)
  }

  /** Another note took this path, so what was settled for the path is not about it. */
  isReplaced(path: string): boolean {
    return this.replaced.has(path)
  }

  pinnable(path: string, file: TFile): boolean {
    return !this.held.has(path) && !this.replaced.has(path) && this.app.vault.getFileByPath(path) === file
  }

  move(visible: string[], from: number, to: number): boolean {
    if (from === to || from < 0 || to < 0 || to >= visible.length || from >= visible.length) return false
    const slots = new Set(visible)
    if (slots.size !== visible.length || this.paths.filter((p) => slots.has(p)).some((p, i) => p !== visible[i])) {
      return false
    }
    const [moving] = visible.splice(from, 1)
    visible.splice(to, 0, moving)
    let index = 0
    const next = this.paths.map((p) => (slots.has(p) ? visible[index++] : p))
    if (!this.save(next)) return false
    this.paths = next
    return true
  }
}
