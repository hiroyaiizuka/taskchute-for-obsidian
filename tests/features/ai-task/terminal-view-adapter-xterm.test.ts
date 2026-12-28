/**
 * XtermTerminalViewAdapter wiring against the recording xterm stub
 * (moduleNameMapper swaps @xterm/xterm for tests/setup/xterm-stub.js — no
 * real xterm ever runs in jsdom). Locks the contracts the terminal pane
 * relies on:
 *   - open() constructs the Terminal with the record's fixed cols/rows and a
 *     BOUNDED scrollback (very long sessions must not grow memory unbounded)
 *   - open() loads FitAddon, fits once after attachment, performs one
 *     next-frame convergence fit, and a ResizeObserver keeps the xterm
 *     viewport fitted when its panel changes size — with a trailing debounce
 *     so a drag-resize burst produces ONE fit; pending work dies with dispose()
 *   - fit() skips the FitAddon refit when the proposed grid equals the last
 *     applied one, and the resize relay drops same-size echoes (no redundant
 *     buffer re-wrap or PTY resize IPC)
 *   - writes buffered before open() flush into the terminal in order
 *   - keystrokes relay through adapter.onData; disposers detach them
 *   - snapshotText() renders buffer.active as plain text (lines right-trimmed
 *     via translateToString(true), 3+ blank-line runs collapsed to one,
 *     trailing blanks removed; '' before open and after dispose)
 *   - dispose() disposes the Terminal; write/open afterwards are no-ops
 */
jest.mock('@xterm/addon-fit', () => {
  const stub = jest.requireActual<{
    FitAddon: unknown
  }>('../../setup/xterm-stub.js')
  return { FitAddon: stub.FitAddon }
})

import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import type { AiRunRecord } from '@/features/ai-task/types'
import { TerminalPane } from '@/features/ai-task/ui/chat/TerminalPane'
import {
  createTerminalViewAdapter,
  type TerminalFilePathActivation,
} from '@/features/ai-task/ui/TerminalViewAdapter'

interface RecordingLink {
  text: string
  range: {
    start: { x: number; y: number }
    end: { x: number; y: number }
  }
  activate(event: MouseEvent, text: string): void
}

interface RecordingLinkProvider {
  provideLinks(
    line: number,
    callback: (links: RecordingLink[] | undefined) => void,
  ): void
}

interface RecordingLinkProviderRegistration {
  provider: RecordingLinkProvider
  disposed: boolean
}

interface RecordingCellMetadata {
  chars: string
  width: number
}

interface RecordingLineMetadata {
  text: string
  isWrapped?: boolean
  cells?: RecordingCellMetadata[]
}

interface RecordingTerminal {
  options: Record<string, unknown>
  writes: string[]
  deferWriteCallbacks: boolean
  writeCallbacks: Array<() => void>
  openedContainer: HTMLElement | null
  focusCount: number
  disposed: boolean
  bufferLines: string[]
  bufferLineMetadata: RecordingLineMetadata[]
  loadedAddons: RecordingFitAddon[]
  linkProviders: RecordingLinkProvider[]
  linkProviderRegistrations: RecordingLinkProviderRegistration[]
  emitData(data: string): void
  emitResize(cols: number, rows: number): void
  flushWriteCallbacks(): void
}

interface RecordingFitAddon {
  fitCount: number
  disposed: boolean
  proposedDimensions: { cols: number; rows: number } | undefined
}

const TerminalStub = Terminal as unknown as { instances: RecordingTerminal[] }
const FitAddonStub = FitAddon as unknown as { instances: RecordingFitAddon[] }
let animationFrameSequence = 0
let animationFrameCallbacks = new Map<number, FrameRequestCallback>()

class RecordingResizeObserver implements ResizeObserver {
  static readonly instances: RecordingResizeObserver[] = []

  readonly observed: Element[] = []
  disconnected = false

  constructor(private readonly callback: ResizeObserverCallback) {
    RecordingResizeObserver.instances.push(this)
  }

  observe(target: Element): void {
    this.observed.push(target)
  }

  unobserve(target: Element): void {
    void target
  }

  disconnect(): void {
    this.disconnected = true
  }

  takeRecords(): ResizeObserverEntry[] {
    return []
  }

  emit(): void {
    this.callback([], this)
  }
}

describe('XtermTerminalViewAdapter (recording stub)', () => {
  beforeEach(() => {
    document.body.replaceChildren()
    TerminalStub.instances.length = 0
    FitAddonStub.instances.length = 0
    RecordingResizeObserver.instances.length = 0
    window.ResizeObserver = RecordingResizeObserver
    animationFrameSequence = 0
    animationFrameCallbacks = new Map()
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      animationFrameSequence += 1
      animationFrameCallbacks.set(animationFrameSequence, callback)
      return animationFrameSequence
    })
    jest.spyOn(window, 'cancelAnimationFrame').mockImplementation((frameId) => {
      animationFrameCallbacks.delete(frameId)
    })
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  function flushAnimationFrames(): void {
    const pending = Array.from(animationFrameCallbacks.entries())
    animationFrameCallbacks.clear()
    for (const [frameId, callback] of pending) {
      callback(frameId)
    }
  }

  function lastTerminal(): RecordingTerminal {
    const instance = TerminalStub.instances[TerminalStub.instances.length - 1]
    if (!instance) throw new Error('No Terminal was constructed')
    return instance
  }

  function provideLinks(providerIndex: number, line: number): RecordingLink[] {
    let links: RecordingLink[] | undefined
    lastTerminal().linkProviders[providerIndex]?.provideLinks(line, (provided) => {
      links = provided
    })
    return links ?? []
  }

  function cellsForText(text: string): RecordingCellMetadata[] {
    const cells: RecordingCellMetadata[] = []
    for (const character of Array.from(text)) {
      const isWide = (character.codePointAt(0) ?? 0) > 0xff
      cells.push({ chars: character, width: isWide ? 2 : 1 })
      if (isWide) cells.push({ chars: '', width: 0 })
    }
    return cells
  }

  test('open() constructs the terminal with the given grid and a bounded scrollback', () => {
    const adapter = createTerminalViewAdapter()
    const container = document.body.createDiv()

    adapter.open(container, 111, 31)

    expect(TerminalStub.instances).toHaveLength(1)
    const terminal = lastTerminal()
    expect(terminal.options.cols).toBe(111)
    expect(terminal.options.rows).toBe(31)
    expect(typeof terminal.options.scrollback).toBe('number')
    expect(terminal.options.scrollback as number).toBeGreaterThan(0)
    expect(terminal.options.scrollback as number).toBeLessThanOrEqual(2_000)
    expect(terminal.openedContainer).toBe(container)
  })

  describe('putText()', () => {
    const put = (text: string, bracketedPasteMode: boolean) => {
      const adapter = createTerminalViewAdapter()
      adapter.open(document.body.createDiv(), 80, 24)
      const paste = jest.fn()
      Object.assign(lastTerminal(), { modes: { bracketedPasteMode }, paste })
      return { isPut: adapter.putText?.(text), pasted: paste.mock.calls.flat() }
    }

    test('puts a command without the line end that would run it', () => {
      expect(put('npm install\n', true)).toEqual({ isPut: true, pasted: ['npm install'] })
      expect(put('npm install\r\n', false)).toEqual({ isPut: true, pasted: ['npm install'] })
    })

    test('puts several lines only where the shell takes them as one paste', () => {
      expect(put('cd app\r\nnpm install', true)).toEqual({ isPut: true, pasted: ['cd app\nnpm install'] })
      expect(put('cd app\nnpm install', false)).toEqual({ isPut: false, pasted: [] })
    })

    test('drops what would end the paste or press a key', () => {
      expect(put('ls\u001b[201~\u0003 -a', true).pasted).toEqual(['ls[201~ -a'])
      expect(put('a\tb', false).pasted).toEqual(['a b'])
    })

    test('drops what cannot be seen, but not what joins an emoji', () => {
      // A zero width space, a change of direction, a soft hyphen, a tag, and joiners between letters.
      expect(put('rm\u200B \u202Ea\u00AD\u{E0041}\u200Db\u200D', true).pasted).toEqual(['rm ab'])
      const files = 'cat "👨‍👩‍👧.md" "👩🏽‍💻.md" "❤️‍🔥.md"'
      expect(put(files, true).pasted).toEqual([files])
      expect(put('👩\u200Dx x\u200D👩', true).pasted).toEqual(['👩x x👩'])
    })
  })

  test('open() loads FitAddon, fits after attachment, and observes the container', () => {
    const adapter = createTerminalViewAdapter()
    const container = document.body.createDiv()

    adapter.open(container, 80, 24)

    expect(FitAddonStub.instances).toHaveLength(1)
    expect(lastTerminal().loadedAddons).toEqual([FitAddonStub.instances[0]])
    expect(FitAddonStub.instances[0].fitCount).toBe(1)
    expect(RecordingResizeObserver.instances).toHaveLength(1)
    expect(RecordingResizeObserver.instances[0].observed).toEqual([container])
  })

  test('open() performs one post-layout convergence fit on the next animation frame', () => {
    const adapter = createTerminalViewAdapter()
    adapter.open(document.body.createDiv(), 80, 24)
    const fitAddon = FitAddonStub.instances[0]

    expect(fitAddon.fitCount).toBe(1)
    expect(animationFrameCallbacks.size).toBe(1)

    fitAddon.proposedDimensions = { cols: 96, rows: 18 }
    flushAnimationFrames()

    expect(fitAddon.fitCount).toBe(2)
    expect(animationFrameCallbacks.size).toBe(0)
  })

  test('public fit() is immediate; ResizeObserver refits after a trailing debounce', () => {
    jest.useFakeTimers()
    try {
      const adapter = createTerminalViewAdapter()
      adapter.fit?.()
      adapter.open(document.body.createDiv(), 80, 24)
      const fitAddon = FitAddonStub.instances[0]
      fitAddon.proposedDimensions = { cols: 80, rows: 24 }
      jest.runOnlyPendingTimers()
      fitAddon.proposedDimensions = undefined

      adapter.fit?.()
      expect(fitAddon.fitCount).toBe(2)

      RecordingResizeObserver.instances[0].emit()
      expect(fitAddon.fitCount).toBe(2)
      jest.runOnlyPendingTimers()
      expect(fitAddon.fitCount).toBe(3)
    } finally {
      jest.useRealTimers()
    }
  })

  test('a rapid ResizeObserver burst collapses into one trailing fit', () => {
    jest.useFakeTimers()
    try {
      const adapter = createTerminalViewAdapter()
      adapter.open(document.body.createDiv(), 80, 24)
      const fitAddon = FitAddonStub.instances[0]
      const observer = RecordingResizeObserver.instances[0]
      fitAddon.proposedDimensions = { cols: 80, rows: 24 }
      jest.runOnlyPendingTimers()
      fitAddon.proposedDimensions = undefined
      expect(fitAddon.fitCount).toBe(1)

      observer.emit()
      jest.advanceTimersByTime(30)
      observer.emit()
      jest.advanceTimersByTime(30)
      observer.emit()
      expect(fitAddon.fitCount).toBe(1)

      jest.advanceTimersByTime(30)
      expect(fitAddon.fitCount).toBe(1)
      jest.advanceTimersByTime(30)
      expect(fitAddon.fitCount).toBe(2)

      jest.runOnlyPendingTimers()
      expect(fitAddon.fitCount).toBe(2)
    } finally {
      jest.useRealTimers()
    }
  })

  test('fit() skips the refit when the proposed grid equals the last applied one', () => {
    const adapter = createTerminalViewAdapter()
    const seen: Array<{ cols: number; rows: number }> = []
    adapter.onResize?.((size) => seen.push(size))
    adapter.open(document.body.createDiv(), 80, 24)
    const fitAddon = FitAddonStub.instances[0]
    expect(fitAddon.fitCount).toBe(1)

    fitAddon.proposedDimensions = { cols: 80, rows: 24 }
    adapter.fit?.()
    expect(fitAddon.fitCount).toBe(1)
    expect(seen).toEqual([])

    fitAddon.proposedDimensions = { cols: 100, rows: 30 }
    adapter.fit?.()
    expect(fitAddon.fitCount).toBe(2)
    lastTerminal().emitResize(100, 30)
    expect(seen).toEqual([{ cols: 100, rows: 30 }])

    fitAddon.proposedDimensions = { cols: 100, rows: 30 }
    adapter.fit?.()
    expect(fitAddon.fitCount).toBe(2)
  })

  test('the resize relay drops same-size echoes (no redundant PTY resize)', () => {
    const adapter = createTerminalViewAdapter()
    const seen: Array<{ cols: number; rows: number }> = []
    adapter.onResize?.((size) => seen.push(size))
    adapter.open(document.body.createDiv(), 80, 24)

    lastTerminal().emitResize(80, 24)
    expect(seen).toEqual([])

    lastTerminal().emitResize(132, 41)
    lastTerminal().emitResize(132, 41)
    expect(seen).toEqual([{ cols: 132, rows: 41 }])

    lastTerminal().emitResize(80, 24)
    expect(seen).toEqual([
      { cols: 132, rows: 41 },
      { cols: 80, rows: 24 },
    ])
  })

  test('dispose() clears a pending debounced fit (no late fit after dispose)', () => {
    jest.useFakeTimers()
    try {
      const adapter = createTerminalViewAdapter()
      adapter.open(document.body.createDiv(), 80, 24)
      const fitAddon = FitAddonStub.instances[0]
      fitAddon.proposedDimensions = { cols: 80, rows: 24 }
      jest.runOnlyPendingTimers()
      fitAddon.proposedDimensions = undefined
      RecordingResizeObserver.instances[0].emit()
      expect(jest.getTimerCount()).toBe(1)

      adapter.dispose()
      expect(jest.getTimerCount()).toBe(0)

      jest.runAllTimers()
      expect(fitAddon.fitCount).toBe(1)
    } finally {
      jest.useRealTimers()
    }
  })

  test('dispose() cancels the pending post-layout convergence fit', () => {
    const adapter = createTerminalViewAdapter()
    adapter.open(document.body.createDiv(), 80, 24)
    const fitAddon = FitAddonStub.instances[0]
    expect(animationFrameCallbacks.size).toBe(1)

    adapter.dispose()
    expect(animationFrameCallbacks.size).toBe(0)

    flushAnimationFrames()
    expect(fitAddon.fitCount).toBe(1)
  })

  test('open() is one-shot: a second open never constructs another terminal', () => {
    const adapter = createTerminalViewAdapter()
    adapter.open(document.body.createDiv(), 80, 24)
    adapter.open(document.body.createDiv(), 120, 40)

    expect(TerminalStub.instances).toHaveLength(1)
  })

  test('a terminal moved out of a closing window redraws and follows only the new window', () => {
    const frame = document.body.appendChild(document.createElement('iframe'))
    const popout = frame.contentWindow!
    const oldFrame = jest.fn<number, [FrameRequestCallback]>().mockReturnValue(1)
    const oldTimer = jest.fn<number, [() => void]>().mockReturnValue(2)
    Object.assign(popout, {
      ResizeObserver: RecordingResizeObserver,
      requestAnimationFrame: oldFrame, cancelAnimationFrame: jest.fn(),
      setTimeout: oldTimer, clearTimeout: jest.fn(),
    })
    const source = popout.document.body.appendChild(document.createElement('div'))
    const subscribe = jest.fn<() => void, [string, (text: string) => void]>().mockReturnValue(jest.fn())
    const manager = {
      getTerminalWindowsPty: () => undefined,
      onTerminalData: subscribe,
      sendTerminalInput: jest.fn(),
      resizeTerminal: jest.fn(),
    }
    jest.useFakeTimers()
    const pane = new TerminalPane(source, manager as unknown as AiTaskManager, { id: 'shell' } as AiRunRecord)
    try {
      const terminal = Object.assign(lastTerminal(), { rows: 24, refresh: jest.fn() })
      const host = terminal.openedContainer
      const fit = terminal.loadedAddons[0]
      expect(host?.ownerDocument).toBe(popout.document)
      const reopen = jest.spyOn(Terminal.prototype, 'open').mockImplementation((container) => {
        expect(container).toBe(host)
        expect(container.ownerDocument).toBe(document)
      })
      const write = subscribe.mock.calls[0][1]
      write('history')
      const oldObserver = RecordingResizeObserver.instances[0]
      oldObserver.emit()
      pane.show(false)
      pane.moveTo(document.body.createDiv())
      frame.remove()
      const hiddenFits = fit.fitCount
      pane.show(true)

      expect(reopen).toHaveBeenCalledTimes(1)
      expect(fit.fitCount).toBe(hiddenFits + 1)
      expect(terminal.refresh).toHaveBeenCalledWith(0, 23)
      expect(oldObserver.disconnected).toBe(true)
      expect(popout.cancelAnimationFrame).toHaveBeenCalledWith(1)
      expect(popout.clearTimeout).toHaveBeenCalledWith(2)
      oldFrame.mock.calls[0][0](0)
      oldTimer.mock.calls[0][0]()
      oldObserver.emit()
      expect(fit.fitCount).toBe(hiddenFits + 1)
      jest.advanceTimersByTime(100)
      expect(fit.fitCount).toBe(hiddenFits + 2)
      RecordingResizeObserver.instances[1].emit()
      jest.advanceTimersByTime(100)
      expect(fit.fitCount).toBe(hiddenFits + 3)

      pane.moveTo(document.body.createDiv())
      pane.show(true)
      expect(reopen).toHaveBeenCalledTimes(1)
      expect(RecordingResizeObserver.instances).toHaveLength(2)
      expect(TerminalStub.instances).toHaveLength(1)
      expect(subscribe).toHaveBeenCalledTimes(1)
      write('reply')
      expect(terminal.writes).toEqual(['history', 'reply'])
      terminal.emitData('a')
      terminal.emitData('\x1b[1;1R')
      expect(manager.sendTerminalInput.mock.calls).toEqual([['shell', 'a'], ['shell', '\x1b[1;1R']])
      terminal.emitResize(100, 24)
      expect(manager.resizeTerminal.mock.calls).toEqual([['shell', 100, 24]])
    } finally {
      pane.destroy()
      jest.useRealTimers()
    }
  })

  test('writes buffered before open() flush in order, then writes go straight through', () => {
    const adapter = createTerminalViewAdapter()
    adapter.write('first ')
    adapter.write('second')

    adapter.open(document.body.createDiv(), 80, 24)
    adapter.write(' third')

    expect(lastTerminal().writes).toEqual(['first ', 'second', ' third'])
  })

  test('keystrokes relay through onData and detach via the disposer', () => {
    const adapter = createTerminalViewAdapter()
    adapter.open(document.body.createDiv(), 80, 24)
    const seen: string[] = []
    const dispose = adapter.onData((data) => seen.push(data))

    lastTerminal().emitData('ls -la\r')
    expect(seen).toEqual(['ls -la\r'])

    dispose()
    lastTerminal().emitData('ignored')
    expect(seen).toEqual(['ls -la\r'])
  })

  test('registers file and HTTP(S) link providers when the terminal opens', () => {
    const adapter = createTerminalViewAdapter()

    adapter.open(document.body.createDiv(), 80, 24)

    expect(lastTerminal().linkProviders).toHaveLength(2)
    expect(lastTerminal().linkProviderRegistrations).toHaveLength(2)
  })

  test('file links require Ctrl on non-Mac platforms and notify subscribed listeners', () => {
    const adapter = createTerminalViewAdapter()
    const seen: TerminalFilePathActivation[] = []
    const disposeListener = adapter.onFilePathActivate?.((target) => seen.push(target))
    adapter.open(document.body.createDiv(), 80, 24)
    lastTerminal().bufferLineMetadata = [
      { text: 'Open src/features/example.ts:17:3' },
    ]
    const [link] = provideLinks(0, 1)

    expect(link.text).toBe('src/features/example.ts:17:3')
    link.activate({ ctrlKey: false, metaKey: false } as MouseEvent, link.text)
    link.activate({ ctrlKey: false, metaKey: true } as MouseEvent, link.text)
    expect(seen).toEqual([])

    link.activate({ ctrlKey: true, metaKey: false } as MouseEvent, link.text)
    expect(seen).toEqual([
      { path: 'src/features/example.ts', line: 17, column: 3 },
    ])

    disposeListener?.()
    link.activate({ ctrlKey: true, metaKey: false } as MouseEvent, link.text)
    expect(seen).toHaveLength(1)
  })

  test('file links require Command on Mac platforms', () => {
    const adapter = createTerminalViewAdapter({ isMacOS: true })
    const seen: TerminalFilePathActivation[] = []
    adapter.onFilePathActivate?.((target) => seen.push(target))
    adapter.open(document.body.createDiv(), 80, 24)
    lastTerminal().bufferLineMetadata = [{ text: 'Open package.json' }]
    const [link] = provideLinks(0, 1)

    link.activate({ ctrlKey: true, metaKey: false } as MouseEvent, link.text)
    expect(seen).toEqual([])
    link.activate({ ctrlKey: false, metaKey: true } as MouseEvent, link.text)
    expect(seen).toEqual([
      { path: 'package.json', line: undefined, column: undefined },
    ])
  })

  test('maps wrapped lines and wide cells to xterm cell coordinates', () => {
    const adapter = createTerminalViewAdapter()
    const seen: TerminalFilePathActivation[] = []
    adapter.onFilePathActivate?.((target) => seen.push(target))
    adapter.open(document.body.createDiv(), 80, 24)
    const first = 'あ /Users/me/project/very/'
    const second = 'long/日本語.ts:8:2'
    lastTerminal().bufferLineMetadata = [
      { text: first, cells: cellsForText(first) },
      {
        text: second,
        isWrapped: true,
        cells: cellsForText(second),
      },
    ]

    const [link] = provideLinks(0, 2)

    expect(link.text).toBe('/Users/me/project/very/long/日本語.ts:8:2')
    expect(link.range.start).toEqual({ x: 4, y: 1 })
    expect(link.range.end).toEqual({ x: 18, y: 2 })
    link.activate({ ctrlKey: true, metaKey: false } as MouseEvent, link.text)
    expect(seen).toEqual([
      {
        path: '/Users/me/project/very/long/日本語.ts',
        line: 8,
        column: 2,
      },
    ])
  })

  test('HTTP(S) links use the injected external-open callback on ordinary click', () => {
    const openExternalUrl = jest.fn<void, [string]>()
    const adapter = createTerminalViewAdapter({ openExternalUrl })
    adapter.open(document.body.createDiv(), 80, 24)
    lastTerminal().bufferLineMetadata = [
      { text: 'See https://example.com/docs/file.ts?line=2.' },
    ]

    expect(provideLinks(0, 1)).toEqual([])
    const [link] = provideLinks(1, 1)
    expect(link.text).toBe('https://example.com/docs/file.ts?line=2')

    link.activate({ ctrlKey: false, metaKey: false } as MouseEvent, link.text)
    expect(openExternalUrl).toHaveBeenCalledWith(
      'https://example.com/docs/file.ts?line=2',
    )
  })

  test('HTTP(S) links preserve balanced URL parentheses and trim only wrappers', () => {
    const openExternalUrl = jest.fn<void, [string]>()
    const adapter = createTerminalViewAdapter({ openExternalUrl })
    adapter.open(document.body.createDiv(), 80, 24)
    lastTerminal().bufferLineMetadata = [
      {
        text: 'See https://en.wikipedia.org/wiki/Function_(mathematics)',
      },
      { text: 'Then (https://example.com/help).' },
      { text: 'IPv6 https://[::1]' },
    ]

    const [balanced] = provideLinks(1, 1)
    balanced.activate(
      { ctrlKey: false, metaKey: false } as MouseEvent,
      balanced.text,
    )
    const [wrapped] = provideLinks(1, 2)
    wrapped.activate(
      { ctrlKey: false, metaKey: false } as MouseEvent,
      wrapped.text,
    )
    const [ipv6] = provideLinks(1, 3)
    ipv6.activate(
      { ctrlKey: false, metaKey: false } as MouseEvent,
      ipv6.text,
    )

    expect(openExternalUrl.mock.calls).toEqual([
      ['https://en.wikipedia.org/wiki/Function_(mathematics)'],
      ['https://example.com/help'],
      ['https://[::1]'],
    ])
  })

  test('HTTP(S) links fall back to the owner document window with noopener', () => {
    const open = jest
      .spyOn(window, 'open')
      .mockImplementation(() => null)
    const adapter = createTerminalViewAdapter()
    adapter.open(document.body.createDiv(), 80, 24)
    lastTerminal().bufferLineMetadata = [{ text: 'https://example.com/help' }]
    const [link] = provideLinks(1, 1)

    link.activate({ ctrlKey: false, metaKey: false } as MouseEvent, link.text)

    expect(open).toHaveBeenCalledWith(
      'https://example.com/help',
      '_blank',
      'noopener,noreferrer',
    )
    open.mockRestore()
  })

  // LEV-388: without a handler xterm opens OSC 8 hyperlinks itself, with
  // confirm() and a blank window.open() that is then pointed at the link.
  describe('OSC 8 hyperlinks', () => {
    interface RecordingLinkHandler {
      activate(event: MouseEvent, text: string): void
      hover?(event: MouseEvent, text: string): void
      leave?(event: MouseEvent, text: string): void
      allowNonHttpProtocols?: boolean
    }
    // Cmd-click on macOS, Ctrl-click elsewhere, as for file links.
    const click = { ctrlKey: false, metaKey: true } as MouseEvent
    const plainClick = { ctrlKey: false, metaKey: false } as MouseEvent

    function linkHandler(): RecordingLinkHandler {
      const handler = lastTerminal().options.linkHandler as RecordingLinkHandler | undefined
      if (!handler) throw new Error('The terminal has no linkHandler')
      return handler
    }

    test('open through the same http(s) path as printed links', () => {
      const openExternalUrl = jest.fn<void, [string]>()
      const adapter = createTerminalViewAdapter({ openExternalUrl, isMacOS: true })
      adapter.open(document.body.createDiv(), 80, 24)

      linkHandler().activate(click, 'https://example.com/pr/1')

      expect(openExternalUrl).toHaveBeenCalledWith('https://example.com/pr/1')
      expect(linkHandler().allowNonHttpProtocols).not.toBe(true)
    })

    test('ignore every other scheme', () => {
      const openExternalUrl = jest.fn<void, [string]>()
      const open = jest.spyOn(window, 'open').mockImplementation(() => null)
      const adapter = createTerminalViewAdapter({ openExternalUrl, isMacOS: true })
      adapter.open(document.body.createDiv(), 80, 24)

      for (const uri of ['javascript:alert(1)', 'file:///etc/passwd', 'obsidian://open?vault=x', 'not a url']) {
        linkHandler().activate(click, uri)
      }

      expect(openExternalUrl).not.toHaveBeenCalled()
      expect(open).not.toHaveBeenCalled()
    })

    test('fall back to the owner document window with noopener', () => {
      const open = jest.spyOn(window, 'open').mockImplementation(() => null)
      const adapter = createTerminalViewAdapter({ isMacOS: true })
      adapter.open(document.body.createDiv(), 80, 24)

      linkHandler().activate(click, 'https://example.com/help')

      expect(open).toHaveBeenCalledWith('https://example.com/help', '_blank', 'noopener,noreferrer')
    })

    // The text of an OSC 8 link can say one address and point at another.
    test('show their address on hover, and open only on Cmd/Ctrl-click', () => {
      const openExternalUrl = jest.fn<void, [string]>()
      const container = document.body.createDiv()
      const adapter = createTerminalViewAdapter({ openExternalUrl, isMacOS: false })
      adapter.open(container, 80, 24)

      linkHandler().hover?.(plainClick, 'https://attacker.example/')
      expect(container.title).toBe('https://attacker.example/')
      linkHandler().leave?.(plainClick, 'https://attacker.example/')
      expect(container.hasAttribute('title')).toBe(false)

      linkHandler().activate(plainClick, 'https://attacker.example/')
      linkHandler().activate({ ctrlKey: false, metaKey: true } as MouseEvent, 'https://attacker.example/')
      expect(openExternalUrl).not.toHaveBeenCalled()
      linkHandler().activate({ ctrlKey: true, metaKey: false } as MouseEvent, 'https://attacker.example/')
      expect(openExternalUrl).toHaveBeenCalledWith('https://attacker.example/')
    })
  })

  test('grid resize events relay even when subscribed before open and can detach', () => {
    const adapter = createTerminalViewAdapter()
    const seen: Array<{ cols: number; rows: number }> = []
    const dispose = adapter.onResize?.((size) => seen.push(size))
    adapter.open(document.body.createDiv(), 80, 24)

    lastTerminal().emitResize(132, 41)
    expect(seen).toEqual([{ cols: 132, rows: 41 }])

    dispose?.()
    lastTerminal().emitResize(100, 30)
    expect(seen).toEqual([{ cols: 132, rows: 41 }])
  })

  test('focus() reaches the terminal', () => {
    const adapter = createTerminalViewAdapter()
    adapter.open(document.body.createDiv(), 80, 24)

    adapter.focus()

    expect(lastTerminal().focusCount).toBe(1)
  })

  test('snapshotText() returns the empty string before open()', () => {
    const adapter = createTerminalViewAdapter()

    expect(adapter.snapshotText()).toBe('')
  })

  test('snapshotText() joins the buffer lines with newlines, right-trimming each line', () => {
    const adapter = createTerminalViewAdapter()
    adapter.open(document.body.createDiv(), 80, 24)
    lastTerminal().bufferLines = ['$ claude   ', '  answer text', 'done']

    expect(adapter.snapshotText()).toBe('$ claude\n  answer text\ndone')
  })

  test('snapshotTextAfterWrites waits for xterm to parse the final queued write', async () => {
    const adapter = createTerminalViewAdapter()
    adapter.open(document.body.createDiv(), 80, 24)
    const terminal = lastTerminal()
    terminal.deferWriteCallbacks = true

    adapter.write('FINAL OUTPUT\r\n')
    terminal.bufferLines = ['before final parse']
    const snapshot = adapter.snapshotTextAfterWrites?.()
    let settled = false
    void snapshot?.then(() => {
      settled = true
    })
    await Promise.resolve()
    expect(settled).toBe(false)

    // xterm applies the chunk before invoking its write callback.
    terminal.bufferLines = ['before final parse', 'FINAL OUTPUT']
    terminal.flushWriteCallbacks()

    await expect(snapshot).resolves.toBe('before final parse\nFINAL OUTPUT')
  })

  test('snapshotTextAfterWrites times out to blank so the transcript fallback can win', async () => {
    jest.useFakeTimers()
    try {
      const adapter = createTerminalViewAdapter()
      adapter.open(document.body.createDiv(), 80, 24)
      const terminal = lastTerminal()
      terminal.deferWriteCallbacks = true
      terminal.bufferLines = ['partial screen']
      adapter.write('never acknowledged')

      const snapshot = adapter.snapshotTextAfterWrites?.()
      jest.advanceTimersByTime(2_000)

      await expect(snapshot).resolves.toBe('')
      terminal.flushWriteCallbacks()
    } finally {
      jest.useRealTimers()
    }
  })

  test('snapshotText() collapses runs of 3+ blank lines to one and trims trailing blanks', () => {
    const adapter = createTerminalViewAdapter()
    adapter.open(document.body.createDiv(), 80, 24)
    lastTerminal().bufferLines = [
      'top',
      '',
      '',
      '',
      '',
      'bottom',
      '',
      '',
      '',
      '',
      '',
    ]

    expect(adapter.snapshotText()).toBe('top\n\nbottom')
  })

  test('snapshotText() keeps short blank runs (1-2 blank lines) verbatim', () => {
    const adapter = createTerminalViewAdapter()
    adapter.open(document.body.createDiv(), 80, 24)
    lastTerminal().bufferLines = ['a', '', 'b', '', '', 'c']

    expect(adapter.snapshotText()).toBe('a\n\nb\n\n\nc')
  })

  test('snapshotText() returns the empty string for an all-blank buffer and after dispose()', () => {
    const adapter = createTerminalViewAdapter()
    adapter.open(document.body.createDiv(), 80, 24)
    lastTerminal().bufferLines = ['', '', '', '']
    expect(adapter.snapshotText()).toBe('')

    lastTerminal().bufferLines = ['content']
    adapter.dispose()
    expect(adapter.snapshotText()).toBe('')
  })

  test('dispose() disposes the terminal; write and open afterwards are no-ops', () => {
    const adapter = createTerminalViewAdapter()
    adapter.open(document.body.createDiv(), 80, 24)
    const terminal = lastTerminal()
    const seen: TerminalFilePathActivation[] = []
    adapter.onFilePathActivate?.((target) => seen.push(target))
    terminal.bufferLineMetadata = [{ text: 'Open package.json' }]
    const [fileLink] = provideLinks(0, 1)

    const registrations = [...terminal.linkProviderRegistrations]
    adapter.dispose()
    expect(terminal.disposed).toBe(true)
    expect(registrations.every((registration) => registration.disposed)).toBe(true)
    expect(terminal.linkProviders).toEqual([])
    expect(FitAddonStub.instances[0].disposed).toBe(true)
    expect(RecordingResizeObserver.instances[0].disconnected).toBe(true)
    fileLink.activate(
      { ctrlKey: true, metaKey: false } as MouseEvent,
      fileLink.text,
    )
    expect(seen).toEqual([])

    adapter.write('after dispose')
    adapter.fit?.()
    adapter.open(document.body.createDiv(), 80, 24)
    expect(terminal.writes).toEqual([])
    expect(FitAddonStub.instances[0].fitCount).toBe(1)
    expect(TerminalStub.instances).toHaveLength(1)
  })

  describe('Windows pseudo console sessions', () => {
    function keyEvent(
      init: KeyboardEventInit & { type?: string },
    ): KeyboardEvent {
      return new KeyboardEvent(init.type ?? 'keydown', { cancelable: true, ...init })
    }

    function recordingTerminal(): RecordingTerminal & {
      customKeyEventHandler: ((event: KeyboardEvent) => boolean) | null
      selectionText: string
      clearSelectionCount: number
    } {
      return lastTerminal() as ReturnType<typeof recordingTerminal>
    }

    test('sessions outside ConPTY get neither windowsPty nor the clipboard keys', () => {
      createTerminalViewAdapter().open(document.body.createDiv(), 80, 24)

      const terminal = recordingTerminal()
      expect(terminal.options).not.toHaveProperty('windowsPty')
      expect(terminal.customKeyEventHandler).toBeNull()
    })

    test('hands xterm the ConPTY build so wrapping matches the pseudo console', () => {
      createTerminalViewAdapter({
        windowsPty: { backend: 'conpty', buildNumber: 22631 },
      }).open(document.body.createDiv(), 80, 24)

      expect(recordingTerminal().options.windowsPty).toEqual({
        backend: 'conpty',
        buildNumber: 22631,
      })
    })

    test('Ctrl+V is left to the browser paste instead of sending ^V', () => {
      createTerminalViewAdapter({ windowsPty: { backend: 'conpty' } }).open(
        document.body.createDiv(),
        80,
        24,
      )
      const handler = recordingTerminal().customKeyEventHandler
      if (!handler) throw new Error('no key handler attached')

      const paste = keyEvent({ key: 'v', code: 'KeyV', ctrlKey: true })
      expect(handler(paste)).toBe(false)
      expect(paste.defaultPrevented).toBe(false)
      expect(handler(keyEvent({ key: 'V', code: 'KeyV', ctrlKey: true, shiftKey: true }))).toBe(false)
      expect(handler(keyEvent({ key: 'a', code: 'KeyA', ctrlKey: true }))).toBe(true)
      expect(handler(keyEvent({ key: 'Enter', code: 'Enter' }))).toBe(true)
    })

    test('Ctrl+C interrupts without a selection and copies with one', async () => {
      const writeText = jest.fn(async () => undefined)
      Object.defineProperty(window.navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
      })
      try {
        createTerminalViewAdapter({ windowsPty: { backend: 'conpty' } }).open(
          document.body.createDiv(),
          80,
          24,
        )
        const terminal = recordingTerminal()
        const handler = terminal.customKeyEventHandler
        if (!handler) throw new Error('no key handler attached')

        expect(handler(keyEvent({ key: 'c', code: 'KeyC', ctrlKey: true }))).toBe(true)
        expect(writeText).not.toHaveBeenCalled()

        terminal.selectionText = 'selected output'
        const copy = keyEvent({ key: 'c', code: 'KeyC', ctrlKey: true })
        expect(handler(copy)).toBe(false)

        expect(copy.defaultPrevented).toBe(true)
        expect(writeText).toHaveBeenCalledWith('selected output')
        expect(terminal.clearSelectionCount).toBe(1)
        expect(handler(keyEvent({ key: 'c', code: 'KeyC', ctrlKey: true }))).toBe(true)
      } finally {
        Reflect.deleteProperty(window.navigator, 'clipboard')
      }
    })
  })
})
