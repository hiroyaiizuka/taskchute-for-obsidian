/** What a chat in which something was sent shows once Obsidian was opened again: what its AI has kept of it, and what waits here. */
import { TFile } from 'obsidian'
import type { SessionUpdate } from '@agentclientprotocol/sdk'
import { AgentSessionHistory } from '@/features/ai-task/sessions/AgentSessionHistory'
import { claudeUpdates } from '@/features/ai-task/sessions/claudeConversation'
import { codexUpdates } from '@/features/ai-task/sessions/codexConversation'
import { reopenedItems } from '@/features/ai-task/chat/reopenedItems'
import type { ChatItem } from '@/features/ai-task/chat/ChatTranscript'
import { ChatView } from '@/features/ai-task/ui/chat/ChatView'
import { BotView } from '@/features/bot/ui/BotView'
import { projectConversation } from '@/features/coordinator/projectConversation'
import type { TaskChutePluginLike } from '@/types'
import * as modal from '@/ui/modals/ConfirmModal'
import { AgentProcess, World, type Leave } from '@tests/features/ai-task/chatTabs/chatTabsWorld'
import { FakeAcpClient } from '@tests/features/ai-task/chat/fakeAcpClient'
import { BotVault } from '@tests/features/bot/botVault'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeObsidian')>('@tests/features/ai-task/chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@/features/project/ui/ProjectView', () => ({
  ProjectView: class {
    containerEl = createDiv('project-screen-frame')
    load() {}
    unload() {}
    onOpen() { return Promise.resolve() }
    onClose() { return Promise.resolve() }
    show() { return Promise.resolve() }
    onAiTaskSettingsChanged() {}
  },
}))

type Line = Record<string, unknown>
/** `behind` is work that goes on behind the conversation. */
type Said = readonly ['user' | 'reply' | 'tool' | 'behind' | 'plan' | 'not known', string]
type Host = 'claude' | 'codex'
const CWD = '/vault'
const PROJECT = 'Projects/Plan.md'
const TABS = 'taskchute-plus.right-chat-tabs.v1'

function updatesOf(host: Host, said: readonly Said[], from = 0): SessionUpdate[] {
  if (host === 'codex') {
    const item = (facts: Line): Line => ({ type: 'event_msg', payload: { type: 'item_completed', item: facts } })
    return codexUpdates([{ type: 'session_meta', payload: { history_mode: 'paginated' } }, ...said.map(([kind, text], index) => {
      const id = `i${from + index}`
      if (kind === 'user') return item({ type: 'UserMessage', id, content: [{ type: 'text', text }] })
      if (kind === 'reply') return item({ type: 'AgentMessage', id, content: [{ type: 'Text', text }] })
      if (kind === 'not known') return item({ type: 'Later', id, text })
      return item({ type: 'CommandExecution', id, status: 'completed', command: [], parsed_cmd: [{ type: 'unknown', cmd: text }] })
    })] as never)
  }
  const lines = said.flatMap(([kind, text], index): Line[] => {
    const id = `t${from + index}`
    if (kind === 'user') return [{ type: 'user', message: { role: 'user', content: text } }]
    if (kind === 'reply') return [{ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } }]
    if (kind === 'not known') return [{ type: 'later', message: text }]
    if (kind === 'plan') return [
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'TodoWrite', input: { todos: [{ content: text, status: 'pending' }] } }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'done' }] } },
    ]
    return [
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: text, ...(kind === 'behind' && { run_in_background: true }) } }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'done' }] } },
    ]
  })
  return claudeUpdates(lines.map((line, index) => ({ uuid: `l${index}`, parentUuid: index ? `l${index - 1}` : null, ...line })), CWD) ?? []
}

/** What the AI has on the disk of each conversation. */
let files: Record<string, Said[]>
/** How its file is read now. */
let disk: 'read' | 'unreadable' | 'gone' | 'not listed' | 'not known'
let reading: Promise<void> | undefined
let world: World
const pass = (ms = 600) => world.pass(ms)

beforeEach(() => {
  jest.useFakeTimers()
  files = {}
  disk = 'read'
  reading = undefined
  Object.assign(Element.prototype, { removeClasses(this: Element, names: string[]) { this.classList.remove(...names) } })
  const inside = World.prototype as unknown as { sourceOf(host: string): { listFiles(fs: unknown): Promise<unknown[]> } }
  const { sourceOf } = inside
  jest.spyOn(inside, 'sourceOf').mockImplementation(function (this: World, host) {
    const source = sourceOf.call(this, host)
    return {
      ...source,
      listFiles: async (fs: unknown) => (disk === 'not listed' ? [] : source.listFiles(fs)),
      conversationUpdates: async (_fs: unknown, { id }: { id: string }) => {
        await reading
        if (disk === 'gone') throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        if (disk === 'unreadable') throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
        return disk === 'read' && files[id] ? updatesOf(host as Host, files[id]) : null
      },
    } as never
  })
  jest.spyOn(AgentProcess.prototype, 'resumeSession').mockImplementation(function (this: AgentProcess, id) {
    this.session = world.sessions.get(id)
    for (const update of updatesOf(this.host as Host, files[id].filter(([kind]) => kind !== 'not known'))) this.events.onUpdate(update)
    return FakeAcpClient.prototype.resumeSession.call(this, id)
  })
  world = new World()
})

afterEach(async () => {
  await screen?.close?.()
  screen = undefined
  while (world.panes.length) world.closePane()
  world.turnOff()
  World.leave = 'handled'
  jest.restoreAllMocks()
  jest.useRealTimers()
  document.body.empty()
})

interface Screen { root(): HTMLElement; close?(): Promise<void> }
let screen: Screen | undefined

const PLACES = ['a tab of a Bot', 'the Home of a Bot', 'the right sidebar', 'a project chat on the right', 'the coordinator of a project'] as const
type Place = typeof PLACES[number]
/** The chat each of them goes on with; Home starts its own. */
const IDS: Record<Place, string> = {
  'a tab of a Bot': 'past-bot', 'the Home of a Bot': 'new-1', 'the right sidebar': 'past-a', 'a project chat on the right': 'past-b', 'the coordinator of a project': 'past-c',
}

/** The middle of the screen of a project, with the real conversation in it. */
async function openCoordinator(): Promise<Screen> {
  const vault = new BotVault()
  const { app } = vault
  vault.add(PROJECT, '')
  const { loadLocalStorage, saveLocalStorage } = world['app']
  Object.assign(app, {
    workspace: { onLayoutReady: jest.fn(), requestSaveLayout: jest.fn() },
    metadataCache: { on: jest.fn(), getFileCache: () => ({ frontmatter: {} }) },
    loadLocalStorage, saveLocalStorage,
  })
  app.vault.getFileByPath = (path) => {
    const file = app.vault.getAbstractFileByPath(path)
    return file instanceof TFile ? file : null
  }
  const inner = world.manager!['deps'].app as unknown as { vault: Record<string, unknown> }
  inner.vault['getAbstractFileByPath'] = (path: string) => app.vault.getAbstractFileByPath(path)
  const plugin = {
    app, aiTaskManager: world.manager, licenseManager: { isActive: () => true },
    settings: { aiTaskEnabled: true, pinnedProjects: [], aiTaskDefaultHost: 'claude', aiTaskEnabledHosts: ['claude', 'codex'] },
    pathManager: { ...vault.paths, getProjectFolderPath: () => 'Projects', getAiLogsPath: () => 'AI/Logs', getAiLogsMonthPath: () => 'AI/Logs/month' },
  } as unknown as TaskChutePluginLike
  const service = { store: { loaded: true, bots: [], waiting: () => 0, onChange: () => () => undefined }, runner: { waitingCount: () => 0 }, chats: { canOpen: true } }
  const view = new BotView({ app } as never, plugin, service as never, jest.fn(), (selection) => projectConversation(plugin, selection, jest.fn()),
    (leaf, thread) => Object.assign(new ChatView(leaf, { ...world['host'](), app }, undefined, thread), { load: jest.fn() }))
  view.registerInterval = jest.fn()
  await view.onOpen()
  view.contentEl.querySelector<HTMLElement>(`[data-project="${PROJECT}"] .bot-view__open`)!.click()
  await pass()
  return { root: () => view.contentEl.querySelector<HTMLElement>('.project-conversation')!, close: () => view.onClose() }
}

async function show(place: Place): Promise<Screen> {
  if (place === 'the coordinator of a project') return (screen = await openCoordinator())
  world.openPane(place.endsWith('of a Bot'))
  await pass()
  return (screen = { root: () => world.pane!.el.querySelector<HTMLElement>('.ai-chat__chat')! })
}

/** What was said in it before this window. */
const BEFORE: Said[] = [['user', 'Earlier question'], ['reply', 'Earlier answer.']]

function prepare(place: Place, host: Host = 'claude', before = BEFORE): string {
  const id = IDS[place]
  if (place === 'the Home of a Bot') {
    files[id] = []
    return id
  }
  files[id] = [...before]
  world.sessions.set(id, { id, host, said: [{ by: 'user', text: 'Earlier question' }], at: Date.now() - 1e6, cwd: CWD })
  const threads = world.manager!.getChatThreads()!
  const storage = world['storage']
  if (place === 'a tab of a Bot') {
    threads.keep({ ...threads.find('claude', id)!, host })
    world.reopenBotThread()
  }
  if (place === 'the right sidebar') storage.set(TABS, { ids: [`${host}:${id}`], active: `${host}:${id}` })
  if (place === 'a project chat on the right') storage.set(TABS, { ids: [`${host}:${id}`], active: `${host}:${id}` })
  if (place === 'the coordinator of a project') {
    threads.keep({ id: 'ai-run-2-1', project: PROJECT, role: 'coordinator', name: 'hub', startedAt: Date.now(), host, sessionId: id })
    storage.set('taskchute-plus.project-chat-ids', [{ path: PROJECT, id: 'ai-run-2-1', host, subjectId: 'subject-1', sessionId: id }])
  }
  return id
}

const words = (el: Element) => (el.textContent ?? '').replace(/\s+/gu, ' ').trim()
const items = () => screen!.root().querySelector<HTMLElement>('.ai-chat__items')!
/** In their order; what is folded into the work is left out. */
const lines = () => Array.from(items().querySelectorAll('.ai-chat__reply, .ai-chat__user-text'))
  .filter((el) => !el.closest('details, .ai-chat__work')).map(words).filter(Boolean)
const count = (text: string) => lines().filter((line) => line === text).length
const box = () => screen!.root().querySelector<HTMLTextAreaElement>('textarea')!
const queued = () => Array.from(screen!.root().querySelectorAll('.ai-chat__queued'), words)
const given = () => world.processes.flatMap(({ messages }) => messages)

function write(text: string): void {
  box().value = text
  box().dispatchEvent(new Event('input', { bubbles: true }))
}
async function send(text: string): Promise<void> {
  write(text)
  box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  await pass()
}

/** The AI says it on screen and, unless it is cut off first, in its file. */
async function says(id: string, said: Said[], isKept = true): Promise<void> {
  const agent = world.processes[world.processes.length - 1]
  const from = files[id].length
  if (isKept) files[id].push(...said)
  for (const update of updatesOf(agent.host as Host, said, from + 1000)) agent.events.onUpdate(update)
  await pass(100)
}
async function ends(): Promise<void> {
  const agent = world.processes[world.processes.length - 1]
  agent.isWorking = false
  agent.finish()
  await pass()
}

const TURN: Said[] = [['behind', 'make'], ['reply', 'The test failed.'], ['tool', 'ls'], ['reply', 'The build is done.']]
const LATER: Said[] = [['tool', 'cat made'], ['reply', 'The work behind is over.']]

/** Obsidian is opened again. */
async function reopen(place: Place, leave: Leave = 'handled'): Promise<void> {
  World.leave = leave
  const old = screen
  // The tabs that were closed are only known for as long as the window is there.
  for (const { view } of world.panes) Object.assign(view, { closed: new Set() })
  world.reload()
  // Of a window that is gone nothing is saved any more.
  await old?.close?.()
  if (place === 'the coordinator of a project') await show(place)
  await pass()
}

/** A chat gone on with in the window: its turn ended, and something was said after it. */
async function goneOn(place: Place, host: Host = 'claude', before = BEFORE): Promise<string> {
  const id = prepare(place, host, before)
  await show(place)
  await send('Go on')
  files[id].push(['user', 'Go on'])
  await says(id, TURN)
  await ends()
  await says(id, LATER)
  return id
}

describe.each(PLACES)('a chat in which something was sent, in %s', (place) => {
  const before = place === 'the Home of a Bot' ? [] : ['Earlier question', 'Earlier answer.']
  const all = [...before, 'Go on', 'The test failed.', 'The build is done.', 'The work behind is over.']

  test('shows all that its AI kept of it when Obsidian is opened again, without starting the AI', async () => {
    await goneOn(place)
    const started = world.processes.length
    const sent = given()
    await reopen(place)
    expect(lines()).toEqual(all)
    expect(world.processes).toHaveLength(started)
    expect(given()).toEqual(sent)
  })

  test('shows it once more when Obsidian is opened yet again', async () => {
    await goneOn(place)
    await reopen(place)
    await reopen(place)
    expect(lines()).toEqual(all)
  })

  test('shows each reply once after it was gone on with', async () => {
    const id = await goneOn(place)
    await reopen(place)
    await send('And then?')
    files[id].push(['user', 'And then?'])
    await says(id, [['reply', 'That was all.']])
    await ends()
    expect(lines()).toEqual([...all, 'And then?', 'That was all.'])
    expect(given().filter((text) => text === 'And then?')).toHaveLength(1)
    await reopen(place)
    expect(lines()).toEqual([...all, 'And then?', 'That was all.'])
  })

  test.each(['unreadable', 'gone', 'not listed', 'not known'] as const)('keeps what was on screen when its file is %s', async (is) => {
    await goneOn(place)
    disk = is
    await reopen(place)
    expect(count('Go on')).toBe(1)
    expect(count('The build is done.')).toBe(1)
  })

  test('keeps what was on screen while its file is read, and does not draw it again', async () => {
    await goneOn(place)
    let done!: () => void
    reading = new Promise((resolve) => (done = resolve))
    await reopen(place)
    expect(count('The build is done.')).toBe(1)
    const reply = Array.from(items().querySelectorAll('.ai-chat__reply')).find((el) => words(el) === 'The build is done.')
    done()
    await pass()
    expect(lines()).toEqual(all)
    expect(reply?.isConnected).toBe(true)
  })

  test('keeps what was being written', async () => {
    await goneOn(place)
    write('Not sent yet')
    await pass()
    await reopen(place)
    expect(box().value).toBe('Not sent yet')
    expect(lines()).toEqual(all)
    expect(given()).not.toContain('Not sent yet')
  })
})

describe.each(PLACES)('a reply in the middle of which the plan changed, in %s', (place) => {
  const times = (text: string) => words(items()).split(text).length - 1

  test('is there once, before its file is read and after it', async () => {
    const id = prepare(place)
    await show(place)
    await send('Go on')
    files[id].push(['user', 'Go on'])
    await says(id, [['reply', 'I look at the tests first. '], ['plan', 'Tests'], ['reply', 'Two of them fail. '], ['plan', 'Fix'], ['reply', 'Both are fixed now.']])
    await ends()
    let done!: () => void
    reading = new Promise((resolve) => (done = resolve))
    await reopen(place)
    const each = () => ['I look at the tests first.', 'Two of them fail.', 'Both are fixed now.'].map(times)
    expect(each()).toEqual([1, 1, 1])
    done()
    await pass()
    expect(each()).toEqual([1, 1, 1])
    await reopen(place)
    expect(each()).toEqual([1, 1, 1])
  })
})

// Codex says nothing by itself after a turn: what is new was asked elsewhere.
test.each(PLACES.filter((place) => place !== 'the Home of a Bot'))('a chat with Codex in %s shows all that it kept', async (place) => {
  const id = prepare(place, 'codex')
  await show(place)
  await send('Go on')
  files[id].push(['user', 'Go on'])
  await says(id, TURN)
  await ends()
  files[id].push(['user', 'Asked elsewhere'], ['reply', 'Answered elsewhere.'])
  await reopen(place)
  expect(lines()).toEqual(['Earlier question', 'Earlier answer.', 'Go on', 'The build is done.', 'Asked elsewhere', 'Answered elsewhere.'])
  await reopen(place)
  expect(count('Answered elsewhere.')).toBe(1)
})

describe.each(PLACES)('what the AI may not have, in %s', (place) => {
  /** Obsidian ends while the AI is at it. */
  async function cutOff({ isKept, partial }: { isKept: boolean; partial?: string }): Promise<string> {
    const id = prepare(place)
    await show(place)
    await send('Go on')
    files[id].push(['user', 'Go on'], ['reply', 'Done once.'])
    for (const update of updatesOf('claude', [['reply', 'Done once.']], 2000)) world.processes.at(-1)!.events.onUpdate(update)
    await ends()
    await send('Once more')
    if (isKept) files[id].push(['user', 'Once more'])
    if (partial) await says(id, [['reply', partial], ['tool', 'ls']], false)
    return id
  }

  test.each([true, false])('is there once, and is still said not to be certain (kept by the AI: %s)', async (isKept) => {
    await cutOff({ isKept })
    const sent = given().length
    const started = world.processes.length
    await reopen(place, 'killed')
    const chat = screen!.root()
    const times = lines().filter((line) => line === 'Once more').length + queued().filter((row) => row.includes('Once more')).length
    const now = words(chat)
    expect(times).toBe(1)
    expect(now).toMatch(/may have|unconfirmed|not known|interrupted/iu)
    expect(count('Done once.')).toBe(1)
    expect(given()).toHaveLength(sent)
    expect(world.processes).toHaveLength(started)
  })

  test('the part of a reply that the AI did not keep stays', async () => {
    await cutOff({ isKept: true, partial: 'I begin with the tests.' })
    await reopen(place, 'handled')
    expect(count('Once more')).toBe(1)
    expect(words(items())).toContain('I begin with the tests.')
    expect(words(items()).split('I begin with the tests.')).toHaveLength(2)
  })
})

describe('messages that wait', () => {
  const rightAndBot = ['a tab of a Bot', 'the Home of a Bot', 'the right sidebar', 'a project chat on the right'] as const

  test.each(rightAndBot)('stay as they were, are not sent and do not become more, in %s', async (place) => {
    const id = prepare(place)
    await show(place)
    await send('Go on')
    files[id].push(['user', 'Go on'])
    await send('Waits one')
    await send('Waits two')
    const sent = given()
    await reopen(place, 'killed')
    const rows = queued()
    for (let turn = 0; turn < 2; turn += 1) {
      expect(rows.filter((row) => row.includes('Waits one'))).toHaveLength(1)
      expect(rows.filter((row) => row.includes('Waits two'))).toHaveLength(1)
      expect(queued()).toEqual(rows)
      expect(count('Waits one') + count('Waits two')).toBe(0)
      expect(given()).toEqual(sent)
      await reopen(place, 'killed')
    }
  })

  test.each([true, false])('what was handed over without an answer is there once, and is still said not to be certain, in the right sidebar (kept by the AI: %s)', async (isKept) => {
    const place = 'the right sidebar'
    const id = prepare(place)
    await show(place)
    await send('Go on')
    files[id].push(['user', 'Go on'])
    await says(id, [['reply', 'Done once.']])
    await send('Handed over')
    // As it is kept when it was put into the turn that went on.
    const storage = world['storage']
    const key = 'taskchute-plus.ai-run-session-state.v1'
    const was = JSON.stringify(storage.get(key))
    expect(was).toContain('"evidence":"notDelivered"')
    storage.set(key, JSON.parse(was.replace('"evidence":"notDelivered"', '"evidence":"unknown"')))
    if (isKept) files[id].push(['user', 'Handed over'])
    const sent = given()
    await reopen(place, 'killed')
    expect(lines()).toEqual(['Earlier question', 'Earlier answer.', 'Go on', 'Done once.'])
    expect(queued()).toHaveLength(1)
    expect(queued()[0]).toMatch(/^Delivery unconfirmed.*Handed over/u)
    expect(given()).toEqual(sent)
  })

  test('the same words said long ago stay beside what was handed over without an answer', async () => {
    const place = 'the right sidebar'
    const id = prepare(place, 'claude', [['user', 'Handed over'], ['reply', 'Long ago.']])
    await show(place)
    await send('Go on')
    files[id].push(['user', 'Go on'])
    await says(id, [['reply', 'Done once.']])
    await send('Handed over')
    const key = 'taskchute-plus.ai-run-session-state.v1'
    world['storage'].set(key, JSON.parse(JSON.stringify(world['storage'].get(key)).replace('"evidence":"notDelivered"', '"evidence":"unknown"')))
    await reopen(place, 'killed')
    expect(lines()).toEqual(['Handed over', 'Long ago.', 'Go on', 'Done once.'])
    expect(queued()).toHaveLength(1)
    expect(queued()[0]).toMatch(/^Delivery unconfirmed.*Handed over/u)
  })

  test('the same words said long ago are not taken for what the AI may not have', async () => {
    const place = 'the right sidebar'
    const id = prepare(place, 'claude', [['user', 'Go on'], ['reply', 'Long ago.'], ['user', 'Another'], ['reply', 'Also long ago.']])
    await show(place)
    await send('Go on')
    expect(files[id]).toHaveLength(4)
    await reopen(place, 'killed')
    expect(lines().slice(0, 4)).toEqual(['Go on', 'Long ago.', 'Another', 'Also long ago.'])
    expect(count('Go on') + queued().filter((row) => row.includes('Go on')).length).toBeGreaterThanOrEqual(2)
  })

  test('the same words sent twice, of which the AI kept one, are there twice', async () => {
    const place = 'the right sidebar'
    const id = prepare(place)
    await show(place)
    await send('Go on')
    files[id].push(['user', 'Go on'])
    await says(id, [['reply', 'Done once.']])
    await ends()
    await send('Go on')
    await reopen(place, 'killed')
    expect(count('Go on')).toBe(2)
  })
})

test('messages that the AI got one right after the other stay apart', async () => {
  const id = prepare('the right sidebar', 'claude', [...BEFORE, ['user', 'Never answered']])
  await show('the right sidebar')
  await send('Go on')
  files[id].push(['user', 'Go on'])
  await says(id, [['reply', 'Done once.']])
  await ends()
  await reopen('the right sidebar')
  expect(lines()).toEqual(['Earlier question', 'Earlier answer.', 'Never answered', 'Go on', 'Done once.'])
})

test('a file with a place that cannot be read takes away nothing that was on screen', async () => {
  const id = await goneOn('the right sidebar')
  files[id] = files[id].map((said): Said => (said[1] === 'The build is done.' ? ['not known', said[1]] : said))
  await reopen('the right sidebar')
  expect(count('The build is done.')).toBe(1)
})

test('a file with a place that cannot be read that was not on screen either is shown', async () => {
  await goneOn('the right sidebar', 'claude', [['user', 'Earlier question'], ['not known', '?'], ['reply', 'Earlier answer.']])
  await reopen('the right sidebar')
  expect(lines()).toEqual(expect.arrayContaining(['Earlier question', 'Earlier answer.', 'Go on', 'The build is done.', 'The work behind is over.']))
  expect(words(items())).toContain('Part of this conversation could not be shown')
})

test('the tabs on the right keep their order, their names and the one on screen; the other is read when it is opened', async () => {
  prepare('a project chat on the right')
  prepare('the right sidebar')
  world['storage'].set(TABS, { ids: ['claude:past-b', 'claude:past-a'], active: 'claude:past-b' })
  await show('the right sidebar')
  for (const [index, id] of ['past-b', 'past-a'].entries()) {
    world.pane!.tabs[index].button!.click()
    await pass()
    await send(`Go on with ${id}`)
    files[id].push(['user', `Go on with ${id}`])
    await says(id, TURN)
    await ends()
    await says(id, [['tool', 'cat made'], ['reply', `Later in ${id}`]])
  }
  world.pane!.tabs[0].button!.click()
  await pass()
  const tabs = () => world.pane!.tabs.map(({ name }) => name)
  const were = tabs()
  await reopen('the right sidebar')
  expect(tabs()).toEqual(were)
  expect(lines()).toContain('Later in past-b')
  world.pane!.tabs[1].button!.click()
  await pass()
  expect(lines()).toContain('Later in past-a')
  expect(lines()).toContain('Earlier question')
  expect(tabs()).toEqual(were)
})

test.each(['a tab of a Bot', 'the coordinator of a project'] as const)('a chat that goes on now is not read from its file, in %s', async (place) => {
  const id = prepare(place)
  await show(place)
  await send('Go on')
  await says(id, [['reply', 'I am at it.']], false)
  const read = jest.spyOn(AgentSessionHistory.prototype, 'recordOf')
  if (place === 'the coordinator of a project') {
    await screen!.close!()
    await show(place)
  } else {
    world.closePane()
    await show(place)
  }
  expect(words(items())).toContain('I am at it.')
  expect(read).not.toHaveBeenCalled()
})

describe.each(PLACES)('while the file is read, in %s', (place) => {
  let done: () => void
  async function reopenSlowly(): Promise<string> {
    const id = await goneOn(place)
    reading = new Promise((resolve) => (done = resolve))
    await reopen(place)
    return id
  }

  test('a message that is sent then is there once, and what comes late of the file does not take its answer away', async () => {
    const confirm = jest.spyOn(modal, 'showConfirmModal').mockResolvedValue(true)
    const id = await reopenSlowly()
    await send('And then?')
    // There the AI has more by now than was on screen as it was written: the person is asked first.
    expect(confirm).toHaveBeenCalledTimes(place === 'the coordinator of a project' ? 1 : 0)
    files[id].push(['user', 'And then?'])
    await says(id, [['reply', 'That was all.']])
    done()
    reading = undefined
    await pass()
    expect(count('And then?')).toBe(1)
    expect(count('That was all.')).toBe(1)
    await ends()
    expect(count('And then?')).toBe(1)
    expect(lines().slice(-2)).toEqual(['And then?', 'That was all.'])
    expect(given().filter((text) => text === 'And then?')).toHaveLength(1)
  })
})

test.each([true, false])('what comes late of the file goes to its own chat, not to the one that is on screen by then (middle: %s)', async (isMiddle) => {
  const place = isMiddle ? 'a tab of a Bot' : 'the right sidebar'
  await goneOn(place)
  let done!: () => void
  reading = new Promise((resolve) => (done = resolve))
  await reopen(place)
  const first = world.pane!.shown
  world.pane!.view.openNew(isMiddle ? { bot: world.bot.room } : {})
  await pass()
  write('Of another chat')
  done()
  await pass()
  expect(box().value).toBe('Of another chat')
  expect(screen!.root().textContent).not.toContain('The work behind is over.')
  world.pane!.tabs.find(({ id }) => id === first)!.button!.click()
  await pass()
  expect(lines()).toContain('The work behind is over.')
})

describe.each(PLACES)('what only is kept here, in %s', (place) => {
  test('stays where it was: what the chat was told, and that it was cut off', async () => {
    const id = prepare(place)
    await show(place)
    await send('Go on')
    files[id].push(['user', 'Go on'])
    await says(id, [['reply', 'I begin.'], ['tool', 'ls']])
    const run = world.manager!.getRuns().find(({ sessionId, status }) => sessionId === id && status === 'running')!
    world.manager!.getConversation(run.id)!['addError']('A notice of this device')
    await says(id, [['reply', 'The end.']])
    await reopen(place)
    const shown = words(items())
    expect(shown.split('A notice of this device')).toHaveLength(2)
    expect(shown.indexOf('I begin.')).toBeLessThan(shown.indexOf('A notice of this device'))
    expect(shown.indexOf('A notice of this device')).toBeLessThan(shown.indexOf('The end.'))
    if (place !== 'the coordinator of a project') expect(screen!.root().querySelector('.is-interrupted')).not.toBeNull()
  })
})

test('a message that is on screen and has a row too is not put there again', () => {
  const said = (id: number, text: string): ChatItem => ({ kind: 'user', id, text, attachments: [] })
  const shown = reopenedItems({ items: [said(1, 'Once')], uncertain: 0, unsent: 1 }, [said(1, 'Once')], ['Once'])
  expect(shown).toMatchObject([{ id: 1, text: 'Once' }])
})
