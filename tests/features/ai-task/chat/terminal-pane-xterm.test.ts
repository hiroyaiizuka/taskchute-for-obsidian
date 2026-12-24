/** A terminal of the chat pane over the real xterm: what a command is when it arrives, and what counts as typed. */
import path from 'node:path'
import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import type { AiRunRecord } from '@/features/ai-task/types'
import { TerminalPane } from '@/features/ai-task/ui/chat/TerminalPane'

jest.mock('@xterm/xterm', () =>
  jest.requireActual<object>(path.resolve(__dirname, '../../../../node_modules/@xterm/xterm/lib/xterm.js')),
)

let pane: TerminalPane
let sent: string[]
let write: (output: string) => void

beforeEach(() => {
  jest.useFakeTimers()
  Object.assign(Element.prototype, {
    hasClass(this: Element, name: string) {
      return this.classList.contains(name)
    },
  })
  window.matchMedia = () => ({ addListener: () => undefined, removeListener: () => undefined }) as unknown as MediaQueryList
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  sent = []
  const manager = {
    getTerminalWindowsPty: () => undefined,
    resizeTerminal: () => undefined,
    onTerminalData: (_id: string, listener: (output: string) => void) => ((write = listener), () => undefined),
    sendTerminalInput: (_id: string, data: string) => void sent.push(data),
  }
  pane = new TerminalPane(document.body.createDiv(), manager as unknown as AiTaskManager, { id: 'shell' } as AiRunRecord)
})

afterEach(() => {
  pane.destroy()
  jest.useRealTimers()
  jest.restoreAllMocks()
  document.body.replaceChildren()
})

const keys = (): HTMLTextAreaElement => {
  const el = document.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')
  if (!el) throw new Error('xterm has no input')
  return el
}

async function shell(output: string): Promise<void> {
  write(output)
  await jest.advanceTimersByTimeAsync(200)
}

describe('a command arrives as it is seen', () => {
  const arrives = async (command: string): Promise<string> => {
    await shell('\x1b[?2004h$ ')
    await pane.put(command)
    return sent.join('').replace('\x1b[200~', '').replace('\x1b[201~', '')
  }

  test.each([
    ['a Persian name, with the joiner between its letters', 'rm "\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645.md"'],
    ['Japanese with its marks apart', 'open "\u30AB\u3099\u30A4\u30C8\u3099.md" \u306F\u309A'],
    ['emoji that are joined', 'cat "👨\u200D👩\u200D👧.md" "👩🏽\u200D💻.md" "❤\uFE0F\u200D🔥.md"'],
    ['a Japanese name with a character of a rare form', 'open 葛\u{E0100}城.md'],
    ['spaces of other widths', 'echo a\u3000b\u2003c'],
  ])('all of %s', async (_what, command) => {
    expect(await arrives(command)).toBe(command)
  })

  test.each([
    ['a space without a width between letters', 'rm a\u200Bb', 'rm ab'],
    ['one beside a letter', 'rm 日\u200Bb a\u200B本', 'rm 日b a本'],
    ['several in a row, of which one is beside a letter', 'rm 日\u200B\uFE0F\u2060b', 'rm 日b'],
    ['one at an end', '\u200Brm 日\u200B', 'rm 日'],
    ['a form of a letter', 'echo a\uFE0Fb\u{E0101}', 'echo ab'],
    ['a filler, a joiner of graphemes and a line separator', 'echo a\u3164b\u034Fc\u2028d', 'echo abcd'],
    ['a tag', 'echo a\u{E0041}', 'echo a'],
    ['a change of direction, also in Japanese and Persian', 'echo a\u202Eb 日\u202E本\u2066語 \u0645\u200E\u06CC\u061C\u062E', 'echo ab 日本語 \u0645\u06CC\u062E'],
    ['what ends the paste, in Japanese', 'echo 日本\x1b[201~語', 'echo 日本[201~語'],
    ['the keys for this and for the next line, in Japanese', 'echo 日\x0f本\x85語\x7f', 'echo 日本語'],
  ])('without %s', async (_what, command, arrived) => {
    expect(await arrives(command)).toBe(arrived)
  })
})

test.each([
  ['which terminal it is', '\x1b[c'],
  ['its version', '\x1b[>c'],
  ['whether it works', '\x1b[5n'],
  ['where the cursor is', '\x1b[6n'],
  ['where the cursor is, on which page', '\x1b[?6n'],
  ['a mode', '\x1b[?2004$p'],
  ['another mode', '\x1b[4$p'],
  ['a setting', '\x1bP$qm\x1b\\'],
])('the answer to a program that asks for %s is not typed by the person', async (_what, question) => {
  await shell(question)
  expect(sent).toHaveLength(1)
  expect(pane.holdsCommand).toBe(false)
})

test('that the terminal was entered and left is not typed either', async () => {
  await shell('\x1b[?1004h')
  keys().focus()
  keys().blur()
  expect(new Set(sent)).toEqual(new Set(['\x1b[I', '\x1b[O']))
  expect(pane.holdsCommand).toBe(false)
})

test.each([
  ['a letter', { key: 'a', keyCode: 65 }],
  ['the command before, with ↑', { key: 'ArrowUp', keyCode: 38 }],
])('%s is', async (_what, key) => {
  await shell('$ ')
  keys().dispatchEvent(new KeyboardEvent('keydown', { ...key, bubbles: true }))
  expect(sent).toHaveLength(1)
  expect(pane.holdsCommand).toBe(true)
})
