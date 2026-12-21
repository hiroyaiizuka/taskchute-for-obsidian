/**
 * Bytes the terminal sends to the PTY for wheel events. Unlike the other
 * adapter suites this one runs the real xterm: the contract is what Codex
 * receives, and xterm decides that (its own per-event limit, the 0.3 damping
 * of small moves, the mouse modes and their encoding).
 */
import path from 'node:path'
import { createTerminalViewAdapter } from '@/features/ai-task/ui/TerminalViewAdapter'

jest.mock('@xterm/xterm', () =>
  jest.requireActual<object>(path.resolve(__dirname, '../../../node_modules/@xterm/xterm/lib/xterm.js')),
)

const CELL_WIDTH = 7
const ROWS = 28
const COLS = 100

/** What Codex 0.177.4 turns on at startup. */
const CODEX_MODES = '\x1b[?1049h\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h'
const UP = '\x1b[<64;3;2M'
const DOWN = '\x1b[<65;3;2M'

interface OpenedTerminal {
  sent(): string
  wheel(init: WheelEventInit): void
}

describe('wheel reports sent by a terminal', () => {
  const disposers: Array<() => void> = []
  let rowHeight: number
  let hidden: boolean

  beforeEach(() => {
    jest.useFakeTimers()
    rowHeight = 14
    hidden = false
    // jsdom has no layout. Give xterm the measurements a browser would.
    window.matchMedia = () =>
      ({ addListener: () => undefined, removeListener: () => undefined }) as unknown as MediaQueryList
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return (this.textContent?.length ?? 0) * CELL_WIDTH
    })
    jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => rowHeight)
    jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() =>
      ({ left: 0, top: 0, width: COLS * CELL_WIDTH, height: hidden ? 0 : ROWS * rowHeight }) as DOMRect,
    )
  })

  afterEach(() => {
    for (const dispose of disposers.splice(0)) dispose()
    jest.useRealTimers()
    jest.restoreAllMocks()
    document.body.replaceChildren()
  })

  function open(isCodex: boolean | undefined, modes: string): OpenedTerminal {
    const adapter = createTerminalViewAdapter()
    disposers.push(() => adapter.dispose())
    const container = document.body.createDiv()
    adapter.open(container, COLS, ROWS, isCodex)
    adapter.write(modes)
    jest.runOnlyPendingTimers()
    let sent = ''
    adapter.onData((data) => {
      sent += data
    })
    const screen = container.querySelector<HTMLElement>('.xterm-screen')
    if (!screen) throw new Error('xterm did not render a screen')
    // jsdom reports no computed padding, which xterm subtracts from the pointer.
    screen.style.padding = '0px'
    return {
      sent: () => sent,
      wheel: (init) => {
        screen.dispatchEvent(
          new WheelEvent('wheel', { clientX: 15, clientY: 20, bubbles: true, cancelable: true, ...init }),
        )
      },
    }
  }

  test('passive output still renders, accepts paste, and never answers a queued query twice', () => {
    const adapter = createTerminalViewAdapter()
    disposers.push(() => adapter.dispose())
    const container = document.body.createDiv()
    adapter.open(container, COLS, ROWS)
    const sent: string[] = []
    adapter.onData(data => sent.push(data))
    const queries = '\x1b[8$p\x1b[?1007$p\x1b[6n'
    adapter.write('existing output\x1b[?1004h\x1b[?1004l' + queries, true)
    adapter.write('\x1b[2;4H' + queries)
    adapter.write(queries, true)
    const paste = Object.assign(new Event('paste', { bubbles: true }), {
      clipboardData: { getData: () => 'pasted text' },
    })
    container.querySelector('textarea')?.dispatchEvent(paste)
    jest.runOnlyPendingTimers()
    expect(sent).toEqual(['pasted text', '\x1b[8;0$y', '\x1b[?1007;0$y', '\x1b[2;4R'])
    expect(adapter.snapshotText?.()).toContain('existing output')
  })

  test.each([
    { pixels: 10, times: 60, rows: 42 },
    { pixels: 20, times: 60, rows: 85 },
    { pixels: 40, times: 60, rows: 171 },
    { pixels: 100, times: 10, rows: 71 },
    { pixels: 400, times: 10, rows: 285 },
  ])('Codex gets one report per row moved: $pixels px x $times', ({ pixels, times, rows }) => {
    for (const [direction, report] of [[-1, UP], [1, DOWN]] as const) {
      const terminal = open(true, CODEX_MODES)
      for (let i = 0; i < times; i += 1) terminal.wheel({ deltaY: direction * pixels })
      expect(terminal.sent()).toBe(report.repeat(rows))
    }
  })

  test('a taller row takes more movement', () => {
    rowHeight = 20
    const terminal = open(true, CODEX_MODES)
    terminal.wheel({ deltaY: -100, clientY: 25 })
    expect(terminal.sent()).toBe(UP.repeat(5))
  })

  test.each([
    { name: 'up', direction: -1, report: UP },
    { name: 'down', direction: 1, report: DOWN },
  ])('one huge event $name sends 32 reports and leaves nothing for later events', ({ direction, report }) => {
    const terminal = open(true, CODEX_MODES)
    terminal.wheel({ deltaY: direction * (14 * 500 + 13) })
    expect(terminal.sent()).toBe(report.repeat(32))

    terminal.wheel({ deltaY: direction * 13 })
    expect(terminal.sent()).toBe(report.repeat(32))
    terminal.wheel({ deltaY: direction })
    expect(terminal.sent()).toBe(report.repeat(33))
  })

  test('a Codex task without a height keeps one report per event', () => {
    for (const isCodex of [true, false]) {
      const terminal = open(isCodex, CODEX_MODES)
      hidden = true
      terminal.wheel({ deltaY: -100 })
      expect(terminal.sent()).toBe(UP)
      hidden = false
    }
  })

  test('an event without movement or height does not stop later scrolling', () => {
    const terminal = open(true, CODEX_MODES)
    hidden = true
    terminal.wheel({ deltaY: 0 })
    hidden = false
    terminal.wheel({ deltaY: -42 })
    expect(terminal.sent()).toBe(UP.repeat(3))
  })

  // xterm stops wheel events at the terminal today, so a capturing listener is the only way to see this.
  test('the event made to get a report from xterm does not bubble', () => {
    const terminal = open(true, CODEX_MODES)
    const seen: Array<{ deltaY: number; bubbles: boolean }> = []
    const listener = ({ deltaY, bubbles }: WheelEvent): void => {
      seen.push({ deltaY, bubbles })
    }
    document.body.addEventListener('wheel', listener, true)
    disposers.push(() => document.body.removeEventListener('wheel', listener, true))
    terminal.wheel({ deltaY: -100 })
    expect(seen).toEqual([{ deltaY: -100, bubbles: true }, { deltaY: -1, bubbles: false }])
  })

  test('a part of a row carries over, but not into the opposite direction', () => {
    const terminal = open(true, CODEX_MODES)
    terminal.wheel({ deltaY: 13 })
    expect(terminal.sent()).toBe('')
    terminal.wheel({ deltaY: -14 })
    expect(terminal.sent()).toBe(UP)

    terminal.wheel({ deltaY: -8 })
    terminal.wheel({ deltaY: -6 })
    expect(terminal.sent()).toBe(UP + UP)
  })

  test('other terminals keep one report per event, however far it moved', () => {
    for (const isCodex of [false, undefined]) {
      const terminal = open(isCodex, CODEX_MODES)
      terminal.wheel({ deltaY: -400 })
      terminal.wheel({ deltaY: 100 })
      expect(terminal.sent()).toBe(UP + DOWN)
    }
  })

  test.each([
    { name: 'mouse reports without full screen', modes: '\x1b[?1003h\x1b[?1006h', sent: UP },
    { name: 'full screen without mouse reports', modes: '\x1b[?1049h', sent: '\x1b[A' },
    { name: 'full screen with click-only reports', modes: '\x1b[?1049h\x1b[?9h\x1b[?1006h', sent: '\x1b[A' },
    { name: 'the shell after Codex quits', modes: `${CODEX_MODES}\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?1049l`, sent: '' },
  ])('a Codex task is unchanged in $name', ({ modes, sent }) => {
    for (const isCodex of [true, false]) {
      const terminal = open(isCodex, modes)
      terminal.wheel({ deltaY: -100 })
      expect(terminal.sent()).toBe(sent)
    }
  })

  test.each<{ name: string; event: WheelEventInit; sent: string }>([
    { name: 'Shift', event: { deltaY: -100, shiftKey: true }, sent: '' },
    { name: 'Ctrl', event: { deltaY: -100, ctrlKey: true }, sent: '\x1b[<80;3;2M' },
    { name: 'Alt', event: { deltaY: -100, altKey: true }, sent: '\x1b[<72;3;2M' },
    { name: 'Cmd', event: { deltaY: -100, metaKey: true }, sent: UP },
    { name: 'sideways', event: { deltaX: 100 }, sent: '' },
    { name: 'mostly sideways', event: { deltaX: 300, deltaY: -100 }, sent: UP },
    { name: 'line', event: { deltaY: -3, deltaMode: 1 }, sent: UP },
    { name: 'page', event: { deltaY: -1, deltaMode: 2 }, sent: UP },
  ])('a Codex task is unchanged for a $name wheel event', ({ event, sent }) => {
    for (const isCodex of [true, false]) {
      const terminal = open(isCodex, CODEX_MODES)
      terminal.wheel(event)
      expect(terminal.sent()).toBe(sent)
    }
  })
})
