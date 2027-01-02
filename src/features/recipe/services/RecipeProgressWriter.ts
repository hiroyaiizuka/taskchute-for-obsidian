import type { TFile } from 'obsidian'
import type { RecipeProgressEntry, TaskChutePluginLike } from '@/types'
import type DayStateStoreService from '@/services/DayStateStoreService'
import { peekLogFolder } from '@/services/folderNames'
import { followLateIds, lateKey, rememberSlot, type LateRecipeEdit } from '@/services/observedRename'

type Pending = LateRecipeEdit & { reject: () => void }
type Queue = { folder: string; edits: Map<string, Pending>; running: boolean; again: boolean }

export class RecipeProgressWriter {
  private readonly waiting = new Map<string, Queue>()

  constructor(private readonly plugin: TaskChutePluginLike) {}

  private logFolder(): string | null {
    return peekLogFolder(this.plugin.pathManager)
  }

  private queue(date: string, folder: string): Queue {
    const previous = this.waiting.get(date)
    if (previous?.folder === folder) return previous
    if (previous) this.cancel(date, previous)
    const queue = { folder, edits: new Map<string, Pending>(), running: false, again: false }
    this.waiting.set(date, queue)
    return queue
  }

  private cancel(date: string, queue: Queue) {
    this.waiting.delete(date)
    for (const edit of queue.edits.values()) edit.reject()
    queue.edits.clear()
  }

  pending(date: string, file: TFile, key: string) {
    const queue = this.waiting.get(date)
    const folder = this.logFolder()
    if (!queue || folder === null || queue.folder !== folder) return
    const to = lateKey(this.plugin.app, key, file)
    for (const edit of queue.edits.values()) {
      if (edit.file === file && edit.to === to) return edit.next
    }
  }

  set(store: DayStateStoreService, date: string, file: TFile | null | undefined, key: string,
    next: RecipeProgressEntry, reject: () => void) {
    const folder = this.logFolder()
    if (folder === null || store.isFolderHeld()) return reject()
    const { app } = this.plugin
    const to = lateKey(app, key, file)
    if (file) {
      const from = `task:${file.path}::${next.recipePath}`
      const original = store.getRecipeProgress(date)[from]
      if (from !== to && lateKey(app, from, file) === to && (original || this.waiting.get(date)?.edits.has(from))) {
        const queue = this.queue(date, folder)
        const previous = queue.edits.get(from)
        if (previous && (previous.file !== file || previous.to !== to)) return reject()
        if (previous) queue.edits.set(from, { ...previous, next, reject })
        else if (original) queue.edits.set(from, { file, to, original, next, reject })
        else return reject()
        if (!store.isBarrierActive()) void this.followDay(store, date)
        return
      }
      rememberSlot(app, key, file)
    }
    store.setRecipeProgress(to, next, date)
  }

  follow(store: DayStateStoreService, displayed: string) {
    if (store.isBarrierActive()) return
    // The header may have changed days while the write barrier was up.
    for (const [date, queue] of this.waiting) {
      if (date !== displayed && queue.edits.size) void this.followDay(store, date)
    }
    void this.followDay(store, displayed)
  }

  private async followDay(store: DayStateStoreService, date: string) {
    const pending = this.waiting.get(date)
    const folder = this.logFolder()
    if (folder === null || store.isFolderHeld() || store.folderOf(date) !== folder ||
      (pending && pending.folder !== folder)) {
      if (pending) this.cancel(date, pending)
      return
    }
    const queue = this.queue(date, folder)
    if (queue.running) {
      queue.again = true
      return
    }
    queue.running = true
    const current = () => this.waiting.get(date) === queue && !store.isFolderHeld() &&
      store.folderOf(date) === folder && this.logFolder() === folder
    do {
      queue.again = false
      const sent = new Map(queue.edits)
      const moved = await followLateIds(this.plugin.app, store.getStateFor(date), async move => {
        if (await this.plugin.dayStateService.isCurrent?.(date.slice(0, 7)) === false || !current()) {
          throw new Error('The day or log folder changed')
        }
        await store.mutateSnapshot(date, day => {
          if (!current()) throw new Error('Log folder changed')
          move(day)
        }, 'recipe')
      }, date, sent)
      if (this.waiting.get(date) !== queue) return
      if (!moved || !current()) return this.cancel(date, queue)
      for (const [from, edit] of queue.edits) {
        const receipt = moved.get(from)
        const submitted = sent.get(from)
        if (receipt && receipt.file === edit.file && receipt.to === edit.to &&
          JSON.stringify(receipt.original) === JSON.stringify(edit.original)) {
          // A click during this write may only replace the exact value we just moved.
          if (submitted === edit) queue.edits.delete(from)
          else queue.edits.set(from, { ...edit, atId: true, original: submitted?.next ?? receipt.original })
        } else if (submitted || receipt) {
          queue.edits.delete(from)
          edit.reject()
        }
      }
    } while (queue.again && !store.isBarrierActive())
    queue.running = false
    if (!queue.edits.size) this.waiting.delete(date)
  }
}
