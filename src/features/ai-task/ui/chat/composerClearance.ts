import type { App } from 'obsidian'

/** Reserve space only where the desktop status bar actually covers this composer. */
export function observeClearance(box: HTMLElement, { workspace }: App, onChange?: () => void): () => void {
  const parent = box.parentElement!
  const pane = box.closest('.ai-chat__body') ?? parent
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
      const frame = raw.width ? raw : parent.getBoundingClientRect()
      // The box is at the bottom of its pane, over the normal gap. From the pane, which the gap does not move: in a low
      // one the box cannot go up by the gap, and a size taken from the box would never come to rest.
      const { top, bottom } = pane.getBoundingClientRect()
      if (bounds.width && bounds.height && frame.width && frame.left < bounds.right && frame.right > bounds.left &&
        top < bounds.bottom) extra = Math.ceil(bottom - gap + barGap - bounds.top)
    }
    const next = extra > 0 ? (gap + extra) + 'px' : ''
    if (parent.style.getPropertyValue(property) === next) return
    if (next) parent.style.setProperty(property, next)
    else parent.style.removeProperty(property)
    onChange?.()
  }
  resize.observe(box)
  resize.observe(parent)
  const chat = box.closest('.ai-chat__chat')
  if (chat && chat !== parent) resize.observe(chat)
  win?.addEventListener('resize', measure)
  const ref = workspace?.on?.('layout-change', measure)
  return () => {
    if (ref) workspace.offref(ref)
    win?.removeEventListener('resize', measure)
    resize.disconnect()
    parent.style.removeProperty(property)
  }
}
