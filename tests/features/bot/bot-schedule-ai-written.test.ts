import { AcpAuthRequiredError } from '@/features/ai-task/acp/AcpClient'
import type { ChatDraft } from '@/features/ai-task/chat/ChatConversation'
import type { BotDigest } from '@/features/bot/botDigest'
import { BotRunner } from '@/features/bot/BotRunner'
import { AgentProcess, World } from '@tests/features/ai-task/chatTabs/chatTabsWorld'
import { FakeLocks, MODES, TASK, createHarness, leaveWorld } from './scheduleHarness'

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
let mockHeld: Promise<void> | null = null
jest.mock('@/features/bot/botDigest', () => ({
  readBotDigest: async (): Promise<BotDigest> => {
    await mockHeld
    return { text: 'P1 "Course"', targets: new Map<string, never>() }
  },
}))

const NO_PERMISSION = 'Did not start because the chosen permission mode could not be set'
const CHANGED = 'Did not start because the schedule was changed before it began'
const WRITTEN: ChatDraft = {
  text: 'What happened?',
  attachments: [{ kind: 'image', name: 'p.png', mimeType: 'image/png', data: 'AAAA' }],
}

beforeEach(() => {
  mockHeld = null
  jest.useFakeTimers()
  Object.defineProperty(window.navigator, 'locks', { configurable: true, value: new FakeLocks() })
})

afterEach(() => {
  leaveWorld()
  Object.defineProperty(window.navigator, 'locks', { configurable: true, value: undefined })
  jest.restoreAllMocks()
  jest.useRealTimers()
})

type Harness = Awaited<ReturnType<typeof createHarness>>

async function begin(aiPermission: 'manual' | 'auto') {
  const harness = await createHarness()
  const { world, store, runner, bot } = harness
  world.bot = { ...world.bot, id: bot.id, room: bot.room, createdAt: bot.createdAt }
  const job = await store.addJob(bot, { ...TASK, aiPermission })
  void runner.run(store.bot(bot.id)!, job)
  await world.pass(200)
  const { chatRunId } = store.runs(bot.id)[0]
  const conversation = world.manager!.getConversation(chatRunId!)!
  return { ...harness, job, chatRunId: chatRunId!, conversation, run: () => store.runs(bot.id)[0] }
}

/** The agent said that nobody is signed in. */
async function signedOut(aiPermission: 'manual' | 'auto' = 'auto') {
  const begun = await begin(aiPermission)
  begun.world.processes[0].fail(new AcpAuthRequiredError('', []))
  await begun.world.pass(200)
  expect(begun.conversation.phase.kind).toBe('signIn')
  return begun
}

/** On screen, but the agent has not got it. */
async function preparing() {
  let letGo = (): void => undefined
  mockHeld = new Promise<void>((resolve) => (letGo = resolve))
  const begun = await begin('auto')
  expect(begun.conversation.phase.kind).toBe('working')
  expect(begun.world.processes[0].messages).toEqual([])
  return { ...begun, letGo }
}

/** The user's message goes to the agent before the one of the schedule, which is still prepared. */
async function reachesFirst({ world, conversation }: Awaited<ReturnType<typeof preparing>>) {
  jest.spyOn(world.processes[0], 'canSteer', 'get').mockReturnValue(true)
  let take: (isTaken: boolean) => void = () => undefined
  jest.spyOn(world.processes[0], 'steer').mockReturnValue(new Promise((resolve) => (take = resolve)))
  conversation.send(WRITTEN, 'user')
  void conversation.sendNow(conversation.queue[0].id)
  await world.pass(100)
  return (isTaken: boolean) => take(isTaken)
}

/** Nothing of the schedule is left to be sent, and what the user wrote is in the box of the home chat. */
async function expectOnlyTheirs({ world, chatRunId, conversation }: Harness & Awaited<ReturnType<typeof begin>>): Promise<void> {
  expect(world.processes.some(({ isAlive }) => isAlive)).toBe(false)
  const record = world.manager!.getRun(chatRunId)
  expect(JSON.stringify([record?.undelivered, record?.waiting, conversation.queue, conversation.waitingForSave(true)])).not.toContain(TASK.prompt)
  if (!world.pane) world.openPane(true)
  await world.pass(500)
  const { view } = world.pane!
  expect(world.pane!.shown).toBe(view['home']!.id)
  expect(view['screen']?.composer.draft).toEqual(WRITTEN)
  expect(world.processes.flatMap(({ messages }) => messages)).not.toContain(WRITTEN.text)
}

describe('the user wrote in the chat of a schedule, whose message waits for them to sign in', () => {
  test.each([
    ['manual', ['auto', 'bypassPermissions']],
    ['auto', ['default', 'bypassPermissions']],
  ] as const)('the agent that starts then cannot take %s, and begins with everything allowed', async (permission, offered) => {
    const begun = await signedOut(permission)
    const { world, conversation, run } = begun
    conversation.send(WRITTEN, 'user')
    jest.spyOn(AgentProcess.prototype, 'start').mockImplementation(async function (this: AgentProcess) {
      this.configOptions = MODES('bypassPermissions', offered) as never
      this.isRunning = true
    })
    await conversation.recheckSignIn()
    await world.pass(500)

    expect(world.processes[1].messages).toEqual([])
    expect(run()).toMatchObject({ status: 'failed', text: NO_PERMISSION })
    expect(run().chatRunId).toBeUndefined()
    await expectOnlyTheirs(begun)
  })

  test.each(['turned off', 'deleted', 'edited'] as const)('the schedule was %s meanwhile', async (how) => {
    const begun = await signedOut()
    const { world, store, bot, job, conversation, run } = begun
    conversation.send(WRITTEN, 'user')
    const now = store.bot(bot.id)!
    if (how === 'turned off') await store.changeJob(now, job, { on: false })
    if (how === 'deleted') await store.removeJob(now, job)
    if (how === 'edited') await store.changeJob(now, job, { prompt: 'Something else.' })
    await world.pass(300)
    await conversation.recheckSignIn()
    await world.pass(500)

    expect(world.processes.slice(1).flatMap(({ messages }) => messages)).toEqual([])
    expect(run()).toMatchObject({ status: 'failed', text: CHANGED })
    expect(run().chatRunId).toBeUndefined()
    await expectOnlyTheirs(begun)
  })

  test('both go out, the schedule first, when nothing is in the way', async () => {
    const { world, conversation, run } = await signedOut()
    conversation.send(WRITTEN, 'user')
    await conversation.recheckSignIn()
    await world.pass(200)
    expect(world.processes[1].messages).toEqual([TASK.prompt])
    world.processes[1].reply()
    await world.pass(200)
    expect(world.processes[1].messages).toEqual([TASK.prompt, WRITTEN.text])
    expect(run()).toMatchObject({ status: 'done', text: 'Reply 1' })
    expect(world.processes[1].isAlive).toBe(true)
  })

  test('the user ends the chat instead', async () => {
    const begun = await signedOut()
    const { world, conversation, run, chatRunId } = begun
    conversation.send(WRITTEN, 'user')
    world.manager!.stopRun(chatRunId)
    await world.pass(200)
    expect(run().status).toBe('failed')
    await expectOnlyTheirs(begun)
  })
})

describe('the user wrote in the chat of a schedule, whose message is prepared', () => {
  test('the agent goes on to another permission', async () => {
    const begun = await preparing()
    const { world, conversation, run, letGo } = begun
    conversation.send(WRITTEN, 'user')
    await world.processes[0].setConfigOption('mode', 'bypassPermissions')
    await world.pass(100)
    letGo()
    await world.pass(500)

    expect(world.processes[0].messages).toEqual([])
    expect(run()).toMatchObject({ status: 'failed', text: NO_PERMISSION })
    expect(run().chatRunId).toBeUndefined()
    await expectOnlyTheirs(begun)
  })

  test('the plugin is let go of', async () => {
    const begun = await preparing()
    const { world, runner, conversation, letGo } = begun
    conversation.send(WRITTEN, 'user')
    runner['tasks'].dispose()
    letGo()
    await world.pass(500)
    expect(world.processes[0].messages).toEqual([])
    expect(conversation.undelivered).toEqual(WRITTEN)
  })
})

test('after Obsidian was killed and opened again, what the user wrote is still in the chat of the schedule that waited for them to sign in', async () => {
  const { world, store, plugin, bot, conversation, chatRunId } = await signedOut()
  world.openPane(true)
  await world.pass(200)
  conversation.send(WRITTEN, 'user')
  await world.pass(1500)
  World.leave = 'killed'
  world.reload()
  await world.pass(500)
  ;(plugin as { aiTaskManager: unknown }).aiTaskManager = world.manager
  await new BotRunner(plugin, store)['tasks'].settle(store.bot(bot.id)!)
  expect(world.pane!.view.openBotRun(chatRunId)).toBe(true)
  await world.pass(500)
  expect(world.pane!.el.textContent).toContain(WRITTEN.text)
  expect(world.processes.slice(1).flatMap(({ messages }) => messages)).toEqual([])
})

test('a schedule that was turned off while it was prepared leaves nothing to be sent, also where nobody wrote', async () => {
  const { world, store, bot, job, chatRunId, conversation, run, letGo } = await preparing()
  await store.changeJob(store.bot(bot.id)!, job, { on: false })
  letGo()
  await world.pass(300)
  expect(world.processes[0].messages).toEqual([])
  expect(run()).toMatchObject({ status: 'failed', text: CHANGED })
  const record = world.manager!.getRun(chatRunId)
  expect([record?.undelivered, record?.waiting]).toEqual([undefined, undefined])
  expect(conversation.waitingForSave(true)).toEqual([])
})

test('what the user wrote reached the agent first: their chat goes on without the schedule', async () => {
  const begun = await preparing()
  const { world, store, bot, job, chatRunId, run, letGo } = begun
  const take = await reachesFirst(begun)
  await store.changeJob(store.bot(bot.id)!, job, { on: false })
  await world.pass(100)
  expect(run()).toMatchObject({ status: 'failed', text: CHANGED, chatRunId })
  letGo()
  await world.pass(200)
  expect(world.processes[0].isAlive).toBe(true)
  expect(world.processes[0].messages).toEqual([])

  // There was no reply it could be added to.
  take(false)
  await world.pass(200)
  expect(world.processes[0].messages).toEqual([WRITTEN.text])
  world.processes[0].reply()
  await world.pass(200)
  expect(world.processes[0].messages).toEqual([WRITTEN.text])
  expect(world.processes[0].isAlive).toBe(true)
})

describe('a run that could not be written when it ended says the same once it can', () => {
  async function expectSame({ world, store, runner, bot, job, run }: Awaited<ReturnType<typeof begin>>, chatRunId: string | undefined) {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const endRun = jest.spyOn(store, 'endRun').mockRejectedValueOnce(new Error('disk full'))
    await store.changeJob(store.bot(bot.id)!, job, { on: false })
    await world.pass(300)
    expect(endRun).toHaveBeenCalledTimes(1)
    expect(run().status).toBe('running')

    await runner['tasks'].runDue(store.bot(bot.id)!)
    await world.pass(300)
    expect(run()).toMatchObject({ status: 'failed', text: CHANGED })
    expect(run().chatRunId ?? undefined).toBe(chatRunId)
  }

  test('what the user wrote waited', async () => {
    const begun = await signedOut()
    begun.conversation.send(WRITTEN, 'user')
    await expectSame(begun, undefined)
  })

  test('what the user wrote reached the agent', async () => {
    const begun = await preparing()
    await reachesFirst(begun)
    await expectSame(begun, begun.chatRunId)
    expect(begun.world.processes[0].isAlive).toBe(true)
  })

  test('the user wrote nothing', async () => {
    await expectSame(await signedOut(), undefined)
  })
})

describe('what the user wrote is not lost when the schedule ends its chat', () => {
  test.each([
    ['with that chat on screen', 'shown'],
    ['with another tab on screen', 'other'],
    ['with no pane open', 'closed'],
  ] as const)('%s', async (_what, where) => {
    for (const isSignedOut of [true, false]) {
      const begun = isSignedOut ? { ...(await signedOut()), letGo: () => undefined } : await preparing()
      const { world, store, bot, job, chatRunId, conversation, run, letGo } = begun
      world.openPane(true)
      await world.pass(500)
      const { view } = world.pane!
      expect(view.openBotRun(chatRunId)).toBe(true)
      await world.pass(500)
      view['screen']!.composer.restore(WRITTEN)
      world.pane!.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      await world.pass(300)
      expect(conversation.queue).toMatchObject([WRITTEN])
      if (where === 'other') view['openTab'](view['home']!.id)
      if (where === 'closed') world.closePane()
      await world.pass(300)

      await store.changeJob(store.bot(bot.id)!, job, { on: false })
      letGo()
      if (isSignedOut) await conversation.recheckSignIn()
      await world.pass(500)
      expect(run()).toMatchObject({ status: 'failed', text: CHANGED })
      if (where === 'other') world.processes.filter(({ isAlive }) => isAlive).forEach((each) => expect(each.messages).toEqual([]))
      else expect(world.processes.some(({ isAlive }) => isAlive)).toBe(false)

      if (where === 'closed') world.openPane(true)
      await world.pass(500)
      const pane = world.pane!.view
      expect(world.pane!.shown).toBe(pane['home']!.id)
      expect(pane['screen']?.composer.draft).toEqual(WRITTEN)
      leaveWorld()
      mockHeld = null
    }
  })
})

test.each(['signed out', 'prepared'] as const)('after a run that was not started (%s), nothing the user does sends its message', async (how) => {
  const begun = how === 'signed out' ? { ...(await signedOut()), letGo: () => undefined } : await preparing()
  const { world, store, plugin, bot, job, chatRunId, conversation, run, letGo } = begun
  const asked = (): number => world.processes.flatMap(({ sent }) => sent).filter((text) => text.split('<taskchute-context>')[0].includes(TASK.prompt)).length
  // What goes along tells of the Bot's schedules. The agent that said that nobody is signed in had turned it down.
  const before = how === 'signed out' ? 1 : 0
  world.openPane(true)
  await world.pass(300)
  const press = async (): Promise<void> => {
    for (const button of Array.from(world.pane!.view.contentEl.querySelectorAll<HTMLButtonElement>('.ai-chat__queue button, .ai-chat__end button'))) {
      if (button.isConnected) button.click()
      await world.pass(300)
    }
  }
  const say = async (text: string): Promise<void> => {
    const { input } = world.pane!
    if (!input) return
    input.value = text
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await world.pass(1000)
    for (const each of world.processes) each.reply()
    await world.pass(300)
  }

  world.pane!.view.openBotRun(chatRunId)
  await world.pass(300)
  conversation.send(WRITTEN, 'user')
  await store.changeJob(store.bot(bot.id)!, job, { on: false })
  letGo()
  if (how === 'signed out') await conversation.recheckSignIn()
  await world.pass(500)
  expect(run()).toMatchObject({ status: 'failed', text: CHANGED })
  expect(asked()).toBe(before)

  // In the chat that was ended.
  await press()
  await conversation.recheckSignIn()
  await conversation.recheckSetup()
  conversation.goOn('Continue')
  conversation.sendQueued()
  await world.pass(500)
  await say('And now?')
  expect(asked()).toBe(before)

  // Opened again, and in a new one.
  world.pane!.view.openBotRun(chatRunId)
  await world.pass(500)
  await press()
  await say('And here?')
  world.pane!.view['addBotInput']('claude')
  await world.pass(300)
  await say('And there?')
  expect(asked()).toBe(before)

  // After only the plugin, and then Obsidian, was loaded again.
  for (const isOpen of [true, false]) {
    world.reload(isOpen)
    await world.pass(500)
    ;(plugin as { aiTaskManager: unknown }).aiTaskManager = world.manager
    await new BotRunner(plugin, store)['tasks'].settle(store.bot(bot.id)!)
    world.pane!.view.openBotRun(chatRunId)
    await world.pass(500)
    await press()
    await say('Still there?')
    expect(asked()).toBe(before)
  }
  expect(world.processes.flatMap(({ messages }) => messages)).toContain('And there?')
  expect(run()).toMatchObject({ status: 'failed', text: CHANGED })
})
