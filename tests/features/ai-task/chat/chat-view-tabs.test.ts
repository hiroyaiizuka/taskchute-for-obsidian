import { Notice } from 'obsidian'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import { ChatPane, screens, settle } from './chatPane'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeObsidian(jest.requireActual<Record<string, unknown>>('../../../../__mocks__/obsidian.js')),
)
jest.mock('@/features/ai-task/ui/chat/ChatList', () => jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeChatList())
jest.mock('@/features/ai-task/ui/TerminalViewAdapter', () => jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeTerminalScreen())
jest.mock('@/ui/modals/ConfirmModal', () => ({ showConfirmModal: jest.fn() }))

const asked = jest.mocked(showConfirmModal)
const said = (): unknown[] => jest.mocked(Notice).mock.calls.map(([text]) => text)

let pane: ChatPane

beforeEach(async () => {
  jest.useFakeTimers()
  document.body.empty()
  screens.length = 0
  jest.mocked(Notice).mockClear()
  asked.mockReset().mockResolvedValue(true)
  pane = await new ChatPane().open()
})

afterEach(async () => {
  await pane.close()
  jest.useRealTimers()
})

describe('a terminal that ends by itself', () => {
  test.each([
    ['did not start', { status: 'failed', terminalNotice: { kind: 'start-failed', message: 'Node.js was not found.', seq: 1 } }, 'Node.js was not found.'],
    ['was cut off', { status: 'interrupted', errorMessage: 'The terminal broker is gone' }, 'The terminal broker is gone'],
  ] as const)('one that %s says why, once', async (_what, changes, why) => {
    await pane.pick('New terminal')
    await pane.change('shell 1', { ...changes, exitCode: null })
    expect(said()).toEqual([why])
    expect(pane.tabs).toEqual([])

    await pane.close()
    await pane.open()
    expect(said()).toEqual([why])
  })

  test('one that the person left says nothing, also after a command that failed', async () => {
    await pane.pick('New terminal')
    await pane.change('shell 1', { status: 'failed', exitCode: 1, errorMessage: 'Process exited with code 1' })
    expect(pane.tabs).toEqual([])
    expect(said()).toEqual([])
  })

  test('one that could not be reached when Obsidian started says nothing', async () => {
    await pane.pick('New terminal')
    await pane.change('shell 1', { status: 'interrupted', exitCode: null, terminalNotice: { kind: 'interrupted', message: 'Gone', seq: 1, quiet: true } })
    expect(pane.tabs).toEqual([])
    expect(said()).toEqual([])
  })
})

describe('what runs in a terminal', () => {
  const questions = (): unknown[] => asked.mock.calls.map(([, { title }]) => title)

  beforeEach(async () => {
    pane.replies.set('A', 'Do this:\n```bash\nnpm test\n```')
    await pane.pick('New terminal')
  })

  test('× stops a shell at its prompt at once', async () => {
    await pane.press('Terminal', 'close')
    expect(questions()).toEqual([])
    expect(pane.stopAsked).toEqual(['shell 1'])
  })

  test.each([
    ['a program that has no name to show, such as python3', {}, 'Stop “Terminal” and close?'],
    ['a program whose name is not on the tab yet', { name: 'make' }, 'Stop “make” and close?'],
    ['a job behind the prompt', { name: 'sleep', isBehind: true }, 'Stop “sleep” and close?'],
    ['what cannot be told', null, 'Stop “Terminal” and close?'],
  ] as const)('× asks before it stops %s', async (_what, program, question) => {
    pane.programs.set('shell 1', program)
    asked.mockResolvedValue(false)
    await pane.press('Terminal', 'close')
    expect(questions()).toEqual([question])
    expect(pane.aliveShells).toEqual(['shell 1'])
    expect(pane.stopAsked).toEqual([])
    expect(pane.tabs).toEqual(['Terminal'])

    asked.mockResolvedValue(true)
    await pane.press('Terminal', 'close')
    expect(pane.stopAsked).toEqual(['shell 1'])
  })

  test.each([
    ['at its prompt', undefined, 0],
    ['with a job behind the prompt', { name: 'sleep', isBehind: true }, 0],
    ['with a program that has no name to show', {}, 1],
    ['that cannot be told', null, 1],
  ] as const)('a command goes to the terminal %s, or to a new one', async (_what, program, into) => {
    pane.programs.set('shell 1', program)
    await pane.openPast('A')
    pane.putButtons[0].click()
    await settle(5000)
    expect(screens).toHaveLength(into + 1)
    expect(screens[into].puts).toEqual(['npm test\n'])
    expect(pane.screen).toBe(into === 0 ? 'terminal Terminal' : 'terminal Terminal 2')
  })
})
