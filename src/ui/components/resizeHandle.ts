export interface ResizeHandleOptions {
  label: string
  /** The width now. */
  width(): number
  /** Called while it is dragged. */
  onResize(width: number): void
  /** Called once it is let go of. */
  onEnd(): void
  /** The box it changes is on its right: moving left makes that wider. */
  isBefore?: boolean
}

const KEY_STEP = 16

/** The border between two columns, to drag; also with the arrow keys. */
export function createResizeHandle(parent: HTMLElement, options: ResizeHandleOptions): HTMLElement {
  const el = parent.createDiv({
    cls: 'taskchute-resize-handle',
    attr: { role: 'separator', 'aria-orientation': 'vertical', 'aria-label': options.label, tabindex: '0' },
  })
  const sign = (): number => (options.isBefore === true ? -1 : 1) * (el.win.getComputedStyle(el).direction === 'rtl' ? -1 : 1)
  el.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return
    event.preventDefault()
    const startX = event.clientX
    const startWidth = options.width()
    const move = (moved: PointerEvent): void => options.onResize(startWidth + (moved.clientX - startX) * sign())
    const end = (): void => {
      el.removeClass('is-dragged')
      el.removeEventListener('pointermove', move)
      el.removeEventListener('lostpointercapture', end)
      options.onEnd()
    }
    el.setPointerCapture(event.pointerId)
    el.addClass('is-dragged')
    el.addEventListener('pointermove', move)
    // Also fired when the button is let go of.
    el.addEventListener('lostpointercapture', end)
  })
  el.addEventListener('keydown', (event) => {
    const step = event.key === 'ArrowLeft' ? -KEY_STEP : event.key === 'ArrowRight' ? KEY_STEP : 0
    if (step === 0) return
    event.preventDefault()
    options.onResize(options.width() + step * sign())
    options.onEnd()
  })
  return el
}
