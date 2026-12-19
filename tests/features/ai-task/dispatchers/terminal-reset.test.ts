/**
 * What the terminal looks like after TERMINAL_RESET, on the real xterm.
 *
 * A CLI that is killed leaves its screen modes on, and the shell that takes
 * over would inherit them (LEV-566). A CLI that cleaned up and then failed gets
 * the same characters, and there they must not change anything on the screen.
 */
import path from 'node:path'
import { Terminal as XtermTerminal } from '@xterm/xterm'
import { TERMINAL_RESET } from '@/features/ai-task/services/dispatchers/TerminalShellBootstrap'
import { advanceCodexModes } from '@/features/ai-task/services/CodexTerminalReplay'
import { stripAnsiSequences } from '@/features/ai-task/services/streams/AnsiStripper'

jest.mock('@xterm/xterm', () =>
  jest.requireActual<object>(path.resolve(__dirname, '../../../../node_modules/@xterm/xterm/lib/xterm.js')),
)

const ROWS = 12

/** What Codex 0.177.4 turns on at startup, in its order. */
const CODEX_START =
  '\x1b[?2004h\x1b[>4;0m\x1b[>7u\x1b[?1004h\x1b[?2026h\x1b[?25l\x1b[?1049h' +
  '\x1b[?1007l\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[1;1H\x1b[J'

interface XtermInternals {
  _core: {
    coreService: { isCursorHidden: boolean }
    coreMouseService: { activeEncoding: string }
  }
}

function open(): XtermTerminal {
  return new XtermTerminal({ cols: 60, rows: ROWS, scrollback: 1000, allowProposedApi: true })
}

function write(terminal: XtermTerminal, text: string): Promise<void> {
  return new Promise((resolve) => terminal.write(text, resolve))
}

function screen(terminal: XtermTerminal) {
  const buffer = terminal.buffer.active
  return {
    type: buffer.type,
    cursor: [buffer.cursorX, buffer.cursorY],
    scrolledOff: buffer.baseY,
    lines: Array.from({ length: buffer.length }, (_, row) => buffer.getLine(row)?.translateToString(true)),
  }
}

describe('TERMINAL_RESET', () => {
  // The state a CLI can be killed in. Each one spoils the shell in its own way.
  test.each([
    ['between two frames', ''],
    ['inside a synchronized frame', '\x1b[?2026hhalf a frame'],
    ['with colours on and the cursor hidden', '\x1b[1;4;31;44m\x1b[?25l'],
    ['inside a colour command', '\x1b[38;5'],
    ['inside a window title', '\x1b]0;half a title'],
    ['inside a device string', '\x1bP1$r half'],
    ['with a narrowed scroll region on the normal screen', '\x1b[?1049l\x1b[3;6r\x1b[4;1H'],
    ['with keys and text in other modes', '\x1b[?1h\x1b=\x1b[?7l\x1b[4h\x1b(0'],
  ])('gives a usable shell after a kill %s', async (_label, tail) => {
    const terminal = open()
    const titles: string[] = []
    terminal.onTitleChange((title) => titles.push(title))
    await write(terminal, 'before the CLI\r\n' + CODEX_START + 'CONVERSATION' + tail)

    await write(terminal, TERMINAL_RESET + 'prompt')

    expect(terminal.buffer.active.type).toBe('normal')
    expect(terminal.modes).toMatchObject({
      mouseTrackingMode: 'none',
      bracketedPasteMode: false,
      sendFocusMode: false,
      synchronizedOutputMode: false,
      applicationCursorKeysMode: false,
      applicationKeypadMode: false,
      insertMode: false,
      wraparoundMode: true,
    })
    const { _core: core } = terminal as unknown as XtermInternals
    expect(core.coreService.isCursorHidden).toBe(false)
    expect(core.coreMouseService.activeEncoding).toBe('DEFAULT')
    expect(titles).toEqual([])

    const buffer = terminal.buffer.active
    const row = buffer.getLine(buffer.baseY + buffer.cursorY)
    expect(row?.translateToString(true)).toMatch(/prompt$/)
    const cell = row?.getCell(buffer.cursorX - 1)
    expect([cell?.isFgDefault(), cell?.isBgDefault(), cell?.isBold(), cell?.isUnderline()]).toEqual([true, true, 0, 0])

    // Every row of a long output can be scrolled back to.
    await write(terminal, '\r\n' + Array.from({ length: 40 }, (_, i) => `row ${i + 1}`).join('\r\n'))
    const lines = screen(terminal).lines
    expect(lines.filter((line) => /^row \d+$/.test(line ?? ''))).toHaveLength(40)
    expect(lines[0]).toBe('before the CLI')
  })

  test('puts the prompt where the CLI was started, as a clean exit does', async () => {
    const killed = open()
    const clean = open()
    for (const terminal of [killed, clean]) await write(terminal, 'one\r\ntwo' + CODEX_START + '\x1b[9;20HCONVERSATION')
    await write(clean, '\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?1049l\x1b[?2004l\x1b[?1004l\x1b[?25h')

    await write(killed, TERMINAL_RESET)

    expect(screen(killed)).toEqual(screen(clean))
    expect(screen(killed).cursor).toEqual([3, 1])
  })

  test.each([
    ['a short screen', 'one\r\ntwo\r\nthree'],
    ['a screen that has scrolled', Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\r\n')],
    ['a cursor in the middle of the text', 'one\r\ntwo\r\nthree\x1b[2;2H'],
    ['coloured text and a narrowed scroll region', 'one\r\n\x1b[1;31mtwo\x1b[2;5r\x1b[4;3H'],
    ['a clean exit from the full screen', 'one\r\n' + CODEX_START + 'CONVERSATION\x1b[?1049lTo continue this session\r\n'],
  ])('changes nothing on %s', async (_label, text) => {
    const terminal = open()
    await write(terminal, text)
    const before = screen(terminal)

    await write(terminal, TERMINAL_RESET)

    expect(screen(terminal)).toEqual(before)
    expect(before.lines.join('')).not.toBe('')
  })

  test('is forgotten by the replay of a reopened terminal, also when the output is long', () => {
    expect(advanceCodexModes('', CODEX_START)).toContain('\x1b[?1003h')
    expect(advanceCodexModes(advanceCodexModes('', CODEX_START), TERMINAL_RESET)).toBe('')
  })

  test('leaves nothing in the log note', () => {
    expect(stripAnsiSequences('answer\n' + TERMINAL_RESET + 'prompt')).toBe('answer\nprompt')
  })
})
