/** A terminal of the chat pane over the real xterm: what it sends by itself is not what the person typed. */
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
