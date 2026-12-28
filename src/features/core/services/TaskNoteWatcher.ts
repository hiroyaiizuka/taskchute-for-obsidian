import { TFile, type App, type EventRef, type FrontMatterCache, type TAbstractFile } from 'obsidian'
import { isTaskFile, isTaskFolderNote, listTaskFolderNotes } from './TaskLoaderService'

/** How long a run of note changes must pause before the list is drawn again. */
const SETTLE_MS = 500
/**
 * The longest a change waits while others keep arriving, as through a long
 * sync. Longer than a sync's usual burst, so one burst stays one redraw;
 * short enough that the list is never more than a moment behind.
 */
const MOST_WAIT_MS = 3_000

export interface TaskNoteWatcherHost {
  app: App
  getTaskFolderPath(): string | null
  getPendingTaskFolders?(): string[]
  registerEvent(ref: EventRef): void
  /** While true a settled change waits: a redraw would drop the row being dragged. */
  isDragging(): boolean
  /** A run of changes to task notes has settled. */
  onTaskNotesChanged(): void
}

/**
 * What the list reads from a note: its properties, and whether its body has
 * `#task` when the properties alone do not make it a task.
 */
function listedPart(frontmatter: FrontMatterCache | undefined, body: string): string {
  if (isTaskFile('', frontmatter)) return JSON.stringify([frontmatter, true])
  return JSON.stringify([frontmatter ?? null, body.includes('#task')])
}

/**
 * Tells the view when task notes change outside it: a note made by hand, by
 * tco or by a sync, a note removed, or its properties edited (LEV-627). A run
 * of changes, such as a sync's, is told once it settles, or every few seconds
 * while it goes on. A save that leaves what the list reads from a note as it
 * was, such as typing in its body, is not told. The exception is the first
 * such save of a note not known in full when the list opened: one the
 * metadata cache had not read yet, one moved to its path since, or one that
 * is a task only by `#task` in its body.
 */
export class TaskNoteWatcher {
  /** What the list reads from each note, as last seen. */
  private readonly seen = new Map<string, string>()
  private pending: { win: Window; id: number } | null = null
  /** When the oldest change not yet told must be told by. */
  private deadline: number | null = null

  constructor(private readonly host: TaskNoteWatcherHost) {}

  start(): void {
    const { vault, metadataCache } = this.host.app
    const initialFolder = this.host.getTaskFolderPath()
    if (initialFolder) {
      for (const file of listTaskFolderNotes(this.host.app, initialFolder)) {
        const frontmatter = metadataCache.getFileCache(file)?.frontmatter
        if (isTaskFile('', frontmatter)) this.seen.set(file.path, listedPart(frontmatter, ''))
      }
    }
    this.host.registerEvent(vault.on('create', (file) => {
      if (this.isTaskNote(file)) this.schedule()
    }))
    this.host.registerEvent(vault.on('delete', (file) => {
      if (this.isTaskNote(file) || this.isTaskFolder(file)) this.schedule()
    }))
    this.host.registerEvent(metadataCache.on('changed', (file, data, cache) => {
      if (!this.isTaskNote(file)) return
      const listed = listedPart(cache.frontmatter, data)
      if (this.seen.get(file.path) === listed) return
      this.seen.set(file.path, listed)
      this.schedule()
    }))
    // What was seen at the new path was of the note there before, if any.
    // A folder's event may be the only one for the notes in it, so it redraws.
    this.host.registerEvent(vault.on('rename', (file, oldPath) => {
      this.forget(file)
      if (this.isTaskFolder(file) || (!(file instanceof TFile) && this.isUnderTaskFolder(oldPath))) this.schedule()
    }))
  }

  stop(): void {
    if (this.pending) this.pending.win.clearTimeout(this.pending.id)
    this.pending = null
    this.deadline = null
  }

  /** Forgets the renamed note, or every note under the renamed folder. */
  private forget(renamed: TAbstractFile): void {
    if (renamed instanceof TFile) {
      this.seen.delete(renamed.path)
      return
    }
    for (const path of this.seen.keys()) {
      if (path.startsWith(`${renamed.path}/`)) this.seen.delete(path)
    }
  }

  /** Candidate paths can trigger a check, but are never used to load notes. */
  private watchedFolders(): string[] {
    const folder = this.host.getTaskFolderPath()
    return folder ? [folder] : this.host.getPendingTaskFolders?.() ?? []
  }

  private isTaskNote(file: TAbstractFile): file is TFile {
    return file instanceof TFile && this.watchedFolders().some(folder => isTaskFolderNote(file, folder))
  }

  /** A task folder or a subfolder whose notes go or move with it. */
  private isTaskFolder(file: TAbstractFile): boolean {
    return !(file instanceof TFile) && this.isUnderTaskFolder(file.path)
  }

  private isUnderTaskFolder(path: string): boolean {
    return this.watchedFolders().some(folder => {
      const base = folder.replace(/\/+$/, '')
      return base.length > 0 && (path === base || path.startsWith(`${base}/`))
    })
  }

  private schedule(): void {
    const now = Date.now()
    this.deadline ??= now + MOST_WAIT_MS
    this.arm(Math.max(0, Math.min(SETTLE_MS, this.deadline - now)))
  }

  private arm(delay: number): void {
    if (this.pending) this.pending.win.clearTimeout(this.pending.id)
    const win = activeWindow
    const id = win.setTimeout(() => {
      this.pending = null
      if (this.host.isDragging()) {
        this.arm(SETTLE_MS)
        return
      }
      this.deadline = null
      this.host.onTaskNotesChanged()
    }, delay)
    this.pending = { win, id }
  }
}
