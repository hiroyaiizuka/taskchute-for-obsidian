/**
 * The AI of a schedule turns out to be signed out while it works. Nobody is
 * there: the same work is not to be done twice, and the next time of the
 * schedule is not to wait for someone to sign in.
 */
import type { SessionUpdate } from '@agentclientprotocol/sdk'
import { AcpAuthRequiredError } from '@/features/ai-task/acp/AcpClient'
import { AcpRequestError } from '@/features/ai-task/acp/AcpConnection'
import { chatThreadStoreOf } from '@/features/ai-task/chat/ChatThreadStore'
import { AcpSetupModal } from '@/features/ai-task/ui/setup/AcpSetupModal'
import { BotChats } from '@/features/bot/BotChats'
import { BotRunner } from '@/features/bot/BotRunner'
import { AgentProcess as Agent, World, type AgentProcess, type Pane } from '@tests/features/ai-task/chatTabs/chatTabsWorld'
import { FakeAcpClient } from '@tests/features/ai-task/chat/fakeAcpClient'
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
jest.mock('@/features/bot/botDigest', () => ({ readBotDigest: async () => ({ text: 'P1 "Course"', targets: new Map<string, never>() }) }))

const SIGNED_OUT = 'The AI is signed out'
const MINE = 'Mine to keep'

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

const tell = (agent: AgentProcess, update: SessionUpdate): void => agent.events.onUpdate(update)
const BEGUN: Record<string, (agent: AgentProcess) => void> = {
  'after a thought': (agent) => tell(agent, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Let me see' } }),
  'after a tool': (agent) => tell(agent, { sessionUpdate: 'tool_call', toolCallId: 'tool-1', title: 'Move a note', status: 'in_progress' }),
  'while it asks for a permission': (agent) =>
    void agent.events.onPermission(
      { sessionId: 'new-1', toolCall: { toolCallId: 'tool-1', title: 'Delete a note' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] },
      new AbortController().signal,
    ),
  'halfway through its reply': (agent) => agent.say('I moved one note, and'),
  'after a short reply, with the notice behind it': (agent) => {
    agent.say('I moved one note.')
    agent.say('Not logged in · Please run /login')
  },
}

async function begin() {
  const harness = await createHarness()
  const { world, store, runner, plugin, bot } = harness
  world.bot = { ...world.bot, id: bot.id, room: bot.room }
  const chats = new BotChats(plugin, store)
  const host = world['host'].bind(world)
  world['host'] = () => {
    const made = host()
    return { ...made, bots: () => ({ ...made.bots!()!, needsSignIn: (...given) => chats.needsSignIn(...given) }) }
  }
  world.openPane(true)
  await world.pass(500)
  const job = await store.addJob(bot, TASK)
  const run = async (): Promise<void> => {
    await runner.run(store.bot(bot.id)!, store.bot(bot.id)!.jobs.find(({ id }) => id === job.id)!)
    await world.pass(300)
  }
  await run()
  const chatRunId = store.runs(bot.id)[0].chatRunId!
  return {
    ...harness,
    job,
    chatRunId,
    again: run,
    conversation: world.manager!.getConversation(chatRunId)!,
    runs: () => store.runs(bot.id),
    heard: () => world.processes.flatMap(({ messages }) => messages),
    restart: async () => {
      runner['stopping'].abort()
      runner['tasks'].dispose()
      World.leave = 'quit'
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

async function cutOff(when: string) {
  const begun = await begin()
  const [agent] = begun.world.processes
  BEGUN[when](agent)
  await begun.world.pass(100)
  agent.fail(new AcpAuthRequiredError('', []))
  await begun.world.pass(500)
  return begun
}

const said = (pane: Pane): string[] => Array.from(pane.el.querySelectorAll('.ai-chat__user-text'), ({ textContent }) => textContent ?? '')
const waiting = (pane: Pane): string[] =>
  Array.from(pane.el.querySelectorAll('.ai-chat__queued'), (row) =>
    ['label', 'text'].map((part) => row.querySelector(`.ai-chat__queued-${part}`)?.textContent).join(': '))
const button = (pane: Pane, label: string): HTMLButtonElement | undefined =>
  Array.from(pane.el.querySelectorAll<HTMLButtonElement>('button')).find(({ textContent }) => textContent === label)
const open = async (world: World, chatRunId: string): Promise<Pane> => {
  expect(world.pane!.view.openBotRun(chatRunId)).toBe(true)
  await world.pass(1000)
  return world.pane!
}

/** The sessions the history has of a chat. */
const sessions = (world: World, id: string): string[] =>
  chatThreadStoreOf(world['app']).list().flatMap((thread) => (thread.id === id ? [thread.sessionId] : []))

describe.each(Object.keys(BEGUN))('the AI of a schedule is signed out %s', (when) => {
  test('the run ends and says so, and the next one is not held up', async () => {
    const { world, runs, runner, chatRunId, again, heard } = await cutOff(when)
    expect(runs()[0]).toMatchObject({ status: 'failed', text: SIGNED_OUT, chatRunId })
    expect(runner.waitingTasks()).toEqual([])
    expect(world.processes.some(({ isAlive }) => isAlive)).toBe(false)
    await again()
    expect(runs().map(({ status }) => status).sort()).toEqual(['failed', 'running'])
    expect(heard()).toEqual([TASK.prompt, TASK.prompt])
  })

  test.each(['at once', 'after Obsidian was closed'])('its chat is in the history %s, says once that the message may have arrived, and sends nothing by itself', async (how) => {
    const { world, chatRunId, heard, restart } = await cutOff(when)
    if (how !== 'at once') await restart()
    const pane = await open(world, chatRunId)
    await world.pass(60_000)
    expect(pane.shown).toBe(chatRunId)
    expect(said(pane)).toEqual([TASK.prompt])
    expect(waiting(pane)).toEqual([`Delivery unconfirmed: ${TASK.prompt}`])
    expect(heard()).toEqual([TASK.prompt])
  })

  test('the user goes on with it, and then sends it again: each goes out once', async () => {
    const { world, chatRunId, heard } = await cutOff(when)
    const pane = await open(world, chatRunId)
    pane.input!.value = MINE
    pane.input!.dispatchEvent(new Event('input', { bubbles: true }))
    pane.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await world.pass(1500)
    expect(heard()).toEqual([TASK.prompt, MINE])
    world.processes.at(-1)!.reply()
    await world.pass(60_000)
    expect(heard()).toEqual([TASK.prompt, MINE])

    button(pane, 'Resend')!.click()
    await world.pass(300)
    Array.from(world.confirm!.querySelectorAll('button')).find(({ textContent }) => textContent === 'Resend')!.click()
    await world.pass(1000)
    world.processes.at(-1)!.reply()
    await world.pass(60_000)
    expect(heard()).toEqual([TASK.prompt, MINE, TASK.prompt])
    expect(waiting(pane)).toEqual([])
  })
})

test('what the user wrote there meanwhile stays in the chat, which goes on, and is sent when they choose it', async () => {
  const begun = await begin()
  const { world, conversation, runs, heard, chatRunId } = begun
  const [agent] = world.processes
  BEGUN['after a tool'](agent)
  conversation.send({ text: MINE, attachments: [] }, 'user')
  agent.fail(new AcpAuthRequiredError('', []))
  await world.pass(500)
  expect(runs()[0]).toMatchObject({ status: 'failed', text: SIGNED_OUT, chatRunId })
  expect(conversation.phase.kind).toBe('signIn')
  expect(conversation.queue.map(({ text }) => text)).toContain(MINE)

  await conversation.recheckSignIn()
  await world.pass(60_000)
  expect(heard()).toEqual([TASK.prompt])
  const mine = conversation.queue.find(({ text }) => text === MINE)!
  await conversation.sendNow(mine.id)
  await world.pass(500)
  expect(heard()).toEqual([TASK.prompt, MINE])
  const pane = await open(world, chatRunId)
  expect(waiting(pane)).toEqual([`Delivery unconfirmed: ${TASK.prompt}`])
  expect(world.processes.at(-1)!.isAlive).toBe(true)
})

test('an AI that only replies that nobody is signed in ends the run too, and is not given the message again', async () => {
  const { world, runs, runner, heard, chatRunId } = await begin()
  const [agent] = world.processes
  agent.auth = 'unauthenticated'
  agent.say('Not logged in · Please run /login')
  agent.finish()
  await world.pass(500)
  expect(runs()[0]).toMatchObject({ status: 'failed', text: SIGNED_OUT, chatRunId })
  expect(runner.waitingTasks()).toEqual([])
  const pane = await open(world, chatRunId)
  await world.pass(60_000)
  expect(pane.input?.value).toBe('')
  expect(said(pane)).toEqual([TASK.prompt])
  expect(waiting(pane)).toEqual([`Delivery unconfirmed: ${TASK.prompt}`])
  expect(heard()).toEqual([TASK.prompt])
})

describe('a schedule whose AI did not keep its conversation', () => {
  test.each(['Send now', 'Resend'])('is in the history once, and the user can choose what goes out (%s)', async (pressed) => {
    const begun = await begin()
    const { world, conversation, chatRunId, heard } = begun
    BEGUN['after a tool'](world.processes[0])
    conversation.send({ text: MINE, attachments: [] }, 'user')
    world.processes[0].fail(new AcpAuthRequiredError('', []))
    await world.pass(500)
    const refused = jest.spyOn(Agent.prototype, 'resumeSession').mockRejectedValue(new AcpRequestError(-32002, 'No such session'))
    await conversation.recheckSignIn()
    await world.pass(60_000)
    refused.mockRestore()
    expect(heard()).toEqual([TASK.prompt])
    expect(sessions(world, chatRunId)).toEqual([conversation.sessionId])
    const pane = await open(world, chatRunId)
    expect(pane.el.textContent).toContain('No such session')
    expect(waiting(pane)).toEqual([`Delivery unconfirmed: ${TASK.prompt}`, `Not sent: ${MINE}`])
    button(pane, pressed)!.click()
    await world.pass(300)
    world.confirm?.querySelectorAll('button').forEach((each) => each.textContent === 'Resend' && each.click())
    await world.pass(500)
    world.processes.at(-1)!.reply()
    await world.pass(60_000)
    const chosen = pressed === 'Resend' ? TASK.prompt : MINE
    const left = pressed === 'Resend' ? `Not sent: ${MINE}` : `Delivery unconfirmed: ${TASK.prompt}`
    expect(heard()).toEqual([TASK.prompt, chosen])
    expect(waiting(pane)).toEqual([left])
    expect(sessions(world, chatRunId)).toEqual([conversation.sessionId])

    await begun.restart()
    const again = await open(world, chatRunId)
    expect(waiting(again)).toEqual([left])
    expect(said(again).filter((text) => text.includes(chosen))).toHaveLength(1)
    expect(heard()).toEqual([TASK.prompt, chosen])
    expect(sessions(world, chatRunId)).toEqual([conversation.sessionId])
  })
})

test.each(['the conversation is refused with an internal error', 'the AI does not start'])('a schedule whose AI cannot open its chat right after the sign-in keeps it, and goes on in it with "Continue": %s', async (how) => {
  const { world, conversation, chatRunId, heard } = await begin()
  BEGUN['after a tool'](world.processes[0])
  conversation.send({ text: MINE, attachments: [] }, 'user')
  world.processes[0].fail(new AcpAuthRequiredError('', []))
  await world.pass(500)
  const { sessionId } = conversation
  const fails = how === 'the AI does not start'
    ? jest.spyOn(Agent.prototype, 'start').mockRejectedValue(new Error('It did not start'))
    : jest.spyOn(Agent.prototype, 'resumeSession').mockRejectedValue(new AcpRequestError(-32603, 'Internal error'))
  await conversation.recheckSignIn()
  await world.pass(60_000)
  fails.mockRestore()
  expect(sessions(world, chatRunId)).toEqual([sessionId])
  expect(heard()).toEqual([TASK.prompt])

  const pane = await open(world, chatRunId)
  button(pane, 'Continue')!.click()
  await world.pass(60_000)
  expect(conversation.phase.kind).toBe('idle')
  expect(conversation.sessionId).toBe(sessionId)
  expect(sessions(world, chatRunId)).toEqual([sessionId])
  expect(heard()).toEqual([TASK.prompt])
  expect(waiting(pane)).toEqual([`Delivery unconfirmed: ${TASK.prompt}`, `Not sent: ${MINE}`])
})

test.each([false, true])('a schedule whose chat waited for the sign-in when Obsidian was closed can be opened again (words of the user waited: %s)', async (waits) => {
  const { world, conversation, chatRunId, heard, restart } = await begin()
  BEGUN['after a short reply, with the notice behind it'](world.processes[0])
  if (waits) conversation.send({ text: MINE, attachments: [] }, 'user')
  world.processes[0].fail(new AcpAuthRequiredError('', []))
  await world.pass(500)
  await restart()
  const pane = await open(world, chatRunId)
  await world.pass(60_000)
  expect(pane.shown).toBe(chatRunId)
  expect(said(pane)).toContain(TASK.prompt)
  expect(waiting(pane)).toContain(`Delivery unconfirmed: ${TASK.prompt}`)
  expect(waiting(pane).some((row) => row.includes(MINE))).toBe(waits)
  expect(heard()).toEqual([TASK.prompt])
})

describe('the chat of a schedule stays in the history', () => {
  test.each(['at once', 'after signing in'])('after the user took the message back that may have arrived, %s', async (how) => {
    const begun = await begin()
    const { world, conversation, chatRunId } = begun
    BEGUN['after a tool'](world.processes[0])
    if (how !== 'at once') conversation.send({ text: MINE, attachments: [] }, 'user')
    world.processes[0].fail(new AcpAuthRequiredError('', []))
    await world.pass(500)
    if (how !== 'at once') await conversation.recheckSignIn()
    const pane = await open(world, chatRunId)
    for (let rows = waiting(pane).length; rows > 0; rows--) {
      pane.el.querySelector<HTMLElement>('.ai-chat__queued [aria-label="Remove"]')!.click()
      await world.pass(500)
    }
    expect(waiting(pane)).toEqual([])
    expect(sessions(world, chatRunId)).toHaveLength(1)
  })

  test('when the AI is signed out without a word after an answer', async () => {
    const { world, conversation, chatRunId } = await begin()
    world.processes[0].reply()
    await world.pass(1000)
    conversation.send({ text: MINE, attachments: [] }, 'user')
    await world.pass(500)
    world.processes.at(-1)!.fail(new AcpAuthRequiredError('', []))
    await world.pass(500)
    expect(sessions(world, chatRunId)).toHaveLength(1)
  })

  test('when the AI turns its message down while words of the user wait', async () => {
    const { world, conversation, chatRunId, heard } = await begin()
    conversation.send({ text: MINE, attachments: [] }, 'user')
    world.processes[0].fail(new AcpAuthRequiredError('', []))
    await world.pass(500)
    expect(sessions(world, chatRunId)).toHaveLength(1)
    await conversation.recheckSignIn()
    await world.pass(500)
    world.processes.at(-1)!.reply()
    await world.pass(1000)
    world.processes.at(-1)!.reply()
    await world.pass(1000)
    expect(heard()).toEqual([TASK.prompt, TASK.prompt, MINE])
    expect(sessions(world, chatRunId)).toEqual([conversation.sessionId])
  })

  test('when another window wrote to the history first', async () => {
    const { world, chatRunId } = await begin()
    const other = chatThreadStoreOf(world['app'])
    other.keep({ id: 'of-the-other', host: 'claude', sessionId: 'other-1', name: 'Of the other window', startedAt: Date.now() })
    world.processes[0].fail(new AcpAuthRequiredError('', []))
    await world.pass(500)
    expect(chatThreadStoreOf(world['app']).list().map(({ id }) => id)).toEqual(expect.arrayContaining(['of-the-other', chatRunId]))
  })
})

describe('the way to sign in from the chat of a schedule', () => {
  const card = (pane: Pane): string | undefined => pane.el.querySelector('.ai-chat__card.is-sign-in')?.textContent ?? undefined
  const SIGN_IN = 'You need to sign in to ClaudeOpen setupCheck again'
  let isSignedIn = true
  beforeEach(() => {
    isSignedIn = true
    jest.spyOn(FakeAcpClient.prototype, 'authState').mockImplementation(() => Promise.resolve(isSignedIn ? 'authenticated' : 'unauthenticated'))
  })

  async function signedOut(how = 'at once') {
    const begun = await begin()
    const { world, chatRunId } = begun
    BEGUN['after a tool'](world.processes[0])
    isSignedIn = false
    world.processes[0].fail(new AcpAuthRequiredError('', []))
    await world.pass(500)
    if (how !== 'at once') await begun.restart()
    const pane = await open(world, chatRunId)
    return { ...begun, pane, started: world.processes.length, press: async (label: string) => { button(pane, label)!.click(); await world.pass(60_000) } }
  }

  test.each(['at once', 'after Obsidian was closed'])('is there when the chat is opened %s, and no AI is started for it', async (how) => {
    const { world, pane, started, heard, runs } = await signedOut(how)
    expect(card(pane)).toBe(SIGN_IN)
    await world.pass(60_000)
    expect(world.processes).toHaveLength(started)
    expect(heard()).toEqual([TASK.prompt])
    expect(runs()).toMatchObject([{ status: 'failed', text: SIGNED_OUT }])
  })

  test('stays while nobody is signed in, and is gone once somebody is, with nothing sent', async () => {
    const { world, pane, started, press, heard, runs, restart, chatRunId } = await signedOut()
    await press('Check again')
    expect(world.processes.length).toBe(started + 1)
    expect(card(pane)).toBe(SIGN_IN)
    isSignedIn = true
    await press('Check again')
    expect(card(pane)).toBeUndefined()
    expect(waiting(pane)).toEqual([`Delivery unconfirmed: ${TASK.prompt}`])
    expect(heard()).toEqual([TASK.prompt])
    expect(runs()).toMatchObject([{ status: 'failed', text: SIGNED_OUT }])

    await restart()
    const again = await open(world, chatRunId)
    await world.pass(60_000)
    expect(card(again)).toBeUndefined()
    expect(heard()).toEqual([TASK.prompt])
  })

  test('is gone once the setup says that somebody is signed in, with nothing sent', async () => {
    const { pane, press, heard } = await signedOut()
    jest.spyOn(AcpSetupModal.prototype, 'open').mockImplementation(function (this: AcpSetupModal) {
      isSignedIn = true
      this['options'].onDone?.('claude', true)
    })
    await press('Open setup')
    expect(card(pane)).toBeUndefined()
    expect(heard()).toEqual([TASK.prompt])
  })

  test('only connects once, however often it is pressed', async () => {
    const { world, pane, started } = await signedOut()
    isSignedIn = true
    const pressed = button(pane, 'Check again')!
    pressed.click()
    pressed.click()
    await world.pass(60_000)
    expect(world.processes).toHaveLength(started + 1)
  })

  test('is not there any more after the user went on with the chat', async () => {
    const { world, pane, heard, restart, chatRunId } = await signedOut()
    isSignedIn = true
    pane.input!.value = MINE
    pane.input!.dispatchEvent(new Event('input', { bubbles: true }))
    pane.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await world.pass(1500)
    expect(card(pane)).toBeUndefined()
    world.processes.at(-1)!.reply()
    await world.pass(1000)
    await restart()
    expect(card(await open(world, chatRunId))).toBeUndefined()
    expect(heard()).toEqual([TASK.prompt, MINE])
  })

  test('is there for the user who looks on while the AI is signed out', async () => {
    const { world, chatRunId } = await begin()
    const pane = await open(world, chatRunId)
    BEGUN['after a tool'](world.processes[0])
    isSignedIn = false
    world.processes[0].fail(new AcpAuthRequiredError('', []))
    await world.pass(2000)
    expect(card(pane)).toBe(SIGN_IN)
    expect(world.processes).toHaveLength(1)
  })

  test('is not there when the AI is turned off', async () => {
    const { world, chatRunId, restart } = await cutOff('after a tool')
    Object.assign(world, { hosts: ['codex'] })
    await restart()
    expect(card(await open(world, chatRunId))).toBeUndefined()
  })

  test('is not there after a later run of the schedule went well', async () => {
    const { world, chatRunId, again, runs } = await cutOff('after a tool')
    await again()
    world.processes.at(-1)!.say('I moved the notes.')
    world.processes.at(-1)!.reply()
    await world.pass(1000)
    expect(runs().map(({ status }) => status).sort()).toEqual(['done', 'failed'])
    expect(card(await open(world, chatRunId))).toBeUndefined()
  })

  test('is not there when the schedule failed for another reason', async () => {
    const { world, chatRunId, runs } = await begin()
    world.processes[0].fail(new AcpRequestError(-32603, 'It broke'))
    await world.pass(500)
    expect(runs()).toMatchObject([{ status: 'failed', chatRunId }])
    expect(card(await open(world, chatRunId))).toBeUndefined()
  })
})
