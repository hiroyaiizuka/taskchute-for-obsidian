/**
 * Which messages go out after the person has stopped a chat, and which wait
 * until each is chosen (the owner's answer of 2026-12-30). The real ChatView,
 * AiTaskManager and ChatConversation, pressed by the buttons on screen.
 */
import type { ContentBlock } from '@agentclientprotocol/sdk'
import { Notice } from 'obsidian'
import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { AcpAuthRequiredError } from '@/features/ai-task/acp/AcpClient'
import { ACTIONS } from '../chatTabs/chatTabsActions'
import { AgentProcess, World, type Pane } from '../chatTabs/chatTabsWorld'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('../chatTabs/fakeObsidian')>('../chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('../chatTabs/fakeShells')>('../chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('../chatTabs/fakeShells')>('../chatTabs/fakeShells').FakeFitAddon }))

let world: World

beforeEach(async () => {
  jest.useFakeTimers()
  world = new World()
  // The chats and what runs them share one app, as in Obsidian: only then is what is left of a closed chat kept.
  const make = world['newManager'].bind(world)
  const share = (manager: AiTaskManager): AiTaskManager => {
    const { deps } = manager as unknown as { deps: { app: { vault: object } } }
    const app = world['app']
    Object.assign(app.vault, deps.app.vault)
    deps.app = app
    return manager
  }
  Object.assign(world, { newManager: () => share(make()) })
  if (world.manager) share(world.manager)
  world.openPane()
  await world.pass(500)
})

afterEach(() => {
  while (world.panes.length > 0) world.closePane()
  world.manager?.dispose()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

const pane = (): Pane => {
  if (!world.pane) throw new Error('No pane')
  return world.pane
}
const rows = (): HTMLElement[] => Array.from(pane().el.querySelectorAll<HTMLElement>('.ai-chat__queued'))
const textOf = (row: HTMLElement): string => row.querySelector('.ai-chat__queued-text')?.textContent ?? ''
/** What each waiting message is called on screen. */
const waiting = (): string[] => rows().map((row) => `${row.querySelector('.ai-chat__queued-label')?.textContent ?? ''}: ${textOf(row)}`)
/** Every message any process of the agent got. */
const sent = (): string[] => world.processes.flatMap((process) => process.sent)

async function does(name: keyof typeof ACTIONS): Promise<void> {
  if (!ACTIONS[name](world, pane())) throw new Error(`Nothing to press for "${name}"`)
  await world.pass(500)
}

async function say(...texts: string[]): Promise<void> {
  for (const text of texts) {
    const { input } = pane()
    if (!input) throw new Error(`No box to write in, but ${pane().shown}`)
    input.value = text
    await does('send')
  }
}

/** Answers whatever is asked, until nothing goes out by itself any more. */
async function settle(): Promise<void> {
  await world.pass(500)
  for (let turn = 0; turn < 5; turn += 1) {
    ACTIONS.reply(world)
    await world.pass(500)
  }
}

/** The square in the chat. */
async function stop(): Promise<void> {
  pane().find('.ai-chat__send')?.click()
  await world.pass(500)
}

/** Its own button, or the one below them all where there is no other. */
async function sendNow(text: string): Promise<void> {
  const of = (el: ParentNode): HTMLElement | undefined =>
    Array.from(el.querySelectorAll<HTMLElement>('button')).find(({ textContent }) => textContent === 'Send now')
  const row = rows().find((each) => textOf(each) === text)
  const button = (row && of(row)) ?? of(pane().el)
  if (!button) throw new Error(`No "Send now" for ${text}`)
  button.click()
  await world.pass(500)
}

const once = (text: string): void => expect(sent().filter((each) => each === text)).toHaveLength(1)

/** The agents open no conversation until what this returns is called. */
function holdOpening(what: 'newSession' | 'resumeSession' = 'newSession'): () => Promise<void> {
  let open!: () => void
  const isOpen = new Promise<void>((resolve) => (open = resolve))
  const real = AgentProcess.prototype[what] as (this: AgentProcess, id: string) => Promise<unknown>
  const spy = jest.spyOn(AgentProcess.prototype, what as 'newSession').mockImplementation(async function (this: AgentProcess, id?: string) {
    await isOpen
    return (await real.call(this, id ?? '')) as string
  })
  return async () => {
    spy.mockRestore()
    open()
    await world.pass(500)
  }
}

/** A chat whose AI works on "one", with two that wait. */
async function working(): Promise<void> {
  await does('new')
  await say('one', 'two', 'three')
  expect(sent()).toEqual(['one'])
}

/** "Resend" of the one that may have arrived, and agreeing to it. */
async function resend(): Promise<void> {
  const button = (el: ParentNode | undefined): HTMLElement | undefined =>
    Array.from(el?.querySelectorAll<HTMLElement>('button') ?? []).find(({ textContent }) => textContent === 'Resend')
  button(pane().el)?.click()
  await world.pass(500)
  const agree = button(world.confirm)
  if (!agree) throw new Error('Nothing asks before it is sent again')
  agree.click()
  await settle()
}

const unsent = (): string[] => waiting().filter((row) => !row.startsWith('Delivery unconfirmed'))

describe('1: what waited when the reply was stopped', () => {
  test.each([['once', 1], ['twice', 2]])('goes out one at a time, only when it is chosen (■ pressed %s)', async (_times, times) => {
    await working()
    const button = pane().find('.ai-chat__send')
    for (let time = 0; time < times; time += 1) button?.click()
    await settle()
    expect(sent()).toEqual(['one'])
    expect(unsent()).toEqual(['Not sent: two', 'Not sent: three'])

    await sendNow('two')
    await settle()
    expect(sent()).toEqual(['one', 'two'])
    expect(unsent()).toEqual(['Not sent: three'])

    await sendNow('three')
    await settle()
    expect(sent()).toEqual(['one', 'two', 'three'])
    expect(unsent()).toEqual([])
  })

  test('is not released by stopping the one that was chosen', async () => {
    await working()
    await stop()
    await sendNow('two')
    await stop()
    await settle()
    expect(sent()).toEqual(['one', 'two'])
    expect(unsent()).toEqual(['Not sent: three'])
  })

  test('is in its own chat only', async () => {
    await working()
    await stop()
    await does('row:b')
    await say('elsewhere')
    await settle()
    expect(sent()).toEqual(['one', 'elsewhere'])
    expect(waiting()).toEqual([])
    await does('tab:0')
    expect(unsent()).toEqual(['Not sent: two', 'Not sent: three'])
    await sendNow('three')
    await settle()
    expect(world.processes[0].sent).toEqual(['one', 'three'])
    expect(unsent()).toEqual(['Not sent: two'])
  })

  test('goes out one at a time in the chats with a Bot in the middle, too, and what may have arrived says so', async () => {
    world.openPane(true)
    await world.pass(500)
    await does('new')
    await say('one', 'two', 'three')
    const [first] = sent()
    await stop()
    await settle()
    expect(sent()).toEqual([first])
    expect(waiting()).toEqual(['Delivery unconfirmed: one', 'Not sent: two', 'Not sent: three'])
    await sendNow('three')
    await settle()
    expect(sent()).toEqual([first, 'three'])
    expect(waiting()).toEqual(['Delivery unconfirmed: one', 'Not sent: two'])
    await resend()
    expect(sent()).toEqual([first, 'three', 'one'])
    expect(waiting()).toEqual(['Not sent: two'])
    await sendNow('two')
    await settle()
    expect(sent()).toEqual([first, 'three', 'one', 'two'])
    expect(waiting()).toEqual([])
  })

  test('is chosen one at a time in the middle, too, after its run was stopped and gone on with', async () => {
    world.openPane(true)
    await world.pass(500)
    await does('new')
    await say('one', 'two', 'three')
    // What the AI is told of its Bot comes below the words.
    const said = (): string[] => sent().map((text) => text.split('\n')[0])
    const run = world.manager?.getRuns().find(({ status }) => status === 'running')
    if (!run) throw new Error('Nothing runs')
    world.manager?.stopRun(run.id)
    await world.pass(500)
    await say('new')
    await settle()
    expect(said()).toEqual(['one', 'new'])
    expect(unsent()).toEqual(['Not sent: two', 'Not sent: three'])
    await sendNow('two')
    await settle()
    expect(said()).toEqual(['one', 'new', 'two'])
    expect(unsent()).toEqual(['Not sent: three'])
  })

  /** "two" and "three" wait in a chat that is gone on with from a run whose folder has another name. */
  async function inAnotherFolder(): Promise<void> {
    // The same folder, as the history of the AI names it.
    const { history } = world.manager!.getSessionHistory() as unknown as { history: { page(...args: unknown[]): Promise<{ items: { cwd: string }[] }> } }
    const page = history.page.bind(history)
    jest.spyOn(history, 'page').mockImplementation(async (...args) => {
      const found = await page(...args)
      return { ...found, items: found.items.map((item) => ({ ...item, cwd: '/private/vault' })) }
    })
    await does('new')
    await say('one', 'two', 'three')
    world.manager!.stopRun(world.manager!.getRuns().find(({ status }) => status === 'running')!.id)
    await world.pass(500)
    await does('row:b')
    await does('tab:0')
    await say('new')
    await settle()
    expect(sent()).toEqual(['one', 'new'])
  }

  test('goes out once from a chat that is gone on with in what is called another folder', async () => {
    await inAnotherFolder()
    await sendNow('two')
    await settle()
    expect(sent()).toEqual(['one', 'new', 'two'])
    expect(unsent()).toEqual(['Not sent: three'])
    // Neither the chat nor what is kept of the one before it offers the sent one again.
    await does('reload')
    await settle()
    expect(sent()).toEqual(['one', 'new', 'two'])
    const kept = JSON.stringify(world['storage'].get('taskchute-plus.ai-chat-recovery.v1'))
    expect(kept).toContain('"three"')
    expect(kept).not.toContain('"two"')
  })

  const failures: Record<string, () => Promise<void>> = {
    'its AI ends': () => does('agent ends'),
    'its AI asks for a sign-in': async () => {
      const process = world.processes[world.processes.length - 1]
      process.prompt = () => Promise.reject(new AcpAuthRequiredError('', []))
      await sendNow('two')
    },
    'Obsidian is closed': async () => undefined,
  }
  test.each(Object.keys(failures))('is still there when it is sent from there and %s before there is an answer', async (failure) => {
    await inAnotherFolder()
    if (failure !== 'its AI asks for a sign-in') await sendNow('two')
    await failures[failure]()
    if (failure !== 'Obsidian is closed') expect(pane().el.textContent).toContain('two')
    await does('reload')
    // Taken out of the copy of the earlier run, and now in the chat itself.
    expect(pane().el.querySelector('.ai-chat__chat')?.textContent).toContain(failure === 'its AI asks for a sign-in' ? 'twothreeNot sent' : 'twoDelivery unconfirmed')
    expect(JSON.stringify(world['storage'].get('taskchute-plus.ai-chat-recovery.v1'))).not.toContain('"two"')
    expect(sent()).toEqual(['one', 'new', ...(failure === 'its AI asks for a sign-in' ? [] : ['two'])])
  })

  test('and may have arrived can be taken away in the middle, too', async () => {
    world.openPane(true)
    await world.pass(500)
    await does('new')
    await say('one', 'two')
    await stop()
    await settle()
    rows()[0].querySelector<HTMLElement>('[aria-label="Remove"]')?.click()
    await settle()
    expect(waiting()).toEqual(['Not sent: two'])
    expect(sent()).toHaveLength(1)
  })
})

describe('a chat with a Bot whose tab is closed after a message was given to it', () => {
  async function reopenFirstChat(): Promise<void> {
    const id = pane().shown
    expect(pane().tabs[1].id).toBe(id)
    await does('x:1')
    if (world.confirm) await does('yes')
    expect(pane().tabs.map(tab => tab.id)).not.toContain(id)
    pane().list.querySelector<HTMLElement>('.bot-view__chat')!.click()
    await world.pass(500)
    expect(pane().shown).toBe(id)
  }

  // What the Bot is told goes with the first one.
  const given = (): string[] => sent().map((text) => text.split('\n')[0])
  test.each([
    ['its first message, and ■', ['one'], stop],
    ['a later message, and ■', ['one', 'two'], stop],
    ['a later message, and its AI ended', ['one', 'two'], () => does('agent ends')],
  ])('%s: it is not said to be unsent, and not put in the box', async (_name, texts, end) => {
    world.openPane(true)
    await does('new')
    for (const text of texts.slice(0, -1)) {
      await say(text)
      await settle()
    }
    await say(texts[texts.length - 1])
    await end()
    expect(waiting()).toEqual([`Delivery unconfirmed: ${texts[texts.length - 1]}`])
    jest.mocked(Notice).mockClear()
    await reopenFirstChat()
    expect(jest.mocked(Notice).mock.calls).toEqual([])
    expect(pane().input?.value).toBe('')
    expect(given()).toEqual(texts)
  })

  test('what still waits is given back as before', async () => {
    world.openPane(true)
    await does('new')
    await say('one', 'two')
    await stop()
    jest.mocked(Notice).mockClear()
    await reopenFirstChat()
    expect(pane().input?.value).toBe('two')
    expect(given()).toEqual(['one'])
  })
})

describe('2: a chat that was stopped while it starts', () => {
  test.each([['once', 1], ['again after Continue', 2]])('sends nothing by itself, not even the first message (■ %s)', async (_when, times) => {
    let open = holdOpening()
    await does('new')
    await say('one', 'two')
    for (let time = 0; time < times; time += 1) {
      await stop()
      await open()
      open = holdOpening()
      if (time < times - 1) await does('card:go on')
    }
    await open()
    await does('card:go on')
    await settle()
    expect(sent()).toEqual([])
    expect(waiting()).toEqual(['Not sent: one', 'Not sent: two'])

    await sendNow('one')
    await settle()
    expect(sent()).toEqual(['one'])
    expect(waiting()).toEqual(['Not sent: two'])
    await sendNow('two')
    await settle()
    expect(sent()).toEqual(['one', 'two'])
    expect(waiting()).toEqual([])
  })

  test('sends none of them by itself when its task starts it again as another chat', async () => {
    const { manager } = world
    if (!manager) throw new Error('No manager')
    const open = holdOpening()
    await does('new')
    await say('one', 'two')
    const run = manager.getRuns().find(({ status }) => status === 'running')
    if (!run) throw new Error('Nothing runs')
    Object.assign(run, { taskPath: 'Tasks/Draft.md', taskName: 'Draft' })
    manager.stopRun(run.id)
    await open()
    jest.spyOn(pane().view['host'], 'resumeTask').mockImplementation(async () =>
      (await manager.startAgentSession({ host: 'claude', cwd: '/vault', name: 'Draft', prompt: 'of the task' })).id)
    await say('new')
    await settle()
    expect(sent()).toEqual(['of the task', 'new'])
    expect(waiting()).toEqual(['Not sent: one', 'Not sent: two'])
    await sendNow('one')
    await settle()
    expect(sent()).toEqual(['of the task', 'new', 'one'])
    expect(waiting()).toEqual(['Not sent: two'])
  })
})

describe('3: what is written after ■', () => {
  test('is the only one that goes out', async () => {
    await working()
    await stop()
    await say('new')
    await settle()
    expect(sent()).toEqual(['one', 'new'])
    expect(unsent()).toEqual(['Not sent: two', 'Not sent: three'])
  })

  test.each([['new chat', 'newSession'], ['past chat', 'resumeSession']] as const)('is the only one that goes out when the %s was stopped while it starts', async (_what, what) => {
    const open = holdOpening(what)
    if (what === 'newSession') await does('new')
    else {
      world.canRead = true
      await does('row:a')
    }
    await say('one', 'two')
    await stop()
    await say('new')
    await open()
    await does('card:go on')
    await settle()
    expect(sent()).toEqual(['new'])
    expect(waiting()).toEqual(['Not sent: one', 'Not sent: two'])
  })
})

test('4: in a chat that was not stopped, what waits goes out in its order by itself', async () => {
  await working()
  expect(waiting()).toEqual(['Send later: two', 'Send later: three'])
  await settle()
  expect(sent()).toEqual(['one', 'two', 'three'])
  expect(waiting()).toEqual([])
})

describe('the AI ends by itself', () => {
  test('nothing goes out before Continue is pressed', async () => {
    await working()
    await does('agent ends')
    await settle()
    expect(sent()).toEqual(['one'])
    expect(waiting()).toEqual(['Delivery unconfirmed: one', 'Send later: two', 'Send later: three'])
  })

  test.each<[string, () => Promise<void>]>([
    ['before that', async () => {
      await stop()
      await does('agent ends')
      await does('card:go on')
    }],
    ['after that, while it starts again', async () => {
      await does('agent ends')
      const open = holdOpening('resumeSession')
      await does('card:go on')
      await stop()
      await open()
      await does('card:go on')
    }],
  ])('and ■ was pressed %s: after Continue only what is chosen goes out', async (_when, act) => {
    await working()
    await act()
    await settle()
    expect(sent()).toEqual(['one'])
    expect(waiting()).toEqual(['Delivery unconfirmed: one', 'Not sent: two', 'Not sent: three'])
    await say('new')
    await settle()
    expect(sent()).toEqual(['one', 'new'])
    await sendNow('three')
    await settle()
    expect(sent()).toEqual(['one', 'new', 'three'])
    expect(waiting()).toEqual(['Delivery unconfirmed: one', 'Not sent: two'])
  })

  test('without ■: after Continue what waits goes out in its order, and what it may have got stays unconfirmed', async () => {
    await working()
    await does('agent ends')
    await does('card:go on')
    await settle()
    expect(sent()).toEqual(['one', 'Continue', 'two', 'three'])
    expect(waiting()).toEqual(['Delivery unconfirmed: one'])
  })

  test('before it has stopped: what was written after ■ waits, too, and goes out once when it is chosen', async () => {
    await working()
    jest.spyOn(AgentProcess.prototype, 'cancelTurn').mockImplementation(() => undefined)
    await stop()
    await say('new')
    await does('agent ends')
    await does('card:go on')
    await settle()
    expect(sent()).toEqual(['one'])
    expect(waiting()).toEqual(['Delivery unconfirmed: one', 'Not sent: two', 'Not sent: three', 'Not sent: new'])
    await sendNow('new')
    await settle()
    expect(sent()).toEqual(['one', 'new'])
    expect(waiting()).toEqual(['Delivery unconfirmed: one', 'Not sent: two', 'Not sent: three'])
  })
})

describe('6 and 7: what the AI may have got when ■ was pressed', () => {
  const words = (prompts: readonly ContentBlock[][]): string => JSON.stringify(prompts)

  test('says that it is unconfirmed, and is told to the AI neither again nor in other words', async () => {
    await working()
    await stop()
    await settle()
    expect(waiting()).toEqual(['Delivery unconfirmed: one', 'Not sent: two', 'Not sent: three'])
    await say('new')
    await settle()
    once('one')
    const [process] = world.processes
    expect(process.prompts).toHaveLength(2)
    expect(words(process.prompts.slice(1))).toBe(words([[{ type: 'text', text: 'new' }]]))
    expect(waiting()).toEqual(['Delivery unconfirmed: one', 'Not sent: two', 'Not sent: three'])
  })

  test('is sent again only once the person has agreed that it may arrive twice', async () => {
    await working()
    await stop()
    await settle()
    Array.from(pane().el.querySelectorAll<HTMLElement>('.ai-chat__queued button')).find(({ textContent }) => textContent === 'Resend')?.click()
    await world.pass(500)
    expect(sent()).toEqual(['one'])
    await does('no')
    expect(sent()).toEqual(['one'])
    await resend()
    expect(sent()).toEqual(['one', 'one'])
    expect(waiting()).toEqual(['Not sent: two', 'Not sent: three'])
  })
})

describe('the chat is left after ■, or after its AI ended by itself', () => {
  const press = async (name: string, text?: string): Promise<void> => {
    const row = text === undefined ? pane().el : rows().find((each) => textOf(each) === text)
    const button = Array.from(row?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? []).find(({ textContent }) => textContent === name)
    if (!button) throw new Error(`No "${name}"`)
    button.click()
    await world.pass(500)
  }

  const close = async (): Promise<void> => {
    await does('x:0')
    if (world.confirm) await does('yes')
  }
  const restart = (): Promise<void> => does('reload')
  /** What is left of a chat is opened from its row, if it is not there already. */
  const openAgain = async (id: string): Promise<void> => {
    const row = pane().find(`[data-run="${id}"] .ai-chat__row-self`)
    row?.click()
    await world.pass(500)
    await settle()
  }

  test.each<[string, string, () => Promise<void>, () => Promise<void>]>([
    ['■', '×', stop, close],
    ['the end of the AI', '×', () => does('agent ends'), close],
  ])('%s, then %s: nothing goes out by itself, and each that is chosen goes out once', async (_end, _how, end, leave) => {
    await working()
    await end()
    await settle()
    const id = pane().shown
    await leave()
    await openAgain(id)
    expect(sent()).toEqual(['one'])
    expect(waiting()).toEqual(['Delivery unconfirmed: one', 'Not sent: two', 'Not sent: three'])
    await press('Resume conversation')
    await settle()
    expect(sent()).toEqual(['one'])
    await press('Send now', 'two')
    await settle()
    expect(sent()).toEqual(['one', 'two'])
    expect(unsent()).toEqual(['Not sent: three'])
    await press('Send now', 'three')
    await settle()
    expect(sent()).toEqual(['one', 'two', 'three'])
  })

  test.each<[string, () => Promise<void>]>([
    ['■', stop],
    ['the end of the AI', () => does('agent ends')],
  ])('%s, then a restart of Obsidian: its row has it all, nothing goes out by itself, and each that is chosen goes out once', async (_end, end) => {
    await working()
    await end()
    await settle()
    const id = pane().shown
    await restart()
    await openAgain(id)
    expect(sent()).toEqual(['one'])
    expect(waiting()).toEqual(['Delivery unconfirmed: one', 'Not sent: two', 'Not sent: three'])
    await press('Resume conversation')
    await settle()
    expect(sent()).toEqual(['one'])
    await press('Send now', 'two')
    await settle()
    expect(sent()).toEqual(['one', 'two'])
    await press('Send now', 'three')
    await settle()
    expect(sent()).toEqual(['one', 'two', 'three'])
    expect(unsent()).toEqual([])
    expect(pane().input?.value).toBe('')
  })

  test.each([['×', close], ['a restart of Obsidian', restart]])('while it starts, then %s: what was written before and after ■ is all there, and was not sent', async (_how, leave) => {
    const open = holdOpening()
    await does('new')
    await say('one', 'two')
    await stop()
    await say('new')
    const id = pane().shown
    await leave()
    await open()
    await openAgain(id)
    expect(sent()).toEqual([])
    expect(waiting()).toEqual(['Not sent: one', 'Not sent: two', 'Not sent: new'])
    await press('Send now', 'new')
    expect(sent()).toEqual([])
    Array.from(world.confirm?.querySelectorAll('button') ?? []).find(({ textContent }) => textContent === 'Send')?.click()
    await settle()
    expect(sent()).toEqual(['new'])
  })

  test('while a past chat starts again, then ×: what was written before and after ■ is all in its copy, each by itself, and was not sent', async () => {
    world.canRead = true
    const open = holdOpening('resumeSession')
    await does('row:a')
    await say('one', 'two')
    await stop()
    await say('new')
    await close()
    await open()
    await settle()
    expect(sent()).toEqual([])
    // The row of the copy stands for the chat.
    expect(pane().find('[data-session="past-a"]')?.closest('.is-hidden')).toBeTruthy()
    const copy = Array.from(pane().el.querySelectorAll<HTMLElement>('.ai-chat__row')).find(({ textContent }) => textContent?.includes('Not sent'))
    copy?.querySelector<HTMLElement>('.ai-chat__row-self')?.click()
    await world.pass(500)
    expect(Array.from(pane().el.querySelectorAll('.ai-chat__queued-text')).map(({ textContent }) => textContent)).toEqual(['one', 'two', 'new'])
    expect(sent()).toEqual([])
  })
})
