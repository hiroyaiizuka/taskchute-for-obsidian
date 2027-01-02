import { LoadAbandonedError, type DayListReading } from './DayListReading'

/** A list that is there within this time is drawn once, whole. */
const SHOW_AFTER_MS = 300
/** After this the screen says it takes long, and the rows there are can be rearranged. */
const SLOW_AFTER_MS = 10_000
/** Time between two drawings, which grows with what a drawing takes. */
const DRAW_EVERY_MS = 250
const TICK_MS = 1000
/** How long "all there" stays. */
const DONE_MS = 700
/** Rows only move once the pointer has been still for this long. */
const STILL_MS = 1000

export interface ListInPartsHost {
  reading: DayListReading
  isShown(): boolean
  /** Puts back the timers of the rows there are, and draws them. False when it has to wait. */
  draw(): Promise<boolean>
  /** Draws again once nothing is to be said any more. */
  drawDone(): void
  /** Nothing came in for a while, and it may take long still. */
  onSlow(): void
  /** Saves what was written down since the load began. */
  save(): Promise<void>
  /** Starts over if a reload is waiting for this load. */
  restartIfAsked(): void
}

/** Draws a list whose notes come in slowly, while they come in. One per view. */
export class ListInParts {
  private timers: number[] = []
  private ticker: number | undefined
  private drawing = false
  private stale = false
  private lastInput = 0
  private pressed = false
  private load = 0

  constructor(private readonly host: ListInPartsHost) {}

  /** What the pointer did over the list. */
  onPointer({ type, buttons }: PointerEvent): void {
    this.lastInput = Date.now()
    // A press let go of outside the view shows by the next move.
    this.pressed = type === 'pointerdown' || (type === 'pointermove' && this.pressed && buttons !== 0)
  }

  begin(): void {
    this.stop()
    const load = this.load
    const { reading } = this.host
    this.after(SHOW_AFTER_MS, () => {
      if (!reading.isReading) return
      reading.say(Date.now() - reading.startedAt >= SLOW_AFTER_MS ? 'slow' : 'reading')
      this.redraw()
      this.ticker = window.setInterval(() => void this.tick(load), TICK_MS)
    })
    this.after(Math.max(SHOW_AFTER_MS, SLOW_AFTER_MS - (Date.now() - reading.startedAt)), () => {
      if (!reading.isReading) return
      reading.say('slow')
      this.redraw()
      this.host.onSlow()
    })
  }

  /** A note came in. `moves`: nothing held its place, so its row moves others. */
  arrived(moves: boolean): void {
    if (this.ticker !== undefined) this.redraw(moves)
  }

  /** The load ended; the list is drawn by whoever loaded it. */
  end(): void {
    const said = this.ticker !== undefined
    this.stop()
    if (said) this.after(DONE_MS, () => this.takeBarAway())
  }

  stop(): void {
    this.load += 1
    for (const timer of this.timers) window.clearTimeout(timer)
    this.timers = []
    if (this.ticker !== undefined) window.clearInterval(this.ticker)
    this.ticker = undefined
    this.stale = false
  }

  private takeBarAway(): void {
    if (this.isBusy()) return this.after(STILL_MS / 5, () => this.takeBarAway())
    this.host.reading.say('nothing')
    if (this.host.isShown()) this.host.drawDone()
  }

  private isBusy(): boolean {
    return this.pressed || Date.now() - this.lastInput < STILL_MS
  }

  private redraw(moves = false): void {
    if (this.drawing) {
      this.stale = true
      return
    }
    if (moves && this.isBusy()) return this.after(STILL_MS / 5, () => this.redraw(true))
    void this.drawNow()
  }

  private async drawNow(): Promise<void> {
    const load = this.load
    const started = Date.now()
    this.drawing = true
    this.stale = false
    try {
      if (this.host.isShown() && !await this.host.draw()) this.stale = true
    } catch (error) {
      if (!(error instanceof LoadAbandonedError)) console.error('Failed to draw the tasks read so far', error)
    }
    const took = Date.now() - started
    window.setTimeout(() => {
      this.drawing = false
      if (this.stale && load === this.load) this.redraw()
    }, Math.max(DRAW_EVERY_MS, took * 3))
  }

  private async tick(load: number): Promise<void> {
    await this.host.save()
    if (load === this.load && this.host.reading.isStalled) this.host.restartIfAsked()
  }

  private after(ms: number, run: () => void): void {
    const load = this.load
    this.timers.push(window.setTimeout(() => { if (load === this.load) run() }, ms))
  }
}
