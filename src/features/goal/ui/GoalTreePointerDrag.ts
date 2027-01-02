import type { GoalDropPosition } from '../GoalTreeMove'

/**
 * Dragging a goal, project or task row in the goal tree (LEV-426). As
 * everywhere in the plugin, a row has a grip at its left. A finger drags only
 * by the grip, so a swipe on the row still scrolls; a mouse or a pen drags by
 * the grip or by the row itself (a click that does not move stays a click).
 *
 * Pointer Events, not the HTML5 drag-and-drop API: iPadOS and iOS never fire
 * `dragstart` for in-page content (see RecipeReorderPointerDrag). The row under
 * the pointer is found with `elementFromPoint`; its top quarter means "before",
 * its bottom quarter "after", and the middle "inside" (a child of it). Where
 * the middle may not take the row, its upper half is "before" and its lower
 * half "after"; where an edge may not, it is "inside".
 *
 * What it shows: "before" and
 * "after" draw one line where the row will land, starting at the depth it
 * will sit at; "inside" draws a frame around the row that becomes its
 * parent. Never both, no copy of the dragged row, and nothing where it
 * cannot land.
 */
export interface GoalTreePointerDragOptions {
  /** Whether the row `sourceId` may land at `position` on the row `targetId`. */
  canDrop: (sourceId: string, targetId: string, position: GoalDropPosition) => boolean
  onDrop: (sourceId: string, targetId: string, position: GoalDropPosition) => void
  /**
   * Where the rows are, for a list other than the goal tree (the goal
   * screen's, LEV-504): `row` the rows, `item` a row with its children,
   * `scroller` what scrolls under the pointer, `clip` what a line may show in.
   */
  selectors?: Partial<Record<'row' | 'item' | 'scroller' | 'clip', string>>
}

interface Session {
  pointerId: number
  pointerType: string
  row: HTMLElement
  sourcePath: string
  startX: number
  startY: number
  started: boolean
  /** The line for "before" / "after". */
  line: HTMLElement | null
  target: { row: HTMLElement; path: string; position: GoalDropPosition } | null
  scroller: HTMLElement | null
  scrollFrame: number | null
  /** Where the pointer last was: the edge scroll re-aims there as the list moves. */
  lastX: number
  lastY: number
  /** What draws the rows again, asked for while they are needed here. */
  redraw: (() => void) | null
  stopListening: () => void
}

const ROW_SELECTOR = '.goal-tree__row--goal, .goal-tree__row--project, .goal-tree__row--task'
/** A row together with its children, when it is open. */
const ITEM_SELECTOR = '.taskchute-tree__item'
const INSIDE_CLASS = 'is-drop-inside'
const DRAG_THRESHOLD_PX = 6
/** `--goal-tree-above` in styles.css. */
const ROOM_ABOVE_GOAL_PX = 12
const EDGE_SCROLL_ZONE_PX = 48
const EDGE_SCROLL_STEP_PX = 12

const DEFAULT_SELECTORS = { row: ROW_SELECTOR, item: ITEM_SELECTOR, scroller: '.view-content', clip: '.goal-tree-view__tree' }

export class GoalTreePointerDrag {
  private readonly selectors: typeof DEFAULT_SELECTORS
  private readonly paths = new WeakMap<HTMLElement, string>()
  private session: Session | null = null
  /** The row whose drag just ended: the click that follows must not open its note. */
  private swallowClickOn: HTMLElement | null = null

  constructor(private readonly options: GoalTreePointerDragOptions) {
    this.selectors = { ...DEFAULT_SELECTORS, ...options.selectors }
  }

  /**
   * A row, by its tree id: a drop target, dragged by the row itself with a
   * mouse, and by its `grip` alone with a finger.
   */
  attach(row: HTMLElement, path: string, grip?: HTMLElement): void {
    this.paths.set(row, path)
    row.addEventListener('pointerdown', (event) => {
      this.swallowClickOn = null
      if (!event.isPrimary || event.button !== 0 || this.session) return
      const node = event.target as Node | null
      const target = node?.instanceOf(Element) ? node : null
      if (event.pointerType === 'touch') {
        if (!grip || !target || !grip.contains(target)) return
      } else if (target?.closest('button, input, select, textarea')) {
        // The row's own buttons (open, +, edit) keep their click.
        return
      }
      this.begin(event, row, path)
    })
    // The name is a link; the browser's own link drag would take the gesture.
    row.addEventListener('dragstart', (event) => event.preventDefault())
    row.addEventListener(
      'click',
      (event) => {
        if (this.swallowClickOn !== row) return
        this.swallowClickOn = null
        event.preventDefault()
        event.stopPropagation()
      },
      true,
    )
  }

  /** Drops a drag in flight (the view redraws or closes under it), and a redraw that waits for it. */
  cancel(): void {
    this.teardown()
  }

  /**
   * Whether a row is held. Drawn again now, the rows would take it out of the
   * hand, so `redraw` runs once it is let go instead, dropped or not.
   */
  deferRedraw(redraw: () => void): boolean {
    if (!this.session) return false
    this.session.redraw = redraw
    return true
  }

  private begin(event: PointerEvent, row: HTMLElement, path: string): void {
    this.session = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      row,
      sourcePath: path,
      startX: event.clientX,
      startY: event.clientY,
      started: false,
      line: null,
      target: null,
      scroller: row.closest<HTMLElement>(this.selectors.scroller),
      scrollFrame: null,
      lastX: event.clientX,
      lastY: event.clientY,
      redraw: null,
      stopListening: () => {},
    }
    // On the document, not the row: before the drag starts nothing is captured,
    // and a quick move can leave the row before it crosses the threshold.
    const doc = row.ownerDocument
    const onMove = (e: PointerEvent): void => this.move(e)
    const onUp = (e: PointerEvent): void => this.finish(e)
    const onCancel = (e: PointerEvent): void => {
      if (this.session?.pointerId === e.pointerId) this.abandon()
    }
    // Let go where the page does not hear it (another window, a system menu),
    // the row would be held for good: these, and a mouse that moves with no button down, end it.
    const onPress = (e: PointerEvent): void => {
      if (e.isPrimary && e.pointerType === this.session?.pointerType) this.abandon()
    }
    const onLeave = (): void => {
      // The button may still be down: let go back on this row, it makes a click.
      if (this.session?.started) this.swallowClickOn = row
      this.abandon()
    }
    const win = doc.defaultView
    doc.addEventListener('pointermove', onMove)
    doc.addEventListener('pointerup', onUp)
    doc.addEventListener('pointercancel', onCancel)
    doc.addEventListener('pointerdown', onPress, true)
    win?.addEventListener('blur', onLeave)
    this.session.stopListening = () => {
      doc.removeEventListener('pointermove', onMove)
      doc.removeEventListener('pointerup', onUp)
      doc.removeEventListener('pointercancel', onCancel)
      doc.removeEventListener('pointerdown', onPress, true)
      win?.removeEventListener('blur', onLeave)
    }
  }

  /** Ends the drag with nothing dropped. */
  private abandon(): void {
    const redraw = this.session?.redraw
    this.teardown()
    redraw?.()
  }

  private move(event: PointerEvent): void {
    const session = this.session
    if (!session || session.pointerId !== event.pointerId) return
    if (event.pointerType !== 'touch' && event.buttons === 0) {
      this.abandon()
      return
    }
    if (!session.started) {
      if (Math.hypot(event.clientX - session.startX, event.clientY - session.startY) < DRAG_THRESHOLD_PX) return
      this.start(session)
    }
    event.preventDefault()
    session.lastX = event.clientX
    session.lastY = event.clientY
    this.updateTarget(session, event.clientX, event.clientY)
    this.updateEdgeScroll(session, event.clientY)
  }

  private start(session: Session): void {
    session.started = true
    // Taken only once the press is a drag, so a plain click still lands on the link or button under it.
    try {
      session.row.setPointerCapture(session.pointerId)
    } catch {
      // Synthetic pointers in tests have no capture to take.
    }
    session.row.classList.add('is-dragging')
    // ownerDocument, not the global one: the view can live in a popped-out window.
    const line = session.row.ownerDocument.body.createDiv({ cls: 'goal-tree__drop-line' })
    line.hidden = true
    session.line = line
  }

  private updateTarget(session: Session, x: number, y: number): void {
    const next = this.resolveTarget(session, x, y)
    const current = session.target
    if (current && (!next || current.row !== next.row || next.position !== 'inside')) {
      current.row.classList.remove(INSIDE_CLASS)
    }
    session.target = next
    if (next?.position === 'inside') next.row.classList.add(INSIDE_CLASS)
    this.placeLine(session)
  }

  /**
   * The line for "before" / "after": at the row's top or bottom edge, from
   * where its content starts (its depth) to its right edge. Placed again on
   * every move, as the list may have scrolled under it.
   */
  private placeLine(session: Session): void {
    const line = session.line
    if (!line) return
    const target = session.target
    if (!target || target.position === 'inside') {
      line.hidden = true
      return
    }
    const rect = target.row.getBoundingClientRect()
    const pad = parseFloat(target.row.ownerDocument.defaultView?.getComputedStyle(target.row).paddingLeft ?? '') || 0
    // "After" lands below the row's whole subtree, so an open row's line goes under its children.
    const bottom = target.row.closest<HTMLElement>(this.selectors.item)?.getBoundingClientRect().bottom ?? rect.bottom
    const edge = target.position === 'before' ? rect.top : bottom
    // The line sits on the page, not in the list, so the list's scrolling does not
    // clip it: an edge scrolled out of the list (over the terminal below) shows none.
    const visible = (target.row.closest<HTMLElement>(this.selectors.clip) ?? session.scroller)?.getBoundingClientRect()
    if (visible && (edge < visible.top || edge > visible.bottom)) {
      line.hidden = true
      return
    }
    line.hidden = false
    line.setCssStyles({
      left: `${Math.round(rect.left + pad)}px`,
      width: `${Math.max(0, Math.round(rect.width - pad))}px`,
      top: `${Math.round(edge - 1)}px`,
    })
  }

  private resolveTarget(session: Session, x: number, y: number): Session['target'] {
    const rowAt = (top: number): HTMLElement | null | undefined =>
      session.row.ownerDocument.elementFromPoint(x, top)?.closest<HTMLElement>(this.selectors.row)
    // In the room above a goal, it lands before that goal.
    const row = rowAt(y) ?? rowAt(y + ROOM_ABOVE_GOAL_PX)
    if (!row) return null
    const path = this.paths.get(row)
    if (!path) return null
    const rect = row.getBoundingClientRect()
    const ratio = rect.height > 0 ? (y - rect.top) / rect.height : 0.5
    const half: GoalDropPosition = ratio < 0.5 ? 'before' : 'after'
    const candidates: GoalDropPosition[] =
      ratio < 0.25 ? ['before', 'inside'] : ratio > 0.75 ? ['after', 'inside'] : ['inside', half]
    const position = candidates.find((candidate) => this.options.canDrop(session.sourcePath, path, candidate))
    return position ? { row, path, position } : null
  }

  /** The list follows the pointer near the view's top and bottom edges. */
  private updateEdgeScroll(session: Session, y: number): void {
    const scroller = session.scroller
    if (!scroller) return
    const rect = scroller.getBoundingClientRect()
    const delta =
      y - rect.top < EDGE_SCROLL_ZONE_PX ? -EDGE_SCROLL_STEP_PX : rect.bottom - y < EDGE_SCROLL_ZONE_PX ? EDGE_SCROLL_STEP_PX : 0
    if (delta === 0) {
      this.stopEdgeScroll(session)
      return
    }
    if (session.scrollFrame !== null) return
    const win = scroller.ownerDocument.defaultView ?? window
    const step = (): void => {
      if (this.session !== session) return
      scroller.scrollTop += delta
      // Where the pointer is now, not where the scroll began: it may have moved on within the zone.
      this.updateTarget(session, session.lastX, session.lastY)
      session.scrollFrame = win.requestAnimationFrame(step)
    }
    session.scrollFrame = win.requestAnimationFrame(step)
  }

  private stopEdgeScroll(session: Session): void {
    if (session.scrollFrame === null) return
    ;(session.row.ownerDocument.defaultView ?? window).cancelAnimationFrame(session.scrollFrame)
    session.scrollFrame = null
  }

  private finish(event: PointerEvent): void {
    const session = this.session
    if (!session || session.pointerId !== event.pointerId) return
    const target = session.started ? session.target : null
    if (session.started) {
      // A drag is not a click: the row's link must not open on release.
      this.swallowClickOn = session.row
      const win = session.row.ownerDocument.defaultView ?? window
      win.setTimeout(() => {
        if (this.swallowClickOn === session.row) this.swallowClickOn = null
      }, 0)
    }
    this.teardown()
    if (target) this.options.onDrop(session.sourcePath, target.path, target.position)
    session.redraw?.()
  }

  private teardown(): void {
    const session = this.session
    if (!session) return
    this.session = null
    session.stopListening()
    this.stopEdgeScroll(session)
    session.row.classList.remove('is-dragging')
    session.target?.row.classList.remove(INSIDE_CLASS)
    session.line?.remove()
    try {
      session.row.releasePointerCapture(session.pointerId)
    } catch {
      // Already released.
    }
  }
}
