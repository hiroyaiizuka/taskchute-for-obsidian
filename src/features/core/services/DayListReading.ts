import type { TaskInstance } from '@/types'

/** Thrown out of a load that was given up. Nothing failed. */
export class LoadAbandonedError extends Error {
  /** The load had let go of the days in memory before it was given up, as it was asked to. */
  hasCleared = false

  constructor() {
    super('The list is no longer wanted')
    this.name = 'LoadAbandonedError'
  }
}

/** What is known of a note whose text is not there. */
export interface UnreadNote {
  frontmatter?: Record<string, unknown>
  /** The rows it will have, as far as the log, the day and the metadata cache tell; undefined when they do not. */
  rows?: () => TaskInstance[]
}

/** No note has come in for this long: a reload asked for meanwhile goes first. */
const STALLED_MS = 1000

/**
 * Whether the list holds every task of its day. This is the only place that
 * knows: whatever saves or clears by what is on the list asks here first,
 * because a task that could not be read yet looks the same as one that is gone.
 */
export class DayListReading {
  /** Undefined until the first load: a list nobody loaded misses nothing. */
  private date: string | undefined
  private status: 'reading' | 'read' | 'failed' = 'read'
  private runsUnread = false
  /** The log and the state of the day are read, so what is awaited is all there is. */
  private outlined = false
  private readonly unread = new Map<string, UnreadNote>()
  private readonly missed = new Set<string>()
  private readonly rows = new Map<UnreadNote, TaskInstance[]>()
  private justRead = new Set<TaskInstance>()
  private abandoned: Promise<never> | undefined
  private reject: ((error: LoadAbandonedError) => void) | undefined
  private lastArrival = 0
  private since: number | undefined
  private startsOver = false
  /** What the screen says: nothing, that notes are on their way, that it takes long, or that all are there. */
  private said: 'nothing' | 'reading' | 'slow' | 'done' = 'nothing'

  /** Whether a load of this day has begun and not ended. */
  isReadingOf(date: string): boolean {
    return this.date === date && this.status === 'reading' && !this.outlined
  }

  begin(date: string): void {
    if (!this.startsOver || this.date !== date) {
      this.since = undefined
      this.said = 'nothing'
    }
    this.since ??= Date.now()
    this.startsOver = false
    this.date = date
    this.status = 'reading'
    this.runsUnread = false
    this.outlined = false
    this.unread.clear()
    this.missed.clear()
    this.rows.clear()
    this.justRead.clear()
    this.lastArrival = Date.now()
    this.abandoned = new Promise<never>((_, reject) => { this.reject = reject })
    // It may be abandoned while nothing is being waited for.
    this.abandoned.catch(() => undefined)
  }

  /** The notes the list of the day waits for. */
  expect(notes: Iterable<[path: string, note: UnreadNote]>): void {
    for (const [path, note] of notes) this.unread.set(path, note)
    this.outlined = true
  }

  /** The note is read, and its rows are on the list. */
  arrive(path: string, rows: TaskInstance[]): void {
    this.unread.delete(path)
    this.missed.delete(path)
    this.lastArrival = Date.now()
    if (this.said !== 'nothing') for (const row of rows) this.justRead.add(row)
  }

  /** A note of the day that could not be read. */
  miss(path: string, note?: UnreadNote): void {
    this.unread.set(path, note ?? this.unread.get(path) ?? {})
    this.missed.add(path)
    this.lastArrival = Date.now()
  }

  /** The log of the day could not be read: any task may have run. */
  missRuns(): void {
    this.runsUnread = true
  }

  /** Every note was asked for. Those missed stay missed until the next load. */
  end(): void {
    if (this.status !== 'reading') return
    this.status = 'read'
    if (this.said !== 'nothing') this.said = 'done'
  }

  /** The load broke off: nothing can be said about what the list misses. */
  fail(): void {
    this.status = 'failed'
    this.said = 'nothing'
  }

  get hasFailed(): boolean {
    return this.status === 'failed'
  }

  get isReading(): boolean {
    return this.status === 'reading'
  }

  /** Whether the list holds every task of this day. */
  isWhole(date: string): boolean {
    return this.date === undefined ||
      (this.date === date && this.status === 'read' && !this.runsUnread && this.missed.size === 0)
  }

  /** Whether the list of this day may lack a row of this note. */
  misses(date: string, path: string): boolean {
    if (this.isWhole(date)) return false
    return this.date !== date || this.status === 'failed' || this.runsUnread || this.unread.has(path) ||
      (this.status === 'reading' && !this.outlined)
  }

  /** The notes whose text is not there, with what the metadata cache knows of them. */
  unreadNotes(): ReadonlyMap<string, UnreadNote> {
    return this.unread
  }

  /** The rows still to be read, each where it will be. */
  unreadRows(): TaskInstance[] {
    return [...this.unread.values()].flatMap((note) => this.rowsOf(note) ?? [])
  }

  /** How many tasks the screen says are still to be read. */
  get count(): number {
    return [...this.unread.values()].reduce((sum, note) => sum + (this.rowsOf(note)?.length ?? 1), 0)
  }

  private rowsOf(note: UnreadNote): TaskInstance[] | undefined {
    let rows = this.rows.get(note)
    if (!rows && note.rows) this.rows.set(note, rows = note.rows())
    return rows
  }

  get knowsTasks(): boolean {
    return this.outlined
  }

  /** What to say on the screen of this day. */
  stage(date: string): 'nothing' | 'reading' | 'slow' | 'done' {
    if (this.date !== date || this.hasFailed) return 'nothing'
    if (this.missed.size > 0 && (this.status === 'read' || this.missed.size === this.unread.size)) return 'slow'
    if (this.said === 'nothing' || this.said === 'done') return this.said
    return this.outlined && this.count === 0 ? 'nothing' : this.said
  }

  say(what: 'nothing' | 'reading' | 'slow'): void {
    this.said = what
  }

  /** The rows that came in since the last call, to be marked once. */
  takeJustRead(): ReadonlySet<TaskInstance> {
    const rows = this.justRead
    this.justRead = new Set()
    return rows
  }

  /** When the first of the loads that wait for the same notes began. */
  get startedAt(): number {
    return this.since ?? Date.now()
  }

  get isStalled(): boolean {
    return this.status === 'reading' && Date.now() - this.lastArrival >= STALLED_MS
  }

  /** Waits for a part of this load, or throws as soon as the load is abandoned. */
  async until<T>(work: Promise<T>): Promise<T> {
    return this.abandoned ? Promise.race([work, this.abandoned]) : work
  }

  /** Ends the waits of this load unless it is still of the day to show. */
  abandonUnless(date: string | null): void {
    if (this.date !== date) this.reject?.(new LoadAbandonedError())
  }

  /** Ends the waits of this load for another, which counts the time anew. */
  giveUp(): void {
    this.startsOver = false
    this.reject?.(new LoadAbandonedError())
  }

  /** Ends the waits of this load for another of the same day, which goes on counting the time. */
  startOver(): void {
    this.giveUp()
    this.startsOver = true
  }
}
