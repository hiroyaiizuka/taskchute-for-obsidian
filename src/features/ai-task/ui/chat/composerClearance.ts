import type { App } from 'obsidian'

/** Reserve space only where the desktop status bar actually covers this composer. */
export function observeClearance(box: HTMLElement, { workspace }: App, onChange?: () => void): () => void {
  const parent = box.parentElement!
  const doc = box.ownerDocument
  const win = doc.defaultView
  const property = '--ai-chat-clearance'
  const gap = 17
  const barGap = 5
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
      const raw = box.getBoundingClientRect()
      // Measure where the box would be with its normal gap, undoing the previous lift.
      const lift = raw.width ? (parseFloat(parent.style.getPropertyValue(property)) || gap) - gap : -gap
      const frame = raw.width ? raw : parent.getBoundingClientRect()
      if (bounds.width && bounds.height && frame.width && frame.left < bounds.right && frame.right > bounds.left &&
        frame.top + lift < bounds.bottom) extra = Math.ceil(frame.bottom + lift + barGap - bounds.top)
    }
    const next = extra > 0 ? (gap + extra) + 'px' : ''
    if (parent.style.getPropertyValue(property) === next) return
    if (next) parent.style.setProperty(property, next)
    else parent.style.removeProperty(property)
    onChange?.()
  }
  resize.observe(box)
  resize.observe(parent)
  const pane = box.closest('.ai-chat__chat')
  if (pane && pane !== parent) resize.observe(pane)
  win?.addEventListener('resize', measure)
  const ref = workspace?.on?.('layout-change', measure)
  return () => {
    if (ref) workspace.offref(ref)
    win?.removeEventListener('resize', measure)
    resize.disconnect()
    parent.style.removeProperty(property)
  }
}
