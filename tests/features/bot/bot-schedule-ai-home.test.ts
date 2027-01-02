import { AcpAuthRequiredError } from '@/features/ai-task/acp/AcpClient'
import type { ChatDraft } from '@/features/ai-task/chat/ChatConversation'
import { World, type Leave, type Pane } from '@tests/features/ai-task/chatTabs/chatTabsWorld'
import { itemsOfMenu } from '@tests/features/ai-task/chatTabs/fakeObsidian'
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

const PICTURE = { kind: 'image' as const, name: 'p.png', mimeType: 'image/png', data: 'AAAA' }
const WRITTEN: ChatDraft = { text: 'What happened?', attachments: [PICTURE] }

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

type Stage = 'opening' | 'waiting' | 'signed out'

/** A schedule begins with so many panes of the Bot open, all at the home chat. */
async function begin(stage: Stage, panes: number) {
  let letGo = (): void => undefined
  const begun = new Promise<void>((resolve) => (letGo = resolve))
  let isHeld = stage === 'opening'
  const harness = await createHarness(new Date(2027, 0, 4, 9, 5), () => (isHeld ? begun : Promise.resolve()))
  const { world, store, runner, bot } = harness
  world.bot = { ...world.bot, id: bot.id, room: bot.room, createdAt: bot.createdAt }
  for (let i = 0; i < panes; i += 1) {
    world.openPane(true)
    await world.pass(500)
  }
  const job = await store.addJob(bot, TASK)
  void runner.run(store.bot(bot.id)!, job)
  await world.pass(300)
  isHeld = false
  const scheduled = world.processes[0]
  if (stage === 'waiting') {
    void scheduled.events.onPermission(
      { sessionId: 's', toolCall: { toolCallId: 't', title: 'rm' }, options: [{ optionId: 'y', name: 'Yes', kind: 'allow_once' }] } as never,
      new AbortController().signal,
    )
  }
  if (stage === 'signed out') scheduled.fail(new AcpAuthRequiredError('', []))
  await world.pass(300)
  const run = () => store.runs(bot.id)[0]
  const chatRunId = run().chatRunId!
  return {
    ...harness,
    job,
    scheduled,
    chatRunId,
    run,
    conversation: world.manager!.getConversation(chatRunId)!,
    goOn: async () => {
      letGo()
      await world.pass(1500)
    },
    turnOff: async () => {
      await store.changeJob(store.bot(bot.id)!, job, { on: false })
      await world.pass(500)
    },
  }
}

const homeOf = (pane: Pane) => pane.view['home']!.id
const draftOf = (pane: Pane) => pane.view['screen']?.composer.draft
const rows = (pane: Pane) => Array.from(pane.list.querySelectorAll<HTMLElement>('.bot-view__chat-line'), (row) => row.querySelector('.bot-view__name')?.textContent)
const historyOf = (pane: Pane) => pane.list.querySelector<HTMLElement>('.bot-view__all-chats')?.textContent
const answer = (label: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('.taskchute-confirm-modal button')).find(({ textContent }) => textContent === label)!.click()

function write(pane: Pane, text: string): void {
  pane.input!.value = text
  pane.input!.dispatchEvent(new Event('input', { bubbles: true }))
}

function send(pane: Pane, text: string): void {
  write(pane, text)
  pane.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
}

/** Obsidian is closed and opened again, and nothing of the plugin is left in memory. */
async function restart(world: World, how: Leave): Promise<Pane> {
  World.leave = how
  while (world.panes.length) world.closePane()
  world.reload()
  jest.isolateModules(() => {
    const fresh = jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/chatTabsWorld')>('@tests/features/ai-task/chatTabs/chatTabsWorld')
    world.panes.push(new fresh.Pane(world, world['host'](), true))
  })
  await world.pass(1500)
  return world.pane!
}

describe('what the user wrote in the chat of a schedule that did not start is in the home chat, once', () => {
  test.each((['handled', 'quit', 'killed'] as const).flatMap((how) => [true, false].map((wasOpened) => [how, wasOpened] as const)))(
    'also when Obsidian is closed before a pane of the Bot is opened (%s, the Bot was opened before: %s)',
    async (how, wasOpened) => {
      const { world, conversation, turnOff } = await begin('signed out', wasOpened ? 1 : 0)
      const home = wasOpened ? homeOf(world.pane!) : undefined
      if (wasOpened) world.closePane()
      conversation.send({ text: 'What happened?', attachments: [] }, 'user')
      conversation.send({ text: 'And why?', attachments: [] }, 'user')
      await world.pass(100)
      await turnOff()
      const pane = await restart(world, how)
      if (home) expect(homeOf(pane)).toBe(home)
      expect(pane.shown).toBe(homeOf(pane))
      expect(draftOf(pane)).toEqual({ text: 'What happened?\nAnd why?', attachments: [] })
      expect(pane.el.querySelectorAll('.ai-chat__queued, .ai-chat__user-text')).toHaveLength(0)
      expect(rows(pane)).toEqual([])
      expect(world.processes.flatMap(({ messages }) => messages)).toEqual([TASK.prompt])
      // Nor does it come a second time.
      expect(draftOf(await restart(world, how))).toEqual({ text: 'What happened?\nAnd why?', attachments: [] })
    },
  )

  test.each([
    ['no pane is open', 0, []],
    ['a pane shows the home', 1, []],
    ['a pane shows the chat of the schedule', 1, [0]],
    ['two panes show the home', 2, []],
    ['one pane shows the chat, the other the home', 2, [0]],
    ['two panes show the chat of the schedule', 2, [0, 1]],
  ] as const)('%s', async (_where, count, showing) => {
    const { world, conversation, chatRunId, run, turnOff } = await begin('signed out', count)
    for (const at of showing) expect(world.panes[at].view.openBotRun(chatRunId)).toBe(true)
    await world.pass(300)
    conversation.send(WRITTEN, 'user')
    await world.pass(100)
    await turnOff()

    expect(run()).toMatchObject({ status: 'failed', text: 'Did not start because the schedule was changed before it began' })
    if (count === 0) world.openPane(true)
    await world.pass(500)
    for (const pane of world.panes) expect(pane.shown).toBe(homeOf(pane))
    const drafts = world.panes.map(draftOf)
    expect(drafts.filter((draft) => draft?.text || draft?.attachments.length)).toEqual([WRITTEN])
    for (const pane of world.panes) {
      expect(rows(pane)).toEqual([])
      expect(historyOf(pane)).toContain('0')
      expect(pane.view.openBotRun(chatRunId)).toBe(false)
    }
    expect(world.processes.flatMap(({ messages }) => messages)).not.toContain(WRITTEN.text)

    // Nor does it come a second time.
    while (world.panes.length) world.closePane()
    world.openPane(true)
    await world.pass(500)
    expect(draftOf(world.pane!)).toEqual(WRITTEN)
  })

  test('and not with another Bot, whose pane is the only one that is open', async () => {
    const { world, conversation, turnOff } = await begin('signed out', 0)
    const { bot } = world
    world.bot = { ...bot, id: 'other', room: 'Bots/Other' }
    world.openPane(true)
    await world.pass(500)
    conversation.send(WRITTEN, 'user')
    await turnOff()
    await world.pass(500)
    expect(draftOf(world.pane!)).toEqual({ text: '', attachments: [] })
    world.bot = bot
    world.openPane(true)
    await world.pass(500)
    expect(world.panes.map(draftOf)).toEqual([{ text: '', attachments: [] }, WRITTEN])
  })

  test('after what was being written there, as it is joined elsewhere', async () => {
    const { world, conversation, turnOff } = await begin('signed out', 1)
    write(world.pane!, 'Before that')
    conversation.send(WRITTEN, 'user')
    await turnOff()
    expect(draftOf(world.pane!)).toEqual({ text: 'Before that\nWhat happened?', attachments: [PICTURE] })
  })

  test('with what was half written in the chat of the schedule', async () => {
    const { world, conversation, chatRunId, turnOff } = await begin('signed out', 1)
    world.pane!.view.openBotRun(chatRunId)
    await world.pass(300)
    conversation.send(WRITTEN, 'user')
    write(world.pane!, 'And also')
    await turnOff()
    expect(world.pane!.shown).toBe(homeOf(world.pane!))
    expect(draftOf(world.pane!)).toEqual({ text: 'What happened?\nAnd also', attachments: [PICTURE] })
  })

  test.each(['at work', 'with a message that waits'] as const)('and waits while the home is %s', async (how) => {
    const { world, scheduled, conversation, turnOff } = await begin('signed out', 1)
    const pane = world.pane!
    send(pane, 'My own work')
    await world.pass(500)
    if (how !== 'at work') send(pane, 'And then this')
    await world.pass(300)
    const own = world.processes.find((each) => each !== scheduled)!
    conversation.send(WRITTEN, 'user')
    await turnOff()
    expect(draftOf(pane)).toEqual(WRITTEN)
    own.reply()
    await world.pass(500)
    own.reply()
    await world.pass(500)
    expect(own.messages).toEqual(how === 'at work' ? ['My own work'] : ['My own work', 'And then this'])
    expect(own.isAlive).toBe(true)
    expect(draftOf(pane)).toEqual(WRITTEN)
  })

  test.each([
    ['words', 0, { text: WRITTEN.text, attachments: [] }],
    ['words', 1, { text: WRITTEN.text, attachments: [] }],
    ['words', 2, { text: WRITTEN.text, attachments: [] }],
    ['words and a picture', 0, WRITTEN],
    ['words and a picture', 1, WRITTEN],
    ['words and a picture', 2, WRITTEN],
  ] as const)('also when that chat is closed in the right sidebar, which does not ask about them (%s, %i pane(s) of the Bot)', async (_what, count, written) => {
    const { world, conversation, chatRunId, run } = await begin('signed out', count)
    world.openPane(false)
    const right = world.pane!
    await world.pass(500)
    right.find(`[data-run="${chatRunId}"] .ai-chat__row-self`)!.click()
    await world.pass(300)
    expect(right.shown).toBe(chatRunId)
    right.view['screen']!.composer.restore(written)
    right.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await world.pass(300)
    expect(conversation.queue).toMatchObject([written])
    right.tabs.find(({ id }) => id === right.view['chatTab']!.id)!.close!.click()
    await world.pass(300)
    expect(world.confirm?.textContent).not.toContain('unsent')
    answer('Stop and close')
    await world.pass(1500)

    expect(run().status).toBe('failed')
    if (count === 0) world.openPane(true)
    await world.pass(500)
    const ofBot = world.panes.filter(({ isMiddle }) => isMiddle)
    for (const pane of ofBot) expect(pane.shown).toBe(homeOf(pane))
    expect(world.panes.map(draftOf).filter((draft) => draft?.text || draft?.attachments.length)).toEqual([written])
    expect(ofBot.map(draftOf)).toContainEqual(written)
    expect(world.processes.flatMap(({ messages }) => messages)).not.toContain(written.text)
  })

  test('not when the user closed that chat, and was asked about it', async () => {
    const { world, conversation, chatRunId, run } = await begin('signed out', 1)
    const pane = world.pane!
    pane.view.openBotRun(chatRunId)
    await world.pass(300)
    conversation.send(WRITTEN, 'user')
    await world.pass(100)
    void pane.view.closeBotChat(chatRunId)
    await world.pass(100)
    expect(world.confirm?.textContent).toContain('unsent message')
    answer('Stop and close')
    await world.pass(500)
    expect(run().status).toBe('failed')
    expect(pane.shown).toBe(homeOf(pane))
    expect(draftOf(pane)).toEqual({ text: '', attachments: [] })
  })
})

describe.each([1, 2])('with %i pane(s), the chat of a schedule goes on', (count) => {
  test.each(['opening', 'waiting'] as const)('whatever is done with the home while it is %s', async (stage) => {
    const { world, scheduled, chatRunId, run, goOn } = await begin(stage, count)
    const pane = world.pane!
    expect(homeOf(pane)).not.toBe(chatRunId)
    expect(pane.shown).toBe(homeOf(pane))

    // A new chat, and another AI for it.
    pane.find('.ai-chat__new')!.click()
    itemsOfMenu().find(({ title }) => title === 'Claude')!.press()
    await world.pass(600)
    pane.view['addBotInput']('codex')
    await world.pass(600)
    // Another AI for the home, which takes the place of it in the other pane too.
    pane.view['openTab'](homeOf(pane))
    await world.pass(300)
    pane.view['addBotInput']('codex', undefined, pane.view['chatTab'] ?? undefined)
    await world.pass(600)
    expect(pane.find('.bot-view__restart')).toBeUndefined()
    send(pane, 'First at home')
    await world.pass(600)
    world.processes.find((each) => each !== scheduled)!.reply()
    await world.pass(500)
    // Start fresh.
    const before = homeOf(pane)
    pane.find('.bot-view__restart')!.click()
    await world.pass(600)
    expect(homeOf(pane)).not.toBe(before)
    for (const { view } of world.panes) expect(view['home']!.id).not.toBe(chatRunId)
    // What was added is closed again.
    for (const tab of pane.tabs.slice(1)) {
      tab.close!.click()
      await world.pass(300)
    }
    expect(world.confirm).toBeUndefined()

    send(pane, 'My own question')
    await world.pass(600)
    await goOn()
    expect(scheduled.isAlive).toBe(true)
    expect(scheduled.messages).toEqual([TASK.prompt])
    expect(run()).toMatchObject({ status: 'running', chatRunId })
    expect(world.processes.filter((each) => each !== scheduled).flatMap(({ messages }) => messages)).toEqual([
      'First at home',
      'My own question',
    ])
  })

  test('also when another AI is picked in it while it opens', async () => {
    const { world, scheduled, chatRunId, goOn } = await begin('opening', count)
    const pane = world.pane!
    pane.view.openBotRun(chatRunId)
    await world.pass(300)
    write(pane, 'Half a thought')
    pane.view['screen']!.composer['options'].onOpenNewTab('codex', { model: 'gpt-5.6-sol' })
    await world.pass(600)
    expect(pane.shown).not.toBe(chatRunId)
    expect(draftOf(pane)?.text).toBe('')
    await goOn()
    expect(scheduled.isAlive).toBe(true)
    expect(scheduled.messages).toEqual([TASK.prompt])
    pane.view.openBotRun(chatRunId)
    await world.pass(300)
    expect(draftOf(pane)?.text).toBe('Half a thought')
  })

  test('until the user closes it: then its run has failed, and the next time starts', async () => {
    const { world, store, runner, bot, scheduled, chatRunId, job, run } = await begin('waiting', count)
    const pane = world.pane!
    void pane.view.closeBotChat(chatRunId)
    await world.pass(300)
    expect(world.confirm).toBeDefined()
    answer('Cancel')
    await world.pass(300)
    expect(scheduled.isAlive).toBe(true)

    void pane.view.closeBotChat(chatRunId)
    await world.pass(300)
    answer('Stop and close')
    await world.pass(500)
    expect(scheduled.isAlive).toBe(false)
    expect(run().status).toBe('failed')
    for (const each of world.panes) expect(rows(each)).toEqual([])

    const known = world.processes.length
    jest.setSystemTime(new Date(2027, 0, 4, 9, 30))
    void runner.run(store.bot(bot.id)!, job)
    await world.pass(500)
    expect(world.processes.slice(known).map(({ messages }) => messages)).toEqual([[TASK.prompt]])
    expect(run().status).toBe('running')
  })
})

test.each(['opening', 'waiting', 'signed out'] as const)('the home is first on screen while a schedule is %s', async (stage) => {
  const { world } = await begin(stage, 0)
  world.openPane(true)
  await world.pass(500)
  const pane = world.pane!
  expect(pane.shown).toBe(homeOf(pane))
  expect(pane.input?.value).toBe('')
})

test.each(['at work', 'over'] as const)('the home is first on screen where the Bot was never opened, after a restart while a schedule was %s', async (how) => {
  const { world, scheduled, chatRunId, goOn } = await begin('opening', 0)
  await goOn()
  if (how === 'over') scheduled.reply()
  await world.pass(1500)
  world.reload()
  await world.pass(500)
  world.openPane(true)
  await world.pass(500)
  const pane = world.pane!
  expect(pane.shown).toBe(homeOf(pane))
  expect(pane.el.textContent).not.toContain(TASK.prompt)
  // It is there to be opened.
  expect(pane.view.openBotRun(chatRunId)).toBe(true)
  await world.pass(500)
  expect(pane.shown).toBe(chatRunId)
  expect(pane.el.textContent).toContain(TASK.prompt)
})

describe('the list on the left', () => {
  const NAME = expect.stringContaining('Cleanup') as string

  test.each(['opening', 'waiting', 'signed out'] as const)('has the chat of a schedule with its name while it is %s', async (stage) => {
    const { world, chatRunId } = await begin(stage, 1)
    const pane = world.pane!
    expect(rows(pane)).toEqual([NAME])
    expect(historyOf(pane)).toContain('0')
    pane.list.querySelector<HTMLElement>('.bot-view__chat-line .bot-view__chat')!.click()
    await world.pass(300)
    expect(pane.shown).toBe(chatRunId)
  })

  test('has it in the history once it is over, from where it opens', async () => {
    const { world, scheduled, chatRunId, run } = await begin('opening', 1).then(async (begun) => {
      await begun.goOn()
      return begun
    })
    const pane = world.pane!
    expect(rows(pane)).toEqual([NAME])
    scheduled.reply()
    await world.pass(600)
    expect(run()).toMatchObject({ status: 'done', chatRunId })
    expect(rows(pane)).toEqual([])
    expect(historyOf(pane)).toContain('1')
    await pane.fromHistory()
    expect(pane.shown).toBe(chatRunId)
    expect(pane.el.textContent).toContain('Reply 1')
    expect(historyOf(pane)).toContain('0')

    void pane.view.closeBotChat(chatRunId)
    await world.pass(300)
    expect(historyOf(pane)).toContain('1')
    expect(pane.view.openBotRun(chatRunId)).toBe(true)
    await world.pass(600)
    expect(pane.el.textContent).toContain('Reply 1')
  })

  test.each([
    ['opening', false],
    ['opening', true],
    ['signed out', false],
    ['signed out', true],
  ] as const)('has nothing of one that did not start (%s, looked at: %s)', async (stage, isShown) => {
    const { world, chatRunId, run, goOn, turnOff } = await begin(stage, 1)
    const pane = world.pane!
    if (isShown) pane.view.openBotRun(chatRunId)
    await world.pass(300)
    await turnOff()
    await goOn()
    expect(run()).toMatchObject({ status: 'failed' })
    expect(run().chatRunId ?? null).toBeNull()
    expect(pane.shown).toBe(homeOf(pane))
    expect(rows(pane)).toEqual([])
    expect(historyOf(pane)).toContain('0')
    await pane.view.pastBotChats()
    expect(historyOf(pane)).toContain('0')
    expect(pane.view.openBotRun(chatRunId)).toBe(false)
  })
})
