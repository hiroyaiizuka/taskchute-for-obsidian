import { setIcon } from 'obsidian'

/**
 * The grip a row is dragged by (GoalTreePointerDrag), put where it is made:
 * right after the row's open/close toggle, before its name. Shown on hover
 * with a mouse, always on a touch screen.
 */
export function createDragGrip(row: HTMLElement, label: string): HTMLElement {
  const grip = row.createSpan({ cls: 'goal-tree__grip', attr: { 'aria-label': label } })
  setIcon(grip, 'grip-vertical')
  keepTouchOnGrip(grip)
  return grip
}

/**
 * A finger dragging a grip moves only the row: the touch does not reach
 * Obsidian's own gestures (a long pull down opens the command palette).
 */
export function keepTouchOnGrip(grip: HTMLElement): void {
  // Do not remove: an element with a click listener counts as tappable, so a
  // finger on the grip stays on it. Without one Chromium moves the tap to the
  // nearest tappable element (the row's open/close arrow) and the row never drags.
  grip.addEventListener('click', () => undefined)
  grip.addEventListener('touchstart', (event) => event.stopPropagation(), { passive: true })
  grip.addEventListener(
    'touchmove',
    (event) => {
      event.stopPropagation()
      if (event.cancelable) event.preventDefault()
    },
    { passive: false },
  )
}
