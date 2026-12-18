import { TFile, type App, type EventRef, type TAbstractFile } from 'obsidian'
import { isTaskFolderNote } from './TaskLoaderService'

/** How long a run of note changes must pause before the list is drawn again. */
const SETTLE_MS = 500

export interface TaskNoteWatcherHost {
  app: App
  getTaskFolderPath(): string
  registerEvent(ref: EventRef): void
  /** While true a settled change waits: a redraw would drop the row being dragged. */
  isDragging(): boolean
  /** A run of changes to task notes has settled. */
  onTaskNotesChanged(): void
}

/**
 * Tells the view when task notes change outside it: a note made by hand, by
 * tco or by a sync, a note removed, or its properties edited (LEV-627). A run
 * of changes, such as a sync's, is told once, after it settles. A save that
 * leaves a note's properties and its `#task` as they were, such as typing in
 * its body, is not told: the list shows neither.
 */
export class TaskNoteWatcher {
  /** What the list reads from each note, as last seen. */
  private readonly seen = new Map<string, string>()
  private pending: { win: Window; id: number } | null = null

  constructor(private readonly host: TaskNoteWatcherHost) {}

  start(): void {
    const { vault, metadataCache } = this.host.app
    this.host.registerEvent(vault.on('create', (file) => {
      if (this.isTaskNote(file)) this.schedule()
    }))
    this.host.registerEvent(vault.on('delete', (file) => {
      if (!this.isTaskNote(file)) return
      this.seen.delete(file.path)
      this.schedule()
    }))
    this.host.registerEvent(metadataCache.on('changed', (file, data, cache) => {
      if (!this.isTaskNote(file)) return
      const read = JSON.stringify([cache.frontmatter ?? null, data.includes('#task')])
      if (this.seen.get(file.path) === read) return
      this.seen.set(file.path, read)
      this.schedule()
    }))
  }

  private isTaskNote(file: TAbstractFile): file is TFile {
    return file instanceof TFile && isTaskFolderNote(file, this.host.getTaskFolderPath())
  }

  private schedule(): void {
    if (this.pending) this.pending.win.clearTimeout(this.pending.id)
    const win = activeWindow
    const id = win.setTimeout(() => {
      if (this.host.isDragging()) this.schedule()
      else this.host.onTaskNotesChanged()
    }, SETTLE_MS)
    this.pending = { win, id }
  }
}
