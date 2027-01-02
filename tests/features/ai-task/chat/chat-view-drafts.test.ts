import type { App, WorkspaceLeaf } from 'obsidian'
import type { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import type { AiRunRecord, AiTaskHost } from '@/features/ai-task/types'
import { ChatView, type ChatViewHost } from '@/features/ai-task/ui/chat/ChatView'
import { fakeConversation, type FakeAcpClient } from './fakeAcpClient'

/** The entries of the menu that was opened last. */
const mockMenu = new Map<string, () => void>()

jest.mock('obsidian', () => {
  Object.assign(HTMLElement.prototype, {
    toggle(this: HTMLElement, isShown: boolean) {
      this.hidden = !isShown
    },
    hasClass(this: HTMLElement, name: string) {
      return this.classList.contains(name)
    },
    getText(this: HTMLElement) {
      return this.textContent ?? ''
    },
    scrollIntoView: () => undefined,
  })
  class ItemView {
    readonly containerEl = document.body.createDiv()
    readonly contentEl = this.containerEl.createDiv()
    addChild = <T>(child: T): T => child
    removeChild = <T>(child: T): T => child
    register = (): void => undefined
    registerEvent = (): void => undefined
    registerDomEvent = (): void => undefined
  }
  class Menu {
    constructor() {
      mockMenu.clear()
    }
    addItem(fill: (item: unknown) => void): this {
      let title = ''
      const item = {
        setTitle: (text: string) => ((title = text), item),
        setIcon: () => item,
        setChecked: () => item,
        setIsLabel: () => item,
        onClick: (press: () => void) => (mockMenu.set(title, press), item),
      }
      fill(item)
      return this
    }
    addSeparator = (): this => this
    showAtPosition = (): this => this
  }
  return {
    ...jest.requireActual<Record<string, unknown>>('../../../../__mocks__/obsidian.js'),
    ItemView,
    Menu,
    MarkdownRenderer: { render: () => Promise.resolve() },
    debounce: (run: () => void) => run,
  }
})
jest.mock('@/features/ai-task/ui/chat/ChatList', () => ({
  ChatList: class {
    el = { isShown: () => false }
    render = (): void => undefined
    refresh = (): Promise<void> => Promise.resolve()
    destroy = (): void => undefined
  },
}))

const settle = (): Promise<void> => jest.advanceTimersByTimeAsync(400).then(() => undefined)

let made = 0
const runs = new Map<string, { record: AiRunRecord; chat: ChatConversation }>()
const listeners = new Set<(record: AiRunRecord, change: string) => void>()
/** Has the one past chat. */
const history = {
  refresh: () => Promise.resolve(),
  page: () => Promise.resolve({ items: [{ host: 'claude', id: 'session of past', cwd: '/vault', title: 'Of last week' }] }),
  canResume: () => Promise.resolve(true),
}
const manager = {
  getRuns: () => Array.from(runs.values(), ({ record }) => record),
  getRun: (id: string) => runs.get(id)?.record,
  getConversation: (id: string) => runs.get(id)?.chat,
  getChatThreads: () => ({ list: () => [{ id: 'past', host: 'claude', sessionId: 'session of past', name: 'Of last week' }], find: () => undefined }),
  getSessionHistory: () => ({ folder: '/vault', history }),
  readPastChat: () => Promise.resolve(null),
  viewConversation: () => fakeConversation({ sessionId: 'session of past' }).chat,
  closeViewedConversation: () => undefined,
  readInstructions: () => Promise.resolve(),
  supportsShellSessions: () => false,
  settleShellSessionSupport: () => Promise.resolve(),
  onChange: (listener: (record: AiRunRecord, change: string) => void) => (listeners.add(listener), () => listeners.delete(listener)),
  startAgentSession: ({ host, prompt, project, bot }: { host: AiTaskHost; prompt: string; project?: string; bot?: string }) => {
    made += 1
    const id = `test-${tests}/run-${made}`
    const setUp = (client: FakeAcpClient): void => void (client.newSession = () => Promise.resolve(`session of ${id}`))
    const { chat } = fakeConversation({ host, setUp })
    const record: AiRunRecord = { id, host, mode: 'chat', status: 'running', taskPath: '', taskName: '', events: [], startedAt: made, origin: { project, bot } }
    runs.set(id, { record, chat })
    chat.start(prompt ? { text: prompt, attachments: [] } : undefined)
    return Promise.resolve(record)
  },
  stopRun: (id: string) => {
    const run = runs.get(id)
    if (!run) return
    run.record.status = 'stopped'
    run.chat.end()
    runs.delete(id)
    listeners.forEach((listener) => listener(run.record, 'updated'))
  },
}

const stored = new Map<string, unknown>()
const app = {
  vault: { adapter: {} },
  metadataCache: { on: () => ({}) },
  workspace: { on: () => ({}), offref: () => undefined, getMostRecentLeaf: () => null, iterateAllLeaves: () => undefined },
  loadLocalStorage: (key: string) => stored.get(key) ?? null,
  saveLocalStorage: (key: string, value: unknown) => void stored.set(key, value),
} as unknown as App

const host = {
  app,
  recordsFolder: () => 'TaskChute/Log',
  manager: () => manager as unknown as AiTaskManager,
  settings: () => ({ aiTaskEnabledHosts: ['claude', 'codex'], aiTaskDefaultHost: 'claude' }),
  stop: (record: AiRunRecord) => Promise.resolve(manager.stopRun(record.id)),
  projects: () => [],
  projectName: () => undefined,
} as unknown as ChatViewHost

/** What was written with a Bot outlives its pane, and so the test: no Bot and no run of another test comes again. */
let tests = 0
let bots = 0
const newBot = (): string => `Bots/Bot ${(bots += 1)}`

const open = new Set<Pane>()

/** The chats of a Bot in the middle, or with no Bot those on the right. */
class Pane {
  readonly view: ChatView

  constructor(private readonly room?: string) {
    this.view = new ChatView({ app } as unknown as WorkspaceLeaf, host, room === undefined ? undefined : { id: room, room })
    open.add(this)
    void this.view.onOpen()
  }

  /** As when another Bot is looked at, or the screen is closed. */
  async close(): Promise<void> {
    open.delete(this)
    await this.view.onClose()
    this.view.containerEl.remove()
  }

  async newChat(project?: string): Promise<void> {
    this.view.openNew({ project })
    await settle()
    const before = this.input?.value ?? ''
    this.write(before + 'x')
    this.write(before)
    await settle()
  }

  async press(selector: string, at = 0): Promise<void> {
    if (selector === TALK) {
      this.view.openNew({ bot: this.room })
      await settle()
      return
    }
    const el = this.view.contentEl.querySelectorAll<HTMLElement>(selector)[at]
    if (!el) throw new Error(`No ${selector} on screen`)
    el.click()
    if (selector === PLUS) mockMenu.get('Claude')!()
    if (selector === CLOSE_TAB) {
      await settle()
      Array.from(document.querySelectorAll<HTMLButtonElement>('.taskchute-confirm-modal button')).find(b => b.textContent === 'Close')?.click()
    }
    await settle()
  }

  get tabs(): string[] {
    return Array.from(this.view.contentEl.querySelectorAll('.ai-chat__tab-name'), (el) => el.textContent ?? '')
  }

  get input(): HTMLTextAreaElement | null {
    return this.view.contentEl.querySelector('.ai-chat__input')
  }

  get images(): (string | null)[] {
    return Array.from(this.view.contentEl.querySelectorAll('.ai-chat__attachment.is-image img'), (el) => el.getAttribute('alt'))
  }

  write(text: string): void {
    if (!this.input) throw new Error('No chat on screen')
    this.input.value = text
    this.input.dispatchEvent(new Event('input'))
  }

  /** Of the AIs under the input. */
  async pick(ai: string): Promise<void> {
    await this.press('.ai-chat-model-picker__trigger')
    const dialog = document.querySelector('.ai-chat-model-picker')
    const host = dialog?.querySelector<HTMLButtonElement>(`[data-host][aria-label="${ai}"]`)
    if (!host) throw new Error(`No ${ai} in the picker`)
    host.click()
    const apply = dialog?.querySelector<HTMLButtonElement>('.mod-cta')
    if (!apply) throw new Error('No Apply button')
    apply.click()
    await settle()
  }

  async paste(name: string): Promise<void> {
    const file = { name, type: 'image/png', size: 3, arrayBuffer: () => Promise.resolve(new Uint8Array([1, 2, 3]).buffer) }
    this.input?.dispatchEvent(Object.assign(new Event('paste'), { clipboardData: { files: [file] } }))
    await settle()
  }

  async send(text: string): Promise<void> {
    this.write(text)
    this.input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    await settle()
  }
}

const TALK = 'start ordinary Bot chat'
const PLUS = '[data-focus="new"]'
const TAB = '.ai-chat__tab-open'
const CLOSE_TAB = '.ai-chat__tab-close'

/** With a new chat that nothing was sent in. */
async function openBot(room: string): Promise<Pane> {
  const pane = new Pane(room)
  await settle()
  await pane.press(TALK)
  return pane
}

const live = (): string[] => manager.getRuns().filter(({ status }) => status === 'running').map(({ id }) => id.split('/')[1])

beforeEach(() => {
  jest.useFakeTimers()
  tests += 1
  made = 0
  runs.clear()
  listeners.clear()
  stored.clear()
  // The row of tabs draws nothing where it has no room.
  jest.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(2000)
  window.ResizeObserver = class {
    observe = (): void => undefined
    unobserve = (): void => undefined
    disconnect = (): void => undefined
  }
})

afterEach(async () => {
  for (const pane of open) await pane.close()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

describe('a new chat on the right, while something is half written to a Bot', () => {
  test('leaves the text and the picture written to a Bot that is not looked at', async () => {
    const [a, b] = [newBot(), newBot()]
    const before = await openBot(a)
    before.write('half for A')
    await before.paste('plan.png')
    await before.close()
    const other = await openBot(b)
    const right = new Pane()
    await right.newChat()
    expect(right.input?.value).toBe('')
    expect(other.input?.value).toBe('')
    await other.close()

    const after = new Pane(a)
    await settle()
    expect(after.input?.value).toBe('half for A')
    expect(after.images).toEqual(['plan.png'])
  })

  test('leaves a picture that nothing was written to', async () => {
    const a = newBot()
    const before = await openBot(a)
    await before.paste('plan.png')
    await before.close()
    await new Pane().newChat()

    const after = new Pane(a)
    await settle()
    expect(after.images).toEqual(['plan.png'])
  })

  test('leaves what was written in another tab of the Bot on screen', async () => {
    const bot = await openBot(newBot())
    await bot.send('How are things?')
    await bot.press(PLUS)
    bot.write('half in the second')
    await bot.press(TAB, 1)
    expect(bot.input?.value).toBe('')
    await new Pane().newChat()

    expect(bot.tabs).toEqual(['Home chat', 'How are things?', 'New chat'])
    await bot.press(TAB, 2)
    expect(bot.input?.value).toBe('half in the second')
  })

  test('leaves it also when chats about one project after another are started there', async () => {
    const a = newBot()
    const before = await openBot(a)
    before.write('half for A')
    await before.close()
    const right = new Pane()
    await right.newChat()
    await right.newChat('Projects/Course site.md')
    // The empty one on the right was left for the next.
    expect(live()).toEqual(['run-1', 'run-3'])

    const after = new Pane(a)
    await settle()
    expect(after.input?.value).toBe('half for A')
  })
})

describe('a new chat with another Bot', () => {
  test('leaves what was written to the first one', async () => {
    const a = newBot()
    const before = await openBot(a)
    before.write('half for A')
    await before.close()
    const other = await openBot(newBot())
    expect(other.input?.value).toBe('')
    await other.close()

    const after = new Pane(a)
    await settle()
    expect(after.input?.value).toBe('half for A')
  })

  test('leaves what is being written on the right', async () => {
    const right = new Pane()
    await right.newChat()
    right.write('half on the right')
    const bot = await openBot(newBot())
    expect(right.input?.value).toBe('half on the right')
    expect(bot.input?.value).toBe('')
  })
})

describe('a Bot that is made, with a chat that begins by itself', () => {
  async function madeBot(room: string): Promise<Pane> {
    const pane = new Pane(room)
    pane.view.openNew({ bot: room, send: 'Settle your role' })
    await settle()
    return pane
  }

  test('leaves what was written to another one, and keeps what is written to it', async () => {
    const [a, b] = [newBot(), newBot()]
    const before = await openBot(a)
    before.write('half for A')
    await before.paste('plan.png')
    await before.close()
    const made = await madeBot(b)
    expect(made.tabs).toEqual(['Home chat', 'Settle your role'])
    expect(made.input?.value).toBe('')
    made.write('half for B')
    await made.paste('role.png')
    await made.close()
    await new Pane().newChat()

    expect(await draftsWith(a)).toEqual([['half for A', ['plan.png']]])
    expect(await draftsWith(b)).toEqual([['half for B', ['role.png']]])
  })

  test('stops the empty chat of another one', async () => {
    await (await openBot(newBot())).close()
    await madeBot(newBot())
    expect(live()).toEqual(['run-2'])
  })
})

describe('what is being written goes along', () => {
  test('switching AI with a Bot draft never overwrites a sibling draft for that AI', async () => {
    const bot = await openBot(newBot())
    bot.write('first')
    await bot.press(PLUS)
    await bot.pick('Codex')
    bot.write('second')
    await settle()
    await bot.pick('Claude')
    expect(bot.input?.value).toBe('second')
    expect(bot.tabs).toHaveLength(3)
    await bot.press(TAB, 1)
    expect(bot.input?.value).toBe('first')
  })

  test('changing AI before typing in a Bot tab leaves its image in just that tab and starts nothing', async () => {
    const bot = new Pane(newBot())
    await settle()
    await bot.press(PLUS)
    await bot.paste('plan.png')
    await bot.pick('Codex')
    expect(live()).toEqual([])
    expect(bot.tabs).toEqual(['Home chat', 'New chat'])
    expect(bot.images).toEqual(['plan.png'])
    await bot.press(TAB, 0)
    expect(bot.images).toEqual([])
    await bot.press(TAB, 1)
    await bot.send('read this')
    expect(manager.getRuns().map((run) => run.host)).toEqual(['codex'])
  })

  test('from the chat on the right to the next one there', async () => {
    const right = new Pane()
    await right.newChat()
    right.write('half on the right')
    await right.newChat('Projects/Course site.md')
    expect(right.input?.value).toBe('half on the right')
    expect(live()).toEqual(['run-2'])
  })

  test('to the other AI that is picked for a Bot, and is not kept twice', async () => {
    const bot = await openBot(newBot())
    bot.write('half for the bot')
    await bot.pick('Codex')
    expect(bot.input?.value).toBe('half for the bot')
    expect(bot.tabs).toEqual(['Home chat', 'New chat'])
    expect(live()).toEqual(['run-2'])
  })

  test('the sidebar starts writing while the Bot waits for the empty chat', async () => {
    const room = newBot()
    const bot = await openBot(room)
    const right = new Pane()
    await settle()
    right.view.openNew({ bot: room })
    await settle()
    await right.pick('Codex')
    right.write('x')
    right.write('')
    await settle()
    bot.write('middle')
    await slowly('readInstructions', async () => {
      await bot.pick('Codex')
      expect(live()).toEqual(['run-1', 'run-2'])
      right.write('sidebar')
      await right.paste('right.png')
    })
    expect(live()).toEqual(['run-2', 'run-3'])
    expect([right.input?.value, right.images]).toEqual(['sidebar', ['right.png']])
    expect([bot.input?.value, bot.images]).toEqual(['middle', []])
  })

  test.each(['was closed meanwhile', 'was on screen all the time'])('back and forth between two empty chats with a Bot that %s, once', async (where) => {
    const room = newBot()
    let bot = await openBot(room)
    bot.write('half for the bot')
    await bot.paste('plan.png')
    if (where === 'was closed meanwhile') await bot.close()
    const right = new Pane()
    await settle()
    right.view.openNew({ bot: room })
    await settle()
    await right.pick('Codex')
    right.write('x')
    right.write('')
    await settle()
    if (where === 'was closed meanwhile') {
      bot = new Pane(room)
      await settle()
    }
    for (const ai of ['Codex', 'Claude', 'Codex']) {
      await bot.pick(ai)
      expect([ai, bot.input?.value, bot.images]).toEqual([ai, 'half for the bot', ['plan.png']])
    }
    expect(live()).toEqual(['run-1', 'run-2'])
  })
})

/** Holds back what the other chat waits for before it is on screen, until `during` is over. */
async function slowly(what: 'readInstructions' | 'startAgentSession', during: () => Promise<void>): Promise<void> {
  let go = (): void => undefined
  const gate = new Promise<void>((done) => (go = done))
  const { readInstructions, startAgentSession } = manager
  const { canResume } = history
  history.canResume = () => gate.then(() => true)
  if (what === 'readInstructions') manager.readInstructions = () => gate
  else manager.startAgentSession = (options) => gate.then(() => startAgentSession(options))
  try {
    await during()
    go()
    await settle()
  } finally {
    Object.assign(manager, { readInstructions, startAgentSession })
    history.canResume = canResume
  }
}

/** What is half written in the chats with the Bot, one tab after another, once its screen is opened again. */
async function draftsWith(room: string): Promise<[string | undefined, (string | null)[]][]> {
  for (const pane of open) await pane.close()
  const pane = new Pane(room)
  await settle()
  const found: [string | undefined, (string | null)[]][] = []
  // A missing run selects a neighbour. Count each resulting tab once, including the home.
  const seen = new Set<string>()
  for (const tab of Array.from(pane.view.contentEl.querySelectorAll<HTMLElement>('.ai-chat__tab'))) {
    const id = tab.dataset['chat']
    const current = Array.from(pane.view.contentEl.querySelectorAll<HTMLElement>('.ai-chat__tab')).find(el => el.dataset['chat'] === id)
    current?.querySelector<HTMLElement>(TAB)?.click()
    await settle()
    const shown = pane.view.contentEl.querySelector<HTMLElement>('.ai-chat__tab.is-active')?.dataset['chat']
    if (!shown || seen.has(shown)) continue
    seen.add(shown)
    if (pane.input?.value || pane.images.length > 0) found.push([pane.input?.value, pane.images])
  }
  return found
}

describe.each([
  ['goes back to an empty chat with the other AI', 'readInstructions'],
  ['starts one with the other AI', 'startAgentSession'],
] as const)('while a Bot %s, what is written stays once', (_what, slow) => {
  /** With something written, and the other AI not picked yet. */
  async function halfWritten(): Promise<[string, Pane]> {
    const room = newBot()
    const bot = await openBot(room)
    if (slow === 'readInstructions') {
      const right = new Pane()
      await settle()
      right.view.openNew({ bot: room })
      await settle()
      bot.write('half')
      await right.pick('Codex')
      right.write('x')
      right.write('')
      await settle()
    }
    bot.write('half')
    await bot.paste('plan.png')
    return [room, bot]
  }

  test.each<[string, (bot: Pane) => Promise<void>, string, string[]]>([
    [
      'when more is written and pasted',
      async (bot) => {
        bot.write('half and more')
        await bot.paste('late.png')
      },
      'half and more',
      ['plan.png', 'late.png'],
    ],
    ['when the screen is closed', (bot) => bot.close(), 'half', ['plan.png']],
    [
      'when more is written and the screen is closed',
      async (bot) => {
        bot.write('half and more')
        await bot.close()
      },
      'half and more',
      ['plan.png'],
    ],
    ['when the same AI is picked again', (bot) => bot.pick('Codex'), 'half', ['plan.png']],
    ['when a new chat is asked for', async (bot) => {
      await bot.press(PLUS)
      expect([bot.input?.value, bot.images]).toEqual(['', []])
      await bot.press(TAB, 1)
    }, 'half', ['plan.png']],
    ['when its own tab is pressed', (bot) => bot.press(TAB, 1), 'half', ['plan.png']],
  ])('%s', async (_when, act, text, images) => {
    const [room, bot] = await halfWritten()
    await slowly(slow, async () => {
      await bot.pick('Codex')
      await act(bot)
    })
    if (open.has(bot)) expect([bot.input?.value, bot.images]).toEqual([text, images])
    expect(await draftsWith(room)).toEqual([[text, images]])
  })
})

describe('what is written to a Bot stays when a past chat is pressed, and the empty one with the other AI ends before it opens', () => {
  test.each<[string, (bot: Pane, right: Pane) => Promise<void>]>([
    ['with ×', (bot) => bot.press(CLOSE_TAB, 2)],
    ['by a new chat about a project on the right', (_bot, right) => right.newChat('Projects/Course site.md')],
  ])('%s', async (_how, end) => {
    const room = newBot()
    stored.set('taskchute-plus.bot-chat-tabs.v1', { [room]: { ids: ['', 'past'], active: '' } })
    const bot = await openBot(room)
    const right = new Pane()
    await settle()
    right.view.openNew({ bot: room })
    await settle()
    await right.pick('Codex')
    right.write('x')
    right.write('')
    await settle()
    await bot.pick('Codex')
    await bot.pick('Claude')
    bot.write('half')
    await bot.paste('plan.png')
    expect(bot.tabs).toEqual(['Home chat', 'Of last week', 'New chat', 'New chat'])
    await slowly('readInstructions', async () => {
      await bot.pick('Codex')
      await bot.press(TAB, 1)
      await end(bot, right)
      expect(live()).not.toContain('run-2')
    })
    expect(await draftsWith(room)).toEqual([['half', ['plan.png']]])
  })
})

describe('what is half written in a tab on the right is there when the tab is opened again', () => {
  const RIGHT_TAB = '.ai-chat__open-tab-button'

  async function twoTabs(): Promise<Pane> {
    const right = new Pane()
    await right.newChat()
    await right.send('How are things?')
    await right.newChat()
    right.write('half on the right')
    await right.paste('plan.png')
    return right
  }

  async function draftsOnRight(right: Pane): Promise<unknown[]> {
    const found: unknown[] = []
    for (const at of [0, 1]) {
      await right.press(RIGHT_TAB, at)
      found.push([right.input?.value, right.images])
    }
    return found
  }

  test('after a new chat with a Bot', async () => {
    const right = await twoTabs()
    await right.press(RIGHT_TAB, 0)
    await openBot(newBot())
    expect(await draftsOnRight(right)).toEqual([
      ['', []],
      ['half on the right', ['plan.png']],
    ])
  })

  test('when it was left while the other AI started', async () => {
    const right = await twoTabs()
    await slowly('startAgentSession', async () => {
      await right.pick('Codex')
      right.write('half and more')
      await right.press(RIGHT_TAB, 0)
    })
    expect(right.input?.value).toBe('')
    expect(await draftsOnRight(right)).toEqual([
      ['', []],
      ['half and more', ['plan.png']],
    ])
    expect(live()).toEqual(['run-1', 'run-2'])
  })
})

test('the AI picked on the right for a chat with a Bot leaves what was written in its tab', async () => {
  const a = newBot()
  const before = await openBot(a)
  before.write('half for A')
  await before.close()
  const right = new Pane()
  await settle()
  right.view.openNew({ bot: a })
  await settle()
  expect(right.input?.value).toBe('')
  await right.pick('Codex')

  const after = new Pane(a)
  await settle()
  expect(after.input?.value).toBe('half for A')
})

describe('an empty chat with a Bot is stopped by a new one on the right', () => {
  test.each([
    ['when nothing was written in it', async () => undefined],
    ['when only spaces and line breaks were written in it', async (pane: Pane) => pane.write(' \n ')],
    [
      'when what was written was deleted again',
      async (pane: Pane, room: string) => {
        pane.write('half')
        await pane.close()
        const again = new Pane(room)
        await settle()
        expect(again.input?.value).toBe('half')
        again.write('')
        await again.close()
      },
    ],
  ])('%s', async (_when, act) => {
    const room = newBot()
    const pane = await openBot(room)
    await act(pane, room)
    if (open.has(pane)) await pane.close()
    await new Pane().newChat()
    expect(live()).toEqual(['run-2'])
  })
})

test('a chat with a Bot that was closed with × or sent to holds nothing back, and what was written in it is in the next one', async () => {
  const bot = await openBot(newBot())
  bot.write('half')
  await bot.press(CLOSE_TAB)
  expect(live()).toEqual([])
  await bot.press(TALK)
  expect(bot.input?.value).toBe('half')
  await bot.send('How are things?')
  // An empty one after it.
  await bot.press(PLUS)
  await bot.press(TAB, 1)
  await new Pane().newChat()
  expect(live()).toEqual(['run-2', 'run-3'])
})

test('what is being written in Home goes along to the other AI and stays in one Home tab', async () => {
  const bot = new Pane(newBot())
  await settle()
  bot.write('half in home')
  await settle()
  await bot.pick('Codex')
  expect(bot.input?.value).toBe('half in home')
  expect(bot.tabs).toEqual(['Home chat'])
  expect(live()).toEqual(['run-2'])
})
