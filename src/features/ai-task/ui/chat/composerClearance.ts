import type { App } from 'obsidian'

/** Reserve space only where the desktop status bar actually covers this composer. */
export function observeClearance(box: HTMLElement, { workspace }: App): () => void {
  const parent = box.parentElement!
  const doc = box.ownerDocument
  const win = doc.defaultView
  const property = '--ai-chat-clearance'
  const gap = 12
  let bar: HTMLElement | null = null
  const resize = new ResizeObserver(measure)
  function measure() {
    const status = doc.querySelector<HTMLElement>('.status-bar')
    if (bar !== status) {
      if (bar) resize.unobserve(bar)
      bar = status
      if (bar) resize.observe(bar)
    }
    let extra = 0
    if (bar && !doc.body.matches('.is-mobile, .is-phone, .is-tablet') && win?.getComputedStyle(bar).visibility !== 'hidden') {
      const bounds = bar.getBoundingClientRect()
      const frame = box.getBoundingClientRect()
      // Measure where the box would be with its normal gap, undoing the previous lift.
      const lift = (parseFloat(parent.style.getPropertyValue(property)) || gap) - gap
      if (bounds.width && bounds.height && frame.width && frame.left < bounds.right && frame.right > bounds.left &&
        frame.top + lift < bounds.bottom) extra = Math.ceil(frame.bottom + lift - bounds.top)
    }
    if (extra > 0) parent.style.setProperty(property, (gap + extra) + 'px')
    else parent.style.removeProperty(property)
  }
  resize.observe(box)
  const pane = box.closest('.ai-chat__chat')
  if (pane) resize.observe(pane)
  win?.addEventListener('resize', measure)
  const ref = workspace?.on?.('layout-change', measure)
  return () => {
    if (ref) workspace.offref(ref)
    win?.removeEventListener('resize', measure)
    resize.disconnect()
    parent.style.removeProperty(property)
  }
}
