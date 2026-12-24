/** Movement before a press on a card counts as a drag rather than a tap. */
export const CARD_DRAG_THRESHOLD_PX = 6

/** How near an edge of what scrolls around a dragged card starts scrolling it, and by how much a frame. */
const EDGE_ZONE_PX = 48
const EDGE_STEP_PX = 12

/** The nearest box around `card` (up to `root`) that the pointer is near a scrollable edge of, and which way. */
export function edgeScrollAt(
  card: HTMLElement,
  root: HTMLElement,
  x: number,
  y: number,
): { scroller: HTMLElement; dx: number; dy: number } | null {
  const step = (toStart: number, toEnd: number): number =>
    toStart < EDGE_ZONE_PX ? -EDGE_STEP_PX : toEnd < EDGE_ZONE_PX ? EDGE_STEP_PX : 0
  for (let box = card.parentElement; box && box !== root.parentElement; box = box.parentElement) {
    const rect = box.getBoundingClientRect()
    const dy = box.scrollHeight > box.clientHeight ? step(y - rect.top, rect.bottom - y) : 0
    const dx = box.scrollWidth > box.clientWidth ? step(x - rect.left, rect.right - x) : 0
    if (dx !== 0 || dy !== 0) return { scroller: box, dx, dy }
  }
  return null
}
