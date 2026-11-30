import type { GoalDropPosition } from '../GoalTreeMove'

/**
 * Dragging a goal in the goal tree (LEV-426), by its grip.
 *
 * Pointer Events, not the HTML5 drag-and-drop API: iPadOS and iOS never fire
 * `dragstart` for in-page content (see RecipeReorderPointerDrag). The row under
 * the pointer is found with `elementFromPoint`; its top quarter means "before",
 * its bottom quarter "after", and the middle "inside" (a child of it).
 */
export interface GoalTreePointerDragOptions {
  /** Whether `source` may land on `target` (not itself, not a goal below it). */
  canDrop: (sourcePath: string, targetPath: string) => boolean
  onDrop: (sourcePath: string, targetPath: string, position: GoalDropPosition) => void
}

interface Session {
  pointerId: number
  handle: HTMLElement
  row: HTMLElement
  sourcePath: string
  startX: number
  startY: number
  grabOffsetX: number
  grabOffsetY: number
  started: boolean
  ghost: HTMLElement | null
  target: { row: HTMLElement; path: string; position: GoalDropPosition } | null
  scroller: HTMLElement | null
  scrollFrame: number | null
}

const ROW_SELECTOR = '.goal-tree__row--goal'
const DROP_CLASSES = { before: 'is-drop-before', after: 'is-drop-after', inside: 'is-drop-inside' } as const
const DRAG_THRESHOLD_PX = 6
const EDGE_SCROLL_ZONE_PX = 48
const EDGE_SCROLL_STEP_PX = 12

export class GoalTreePointerDrag {
  private readonly paths = new WeakMap<HTMLElement, string>()
  private session: Session | null = null

  constructor(private readonly options: GoalTreePointerDragOptions) {}

  /** A goal row: a drop target, dragged by `handle`. */
  attach(row: HTMLElement, handle: HTMLElement, path: string): void {
    this.paths.set(row, path)
    handle.addEventListener('pointerdown', (event) => {
      if (!event.isPrimary || event.button !== 0 || this.session) return
      this.begin(event, handle, row, path)
    })
    handle.addEventListener('pointermove', (event) => this.move(event))
    handle.addEventListener('pointerup', (event) => this.finish(event))
    handle.addEventListener('pointercancel', (event) => {
      if (this.session?.pointerId === event.pointerId) this.teardown()
    })
  }

  /** Drops a drag in flight (the view redraws or closes under it). */
  cancel(): void {
    this.teardown()
  }

  private begin(event: PointerEvent, handle: HTMLElement, row: HTMLElement, path: string): void {
    const rect = row.getBoundingClientRect()
    this.session = {
      pointerId: event.pointerId,
      handle,
      row,
      sourcePath: path,
      startX: event.clientX,
      startY: event.clientY,
      grabOffsetX: event.clientX - rect.left,
      grabOffsetY: event.clientY - rect.top,
      started: false,
      ghost: null,
      target: null,
      scroller: row.closest<HTMLElement>('.view-content'),
      scrollFrame: null,
    }
    try {
      handle.setPointerCapture(event.pointerId)
    } catch {
      // Synthetic pointers in tests have no capture to take.
    }
  }

  private move(event: PointerEvent): void {
    const session = this.session
    if (!session || session.pointerId !== event.pointerId) return
    if (!session.started) {
      if (Math.hypot(event.clientX - session.startX, event.clientY - session.startY) < DRAG_THRESHOLD_PX) return
      this.start(session)
    }
    event.preventDefault()
    if (session.ghost) {
      session.ghost.style.transform = `translate3d(${event.clientX - session.grabOffsetX}px, ${
        event.clientY - session.grabOffsetY
      }px, 0)`
    }
    this.updateTarget(session, event.clientX, event.clientY)
    this.updateEdgeScroll(session, event.clientX, event.clientY)
  }

  private start(session: Session): void {
    session.started = true
    session.row.classList.add('is-dragging')
    const rect = session.row.getBoundingClientRect()
    const ghost = session.row.cloneNode(true) as HTMLElement
    ghost.classList.remove('is-dragging')
    ghost.classList.add('goal-tree__ghost')
    ghost.style.width = `${rect.width}px`
    // ownerDocument, not the global one: the view can live in a popped-out window.
    session.row.ownerDocument.body.appendChild(ghost)
    session.ghost = ghost
  }

  private updateTarget(session: Session, x: number, y: number): void {
    const next = this.resolveTarget(session, x, y)
    const current = session.target
    if (current && next && current.row === next.row && current.position === next.position) return
    if (current) current.row.classList.remove(...Object.values(DROP_CLASSES))
    session.target = next
    if (next) next.row.classList.add(DROP_CLASSES[next.position])
  }

  private resolveTarget(session: Session, x: number, y: number): Session['target'] {
    const element = session.row.ownerDocument.elementFromPoint(x, y)
    const row = element?.closest<HTMLElement>(ROW_SELECTOR)
    if (!row) return null
    const path = this.paths.get(row)
    if (!path || !this.options.canDrop(session.sourcePath, path)) return null
    const rect = row.getBoundingClientRect()
    const ratio = rect.height > 0 ? (y - rect.top) / rect.height : 0.5
    const position: GoalDropPosition = ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'inside'
    return { row, path, position }
  }

  /** The list follows the pointer near the view's top and bottom edges. */
  private updateEdgeScroll(session: Session, x: number, y: number): void {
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
      this.updateTarget(session, x, y)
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
    this.teardown()
    if (target) this.options.onDrop(session.sourcePath, target.path, target.position)
  }

  private teardown(): void {
    const session = this.session
    if (!session) return
    this.session = null
    this.stopEdgeScroll(session)
    session.row.classList.remove('is-dragging')
    session.target?.row.classList.remove(...Object.values(DROP_CLASSES))
    session.ghost?.remove()
    try {
      session.handle.releasePointerCapture(session.pointerId)
    } catch {
      // Already released.
    }
  }
}
