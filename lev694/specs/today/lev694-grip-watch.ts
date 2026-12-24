// What takes the hover off a grip that a still mouse rests on. Both run in the page.

type Seen = { ms: number; what: string }
type Watch = { seen: Seen[]; stop(): void; grip: Element; row: Element; top: number; from: number }
declare global {
  interface Window {
    lev694Watch?: Watch
  }
}

/** Starts to note the mouse, the list being drawn again, and window changes; call it with the mouse on the grip. */
export function startWatch(taskPath: string): void {
  const from = performance.now()
  const row = document.querySelector(`.taskchute-view-root .task-item[data-task-path="${CSS.escape(taskPath)}"]`)!
  const grip = row.querySelector(".drag-handle")!
  const seen: Seen[] = []
  const say = (what: string) => {
    if (seen.length < 40) seen.push({ ms: Math.round(performance.now() - from), what })
  }
  const name = (target: EventTarget | null) => (target instanceof Element ? `${target.tagName}.${target.classList[0] ?? ""}` : "outside the page")
  const mouse = (event: Event) => {
    const { type, clientX, clientY, target, relatedTarget, isTrusted } = event as MouseEvent
    say(`${type} at ${clientX},${clientY} on ${name(target)}, other side ${name(relatedTarget)}, trusted ${isTrusted}`)
  }
  const other = (event: Event) => say(`${event.type} of the window`)
  const mouseEvents = ["mousemove", "mouseover", "mouseout", "mouseleave"]
  const windowEvents = ["resize", "blur", "focus"]
  mouseEvents.forEach((type) => document.addEventListener(type, mouse, true))
  windowEvents.forEach((type) => window.addEventListener(type, other))
  const list = new MutationObserver((changes) => {
    const redrawn = changes.some((c) => Array.from(c.removedNodes).some((n) => n.contains(row)))
    if (redrawn) say("the row was drawn again")
  })
  list.observe(document.body, { childList: true, subtree: true })
  window.lev694Watch = {
    seen,
    grip,
    row,
    top: row.getBoundingClientRect().top,
    from,
    stop: () => {
      list.disconnect()
      mouseEvents.forEach((type) => document.removeEventListener(type, mouse, true))
      windowEvents.forEach((type) => window.removeEventListener(type, other))
    },
  }
}

/** Ends the watch and tells what the grip looks like now and what was seen. */
export function endWatch(point: { x: number; y: number }) {
  const { seen, stop, grip, row, top } = window.lev694Watch!
  stop()
  const under = document.elementFromPoint(point.x, point.y)
  return {
    hovered: grip.matches(":hover"),
    opacity: getComputedStyle(grip).opacity,
    connected: grip.isConnected,
    rowMovedBy: row.isConnected ? Math.round((row.getBoundingClientRect().top - top) * 10) / 10 : null,
    under: under ? `${under.tagName}.${under.classList[0] ?? ""}` : "nothing",
    focused: document.hasFocus(),
    seen,
  }
}
