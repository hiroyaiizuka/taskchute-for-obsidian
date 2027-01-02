/**
 * Obsidian goes away right after the AI of a schedule was given its message,
 * before the AI said anything: the chat is there again, and can be gone on with.
 */
import { AcpAuthRequiredError, AcpExitError } from '@/features/ai-task/acp/AcpClient'
import { CHAT_THREADS_STORAGE_KEY, ChatThreadStore } from '@/features/ai-task/chat/ChatThreadStore'
import { BotRunner } from '@/features/bot/BotRunner'
import { World, type Leave, type Pane } from '@tests/features/ai-task/chatTabs/chatTabsWorld'
import { FakeLocks, TASK, createHarness, leaveWorld } from './scheduleHarness'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeObsidian')>('@tests/features/ai-task/chatTabs/fakeObsidian').fakeObsidian(
    {
      ...jest.requireActual<Record<string, unknown>>('obsidian'),
      stringifyYaml: (value: unknown) => jest.requireActual<{ stringify: (value: unknown) => string }>('yaml').stringify(value),
    },
  ),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeShells')>('@tests/features/ai-task/chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeShells')>('@tests/features/ai-task/chatTabs/fakeShells').FakeFitAddon }))
jest.mock('@/features/log/services/ExecutionLogService', () => ({ ExecutionLogService: jest.fn() }))
let mockDigest: Promise<void> | null = null
jest.mock('@/features/bot/botDigest', () => ({
  readBotDigest: async () => {
    await mockDigest
    return { text: 'P1 "Course"', targets: new Map<string, never>() }
  },
}))

const MINE = 'Mine to keep'
const LEAVES: readonly Leave[] = ['handled', 'quit', 'killed']

beforeEach(() => {
  mockDigest = null
  jest.useFakeTimers()
  Object.defineProperty(window.navigator, 'locks', { configurable: true, value: new FakeLocks() })
})
afterEach(() => {
  leaveWorld()
  Object.defineProperty(window.navigator, 'locks', { configurable: true, value: undefined })
  jest.restoreAllMocks()
  jest.useRealTimers()
})

async function begin() {
  const harness = await createHarness()
  const { world, store, runner, plugin, bot } = harness
  world.bot = { ...world.bot, id: bot.id, room: bot.room }
  world.openPane(true)
  await world.pass(500)
  const job = await store.addJob(bot, TASK)
  void runner.run(store.bot(bot.id)!, job)
  await world.pass(300)
  const storage = (): { loadLocalStorage(key: string): unknown; saveLocalStorage(key: string, value: unknown): void } =>
    (world.manager!['deps'].chatThreads as unknown as { storage: ReturnType<typeof storage> }).storage
  return {
    ...harness,
    storage,
    chatRunId: store.runs(bot.id)[0].chatRunId!,
    heard: () => world.processes.flatMap(({ messages }) => messages),
    threads: () => (storage().loadLocalStorage(CHAT_THREADS_STORAGE_KEY) as { threads: { id: string; name: string; sessionId: string }[] }).threads,
    leave: async (how: Leave) => {
      if (how !== 'killed') {
        runner['stopping'].abort()
        runner['tasks'].dispose()
      }
      World.leave = how
      Object.defineProperty(window.navigator, 'locks', { configurable: true, value: new FakeLocks() })
      world.reload()
      plugin.aiTaskManager = world.manager
      await world.pass(500)
      const next = new BotRunner(plugin, store)
      next['machineId'] = 'here'
      await next['tasks'].settle(store.bot(bot.id)!)
      await world.pass(500)
    },
  }
}

const open = async (world: World, id: string): Promise<Pane> => {
  expect(world.pane!.view.openBotRun(id)).toBe(true)
  await world.pass(1000)
  return world.pane!
}
const press = (pane: Pane, label: string): void => Array.from(pane.el.querySelectorAll('button')).find(({ textContent }) => textContent === label)!.click()
function send(pane: Pane, text: string): void {
  pane.input!.value = text
  pane.input!.dispatchEvent(new Event('input', { bubbles: true }))
  pane.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
}

describe.each(LEAVES)('Obsidian goes away (%s) before the AI of a schedule said anything', (how) => {
  test('the chat has its name, says that the message may have arrived, and sends nothing by itself', async () => {
    const { world, chatRunId, heard, leave, store, bot } = await begin()
    expect(heard()).toEqual([TASK.prompt])
    await leave(how)
    expect(store.runs(bot.id)[0]).toMatchObject({ status: 'failed', chatRunId })
    const pane = await open(world, chatRunId)
    await world.pass(60_000)
    expect(pane.tabs.find(({ id }) => id === chatRunId)?.name).toBe('Cleanup 9:05')
    expect(pane.list.textContent).toContain('Cleanup 9:05')
    expect(pane.el.textContent).toContain('Delivery unconfirmed')
    expect(Array.from(pane.el.querySelectorAll('.ai-chat__user-text'), ({ textContent }) => textContent)).toEqual([TASK.prompt])
    expect(heard()).toEqual([TASK.prompt])
  })

  test('it is in the history once it was closed', async () => {
    const { world, chatRunId, leave } = await begin()
    await leave(how)
    const pane = await open(world, chatRunId)
    void pane.view.closeBotChat(chatRunId)
    await world.pass(1000)
    expect(pane.list.textContent).toContain('History (1)')
    await open(world, chatRunId)
    expect(pane.shown).toBe(chatRunId)
  })

  test.each(['Continue', MINE])('the user goes on with it (%s)', async (text) => {
    const { world, chatRunId, heard, leave } = await begin()
    await leave(how)
    const pane = await open(world, chatRunId)
    if (text === 'Continue') press(pane, 'Continue')
    else send(pane, text)
    await world.pass(1500)
    world.processes.at(-1)!.reply()
    await world.pass(1000)
    expect(heard()).toEqual([TASK.prompt, text])
    expect(world.processes.at(-1)!.session?.id).toBe('new-1')
  })
})

test('the chat is written once, when the message was given, and not before', async () => {
  let letGo = (): void => undefined
  mockDigest = new Promise((resolve) => (letGo = resolve))
  const { world, chatRunId, threads, storage, heard } = await begin()
  await world.pass(1000)
  expect(heard()).toEqual([])
  expect(threads().some(({ id }) => id === chatRunId)).toBe(false)

  const save = jest.spyOn(storage(), 'saveLocalStorage')
  const saves = (): number => save.mock.calls.filter(([key]) => key === CHAT_THREADS_STORAGE_KEY).length
  letGo()
  await world.pass(1000)
  expect(heard()).toEqual([TASK.prompt])
  expect(threads().filter(({ id }) => id === chatRunId)).toEqual([expect.objectContaining({ name: 'Cleanup 9:05' })])
  expect(saves()).toBe(1)
  world.processes[0].say('I begin')
  await world.pass(1000)
  expect(saves()).toBe(1)
})

test('what another window wrote to the history meanwhile stays there', async () => {
  let letGo = (): void => undefined
  mockDigest = new Promise((resolve) => (letGo = resolve))
  const { world, threads, storage } = await begin()
  const other = new ChatThreadStore(storage())
  other.keep({ id: 'of-the-other', host: 'claude', sessionId: 'other-1', name: 'Of the other window', startedAt: Date.now() })
  letGo()
  await world.pass(1000)
  expect(threads().map(({ id }) => id)).toContain('of-the-other')
})

test('an AI that ended before it was given the message leaves no chat', async () => {
  let letGo = (): void => undefined
  mockDigest = new Promise((resolve) => (letGo = resolve))
  const { world, chatRunId, threads, store, bot } = await begin()
  world.processes[0].events.onExit(new AcpExitError('gone', 1))
  letGo()
  await world.pass(1000)
  expect(store.runs(bot.id)[0].status).toBe('failed')
  expect(threads().some(({ id }) => id === chatRunId)).toBe(false)
})

test.each(['signs in', 'turns the schedule off'])('an AI that turned the message down leaves no second chat in the history when the user %s', async (what) => {
  const { world, chatRunId, threads, store, bot, heard } = await begin()
  const ofRun = (): string[] => threads().flatMap(({ id, sessionId }) => (id === chatRunId ? [sessionId] : []))
  world.processes[0].fail(new AcpAuthRequiredError('', []))
  await world.pass(500)
  expect(ofRun()).toEqual([])
  if (what === 'signs in') {
    await world.manager!.getConversation(chatRunId)!.recheckSignIn()
    await world.pass(500)
    world.processes[1].reply()
    expect(heard()).toEqual([TASK.prompt, TASK.prompt])
  } else await store.changeJob(store.bot(bot.id)!, store.bot(bot.id)!.jobs.find(({ name }) => name === TASK.name)!, { on: false })
  await world.pass(1000)
  expect(ofRun()).toEqual(what === 'signs in' ? ['new-2'] : [])
})
