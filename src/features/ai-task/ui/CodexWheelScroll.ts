import type { Terminal } from '@xterm/xterm'

/** Most reports one wheel event may send. The rest is dropped, so scrolling ends with the gesture. */
const MAX_REPORTS_PER_EVENT = 32

/** x10 reports clicks only, so the wheel is not reported there. */
const MODES_WITHOUT_WHEEL_REPORTS = new Set(['none', 'x10'])

function isPlainVerticalMove(event: WheelEvent): boolean {
  return (
    event.deltaMode === WheelEvent.DOM_DELTA_PIXEL &&
    Math.abs(event.deltaY) >= Math.abs(event.deltaX) &&
    !(event.shiftKey || event.ctrlKey || event.altKey || event.metaKey)
  )
}

/**
 * Codex draws full screen and scrolls its conversation one row per wheel
 * report, but xterm reports an event once however far it moved. Send one
 * report per row moved instead, carrying over the part of a row that is left.
 */
export function attachCodexWheelScroll(terminal: Terminal): void {
  let carriedRows = 0
  terminal.attachCustomWheelEventHandler((event) => {
    const element = terminal.element
    const screen = element?.querySelector('.xterm-screen')
    const rowHeight = (screen?.getBoundingClientRect().height ?? 0) / terminal.rows
    if (
      !element ||
      rowHeight === 0 ||
      !isPlainVerticalMove(event) ||
      terminal.buffer.active.type !== 'alternate' ||
      MODES_WITHOUT_WHEEL_REPORTS.has(terminal.modes.mouseTrackingMode)
    ) {
      return true
    }
    if (carriedRows * event.deltaY < 0) carriedRows = 0
    const rows = Math.max(
      -MAX_REPORTS_PER_EVENT,
      Math.min(MAX_REPORTS_PER_EVENT, carriedRows + event.deltaY / rowHeight),
    )
    const reports = Math.trunc(rows)
    carriedRows = rows - reports
    if (reports !== 0) sendReports(terminal, element, event, reports)
    return false
  })
}

/**
 * xterm alone knows the pointer's cell and the encoding the program asked for.
 * A one-line wheel event, which the handler above passes through, makes it
 * send exactly one report; the others are copies of that one.
 */
function sendReports(terminal: Terminal, element: HTMLElement, event: WheelEvent, reports: number): void {
  let report = ''
  const listener = terminal.onData((data) => {
    report = data
  })
  element.dispatchEvent(
    new WheelEvent('wheel', {
      deltaY: Math.sign(reports),
      deltaMode: WheelEvent.DOM_DELTA_LINE,
      clientX: event.clientX,
      clientY: event.clientY,
      cancelable: true,
    }),
  )
  listener.dispose()
  const copies = Math.abs(reports) - 1
  if (report && copies > 0) terminal.input(report.repeat(copies))
}
