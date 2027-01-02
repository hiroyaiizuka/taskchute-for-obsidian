/**
 * What was sent to a Bot and has not reached its AI is still there after Obsidian was closed, killed or loaded again, and
 * after its chat was closed: each message once, in its order, in its chat, and never sent by itself.
 */
import { BOT_WORDS_STORAGE_KEY } from '@/features/bot/BotWords'
import { FakeAcpClient } from '@tests/features/ai-task/chat/fakeAcpClient'
import { itemsOfMenu } from '@tests/features/ai-task/chatTabs/fakeObsidian'
import { AgentProcess, World, type Leave, type Pane } from '@tests/features/ai-task/chatTabs/chatTabsWorld'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeObsidian')>('@tests/features/ai-task/chatTabs/fakeObsidian')
    .fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeShells')>('@tests/features/ai-task/chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeShells')>('@tests/features/ai-task/chatTabs/fakeShells').FakeFitAddon }))

const LEAVES: readonly Leave[] = ['handled', 'quit', 'killed']
const AT_ONCE = 'killed right after Enter'

let world: World
beforeEach(() => {
  jest.useFakeTimers()
  world = new World()
  world.canRead = true
})
afterEach(() => {
  while (world.pane) world.closePane()
  world.turnOff()
  World.leave = 'handled'
  jest.restoreAllMocks()
  jest.useRealTimers()
})

const storage = (): Map<string, unknown> => world['storage']
const sent = (): string[] => world.processes.flatMap(({ messages }) => messages)
const rows = (pane: Pane): string[] =>
  Array.from(pane.el.querySelectorAll('.ai-chat__queued'), (row) =>
    ['label', 'text'].map((part) => row.querySelector(`.ai-chat__queued-${part}`)?.textContent ?? '').join(': '))
const said = (pane: Pane): string[] => Array.from(pane.el.querySelectorAll('.ai-chat__user-text'), ({ textContent }) => textContent ?? '')
/** What the person finds of their own that is not sent, from top to bottom. A text that is there twice is twice in it. */
const unsent = (pane: Pane): string[] =>
  [...rows(pane), pane.input?.value ?? ''].flatMap((text) => text.match(/FIRST|SECOND|WRITING/gu) ?? [])
const button = (root: ParentNode | undefined, label: string): HTMLButtonElement | undefined =>
  Array.from(root?.querySelectorAll<HTMLButtonElement>('button') ?? []).find(({ textContent }) => textContent === label)

async function open(): Promise<Pane> {
  world.openPane(true)
  await world.pass(500)
  return world.pane!
}
function type(pane: Pane, text: string): void {
  pane.input!.value = text
  pane.input!.dispatchEvent(new Event('input', { bubbles: true }))
}
async function send(pane: Pane, text: string, pass = 500): Promise<void> {
  type(pane, text)
  pane.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  await world.pass(pass)
}
async function answered(pane: Pane, text: string): Promise<void> {
  await send(pane, text)
  world.processes.at(-1)!.reply()
  await world.pass(500)
}
async function add(pane: Pane, ai = 'Claude'): Promise<void> {
  pane.find('.ai-chat__new')!.click()
  itemsOfMenu().find(({ title }) => title === ai)!.press()
  await world.pass(500)
}
async function toTab(pane: Pane, id: string): Promise<void> {
  pane.tabs.find((tab) => tab.id === id)!.button!.click()
  await world.pass(500)
}
/** Obsidian is there again. Of what was in memory nothing is left. */
async function restart(how: Leave): Promise<Pane> {
  World.leave = how
  world.reload()
  await world.pass(1000)
  return world.pane!
}
async function stopAndClose(pane: Pane): Promise<void> {
  const id = pane.shown
  pane.tabs.find((tab) => tab.id === id)!.close!.click()
  await world.pass(500)
  button(world.confirm, 'Stop and close')!.click()
  await world.pass(500)
  expect(pane.tabs.map((tab) => tab.id)).not.toContain(id)
}

/** The AI never gets past this, until it is let go. */
type Step = 'run' | 'start' | 'newSession' | 'resumeSession'
function hold(step: Step): () => void {
  if (step === 'run') {
    // Before there is a run. An Obsidian that is opened again has its own.
    for (const ask of ['startAgentSession', 'resumeAgentSession'] as const) jest.spyOn(world.manager!, ask).mockImplementation(() => new Promise(() => undefined))
    return () => undefined
  }
  const of = (step === 'start' ? FakeAcpClient : AgentProcess).prototype as unknown as Record<Step, (...given: unknown[]) => unknown>
  const real = of[step]
  let holds = true
  jest.spyOn(of, step).mockImplementation(function (this: unknown, ...given) {
    return holds ? new Promise(() => undefined) : real.apply(this, given)
  })
  return () => { holds = false }
}

/** What the AI is at when the person sends, and how they got there. */
const ON_THE_WAY: Record<string, { step: Step; go: (pane: Pane) => Promise<unknown>; one?: true }> = {
  'the first one at Home, not a run yet': { step: 'run', go: () => Promise.resolve() },
  'the first one in a new chat, not a run yet': { step: 'run', go: (pane) => add(pane) },
  // The box takes no second one here.
  'the next one in a chat that is opened again, not a run yet': { step: 'run', go: (pane) => answered(pane, 'BEFORE'), one: true },
  'the first one at Home, its AI starting': { step: 'start', go: () => Promise.resolve() },
  'the first one at Home, its conversation opening': { step: 'newSession', go: () => Promise.resolve() },
  'the first one in a new chat, its AI starting': { step: 'start', go: (pane) => add(pane) },
  'the first one in a new chat, its conversation opening': { step: 'newSession', go: (pane) => add(pane) },
  'the next one in a chat that is opened again, its AI starting': { step: 'start', go: (pane) => answered(pane, 'BEFORE') },
  'the next one in a chat that is opened again, its conversation opening': { step: 'resumeSession', go: (pane) => answered(pane, 'BEFORE') },
}

describe.each(Object.keys(ON_THE_WAY))('sent while the AI is on the way: %s', (way) => {
  const { step, go, one } = ON_THE_WAY[way]
  /** The person sends, Obsidian goes away before the AI is there, and is opened again. */
  async function lose(how: string, texts: readonly string[], writing?: string) {
    let pane = await open()
    await go(pane)
    const isOld = sent().length > 0
    const chat = pane.shown
    if (isOld) pane = await restart('quit')
    const before = sent()
    const release = hold(step)
    for (const text of texts) await send(pane, text, how === AT_ONCE ? 0 : 500)
    if (writing) type(pane, writing)
    if (how !== AT_ONCE || writing) await world.pass(1000)
    expect(sent()).toEqual(before)
    const again = await restart(LEAVES.find((leave) => leave === how) ?? 'killed')
    release()
    await world.pass(5000)
    return { pane: again, before, chat: isOld ? chat : undefined }
  }

  test.each([...LEAVES, AT_ONCE])('it is there once, in its chat, and is not sent by itself (%s)', async (how) => {
    const { pane, before, chat } = await lose(how, ['FIRST'])
    if (chat) expect(pane.shown).toBe(chat)
    expect(unsent(pane)).toEqual(['FIRST'])
    expect(said(pane)).not.toContain('FIRST')
    expect(sent()).toEqual(before)
  })

  if (one) return
  test.each(LEAVES)('two of them are there in their order, and what was being written after them (%s)', async (how) => {
    const { pane, before } = await lose(how, ['FIRST', 'SECOND'], 'WRITING')
    expect(unsent(pane)).toEqual(['FIRST', 'SECOND', 'WRITING'])
    expect(pane.input!.value).toBe('WRITING')
    expect(sent()).toEqual(before)
  })
})

describe.each(Object.keys(ON_THE_WAY).filter((way) => !ON_THE_WAY[way].one))('sent before the AI was there, and chosen after Obsidian was opened again: %s', (way) => {
  const { step, go } = ON_THE_WAY[way]
  test.each(LEAVES.flatMap((how) => ['FIRST', 'SECOND'].map((chosen) => [how, chosen] as const)))('%s, Send now beside %s: its AI gets that one once, and the other one stays', async (how, chosen) => {
    let pane = await open()
    await go(pane)
    if (sent().length) pane = await restart('quit')
    const before = sent()
    const release = hold(step)
    for (const text of ['FIRST', 'SECOND']) await send(pane, text)
    pane = await restart(how)
    release()
    jest.restoreAllMocks()
    await world.pass(1000)
    expect(rows(pane)).toEqual(['Not sent: FIRST', 'Not sent: SECOND'])
    const row = Array.from(pane.el.querySelectorAll('.ai-chat__queued')).find((each) => each.textContent?.includes(chosen))
    button(row ?? undefined, 'Send now')!.click()
    await world.pass(2000)
    expect(sent()).toEqual([...before, chosen])
    world.processes.at(-1)!.reply()
    await world.pass(5000)
    expect(sent()).toEqual([...before, chosen])
    expect(unsent(pane)).toEqual([chosen === 'FIRST' ? 'SECOND' : 'FIRST'])
    expect(said(pane).filter((text) => text === chosen)).toHaveLength(1)
    // That is so as well the next time.
    pane = await restart(how)
    await world.pass(2000)
    expect(unsent(pane)).toEqual([chosen === 'FIRST' ? 'SECOND' : 'FIRST'])
    expect(sent()).toEqual([...before, chosen])
  })
})

describe('what waits in a chat stays after the person connected again, without sending it', () => {
  /** Two wait behind WORK, which Obsidian cut off or the person stopped before. Obsidian is open again. */
  async function cutOff(by: string): Promise<Pane> {
    const pane = await open()
    await answered(pane, 'BEFORE')
    await send(pane, 'WORK')
    await send(pane, 'FIRST')
    await send(pane, 'SECOND')
    if (by !== 'Continue') pane.view['conversation']!.stopReply()
    await world.pass(1000)
    expect(sent()).toEqual(['BEFORE', 'WORK'])
    const again = await restart('quit')
    expect(unsent(again)).toEqual(['FIRST', 'SECOND'])
    return again
  }
  const CONNECTS: Record<string, (pane: Pane) => void> = {
    Continue: (pane) => button(pane.el, 'Continue')!.click(),
    'Connect to check': (pane) => {
      pane.find('.ai-chat-mode__trigger')!.click()
      button(document.body, 'Connect to check')!.click()
    },
  }
  const WAYS = Object.keys(CONNECTS).flatMap((by) => LEAVES.flatMap((how) => [0, 5000].map((after) => [by, how, after] as const)))

  test.each(WAYS)('%s, then %s after %i ms', async (by, how, after) => {
    let pane = await cutOff(by)
    CONNECTS[by](pane)
    await world.pass(after)
    const before = sent()
    expect(before).not.toContain('FIRST')
    expect(before).not.toContain('SECOND')
    for (let start = 0; start < 2; start += 1) {
      pane = await restart(how)
      expect(unsent(pane)).toEqual(['FIRST', 'SECOND'])
      expect(sent()).toEqual(before)
    }
  })
})

describe('a new chat that was closed before its messages were given to the AI', () => {
  const STAGES = ['while the AI gets ready', 'before its conversation is open'] as const
  async function closed(stage: (typeof STAGES)[number], texts: readonly string[], writing?: string): Promise<Pane> {
    const pane = await open()
    await add(pane)
    const release = stage === 'before its conversation is open' ? hold('newSession') : () => undefined
    if (stage === 'while the AI gets ready') {
      type(pane, 'F')
      await world.pass(3000)
      // What the AI is told of the Bot before the first message never comes.
      pane.view['conversation']!['deps'].instructions = () => new Promise<undefined>(() => undefined)
    }
    for (const text of texts) await send(pane, text)
    if (writing) type(pane, writing)
    await world.pass(500)
    expect(sent()).toEqual([])
    await stopAndClose(pane)
    release()
    return pane
  }

  test.each(STAGES)('another AI gets none of it (%s)', async (stage) => {
    const pane = await closed(stage, ['FIRST', 'SECOND'])
    await add(pane, 'Codex')
    expect(unsent(pane)).toEqual([])
    await add(pane)
    expect(unsent(pane)).toEqual(['FIRST', 'SECOND'])
    expect(sent()).toEqual([])
  })

  test.each(STAGES)('the next one with the same AI has them one by one, and what was being written after them (%s)', async (stage) => {
    const pane = await closed(stage, ['FIRST', 'SECOND'], 'WRITING')
    await add(pane)
    expect(unsent(pane)).toEqual(['FIRST', 'SECOND', 'WRITING'])
    expect(rows(pane)).toHaveLength(2)
    expect(pane.input!.value).toBe('WRITING')
    expect(sent()).toEqual([])
  })

  test('closed in a second pane, they are in the next new chat of the first one, and nowhere else', async () => {
    const first = await open()
    await add(first)
    const release = hold('newSession')
    await send(first, 'FIRST')
    await send(first, 'SECOND')
    const second = await open()
    await toTab(second, first.shown)
    expect(second.shown).toBe(first.shown)
    await stopAndClose(second)
    release()
    await add(first)
    expect(unsent(first)).toEqual(['FIRST', 'SECOND'])
    expect(unsent(second)).toEqual([])
    expect(sent()).toEqual([])
  })
})

describe('given to the AI, and no word from it before Obsidian was gone', () => {
  const WAYS = LEAVES.flatMap((how) => ['the first one', 'after an answer'].map((which) => [how, which] as const))

  test.each(WAYS)('%s, %s: it says once that it may have arrived, and is not sent again', async (how, which) => {
    const pane = await open()
    if (which === 'after an answer') await answered(pane, 'BEFORE')
    await send(pane, 'FIRST')
    await world.pass(1000)
    const before = sent()
    expect(before).toContain('FIRST')
    const again = await restart(how)
    await world.pass(60_000)
    expect(rows(again)).toEqual(['Delivery unconfirmed: FIRST'])
    expect(sent()).toEqual(before)
  })
})

describe('when this device does not take it', () => {
  /** Nothing of what was written to a Bot is saved from here on. Everything else is. */
  function full(): void {
    const save = storage().set.bind(storage())
    jest.spyOn(storage(), 'set').mockImplementation((key, value) => {
      if (key === BOT_WORDS_STORAGE_KEY) throw new Error('full')
      return save(key, value)
    })
  }

  test.each(['the first one', 'after an answer'])('a message that cannot be kept as given is not given to the AI, and stays in the box (%s)', async (which) => {
    const pane = await open()
    if (which === 'after an answer') await answered(pane, 'BEFORE')
    const before = sent()
    full()
    await send(pane, 'FIRST')
    await world.pass(5000)
    expect(sent()).toEqual(before)
    expect(pane.input!.value).toBe('FIRST')
    expect(unsent(pane)).toEqual(['FIRST'])
    expect(said(pane)).not.toContain('FIRST')
  })

  test('the one whose turn it is stays in its row, and the one behind it too', async () => {
    const pane = await open()
    await answered(pane, 'BEFORE')
    await send(pane, 'WORK')
    await send(pane, 'FIRST')
    await send(pane, 'SECOND')
    full()
    world.processes.at(-1)!.reply()
    await world.pass(5000)
    expect(sent()).toEqual(['BEFORE', 'WORK'])
    expect(unsent(pane)).toEqual(['FIRST', 'SECOND'])
    expect(rows(pane)).toHaveLength(2)
  })
})
