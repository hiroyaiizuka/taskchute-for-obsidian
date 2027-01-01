import { setSkipPermissionsAllowedOnThisDevice } from '@/features/ai-task/services/AiSkipPermissionsConsent'
import { allowSkipPermissions } from '@/features/bot/botSkipConsent'
import type { BotJobPermission } from '@/features/bot/botTypes'
import type { AgentProcess } from '@tests/features/ai-task/chatTabs/chatTabsWorld'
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
jest.mock('@/features/bot/botDigest', () => ({ readBotDigest: () => Promise.resolve({ text: 'P1 "Course"', targets: new Map<string, never>() }) }))

const MODE_OF: Record<BotJobPermission, string> = { manual: 'default', auto: 'auto', 'skip-permissions': 'bypassPermissions' }

beforeEach(() => {
  jest.useFakeTimers()
  Object.defineProperty(window.navigator, 'locks', { configurable: true, value: new FakeLocks() })
})

afterEach(() => {
  leaveWorld()
  Object.defineProperty(window.navigator, 'locks', { configurable: true, value: undefined })
  jest.restoreAllMocks()
  jest.useRealTimers()
})

/** The chats are on screen, and a schedule has opened its own, whose agent is still starting. */
async function opening(permission: BotJobPermission, isMiddle: boolean) {
  let begin = (): void => undefined
  const begun = new Promise<void>((resolve) => (begin = resolve))
  const harness = await createHarness(new Date(2027, 0, 4, 9, 5), () => begun)
  const { world, store, runner, vault, bot } = harness
  world.bot = { ...world.bot, id: bot.id, room: bot.room }
  world.openPane(isMiddle)
  await world.pass(500)
  const job = await store.addJob(bot, { ...TASK, aiPermission: permission })
  if (permission === 'skip-permissions') {
    allowSkipPermissions(vault.app, bot.id, job)
    setSkipPermissionsAllowedOnThisDevice(vault.app, true)
  }
  void runner.run(store.bot(bot.id)!, job)
  await world.pass(300)
  expect(world.processes).toHaveLength(1)
  return {
    ...harness,
    pane: world.pane!,
    scheduled: world.processes[0],
    run: () => store.runs(bot.id)[0],
    goOn: async () => {
      begin()
      await world.pass(1500)
    },
  }
}

function write(input: HTMLTextAreaElement | undefined, text: string): void {
  if (!input) throw new Error('nothing to write in')
  input.value = text
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function send(input: HTMLTextAreaElement | undefined, text: string): void {
  write(input, text)
  input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
}

const modeOf = (process: AgentProcess): unknown => {
  const mode = process.configOptions.find(({ category }) => category === 'mode')
  return mode && 'currentValue' in mode ? mode.currentValue : undefined
}

describe('while a schedule opens its chat', () => {
  test.each(['manual', 'auto', 'skip-permissions'] as const)('the user who talks to the Bot gets a chat of their own (%s)', async (permission) => {
    const { world: w, pane, scheduled, run, goOn } = await opening(permission, true)
    pane.view['createTab']()
    await w.pass(300)
    expect(pane.shown).not.toBe(run().chatRunId)
    send(pane.input, 'My own question')
    await w.pass(200)
    await goOn()

    expect(scheduled.messages).toEqual([TASK.prompt])
    expect(modeOf(scheduled)).toBe(MODE_OF[permission])
    const own = w.processes.filter((each) => each !== scheduled)
    expect(own.flatMap(({ messages }) => messages)).toEqual(['My own question'])
    expect(own.map(modeOf)).toEqual(['auto'])
    expect(run().status).toBe('running')
  })

  test('the first message of a new chat on the right does not stop it', async () => {
    const { world: w, pane, scheduled, run, goOn } = await opening('auto', false)
    pane.view.openNew({})
    await w.pass(300)
    send(pane.input, 'My own question')
    await w.pass(200)
    await goOn()

    expect(scheduled.messages).toEqual([TASK.prompt])
    expect(scheduled.isAlive).toBe(true)
    expect(w.processes.filter((each) => each !== scheduled).flatMap(({ messages }) => messages)).toEqual(['My own question'])
    expect(run().status).toBe('running')
  })

  test('looking at it, and leaving something half written there, changes nothing of it', async () => {
    const { world: w, pane, scheduled, run, goOn } = await opening('manual', true)
    expect(pane.view.openBotRun(run().chatRunId!)).toBe(true)
    await w.pass(300)
    expect(pane.shown).toBe(run().chatRunId)
    write(pane.input, 'Half a thought')
    pane.view['createTab']()
    await w.pass(300)
    expect(pane.shown).not.toBe(run().chatRunId)
    expect(pane.input?.value).toBe('')
    await goOn()

    expect(scheduled.messages).toEqual([TASK.prompt])
    expect(modeOf(scheduled)).toBe('default')
    pane.view.openBotRun(run().chatRunId!)
    await w.pass(300)
    expect(pane.input?.value).toBe('Half a thought')
  })

  test('what the user sends in it goes first: the schedule does not start, and says why', async () => {
    const { world: w, pane, scheduled, run, goOn } = await opening('manual', true)
    const { chatRunId } = run()
    pane.view.openBotRun(chatRunId!)
    await w.pass(300)
    send(pane.input, 'What is this?')
    await w.pass(200)
    await goOn()

    expect(scheduled.messages).toEqual(['What is this?'])
    expect(scheduled.isAlive).toBe(true)
    expect(run()).toMatchObject({ status: 'failed', text: 'Did not start because something was written in its chat first', chatRunId })
  })
})

describe('who presses "Talk to the bot" never writes in the chat of a schedule', () => {
  test.each([
    ['opening', 'start'],
    ['opening', 'plus'],
    ['waiting', 'start'],
    ['waiting', 'plus'],
    ['over', 'start'],
    ['over', 'plus'],
  ] as const)('while it is %s (%s)', async (stage, button) => {
    const { world: w, scheduled, run, goOn } = await opening('manual', false)
    // The Bots' screen, which has shown nothing yet.
    w.closePane()
    if (stage !== 'opening') {
      await goOn()
      expect(scheduled.messages).toEqual([TASK.prompt])
    }
    if (stage === 'waiting') {
      void scheduled.events.onPermission({ sessionId: 's', toolCall: { toolCallId: 't', title: 'rm' }, options: [{ optionId: 'y', name: 'Yes', kind: 'allow_once' }] } as never, new AbortController().signal)
      await w.pass(200)
      expect(w.manager!.getConversation(run().chatRunId!)!.needsUser).toBe(true)
    }
    if (stage === 'over') {
      scheduled.reply()
      await w.pass(300)
      expect(run().status).toBe('done')
    }
    w.openPane(true)
    await w.pass(500)
    const pane = w.pane!
    expect(pane.shown).not.toBe(run().chatRunId)
    if (button === 'start') pane.view.contentEl.querySelector<HTMLElement>('.ai-chat__start-button')!.click()
    // What "New chat" of the menu does.
    else pane.view['createTab']()
    await w.pass(300)
    expect(pane.shown).not.toBe(run().chatRunId)
    send(pane.input, 'My own question')
    await w.pass(200)
    await goOn()

    expect(scheduled.messages).toEqual([TASK.prompt])
    const own = w.processes.filter((each) => each !== scheduled)
    expect(own.flatMap(({ messages }) => messages)).toEqual(['My own question'])
    expect(own.map(modeOf)).toEqual(['auto'])
  })
})
