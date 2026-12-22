import { CARD_DRAG_THRESHOLD_PX, edgeScrollAt } from '@/ui/project/cardDragScroll'

export interface TaskCardDragOptions {
  /** The box the board is in: nothing outside it scrolls or takes a card. */
  root: () => HTMLElement
  /** Matches a column; the drop goes to the one under the pointer. */
  columnSelector: string
  /** The column under the pointer changed; null when there is none. */
  onOver: (card: HTMLElement, column: HTMLElement | null) => void
  onDrop: (card: HTMLElement, column: HTMLElement) => void
  /** A drag ended, dropped on a column or not. */
  onEnd: () => void
}

interface Drag {
  pointerId: number
  card: HTMLElement
  startX: number
  startY: number
  x: number
  y: number
  started: boolean
  column: HTMLElement | null
  scrollFrame: number | null
  stop: () => void
}

/**
 * Drags a card from column to column with Pointer Events, which work with a
 * finger too (the HTML5 drag never starts on iOS). A mouse or a pen takes the
 * card itself; a finger its grip, so a swipe still scrolls.
 */
export class TaskCardDrag {
  private drag: Drag | null = null
  /** The card whose next click belongs to a drag or a press on its grip. */
  private swallowClickOn: HTMLElement | null = null

  constructor(private readonly options: TaskCardDragOptions) {}

  attach(card: HTMLElement, grip: HTMLElement): void {
    grip.addEventListener('pointerdown', (event) => {
      event.stopPropagation()
      if (this.begin(event, card)) {
        event.preventDefault()
        this.swallowClickOn = card
      }
    })
    card.addEventListener('pointerdown', (event) => {
      if (event.pointerType !== 'touch') this.begin(event, card)
    })
  }

  /** Whether the click a card just got ended a drag; asked once per click. */
  tookClick(card: HTMLElement): boolean {
    if (this.swallowClickOn !== card) return false
    this.swallowClickOn = null
    return true
  }

  /** Whether a card is being moved: the board must not be drawn again under it. */
  get active(): boolean {
    return this.drag?.started === true
  }

  cancel(): void {
    this.end()
  }

  private begin(event: PointerEvent, card: HTMLElement): boolean {
    if (!event.isPrimary || event.button !== 0 || this.drag) return false
    const doc = card.ownerDocument
    const move = (e: PointerEvent): void => this.move(e)
    const up = (e: PointerEvent): void => this.release(e, true)
    const cancel = (e: PointerEvent): void => this.release(e, false)
    doc.addEventListener('pointermove', move)
    doc.addEventListener('pointerup', up)
    doc.addEventListener('pointercancel', cancel)
    this.drag = {
      pointerId: event.pointerId,
      card,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      started: false,
      column: null,
      scrollFrame: null,
      stop: () => {
        doc.removeEventListener('pointermove', move)
        doc.removeEventListener('pointerup', up)
        doc.removeEventListener('pointercancel', cancel)
      },
    }
    return true
  }

  private move(event: PointerEvent): void {
    const drag = this.drag
    if (!drag || drag.pointerId !== event.pointerId) return
    if (!drag.started) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < CARD_DRAG_THRESHOLD_PX) return
      drag.started = true
      this.swallowClickOn = drag.card
      drag.card.classList.add('project-board-card--dragging')
    }
    event.preventDefault()
    drag.x = event.clientX
    drag.y = event.clientY
    this.look(drag)
    this.scrollAtEdge(drag)
  }

  private look(drag: Drag): void {
    const hit = drag.card.ownerDocument.elementFromPoint(drag.x, drag.y)
    const found = hit?.closest<HTMLElement>(this.options.columnSelector) ?? null
    const column = found && this.options.root().contains(found) ? found : null
    if (column === drag.column) return
    drag.column = column
    this.options.onOver(drag.card, column)
  }

  private scrollAtEdge(drag: Drag): void {
    this.stopScroll(drag)
    const edge = edgeScrollAt(drag.card, this.options.root(), drag.x, drag.y)
    if (!edge) return
    const win = drag.card.ownerDocument.defaultView ?? window
    const step = (): void => {
      if (this.drag !== drag) return
      edge.scroller.scrollTop += edge.dy
      edge.scroller.scrollLeft += edge.dx
      this.look(drag)
      drag.scrollFrame = win.requestAnimationFrame(step)
    }
    drag.scrollFrame = win.requestAnimationFrame(step)
  }

  private stopScroll(drag: Drag): void {
    if (drag.scrollFrame === null) return
    ;(drag.card.ownerDocument.defaultView ?? window).cancelAnimationFrame(drag.scrollFrame)
    drag.scrollFrame = null
  }

  private release(event: PointerEvent, drop: boolean): void {
    const drag = this.drag
    if (!drag || drag.pointerId !== event.pointerId) return
    const column = drop && drag.started ? drag.column : null
    this.end()
    // Cleared after the click this release fires, so only that click is swallowed.
    window.setTimeout(() => {
      if (this.swallowClickOn === drag.card) this.swallowClickOn = null
    }, 0)
    if (column) this.options.onDrop(drag.card, column)
    if (drag.started) this.options.onEnd()
  }

  private end(): void {
    const drag = this.drag
    if (!drag) return
    drag.stop()
    this.stopScroll(drag)
    this.drag = null
    drag.card.classList.remove('project-board-card--dragging')
    if (drag.column) this.options.onOver(drag.card, null)
  }
}
