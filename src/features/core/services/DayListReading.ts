/** Thrown out of a load whose day is no longer the one to show. Nothing failed. */
export class LoadAbandonedError extends Error {
  constructor() {
    super('The list is no longer wanted')
    this.name = 'LoadAbandonedError'
  }
}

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
  private readonly missed = new Map<string, Record<string, unknown> | undefined>()
  private abandoned: Promise<never> | undefined
  private reject: ((error: LoadAbandonedError) => void) | undefined

  begin(date: string): void {
    this.date = date
    this.status = 'reading'
    this.runsUnread = false
    this.missed.clear()
    this.abandoned = new Promise<never>((_, reject) => { this.reject = reject })
    // It may be abandoned while nothing is being waited for.
    this.abandoned.catch(() => undefined)
  }

  /** A note of the day that could not be read, with what the metadata cache knows of it. */
  miss(path: string, frontmatter?: Record<string, unknown>): void {
    this.missed.set(path, frontmatter)
  }

  /** The log of the day could not be read: any task may have run. */
  missRuns(): void {
    this.runsUnread = true
  }

  /** Every note was asked for. Those missed stay missed until the next load. */
  end(): void {
    if (this.status === 'reading') this.status = 'read'
  }

  /** The load broke off: nothing can be said about what the list misses. */
  fail(): void {
    this.status = 'failed'
  }

  get hasFailed(): boolean {
    return this.status === 'failed'
  }

  /** Whether the list holds every task of this day. */
  isWhole(date: string): boolean {
    return this.date === undefined ||
      (this.date === date && this.status === 'read' && !this.runsUnread && this.missed.size === 0)
  }

  /** Whether the list of this day may lack a row of this note. */
  misses(date: string, path: string): boolean {
    return !this.isWhole(date) &&
      (this.date !== date || this.status !== 'read' || this.runsUnread || this.missed.has(path))
  }

  missedNotes(): ReadonlyMap<string, Record<string, unknown> | undefined> {
    return this.missed
  }

  /** Waits for a part of this load, or throws as soon as the load is abandoned. */
  async until<T>(work: Promise<T>): Promise<T> {
    return this.abandoned ? Promise.race([work, this.abandoned]) : work
  }

  /** Ends the waits of this load unless it is still of the day to show. */
  abandonUnless(date: string | null): void {
    if (this.date !== date) this.reject?.(new LoadAbandonedError())
  }
}
