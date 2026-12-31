import { randomUUID } from 'node:crypto'
import { FuzzySuggestModal, type WorkspaceLeaf } from 'obsidian'
import { CHAT_THREADS_STORAGE_KEY, ChatThreadStore } from '@/features/ai-task/chat/ChatThreadStore'
import { AI_RUN_SESSION_STATE_STORAGE_KEY } from '@/features/ai-task/services/AiRunSessionStateStore'
import { ChatView } from '@/features/ai-task/ui/chat/ChatView'
import { BotStore } from '@/features/bot/BotStore'
import type { Bot } from '@/features/bot/botTypes'
import { BotView } from '@/features/bot/ui/BotView'
import { BotVault } from '@tests/features/bot/botVault'
import { FakeAcpClient } from './chat/fakeAcpClient'
import { World } from './chatTabs/chatTabsWorld'

jest.mock('obsidian', () => jest.requireActual('./chatTabs/fakeObsidian').fakeObsidian({
  ...jest.requireActual('obsidian'),
  stringifyYaml: (value: unknown) => jest.requireActual('yaml').stringify(value),
}))
jest.mock('@/features/project/ui/ProjectView', () => ({ ProjectView: class {} }))
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual('./chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual('./chatTabs/fakeShells').FakeFitAddon }))

let w: World
let vault: BotVault
let store: BotStore
let coach: Bot
let board: BotView
const boards = new Set<BotView>()
const wait = () => w.pass(500)
const heard = () => w.processes.flatMap(p => p.messages)
const chat = () => board['chat']!
const screen = () => chat().contentEl
const visible = (root: Element, selector: string) => Array.from(root.querySelectorAll<HTMLElement>(selector))
  .filter(el => !el.closest('.is-hidden,[hidden],[inert],[aria-hidden="true"]'))
function shown(root: Element, selector: string) {
  const element = visible(root, selector)[0]
  if (!element) throw new Error('No visible control: ' + selector)
  return element
}
const lines = (el = screen()) => visible(el, '.ai-chat__queued-text').map(row => row.textContent)
const button = (root: Element, name: string) => visible(root, 'button:enabled').find(b => b.textContent?.trim() === name)
const row = (text: string) => visible(screen(), '.ai-chat__queued')
  .find(el => el.querySelector('.ai-chat__queued-text')?.textContent === text)
const runId = () => chat()['chatTab']!.runId!

// The review199 board harness, with the actual tab bar and the current fake agent's receipt callback.
async function mount(bot: Bot) {
  const host = w['host']()
  const deps = w.manager!['deps']
  Object.assign(host.app.vault, deps.app.vault)
  Object.assign(host.app.metadataCache, deps.app.metadataCache)
  Object.assign(deps, { app: host.app })
  const bots = host.bots!()!
  host.bots = () => ({
    ...bots,
    host: room => store.bots.find(b => b.room === room)?.host ?? undefined,
    name: room => store.bots.find(b => b.room === room)?.name,
  })
  const leaf = { app: host.app } as unknown as WorkspaceLeaf
  const view = new BotView(leaf, {} as never, { store, chats: { canOpen: true } } as never, (at, onlyBot) =>
    Object.assign(new ChatView(at, host, onlyBot), { load: () => undefined }))
  const mainEl = view.contentEl.createDiv()
  mainEl.removeClasses = names => mainEl.classList.remove(...names)
  Object.assign(view, { mainEl, buildSide() {}, showSide() {}, resizeHandle() {}, drawWaiting() {} })
  boards.add(view)
  view['botId'] = bot.id
  view['drawMain']()
  await wait()
  return view
}

function unmountAll() {
  for (const view of boards) {
    const drafts = view['chat']?.['drafts']
    view['leaveMain']()
    view.unload()
    // A renderer restart loses the module's in-memory draftsOf, even when the Bot id stays the same.
    drafts?.clear()
  }
  boards.clear()
}

beforeEach(async () => {
  jest.useFakeTimers()
  if (typeof crypto.randomUUID !== 'function') Object.defineProperty(crypto, 'randomUUID', { value: randomUUID, configurable: true })
  w = new World()
  w.canRead = true
  vault = new BotVault()
  store = new BotStore(vault.app, vault.paths)
  coach = await store.create('Coach', 'all', { host: 'codex' })
  vault.app.vault.on('rename', (file, oldPath) => {
    w.manager!.getChatThreads()!.rename(oldPath, file.path)
    w.manager!['followRename'](oldPath, file.path)
  })
  board = await mount(coach)
})

afterEach(() => {
  unmountAll()
  while (w.pane) w.closePane()
  w.manager?.dispose()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

type Exit = 'window' | 'kill' | 'reload'
// Test messages in this harness each occupy a single line.
function checkRecoveredBox() {
  const text = inputText()
  if (!text) return
  expect({ box: text, rows: lines(), heard: heard() }).toEqual({
    box: expect.not.stringContaining('\n'), rows: expect.not.arrayContaining([text]), heard: expect.any(Array),
  })
}

async function restart(exit: Exit, id = coach.id, multiline = false) {
  const disk = w['storage']
  // Window close runs the save-only quit/beforeunload path. Only a renderer
  // reload gets pagehide/leaveChats. A kill cannot even flush pending saves.
  if (exit === 'window') w.manager!.persistSessionStateForRendererReload()
  const frozen = exit !== 'reload' ? JSON.stringify([...disk]) : undefined
  if (frozen) jest.spyOn(w.manager!, 'prepareForRendererReload').mockImplementation(() => {})
  const closed = [...boards].map(view => view['chat']?.['closed'])
  unmountAll()
  // A new renderer cannot take a second queue from the old module's closed tabs.
  for (const tabs of closed) tabs?.clear()
  if (frozen) {
    disk.clear()
    for (const [key, value] of JSON.parse(frozen)) disk.set(key, value)
  }
  w.reload()
  store = new BotStore(vault.app, vault.paths)
  await store.reload()
  board = await mount(store.bot(id)!)
  if (!multiline) checkRecoveredBox()
}

async function hit(selector: string) {
  const target = visible(screen(), selector)
  expect(target).toHaveLength(1)
  target[0].click()
  await wait()
}
const plus = () => hit('.ai-chat__tab-row > [aria-label="New chat"]')
const stopReply = () => hit('.ai-chat__send[aria-label="Stop"]')
async function close() {
  await hit('.is-active .ai-chat__tab-close')
  if (w.confirm) button(w.confirm, 'Stop and close')!.click()
  await wait()
}

function enter(text: string, root = screen(), send = true) {
  const box = shown(root, 'textarea.ai-chat__input') as HTMLTextAreaElement
  box.value = text
  box.dispatchEvent(new Event('input'))
  if (send) box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
}

async function write(text: string, root = screen(), send = true) {
  enter(text, root, send)
  await wait()
}

async function reply() {
  w.processes.at(-1)!.reply()
  await wait()
}

async function past(expectedBox?: string) {
  await hit('.ai-chat__tab-row > [aria-label="Past chats"]')
  const modal = (FuzzySuggestModal as unknown as {
    last: { getItems(): { title: string }[]; onChooseItem(item: unknown): void }
  }).last
  return modal.getItems().map(item => ({
    title: item.title,
    open: async () => {
      modal.onChooseItem(item)
      await wait()
      if (expectedBox === undefined) checkRecoveredBox()
      else expect(inputText()).toBe(expectedBox)
    },
  }))
}

// A title, a stale DOM node or a draft concatenating several messages is not a recovered row.
async function findRow(text: string) {
  if (row(text)) return
  const choices = await past()
  for (let i = 0; i < choices.length; i++) {
    await (await past())[i].open()
    if (row(text)) return
  }
  throw new Error('No visible row for ' + text)
}

async function chooseOnce(text: string) {
  const resume = button(screen(), 'Resume conversation') ?? button(screen(), 'Continue')
  if (!button(row(text)!, 'Send now') && resume) {
    const before = heard()
    resume.click()
    await wait()
    if (w.processes.at(-1)?.isWorking) await reply()
    expect([before, [...before, 'Continue']]).toContainEqual(heard())
  }
  const send = button(row(text)!, 'Send now')
  expect(send).toBeDefined()
  send!.click()
  send!.click()
  await wait()
  if (w.confirm) button(w.confirm, 'Send')!.click()
  await wait()
}

function stallStartup() {
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(() => pending)
  return release
}

async function queue() {
  await plus()
  await write('first')
  await write('waiting A')
  await write('waiting B')
  expect(heard()).toEqual(['first'])
  expect(lines()).toEqual(['waiting A', 'waiting B'])
}

describe.each<Exit>(['window', 'kill', 'reload'])('%s', exit => {
  test.each(['task stop', 'two panes close one', 'close before number'])('%s keeps both and sends only B once', async action => {
    if (action === 'close before number') {
      stallStartup()
      await plus()
      await write('waiting A')
      await write('waiting B')
      expect(chat()['conversation']?.sessionId).toBeUndefined()
      expect(heard()).toEqual([])
      await close()
    } else {
      await queue()
      if (action === 'task stop') {
        w.manager!.stopRun(runId())
      } else {
        const other = await mount(coach)
        expect(other['chat']!['conversation']).toBe(chat()['conversation'])
        await close()
      }
    }
    const before = heard()
    await restart(exit)
    await findRow('waiting B')
    expect(heard()).toEqual(before)
    expect(lines().filter(t => t?.startsWith('waiting'))).toEqual(['waiting A', 'waiting B'])
    await chooseOnce('waiting B')
    await reply()
    expect(heard().filter(t => t !== 'Continue')).toEqual([...before, 'waiting B'])
    expect(lines()).toContain('waiting A')
  })

  test('task stop immediately after handoff keeps an unconfirmed body', async () => {
    await plus()
    enter('handed to agent')
    await w.settle()
    expect(heard()).toEqual(['handed to agent'])
    // Session creation is known, but the agent has not saved a transcript or acknowledged delivery.
    w.processes.at(-1)!.session!.said = []
    w.manager!.stopRun(runId())
    await restart(exit)
    await findRow('handed to agent')
    expect(heard()).toEqual(['handed to agent'])
    expect(row('handed to agent')?.textContent ?? '').toContain('Delivery unconfirmed')
    expect(button(row('handed to agent')!, 'Send now')).toBeUndefined()
  })
})

test('live queue drains in order', async () => {
  await queue()
  await reply()
  await reply()
  await reply()
  expect(heard()).toEqual(['first', 'waiting A', 'waiting B'])
})

test('reply stop then fresh text sends only fresh text, double click sends B once', async () => {
  await queue()
  await stopReply()
  await write('fresh')
  await reply()
  expect(heard()).toEqual(['first', 'fresh'])
  await chooseOnce('waiting B')
  await reply()
  expect(heard()).toEqual(['first', 'fresh', 'waiting B'])
  expect(lines()).toContain('waiting A')
})

test('stopping startup keeps first held through Continue', async () => {
  const release = stallStartup()
  await plus()
  await write('first during startup')
  await stopReply()
  release()
  await wait()
  button(screen(), 'Continue')!.click()
  await wait()
  expect(heard()).toEqual([])
  expect(lines()).toContain('first during startup')
  await chooseOnce('first during startup')
  expect(heard()).toEqual(['first during startup'])
})

test.each([true, false])('sign-in cancelled=%s holds only the rows waiting at cancellation', async cancelled => {
  const start = FakeAcpClient.prototype.start
  jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(async function (this: FakeAcpClient) {
    this.auth = 'unauthenticated'
    this.signInMethods = [{ id: 'browser', name: 'Browser' }]
    await start.call(this)
  })
  if (cancelled) jest.spyOn(FakeAcpClient.prototype, 'signIn').mockImplementationOnce(() => new Promise(() => {}))
  await plus()
  await write('login A')
  await write('login B')
  button(screen(), 'Sign in')!.click()
  await wait()
  if (cancelled) {
    button(screen(), 'Cancel')!.click()
    await wait()
    expect(heard()).toEqual([])
    button(screen(), 'Sign in')!.click()
    await wait()
    expect(chat()['conversation']?.phase.kind).toBe('idle')
    expect(heard()).toEqual([])
    expect(lines()).toEqual(['login A', 'login B'])
    await write('fresh')
    await reply()
    expect(heard()).toEqual(['fresh'])
    await chooseOnce('login B')
    await reply()
    expect(heard()).toEqual(['fresh', 'login B'])
    expect(lines()).toEqual(['login A'])
  } else {
    await reply()
    await reply()
    expect(heard()).toEqual(['login A', 'login B'])
    expect(lines()).toEqual([])
  }
})

test.each(['rename', 'different', 'recreate'])('%s resolves history by Bot identity', async action => {
  await plus()
  await write('coach private history')
  await reply()
  await close()
  let target = coach.id
  if (action === 'rename') await store.rename(coach, 'Mentor')
  else {
    if (action === 'recreate') await store.remove(coach)
    const next = await store.create(action === 'different' ? 'Other' : coach.name, 'all', { host: 'codex' })
    expect(next.id).not.toBe(coach.id)
    if (action === 'recreate') expect(next.room).toBe(coach.room)
    target = next.id
  }
  await restart('window', target)
  const choices = await past()
  if (action === 'rename') {
    expect(choices).toHaveLength(1)
    await choices[0].open()
    expect(screen().querySelector('.ai-chat__messages')?.textContent).toContain('coach private history')
  } else {
    expect(choices).toHaveLength(0)
    expect(screen().textContent).not.toContain('coach private history')
  }
  expect(heard()).toEqual(['coach private history'])
})

test('renamed Bot recovers both unissued rows and separate draft', async () => {
  stallStartup()
  await plus()
  await write('local A')
  await write('local B')
  await write('still typing', screen(), false)
  await close()
  await store.rename(coach, 'Mentor')
  await restart('window')
  await findRow('local A')
  expect(heard()).toEqual([])
  expect(lines()).toEqual(['local A', 'local B'])
  expect(inputText()).toBe('still typing')
})

test('two Bot views share the lookup through rename and retire it on deletion', async () => {
  type Binding = { createdAt?: string; currentBot?: () => Bot | undefined }
  const binding = (view: BotView) => view['chat']!['onlyBot'] as Binding
  const first = binding(board)
  expect(first.createdAt).toBe(coach.createdAt)
  expect(first.currentBot?.()?.id).toBe(coach.id)
  await store.rename(coach, 'Mentor')
  const renamed = store.bot(coach.id)!
  const second = binding(await mount(renamed))
  expect(second.currentBot).toBe(first.currentBot)
  expect(first.currentBot?.()?.room).toBe(renamed.room)
  const original = [...vault.texts]
  await store.remove(renamed)
  expect(first.currentBot?.()).toBeUndefined()
  for (const [path, text] of original) if (!vault.texts.has(path)) vault.add(path, text)
  await store.reload()
  expect(store.bot(coach.id)).toBeDefined()
  expect(first.currentBot?.()).toBeUndefined()
  expect(binding(await mount(store.bot(coach.id)!)).currentBot?.()?.id).toBe(coach.id)
})

test('right and Bot each keep their own pending text when the same host is open', async () => {
  await queue()
  w.openPane()
  const right = w.pane!
  await wait()
  right.view.openNew({ host: 'codex' })
  await wait()
  await write('right first', right.el)
  await write('right private', right.el)
  expect(lines(right.el)).toEqual(['right private'])
  expect(lines()).toEqual(['waiting A', 'waiting B'])
  const id = right.shown
  shown(right.el, '.ai-chat__open-tab.is-active .ai-chat__open-tab-close').click()
  await wait()
  button(w.confirm!, 'Stop and close')!.click()
  await wait()
  const opened = visible(right.el, '[data-run]').find(el => el.dataset.run === id)
  shown(opened!, '.ai-chat__row-self').click()
  await wait()
  expect(lines(right.el)).toEqual(['right first', 'right private'])
  button(right.el, 'Resume conversation')!.click()
  await wait()
  button(right.el, 'Resend')!.click()
  await wait()
  const warning = w.confirm
  expect(warning?.textContent).toMatch(/duplicate/i)
  const before = w.manager!['deps'].sessionState!.readClosed!()
  const menu = await past()
  expect(menu).toHaveLength(1)
  expect(menu.map(x => x.title).join()).not.toContain('right')
  expect(screen().textContent).not.toContain('right private')
  expect(w.confirm).toBe(warning)
  expect(lines(right.el)).toEqual(['right first', 'right private'])
  expect(w.manager!['deps'].sessionState!.readClosed!()).toEqual(before)
  expect(heard()).toEqual(['first', 'right first'])
  button(warning!, 'Cancel')!.click()
  await wait()
  expect(heard()).toEqual(['first', 'right first'])
})

test('failed local save keeps the unnumbered tab until a second close succeeds', async () => {
  stallStartup()
  await plus()
  const id = runId()
  const disk = w['storage']
  const original = disk.set.bind(disk)
  const failure = jest.spyOn(disk, 'set').mockImplementation((key, value) => {
    if (key.startsWith('taskchute-plus.ai-chat-recovery.')) throw new Error('quota')
    return original(key, value)
  })
  await write('retry this')
  await close()
  expect(chat()['chatTab']?.runId).toBe(id)
  failure.mockRestore()
  await close()
  await restart('window')
  await findRow('retry this')
  expect(lines()).toContain('retry this')
  expect(heard()).toEqual([])
})

test('stopped Bot copy stays readable when the new save cannot be verified', async () => {
  const key = AI_RUN_SESSION_STATE_STORAGE_KEY
  const legacy = [{
    owner: { surface: 'bot', bot: coach.room, host: 'codex', runId: randomUUID(), tabId: randomUUID() },
    botId: coach.id, botCreatedAt: coach.createdAt, revision: 1, unissued: true,
    rows: [{ id: randomUUID(), text: 'legacy local', attempt: 1, hasImage: false, evidence: 'notDelivered', intent: 'closed' }],
  }]
  const disk = w['storage']
  const copies = [{ runId: randomUUID(), copy: legacy[0] }]
  disk.set(key, { version: 1, runs: [], copies })
  const original = disk.set.bind(disk)
  jest.spyOn(disk, 'set').mockImplementation((k, value) => k.startsWith('taskchute-plus.ai-chat-recovery.') ? disk : original(k, value))
  await restart('kill')
  await findRow('legacy local')
  expect(disk.get(key)).toMatchObject({ copies })
  expect(heard()).toEqual([])
  expect(lines()).toContain('legacy local')
})

test('kill 500ms after task stop still keeps the queue', async () => {
  await queue()
  w.manager!.stopRun(runId())
  await wait()
  await restart('kill')
  await findRow('waiting B')
  expect(heard()).toEqual(['first'])
  expect(lines().filter(t => t?.startsWith('waiting'))).toEqual(['waiting A', 'waiting B'])
})

test('kill while waiting before the first number needs no close event', async () => {
  stallStartup()
  await plus()
  enter('in startup')
  await w.settle()
  expect(chat()['conversation']?.sessionId).toBeUndefined()
  await restart('kill')
  await findRow('in startup')
  expect(heard()).toEqual([])
  expect(lines()).toContain('in startup')
})

test('a restored unconfirmed send requires a new duplicate warning after Cancel', async () => {
  await queue()
  w.manager!.stopRun(runId())
  await restart('window')
  await findRow('first')
  expect(row('first')?.textContent ?? '').toContain('Delivery unconfirmed')
  button(screen(), 'Resume conversation')?.click()
  await wait()
  for (const action of ['Cancel', 'Resend']) {
    button(row('first')!, 'Resend')!.click()
    await wait()
    expect(w.confirm?.textContent).toMatch(/duplicate/i)
    expect(heard()).toEqual(['first'])
    const confirm = button(w.confirm!, action)!
    confirm.click()
    confirm.click()
    await wait()
  }
  await reply()
  expect(heard()).toEqual(['first', 'first'])
  expect(lines().filter(t => t?.startsWith('waiting'))).toEqual(['waiting A', 'waiting B'])
})

test.each(['rename', 'delete'])('%s during resume stops the new process before handoff', async action => {
  await plus()
  await write('original')
  await reply()
  await close()
  await restart('window')
  await (await past())[0].open()
  const manager = w.manager!
  const start = manager.resumeAgentSession.bind(manager)
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  jest.spyOn(manager, 'resumeAgentSession').mockImplementationOnce(async options => {
    const record = await start(options)
    await pending
    return record
  })
  await write('going on')
  const backup = [...vault.texts]
  const process = w.processes.at(-1)!
  expect(process.isAlive).toBe(true)
  if (action === 'rename') await store.rename(store.bot(coach.id)!, 'Mentor')
  else await store.remove(store.bot(coach.id)!)
  board['drawMain']()
  release()
  await wait()
  expect(heard()).toEqual(['original'])
  expect(process.isAlive).toBe(false)
  if (action === 'delete') {
    // Restoring the same folder brings back the same identity.
    for (const [path, text] of backup) if (!vault.texts.has(path)) vault.add(path, text)
    await store.reload()
    board['drawMain']()
    await wait()
  }
  expect(inputText()).toBe('going on')
})

test.each(['right', 'middle'])('same Bot row pressed first in %s then in the other pane sends once', async first => {
  await queue()
  const id = runId()
  w.openPane()
  await wait()
  const right = w.pane!
  const link = visible(right.el, '[data-run]').find(el => el.dataset.run === id)
  shown(link!, '.ai-chat__row-self').click()
  await wait()
  expect(right.view['conversation']).toBe(chat()['conversation'])
  expect(lines(right.el)).toEqual(['waiting A', 'waiting B'])
  const session = w.processes.at(-1)!.session
  await stopReply()
  const send = (el: HTMLElement) => button(visible(el, '.ai-chat__queued')
    .find(line => line.textContent?.includes('waiting B'))!, 'Send now')!
  const buttons = [send(right.el), send(screen())]
  if (first === 'middle') buttons.reverse()
  for (const b of buttons) b.click()
  await wait()
  await reply()
  expect(heard()).toEqual(['first', 'waiting B'])
  expect(w.processes.at(-1)!.session).toBe(session)
  expect(lines(right.el)).toEqual(lines())
  expect(lines()).toContain('waiting A')
  expect(lines()).not.toContain('waiting B')
})

test.each(['different', 'recreate'])('%s cannot inherit live waiting rows from Coach', async action => {
  await queue()
  await write('private draft', screen(), false)
  if (action === 'recreate') await store.remove(coach)
  const other = await store.create(action === 'recreate' ? coach.name : 'Other', 'all', { host: 'codex' })
  expect(other.id).not.toBe(coach.id)
  board = await mount(other)
  expect(screen().textContent).not.toMatch(/waiting A|waiting B|first/)
  expect(inputText() ?? '').not.toContain('private draft')
  expect(await past()).toHaveLength(0)
  expect(heard()).toEqual(['first'])
})

test('Continue without stop or restart drains the queue but never repeats the unconfirmed row', async () => {
  await queue()
  w.processes.at(-1)!.die()
  await wait()
  const go = button(screen(), 'Continue')
  expect(go).toBeDefined()
  expect(heard()).toEqual(['first'])
  go!.click()
  await wait()
  await reply()
  await reply()
  await reply()
  expect(heard()).toEqual(['first', 'Continue', 'waiting A', 'waiting B'])
  expect(lines()).toEqual(['first'])
  expect(row('first')?.textContent).toContain('Delivery unconfirmed')
})

test('Continue after a window restart never drains the waiting rows', async () => {
  await queue()
  await restart('window')
  expect(heard()).toEqual(['first'])
  const go = button(screen(), 'Continue')
  expect(go).toBeDefined()
  go!.click()
  await wait()
  await reply()
  expect(heard()).toEqual(['first', 'Continue'])
  expect(chat()['paneTabs'].filter(t => t.kind === 'chat' && t.runId === runId())).toHaveLength(1)
  expect(lines().filter(t => t?.startsWith('waiting'))).toEqual(['waiting A', 'waiting B'])
})

test('a waiting row reaches run storage before a timer or window close', async () => {
  await plus()
  await write('first')
  enter('no timer')
  await w.settle()
  const delivery = chat()['conversation']!.deliveries.find(item => item.text === 'no timer')!
  expect(delivery.handed).toBe(false)
  const saved = JSON.stringify(w['storage'].get(AI_RUN_SESSION_STATE_STORAGE_KEY) ?? null)
  expect(saved).toContain(delivery.id)
  expect(saved).toContain('no timer')
  expect(heard()).toEqual(['first'])
})

test('failed promotion on startup leaves Bot rows in the run for a later restart', async () => {
  await queue()
  const disk = w['storage']
  const original = disk.set.bind(disk)
  const writes = jest.spyOn(disk, 'set').mockImplementation((key, value) =>
    key.startsWith('taskchute-plus.ai-chat-recovery.') ? disk : original(key, value))
  await restart('window')
  const retained = JSON.stringify(disk.get(AI_RUN_SESSION_STATE_STORAGE_KEY) ?? null)
  expect(retained).toContain('waiting A')
  expect(retained).toContain('waiting B')
  expect(w.manager!.chatRecoveries().some(item => item.owner.surface === 'bot')).toBe(false)
  writes.mockRestore()
  await restart('kill')
  await findRow('waiting A')
  expect(lines().filter(t => t?.startsWith('waiting'))).toEqual(['waiting A', 'waiting B'])
  expect(heard()).toEqual(['first'])
})

test('legacy Bot history uses last activity, preserves unknown dates and binds on continuation', async () => {
  const created = Date.parse(coach.createdAt)
  const samples = [
    { id: 'no-start', startedAt: undefined, at: created + 2000 },
    { id: 'continued', startedAt: created - 1000, at: created + 1000 },
    { id: 'older-than-bot', startedAt: created - 1000, at: created - 500 },
    { id: 'unknown', startedAt: undefined, at: 0 },
  ]
  for (const { id, startedAt, at } of samples) {
    w.manager!.getChatThreads()!.keep({
      id, host: 'codex', sessionId: id, bot: coach.room, name: id, startedAt,
    })
    w.sessions.set(id, { id, host: 'codex', said: [{ by: 'user', text: id }], at })
  }
  await restart('window')
  const choices = await past()
  const threads = w.manager!.getChatThreads()!
  for (const { id } of samples) expect(threads.find('codex', id)).toBeDefined()
  expect(choices.map(item => item.title).sort()).toEqual(['continued', 'no-start', 'unknown'])
  await choices.find(item => item.title === 'continued')!.open()
  expect(screen().querySelector('.ai-chat__messages')?.textContent).toContain('continued')
  expect(lines()).toEqual([])
  expect(heard()).toEqual([])
  expect(threads.find('codex', 'continued')).not.toHaveProperty('botOwner')
  await write('follow up')
  expect(heard()).toEqual(['follow up'])
  await reply()
  await restart('window')
  expect(w.manager!.getChatThreads()!.find('codex', 'continued')).toMatchObject({
    botOwner: { id: coach.id, createdAt: coach.createdAt },
  })
})

test('a Bot with no creation date can send and reopen its own history by id', async () => {
  const path = coach.room + '/bot.json'
  const settings = JSON.parse(vault.text(path))
  delete settings.createdAt
  vault.write(path, JSON.stringify(settings))
  await store.reload()
  board['drawMain']()
  await wait()
  expect(store.bot(coach.id)?.createdAt).toBe('')
  await plus()
  await write('first with no date')
  await reply()
  const session = w.processes.at(-1)!.session!.id
  await close()
  await restart('window')
  expect(w.manager!.getChatThreads()!.find('codex', session)).toMatchObject({
    botOwner: { id: coach.id, createdAt: '' },
  })
  await (await past())[0].open()
  await write('again')
  expect(heard()).toEqual(['first with no date', 'again'])
  expect(w.processes.at(-1)!.session?.id).toBe(session)
})

test('a Bot queue never becomes a right recovery or input for a new chat after restart', async () => {
  await queue()
  await restart('window')
  w.openPane()
  await wait()
  const right = w.pane!
  expect(w.manager!.chatRecoveries().filter(item => item.owner.bot)).toEqual([])
  expect(right.el.textContent).not.toMatch(/Not sent|waiting A|waiting B/)
  right.view.openNew({ host: 'codex' })
  await wait()
  expect(right.input?.value).toBe('')
  expect(lines(right.el)).toEqual([])
  await write('right only', right.el)
  expect(heard()).toEqual(['first', 'right only'])
})

// The previous release recorded the room on the thread and the unsent input
// on the interrupted run. Neither includes a Bot identity or recovery rows.
async function oldInterrupted(startedAt: number) {
  const id = 'old-run-coach'
  const sessionId = 'old-session-coach'
  w['storage'].set(CHAT_THREADS_STORAGE_KEY, {
    version: 1,
    threads: [{ id, host: 'codex', sessionId, name: 'old question', bot: coach.room }],
  })
  w['storage'].set(AI_RUN_SESSION_STATE_STORAGE_KEY, {
    version: 1,
    runs: [{
      record: {
        id, host: 'codex', sessionId, taskPath: '', taskName: 'old question', cwd: '/vault', startedAt,
        status: 'interrupted', mode: 'chat', events: [{ kind: 'user-text', text: 'old question' }],
        undelivered: { text: 'still mine', attachments: [] },
      },
      extraArgs: [],
    }],
  })
  await restart('kill')
  expect(w.manager!.getRun(id)?.status).toBe('interrupted')
  return id
}

test.each(['same time', 'empty date', 'unreadable date', 'older'])('old interrupted run with %s retains its original input', async scenario => {
  const created = Date.parse(coach.createdAt)
  if (scenario === 'empty date' || scenario === 'unreadable date') {
    const path = coach.room + '/bot.json'
    const settings = JSON.parse(vault.text(path))
    settings.createdAt = scenario === 'empty date' ? '' : 'unknown'
    vault.write(path, JSON.stringify(settings))
  }
  const id = await oldInterrupted(scenario === 'older' ? created - 1 : created)
  const input = inputText()
  if (scenario === 'older') {
    expect(chat()['chatTab']?.runId).not.toBe(id)
    expect(input ?? '').not.toContain('still mine')
    expect(screen().textContent).not.toContain('old question')
    expect(w.manager!.getRun(id)?.undelivered?.text).toBe('still mine')
  } else {
    expect(chat()['chatTab']?.runId).toBe(id)
    expect(input).toBe('still mine')
  }
  expect(heard()).toEqual([])
})

test('right starts a Bot chat before the middle opens', async () => {
  unmountAll()
  w.openPane()
  await wait()
  const right = w.pane!
  right.view.openNew({ bot: coach.room, host: 'codex' })
  await wait()
  await write('from the right', right.el)
  await write('waiting on the right', right.el)
  expect(lines(right.el)).toEqual(['waiting on the right'])
  const id = right.view['chatTab']!.runId!
  expect(w.manager!.getRun(id)!.origin?.botOwner).toBeUndefined()
  board = await mount(coach)
  expect(chat()['chatTab']?.runId).toBe(id)
  expect(lines()).toEqual(['waiting on the right'])
  expect(heard()).toEqual(['from the right'])
})

test('a new view takes over the previous plugin’s live Bot run and queue', async () => {
  await queue()
  const id = runId()
  const manager = w.manager!
  const session = manager.getConversation(id)!.sessionId
  unmountAll()
  // A plugin handoff keeps the actual manager and process, with the old shape.
  delete manager.getRun(id)!.origin!.botOwner
  delete manager.getChatThreads()!.find('codex', session)!.botOwner
  board = await mount(coach)
  expect(chat()['chatTab']?.runId).toBe(id)
  expect(lines()).toEqual(['waiting A', 'waiting B'])
  await reply()
  expect(heard()).toEqual(['first', 'waiting A'])
})

test.each(['quota', 'another window'])('continue old Bot history despite %s and retry binding with the next save', async reason => {
  const threads = w.manager!.getChatThreads()!
  const id = 'old-history'
  threads.keep({ id, host: 'codex', sessionId: id, bot: coach.room, name: id })
  w.sessions.set(id, { id, host: 'codex', said: [{ by: 'user', text: id }], at: Date.now() })
  await (await past()).find(item => item.title === id)!.open()
  const storage = threads['storage']
  const other = new ChatThreadStore(storage)
  if (reason === 'another window') other.keep({ id: 'other', host: 'codex', sessionId: 'other', name: 'other' })
  const failure = reason === 'quota' ? jest.spyOn(storage, 'saveLocalStorage').mockImplementation(() => { throw new Error('full') }) : undefined
  await write('continue this one')
  expect(heard()).toEqual(['continue this one'])
  const owner = { id: coach.id, createdAt: coach.createdAt }
  expect(threads.find('codex', id)?.botOwner).toEqual(owner)
  expect(new ChatThreadStore(storage).find('codex', id)?.botOwner).toBeUndefined()
  failure?.mockRestore()
  threads.keep({ id: 'next', host: 'codex', sessionId: 'next', name: 'next' })
  const saved = new ChatThreadStore(storage)
  expect(saved.find('codex', id)?.botOwner).toEqual(owner)
  if (reason === 'another window') expect(saved.find('codex', 'other')?.name).toBe('other')
  expect(heard()).toEqual(['continue this one'])
})

test('recreated Bot opens a new tab beside the old empty run', async () => {
  await plus()
  const old = runId()
  await write('old draft', screen(), false)
  await store.remove(coach)
  const replacement = await store.create(coach.name, 'all', { host: 'codex' })
  expect(replacement.room).toBe(coach.room)
  expect(w.manager!.getRun(old)?.status).toBe('running')
  board = await mount(replacement)
  await plus()
  expect(inputText()).toBe('')
  expect(runId()).not.toBe(old)
  await write('new bot only')
  expect(heard()).toEqual(['new bot only'])
  expect(w.manager!.getRun(old)?.status).toBe('running')
})

describe.each<Exit>(['window', 'kill'])('Bot recovery after %s', exit => {
  const copies = () => {
    const storage = w.manager!['deps'].sessionState!
    return [...storage.readClosed!()!, ...storage.readBeforeFirst!()!].flatMap(copy =>
      'owner' in copy && copy.owner.surface === 'bot' ? [copy] : [])
  }
  const kept = () => JSON.stringify(w['storage'].get(AI_RUN_SESSION_STATE_STORAGE_KEY))
  async function openWaiting() {
    await findRow('waiting B')
    expect(lines().filter(text => text?.startsWith('waiting'))).toEqual(['waiting A', 'waiting B'])
    expect(heard()).toEqual(['first'])
    expect(w.manager!.chatRecoveries().some(copy => copy.owner.bot)).toBe(false)
  }
  async function verifyOnce() {
    await openWaiting()
    await chooseOnce('waiting B')
    await reply()
    expect(heard().filter(text => text !== 'Continue')).toEqual(['first', 'waiting B'])
    await restart(exit)
    await findRow('waiting A')
    expect(lines().filter(text => text?.startsWith('waiting'))).toEqual(['waiting A'])
    expect(heard().filter(text => text !== 'Continue')).toEqual(['first', 'waiting B'])
  }

  test('failed write keeps the source and retries the next time', async () => {
    await queue()
    const disk = w['storage']
    const original = disk.set.bind(disk)
    const writes = jest.spyOn(disk, 'set').mockImplementation((key, value) =>
      key.startsWith('taskchute-plus.ai-chat-recovery.') ? disk : original(key, value))
    await restart(exit)
    expect(kept()).toContain('waiting A')
    expect(kept()).toContain('waiting B')
    expect(copies()).toHaveLength(0)
    writes.mockRestore()
    await restart(exit)
    expect(copies()).toHaveLength(1)
    await verifyOnce()
  })

  test('ending between write and source removal keeps each row once', async () => {
    await queue()
    w.manager!.stopRun(runId())
    const disk = w['storage']
    const original = disk.set.bind(disk)
    let snapshot: string | undefined
    const writes = jest.spyOn(disk, 'set').mockImplementation((key, value) => {
      const saved = original(key, value)
      if (!snapshot && key.startsWith('taskchute-plus.ai-chat-recovery.') && JSON.stringify(value).includes('waiting B')) {
        snapshot = JSON.stringify([...disk])
      }
      return saved
    })
    await restart(exit)
    writes.mockRestore()
    expect(snapshot).toBeDefined()
    disk.clear()
    for (const [key, value] of JSON.parse(snapshot!)) disk.set(key, value)
    expect(kept()).toContain('waiting B')
    await restart('kill')
    expect(kept()).not.toContain('waiting B')
    expect(copies().flatMap(copy => copy.rows).filter(row => row.text === 'waiting B')).toHaveLength(1)
    await verifyOnce()
  })

  test('Bot unavailable at startup, then two restarts with the same Bot', async () => {
    await queue()
    w.manager!.stopRun(runId())
    const other = await store.create('Another', 'all', { host: 'codex' })
    const original = [...vault.texts]
    await store.remove(coach)
    await restart(exit, other.id)
    expect(kept()).toContain('waiting B')
    expect(copies()).toHaveLength(0)
    expect(screen().textContent).not.toContain('waiting B')
    expect(await past()).toHaveLength(0)
    for (const [path, text] of original) if (!vault.texts.has(path)) vault.add(path, text)
    await restart(exit)
    await openWaiting()
    await restart(exit)
    await verifyOnce()
  })

  test.each(['rename', 'recreate'])('%s cannot transfer the stopped copy to another Bot', async action => {
    await queue()
    w.manager!.stopRun(runId())
    if (action === 'rename') {
      await store.rename(coach, 'Mentor')
      await restart(exit)
      await verifyOnce()
    } else {
      await store.remove(coach)
      const next = await store.create(coach.name, 'all', { host: 'codex' })
      await restart(exit, next.id)
      expect(await past()).toHaveLength(0)
      expect(screen().textContent).not.toContain('waiting B')
      expect(kept()).toContain('waiting B')
      expect(heard()).toEqual(['first'])
    }
  })

  test('one handed message survives stop and a second restart as unconfirmed', async () => {
    await plus()
    enter('only once')
    await w.settle()
    w.processes.at(-1)!.session!.said = []
    w.manager!.stopRun(runId())
    await restart(exit)
    await restart(exit)
    await findRow('only once')
    expect(lines()).toEqual(['only once'])
    expect(row('only once')?.textContent).toContain('Delivery unconfirmed')
    expect(button(row('only once')!, 'Send now')).toBeUndefined()
    expect(heard()).toEqual(['only once'])
  })

  test.each([false, true])('old input with a waiting row=%s appears in exactly one place', async hasRow => {
    const id = 'input-run'
    const sessionId = 'input-session'
    const text = 'one remaining line'
    w['storage'].set(CHAT_THREADS_STORAGE_KEY, {
      version: 1, threads: [{ id, host: 'codex', sessionId, name: 'topic', bot: coach.room,
        botOwner: { id: coach.id, createdAt: coach.createdAt } }],
    })
    w['storage'].set(AI_RUN_SESSION_STATE_STORAGE_KEY, {
      version: 1, runs: [{ extraArgs: [], record: {
        id, sessionId, host: 'codex', mode: 'chat', status: 'interrupted', taskPath: '', taskName: 'topic',
        cwd: '/vault', events: [{ kind: 'user-text', text: 'topic' }], startedAt: Date.now(),
        undelivered: { text, attachments: [] },
        ...(hasRow ? { waiting: [{ id: randomUUID(), attempt: 1, text, evidence: 'notDelivered', intent: 'stopped' }] } : {}),
      } }],
    })
    await restart('kill')
    await restart(exit)
    expect(inputText()).toBe(hasRow ? '' : text)
    expect(lines()).toEqual(hasRow ? [text] : [])
    expect(heard()).toEqual([])
  })
})

test('a malformed Bot copy cannot invalidate a right copy or erase its source', async () => {
  const right = { owner: { surface: 'right', runId: randomUUID(), tabId: randomUUID(), host: 'codex' },
    revision: 1, unissued: true, rows: [{ id: 'r', text: 'right', hasImage: false, attempt: 1, intent: 'closed', evidence: 'notDelivered' }] }
  const bad = { ...right, botId: coach.id, botCreatedAt: coach.createdAt,
    owner: { ...right.owner, surface: 'bot', bot: coach.room, runId: randomUUID(), tabId: 'invalid' } }
  const copies = [{ runId: randomUUID(), copy: bad }]
  w['storage'].set('taskchute-plus.ai-chat-recovery.v1.before', [right])
  w['storage'].set(AI_RUN_SESSION_STATE_STORAGE_KEY, { version: 1, runs: [], copies })
  await restart('kill')
  expect(w.manager!['deps'].sessionState!.readBeforeFirst!()).toEqual([right])
  expect(w['storage'].get(AI_RUN_SESSION_STATE_STORAGE_KEY)).toMatchObject({ copies })
  expect(heard()).toEqual([])
})

test('only a valid Bot origin survives with its waiting rows', async () => {
  const bot = coach.room
  const botOwner = { id: coach.id, createdAt: '' }
  const origins = [{ bot, botOwner }, { bot, botOwner: { id: '', createdAt: '' } }, { bot: 'x'.repeat(8193) }, { project: 'p' }]
  const waiting = [{ id: 'w', attempt: 1, text: 'waiting', evidence: 'unknown', intent: 'stopped' }]
  const runs = origins.map((origin, i) => ({ extraArgs: [], record: { id: String(i), origin, waiting, events: [],
    host: 'codex', mode: 'chat', status: 'interrupted', taskPath: '', taskName: 'test', startedAt: 1 } }))
  w['storage'].set(AI_RUN_SESSION_STATE_STORAGE_KEY, { version: 1, runs })
  const records = w.manager!['deps'].sessionState!.load().map(s => s.record)
  expect(records.map(r => r.origin)).toEqual([{ bot, botOwner }, { bot }, undefined, undefined])
  expect(records.every(r => r.waiting?.[0]?.text === 'waiting')).toBe(true)
})

test('a second choice in the resumed Bot sends only that row once', async () => {
  await queue()
  w.manager!.stopRun(runId())
  await restart('kill')
  await findRow('waiting B')
  await chooseOnce('waiting B')
  await reply()
  await chooseOnce('waiting A')
  await reply()
  expect(heard()).toEqual(['first', 'waiting B', 'waiting A'])
  expect(lines()).toEqual(['first'])
})

test('a crash while an unnumbered copy moves to a new run leaves one selectable copy', async () => {
  stallStartup()
  await plus()
  await write('waiting A')
  await write('waiting B')
  await close()
  await restart('kill')
  await findRow('waiting A')
  const disk = w['storage']
  const original = disk.set.bind(disk)
  let snapshot: string | undefined
  const writes = jest.spyOn(disk, 'set').mockImplementation((key, value) => {
    const saved = original(key, value)
    if (!snapshot && key === AI_RUN_SESSION_STATE_STORAGE_KEY && JSON.stringify(value).includes('waiting B')) {
      snapshot = JSON.stringify([...disk])
    }
    return saved
  })
  await chooseOnce('waiting B')
  writes.mockRestore()
  expect(snapshot).toBeDefined()
  disk.clear()
  for (const [key, value] of JSON.parse(snapshot!)) disk.set(key, value)
  await restart('kill')
  const copies = w.manager!.botCopies({ ...coach })
  expect(copies.flatMap(c => c.rows.map(r => r.text))).toEqual(['waiting A', 'waiting B'])
  await findRow('waiting B')
  const before = heard()
  await chooseOnce('waiting B')
  expect(heard()).toEqual([...before, 'waiting B'])
})

test('a failed transfer leaves the same Bot copy available to retry without a second send', async () => {
  await queue()
  w.manager!.stopRun(runId())
  await restart('kill')
  await findRow('waiting A')
  const disk = w['storage']
  const original = disk.set.bind(disk)
  const writes = jest.spyOn(disk, 'set').mockImplementation((key, value) =>
    key.startsWith('taskchute-plus.ai-chat-recovery.') ? disk : original(key, value))
  await chooseOnce('waiting A')
  expect(heard()).toEqual(['first'])
  expect(lines().filter(t => t?.startsWith('waiting'))).toEqual(['waiting A', 'waiting B'])
  writes.mockRestore()
  await chooseOnce('waiting A')
  expect(heard()).toEqual(['first', 'waiting A'])
})

test('a Bot renamed while closed keeps the old room out of the new run', async () => {
  await queue()
  const disk = w['storage']
  const snapshot = JSON.stringify([...disk])
  await store.rename(coach, 'Mentor')
  disk.clear()
  for (const [key, value] of JSON.parse(snapshot)) disk.set(key, value)
  await restart('kill')
  await findRow('waiting B')
  expect(lines()).toContain('waiting B')
  await chooseOnce('waiting B')
  expect(w.manager!.getRun(runId())?.origin?.bot).toBe(store.bot(coach.id)!.room)
  expect(heard()).toEqual(['first', 'waiting B'])
})

test('closing with only an unissued draft restores the box and never resends its contents', async () => {
  stallStartup()
  await plus()
  await write('only a draft', screen(), false)
  await close()
  await restart('kill')
  await (await past())[0].open()
  expect(inputText()).toBe('only a draft')
  expect(heard()).toEqual([])
  await write('only a draft')
  await reply()
  await restart('window')
  expect(heard()).toEqual(['only a draft'])
  expect(inputText()).not.toBe('only a draft')
  expect(lines()).not.toContain('only a draft')
})

test('before-first Bot changes are one-row, immutable and cannot downgrade uncertainty', () => {
  const state = w.manager!['deps'].sessionState!
  const owner = { surface: 'bot' as const, bot: coach.room, runId: randomUUID(), tabId: randomUUID(), host: 'codex' }
  const rows = ['A', 'B'].map(text => ({ id: text, text, hasImage: false, evidence: 'notDelivered' as const, attempt: 1, intent: 'closed' as const }))
  const old = { owner, botId: coach.id, botCreatedAt: coach.createdAt, revision: 1, unissued: true as const, draft: 'keep', rows }
  expect(state.saveBeforeFirst!({ ...old, rows: [], draft: '' })).toBe('unavailable')
  expect(state.saveBeforeFirst!(old)).toBe('saved')
  const uncertain = rows.map(r => ({ ...r, attempt: 2, evidence: 'unknown' as const, intent: 'unverified' as const }))
  const next = { ...old, revision: 2, rows: [rows[0], uncertain[1]] }
  for (const change of [{ ...next, revision: 3 }, { ...next, draft: '' }, { ...next, botId: randomUUID() },
    { ...next, rows: uncertain }, { ...next, rows: [rows[0], { ...uncertain[1], text: 'other' }] }]) {
    expect(state.changeBeforeFirst!(old, change)).toBe(false)
  }
  expect(state.changeBeforeFirst!(old, next)).toBe(true)
  expect(state.changeBeforeFirst!(next, { ...old, revision: 3 })).toBe(false)
  expect(state.readBeforeFirst!()).toEqual([next])
})

test('choosing a row after task stop in the same window cannot resurrect it on restart', async () => {
  await queue()
  w.manager!.stopRun(runId())
  await wait()
  await findRow('waiting B')
  await chooseOnce('waiting B')
  await reply()
  expect(heard()).toEqual(['first', 'waiting B'])
  await restart('kill')
  await findRow('waiting A')
  expect(lines().filter(t => t?.startsWith('waiting'))).toEqual(['waiting A'])
})

const inputText = () => (visible(screen(), 'textarea.ai-chat__input')[0] as HTMLTextAreaElement | undefined)?.value

function slowStart() {
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const start = FakeAcpClient.prototype.start
  jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(async function (this: FakeAcpClient) {
    await pending
    await start.call(this)
  })
  return release
}

function stoppedSnapshot() {
  return w['storage'].get(AI_RUN_SESSION_STATE_STORAGE_KEY) as {
    copies: { runId: string; botStartedAt?: number; copy: { rows: { text: string }[] } }[]
  }
}

async function stopFromRight(numbered: boolean) {
  unmountAll()
  w.openPane()
  await wait()
  const right = w.pane!
  if (!numbered) stallStartup()
  right.view.openNew({ bot: coach.room, host: 'codex' })
  await wait()
  if (numbered) await write('from the right', right.el)
  await write('waiting A', right.el)
  await write('waiting B', right.el)
  const id = right.view['chatTab']!.runId!
  const record = w.manager!.getRun(id)!
  expect(record.origin?.botOwner).toBeUndefined()
  expect(!!record.sessionId).toBe(numbered)
  w.manager!.stopRun(id)
  await wait()
  const snapshot = stoppedSnapshot()
  const source = snapshot.copies?.find(e => e.runId === id)
  expect(source?.copy.rows.map(r => r.text)).toContain('waiting A')
  return { source: source!, record }
}

describe.each<Exit>(['window', 'kill'])('Bot follow-up after %s', exit => {
  test('new text submitted from a copy follows its original session when the tab changes', async () => {
    await queue()
    const session = chat()['conversation']!.sessionId
    w.manager!.stopRun(runId())
    await restart(exit)
    await findRow('waiting B')
    const release = slowStart()
    enter('fresh words')
    await w.settle()
    await plus()
    const other = runId()
    release()
    await wait()
    expect(runId()).toBe(other)
    const reached = w.processes.filter(p => p.messages.includes('fresh words'))
    expect(reached.map(p => p.session?.id)).toEqual([session])
    expect(lines()).toEqual([])
    expect(inputText()).toBe('')
    reached[0].reply()
    await wait()
    await restart(exit)
    await findRow('waiting B')
    expect(lines().filter(t => t?.startsWith('waiting'))).toEqual(['waiting A', 'waiting B'])
    expect(heard()).toEqual(['first', 'fresh words'])
  })

  test('sending two rows separately preserves a draft in the box and on disk', async () => {
    stallStartup()
    await plus()
    await write('local A')
    await write('local B')
    await write('still typing', screen(), false)
    await close()
    await restart(exit)
    await findRow('local A')
    expect(inputText()).toBe('still typing')
    await chooseOnce('local B')
    await reply()
    const afterB = inputText()
    await chooseOnce('local A')
    await reply()
    const afterA = inputText()
    await restart(exit)
    expect([afterB, afterA, inputText()]).toEqual(['still typing', 'still typing', 'still typing'])
    expect(heard()).toEqual(['local B', 'local A'])
  })

  test.each([true, false])('right-only Bot stop is recoverable with a number=%s', async numbered => {
    await stopFromRight(numbered)
    await restart(exit)
    expect(w.manager!.chatRecoveries().filter(c => c.owner.bot)).toEqual([])
    await findRow('waiting A')
    const before = numbered ? ['from the right'] : []
    expect(heard()).toEqual(before)
    expect(lines().filter(t => t?.startsWith('waiting'))).toEqual(['waiting A', 'waiting B'])
    await chooseOnce('waiting B')
    await reply()
    await restart(exit)
    await findRow('waiting A')
    expect(lines().filter(t => t?.startsWith('waiting'))).toEqual(['waiting A'])
    expect(heard()).toEqual([...before, 'waiting B'])
  })
})

test('opening the right history before the board does not give the right a Bot copy', async () => {
  unmountAll()
  w.openPane()
  await wait()
  const right = w.pane!
  right.view.openNew({ bot: coach.room, host: 'codex' })
  await wait()
  await write('from the right', right.el)
  await write('waiting A', right.el)
  const id = right.view['chatTab']!.runId!
  const session = w.manager!.getRun(id)!.sessionId
  w.manager!.stopRun(id)
  await wait()
  jest.spyOn(w.manager!, 'prepareForRendererReload').mockImplementation(() => {})
  w.reload()
  await wait()
  const item = shown(w.pane!.el, '[data-session="' + session + '"] .ai-chat__row-self')
  expect(item).toBeDefined()
  item.click()
  await wait()
  expect(lines(w.pane!.el)).not.toContain('waiting A')
  expect(w.manager!.chatRecoveries().some(c => c.rows.some(r => r.text === 'waiting A'))).toBe(false)
  expect(heard()).toEqual(['from the right'])
  expect(JSON.stringify(w['storage'].get(AI_RUN_SESSION_STATE_STORAGE_KEY))).toContain('waiting A')
})

test('task stop warns once on a failed write and retries on the next save', async () => {
  await queue()
  const disk = w['storage']
  const set = disk.set.bind(disk)
  const notice = jest.spyOn(jest.requireMock('obsidian'), 'Notice')
  const writes = jest.spyOn(disk, 'set').mockImplementation((k, v) => {
    if (k.startsWith('taskchute-plus.ai-')) throw new Error('quota')
    return set(k, v)
  })
  w.manager!.stopRun(runId())
  await wait()
  expect(lines()).toEqual(expect.arrayContaining(['waiting A', 'waiting B']))
  expect(notice.mock.calls.filter(([text]) => text === 'Not saved. Copy your text before leaving this pane.')).toHaveLength(1)
  writes.mockRestore()
  w.manager!.persistSessionStateForRendererReload()
  await restart('kill')
  await findRow('waiting A')
  expect(lines()).toEqual(expect.arrayContaining(['waiting A', 'waiting B']))
  expect(heard()).toEqual(['first'])
})

test('closing a stopped tab keeps the draft beside its rows', async () => {
  await queue()
  await write('typing', screen(), false)
  w.manager!.stopRun(runId())
  await wait()
  await close()
  await restart('kill')
  await findRow('waiting A')
  expect(lines()).toEqual(expect.arrayContaining(['waiting A', 'waiting B']))
  expect(inputText()).toBe('typing')
  expect(heard()).toEqual(['first'])
})

test('a running manager follows a rename of a stopped right-only chat before its number', async () => {
  const { record } = await stopFromRight(false)
  jest.spyOn(w.manager!, 'prepareForRendererReload').mockImplementation(() => {})
  w.reload()
  await wait()
  await store.rename(coach, 'Mentor')
  await wait()
  expect(stoppedSnapshot().copies[0].botStartedAt).toBe(record.startedAt)
  await restart('kill')
  await findRow('waiting A')
  expect(lines()).toEqual(['waiting A', 'waiting B'])
  expect(heard()).toEqual([])
})

test('an offline rename and replacement cannot claim a right-only stopped chat', async () => {
  await stopFromRight(false)
  const disk = w['storage']
  const frozen = JSON.stringify([...disk])
  await store.rename(coach, 'Mentor')
  const other = await store.create('Coach', 'all', { host: 'codex' })
  disk.clear()
  for (const [key, value] of JSON.parse(frozen)) disk.set(key, value)
  await restart('kill', other.id)
  expect(await past()).toHaveLength(0)
  expect(JSON.stringify(stoppedSnapshot().copies)).toContain('waiting A')
  expect(heard()).toEqual([])
})

test.each(['missing', 'invalid', 'old'])('an unnumbered copy with %s start proof stays untouched', async kind => {
  const { source } = await stopFromRight(false)
  if (kind === 'missing') delete source.botStartedAt
  else source.botStartedAt = kind === 'old' ? Date.parse(coach.createdAt) - 1 : Number.NaN
  await restart('kill')
  expect(await past()).toHaveLength(0)
  expect(JSON.stringify(stoppedSnapshot().copies)).toContain('waiting A')
  expect(heard()).toEqual([])
})

test('a numbered legacy copy can use its thread start, retrying when binding fails', async () => {
  const { source } = await stopFromRight(true)
  delete source.botStartedAt
  const disk = w['storage']
  const set = disk.set.bind(disk)
  const writes = jest.spyOn(disk, 'set').mockImplementation((key, value) => {
    if (key === CHAT_THREADS_STORAGE_KEY && JSON.stringify(value).includes('botOwner')) throw new Error('quota')
    return set(key, value)
  })
  await restart('kill')
  expect(JSON.stringify(stoppedSnapshot().copies)).toContain('waiting B')
  writes.mockRestore()
  await restart('kill')
  await findRow('waiting B')
  expect(lines()).toEqual(expect.arrayContaining(['waiting A', 'waiting B']))
  expect(JSON.stringify(stoppedSnapshot())).not.toContain('waiting B')
  expect(heard()).toEqual(['from the right'])
})

test('a right-only copy stays in place until its newly identified destination can be saved', async () => {
  await stopFromRight(false)
  const disk = w['storage']
  const set = disk.set.bind(disk)
  const writes = jest.spyOn(disk, 'set').mockImplementation((key, value) => {
    if (key !== AI_RUN_SESSION_STATE_STORAGE_KEY && JSON.stringify(value)?.includes('waiting A')) throw new Error('quota')
    return set(key, value)
  })
  await restart('kill')
  expect(JSON.stringify(stoppedSnapshot().copies)).toContain('waiting A')
  writes.mockRestore()
  await restart('kill')
  await findRow('waiting A')
  expect(lines()).toEqual(['waiting A', 'waiting B'])
  expect(JSON.stringify(stoppedSnapshot())).not.toContain('waiting A')
  expect(heard()).toEqual([])
})

test('a different message from the chat cannot release or erase a draft after Send now', async () => {
  stallStartup()
  await plus()
  await write('local A')
  await write('local B')
  await write('still typing', screen(), false)
  await close()
  await restart('kill')
  await findRow('local A')
  await chooseOnce('local B')
  await reply()
  // A Bot block sends its own text without submitting the input.
  await chat()['send']({ text: 'another message', attachments: [] })
  await wait()
  await reply()
  await restart('kill')
  await findRow('local A')
  expect(inputText()).toBe('still typing')
  expect(heard()).toEqual(['local B', 'another message'])
})

test('an edited copy during a background start gives back the new message to its own tab', async () => {
  await queue()
  w.manager!.stopRun(runId())
  await restart('kill')
  await findRow('waiting A')
  const release = slowStart()
  enter('unsent edit')
  await w.settle()
  await plus()
  const state = w.manager!['deps'].sessionState!
  const copy = w.manager!.botCopies(coach)[0]
  expect(state.writeClosed!({ ...copy, revision: copy.revision + 1, draft: 'later' })).toBe('saved')
  release()
  await wait()
  expect(inputText()).toBe('')
  expect(heard()).toEqual(['first'])
  await findRow('waiting A')
  expect(inputText()).toContain('unsent edit')
})

test.each(['rename', 'delete'])('%s during a copy start returns the submission to the original Bot', async action => {
  await queue()
  w.manager!.stopRun(runId())
  await restart('kill')
  await findRow('waiting A')
  const backup = [...vault.texts]
  const release = slowStart()
  enter('give this back')
  await w.settle()
  const process = w.processes.at(-1)!
  if (action === 'rename') await store.rename(store.bot(coach.id)!, 'Mentor')
  else await store.remove(store.bot(coach.id)!)
  board['drawMain']()
  release()
  await wait()
  expect(heard()).toEqual(['first'])
  expect(process.isAlive).toBe(false)
  if (action === 'delete') {
    for (const [path, text] of backup) if (!vault.texts.has(path)) vault.add(path, text)
    await store.reload()
    board['drawMain']()
    await wait()
  }
  await findRow('waiting A')
  expect(inputText()).toBe('give this back')
})

test('Send now reports an unavailable workspace and keeps the row', async () => {
  await queue()
  w.manager!.stopRun(runId())
  await restart('kill')
  await findRow('waiting A')
  const notice = jest.spyOn(jest.requireMock('obsidian'), 'Notice')
  w.manager!['deps'].isWorkingFolderAllowed = () => false
  button(row('waiting A')!, 'Send now')!.click()
  await wait()
  expect(notice.mock.calls.filter(([text]) => text === 'Resend is unavailable. Your saved messages are still here.')).toHaveLength(1)
  expect(lines()).toContain('waiting A')
  expect(heard()).toEqual(['first'])
})

// Reopen from the same list a person can reach without restarting Obsidian.
async function openSaved() {
  const choices = await past()
  expect(choices).toHaveLength(1)
  await choices[0].open()
}

describe('Bot on the new waiting-message store', () => {
  test.each(['immediate', 'another tab', 'a minute'])('after row stop, %s, the list leads to each message and the draft', async how => {
    await queue()
    await write('not ready', screen(), false)
    w.manager!.stopRun(runId())
    await wait()
    if (how === 'a minute') await w.pass(60000)
    if (how === 'another tab') await plus()
    else await close()
    await openSaved()
    expect(lines().filter(t => t?.startsWith('waiting'))).toEqual(['waiting A', 'waiting B'])
    expect(inputText()).toBe('not ready')
    await chooseOnce('waiting B')
    await reply()
    expect(heard()).toEqual(['first', 'waiting B'])
    expect(inputText()).toBe('not ready')
    expect(lines()).toContain('waiting A')
  })

  test.each([true, false])('two pictures are offered separately, numbered=%s', async numbered => {
    if (!numbered) stallStartup()
    await plus()
    if (numbered) await write('first')
    for (const text of ['picture A', 'picture B']) {
      chat()['screen']!.composer.restore({ text, attachments: [{ kind: 'image', name: 'p.png', mimeType: 'image/png', data: 'AAAA' }] })
      await hit('.ai-chat__send')
    }
    w.manager!.stopRun(runId())
    await wait()
    await close()
    await restart('kill')
    await openSaved()
    const before = numbered ? ['first'] : []
    expect(heard()).toEqual(before)
    expect(inputText()).toBe('picture A')
    expect(lines().filter(t => t?.startsWith('picture'))).toEqual(['picture B'])
    await hit('.ai-chat__send')
    await reply()
    expect(heard()).toEqual([...before, 'picture A'])
    await restart('kill')
    if (inputText() !== 'picture B') await openSaved()
    expect(inputText()).toBe('picture B')
    expect(lines()).not.toContain('picture A')
    await hit('.ai-chat__send')
    await reply()
    expect(heard()).toEqual([...before, 'picture A', 'picture B'])
  })

  test.each([true, false])('copy actions wait for opening, failure=%s', async fail => {
    await queue()
    w.manager!.stopRun(runId())
    await restart('kill')
    await findRow('waiting A')
    const release = slowStart()
    if (fail) jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockRejectedValueOnce(new Error('unavailable'))
    button(row('waiting A')!, 'Send now')!.click()
    await wait()
    const enabled = visible(screen(), '.ai-chat__queued button:enabled').map(b => b.textContent)
    release()
    await wait()
    expect(enabled).not.toContain('Send now')
    if (fail) {
      expect(heard()).toEqual(['first'])
      await chooseOnce('waiting A')
    }
    expect(heard()).toEqual(['first', 'waiting A'])
  })

  test('window close during Bot startup keeps one tab after choosing a row', async () => {
    slowStart()
    await plus()
    await write('starting A')
    await write('starting B')
    const old = w.processes.at(-1)!
    await restart('window')
    expect(old.isAlive).toBe(false)
    await findRow('starting A')
    // Before it has a number, a Bot has no task prompt to continue.
    expect(button(screen(), 'Continue')).toBeUndefined()
    expect(heard()).toEqual([])
    expect(lines()).toEqual(['starting A', 'starting B'])
    await chooseOnce('starting B')
    await reply()
    const tabs = chat()['paneTabs'].filter(t => t.kind === 'chat' && t.runId === runId())
    expect(tabs).toHaveLength(1)
    expect(lines()).toContain('starting A')
    expect(heard()).toEqual(['starting B'])
  })

  test('two boards share the stop, one closes and the other sends without restarting', async () => {
    await queue()
    const other = await mount(coach)
    await close()
    board = other
    await findRow('waiting B')
    await chooseOnce('waiting B')
    await reply()
    expect(heard()).toEqual(['first', 'waiting B'])
    await restart('kill')
    await findRow('waiting A')
    expect(lines()).not.toContain('waiting B')
  })
})

async function rightHistory(id: string) {
  const right = w.pane!.el
  shown(right, '[data-session="' + id + '"] .ai-chat__row-self').click()
  await wait()
}

async function rightWithBot() {
  unmountAll()
  const thread = w.manager!.getChatThreads()!.find('claude', 'past-bot')!
  thread.startedAt = Date.now()
  w.manager!.getChatThreads()!.rename(thread.bot!, coach.room)
  w.openPane()
  await wait()
  await rightHistory('past-bot')
}

test.each([40251, 43134])('seed %i: the interrupted past Bot and the next submission remain separate', async seed => {
  await rightWithBot()
  if (seed === 43134) {
    w.openPane()
    await wait()
    await rightHistory('past-bot')
  }
  const [first, next] = seed === 40251 ? ['m4x', 'm5x'] : ['m2x', 'm3x']
  const right = w.pane!.el
  await write(first, right)
  w.processes.at(-1)!.die()
  await wait()
  await write(next, right)
  if (seed === 43134) {
    await write('m4x', right, false)
    await rightHistory('past-a')
    await write('m5x', right)
  }
  const before = heard()
  await restart('kill')
  if (seed === 40251) {
    await plus()
    await write('m6x')
    await stopReply()
  }
  await findRow(next)
  expect(lines().filter(t => t === next)).toHaveLength(1)
  expect([shown(screen(), '.ai-chat__messages').textContent, ...lines()].join(' ')).toContain(first)
  expect(inputText()).not.toContain(first)
  expect(heard()).toEqual([...before, ...(seed === 40251 ? ['m6x'] : [])])
  expect([inputText(), ...lines(), shown(screen(), '.ai-chat__messages').textContent].join(' ')).not.toContain(seed === 40251 ? 'm6x' : 'm5x')
  if (seed === 43134) {
    const boxes: string[] = []
    for (const pane of w.panes) {
      const tab = visible(pane.el, '.ai-chat__open-tab-button').find(b => b.textContent?.includes('past-bot'))
      expect(tab).toBeDefined()
      tab!.click()
      await wait()
      boxes.push((shown(pane.el, 'textarea.ai-chat__input') as HTMLTextAreaElement).value)
    }
    expect(boxes).toContain('m4x')
  }
})

test('seed 61180: two panes, close past Bot, send in new Bot, task stop before transcript, switch to past-a', async () => {
  await rightWithBot()
  const first = w.pane!
  first.view.openNew({ bot: coach.room, host: 'claude' })
  await wait()
  await rightHistory('past-bot')
  w.openPane()
  await wait()
  shown(first.el, '.ai-chat__open-tab.is-active .ai-chat__open-tab-close').click()
  await wait()
  enter('m1x', first.el)
  await w.settle()
  const id = first.view['chatTab']!.runId!
  expect(w.manager!.getRun(id)?.origin?.bot).toBe(coach.room)
  w.processes.at(-1)!.session!.said = []
  w.manager!.stopRun(id)
  await wait()
  await rightHistory('past-a')
  await write('m2x', w.pane!.el)
  await restart('kill')
  await findRow('m1x')
  expect(row('m1x')!.textContent).toContain('Delivery unconfirmed')
  expect(lines()).not.toContain('m2x')
  expect(heard()).toEqual(['m1x', 'm2x'])
})

async function sendOne(text: string) {
  const send = button(row(text)!, 'Send now')
  expect(send).toBeDefined()
  send!.click()
  await wait()
}

function visibleMessages() {
  return { box: inputText(), rows: lines(), heard: heard() }
}

test.each([1, 2])('Stop and close followed by Past chats keeps %i waiting messages out of the box', async count => {
  await plus()
  await write('m0')
  await reply()
  await write('m1')
  await write('m2')
  if (count === 2) {
    await write('m3')
    await write('draft', screen(), false)
  }
  await close()
  await openSaved()
  expect(visibleMessages()).toEqual({
    box: count === 1 ? '' : 'draft', rows: count === 1 ? ['m1', 'm2'] : ['m1', 'm2', 'm3'], heard: ['m0', 'm1'],
  })
  await sendOne('m2')
  await reply()
  expect(heard()).toEqual(['m0', 'm1', 'm2'])
  expect(lines()).not.toContain('m2')
  expect(inputText()).toBe(count === 1 ? '' : 'draft')
})

test('an empty Bot chat can send its first message after restart and binds its thread', async () => {
  await plus()
  await restart('window')
  await write('m0')
  expect(visibleMessages()).toEqual({ box: '', rows: [], heard: ['m0'] })
  const thread = w.manager!.getChatThreads()!.find('codex', w.processes.at(-1)!.session!.id)
  expect(thread?.botOwner).toEqual({ id: coach.id, createdAt: coach.createdAt })
})

async function stopTaskRow() {
  w.manager!.stopRun(runId())
  await w.pass(1000)
}

test.each([true, false])('after a second task stop a new submission or a chosen row goes once, fresh=%s', async fresh => {
  await plus()
  await write('m0')
  if (!fresh) await write('m1')
  await stopTaskRow()
  await write(fresh ? 'm1' : 'm2')
  await stopTaskRow()
  if (fresh) await write('m2')
  else await sendOne('m1')
  expect(visibleMessages()).toEqual({
    box: '', heard: fresh ? ['m0', 'm1', 'm2'] : ['m0', 'm2', 'm1'],
    rows: expect.arrayContaining(['m0', fresh ? 'm1' : 'm2']),
  })
  expect(lines()).toHaveLength(2)
  await reply()
  await restart('window')
  await openSaved()
  expect(inputText()).toBe('')
  expect(lines()).not.toContain(fresh ? 'm2' : 'm1')
  expect(heard()).toHaveLength(3)
})

test('an explicit Bot submission completes in its own chat when the board switches Bots during startup', async () => {
  const other = await store.create('Other', 'all', { host: 'codex' })
  await plus()
  await write('m0')
  const session = w.processes.at(-1)!.session!.id
  await write('m1')
  await stopTaskRow()
  const release = slowStart()
  await write('m2')
  board['botId'] = other.id
  board['drawMain']()
  await wait()
  release()
  await wait()
  expect(lines()).toEqual([])
  expect(inputText() ?? '').toBe('')
  board['botId'] = coach.id
  board['drawMain']()
  await wait()
  expect(visibleMessages()).toEqual({ box: '', rows: ['m0', 'm1'], heard: ['m0', 'm2'] })
  expect(w.processes.filter(p => p.messages.includes('m2')).map(p => p.session?.id)).toEqual([session])
})

const imageAttachment = { kind: 'image' as const, name: 'p.png', mimeType: 'image/png' as const, data: 'AAAA' }
async function stoppedPicture(text: string, another = true) {
  await plus()
  await write('m0')
  if (another) await write('m1')
  chat()['screen']!.composer.restore({ text, attachments: [imageAttachment] })
  await hit('.ai-chat__send')
  await stopTaskRow()
  expect(inputText()).toBe(text)
  expect(lines()).not.toContain(text)
}

test('reattaching a picture before switching tabs keeps the attachment with the caption', async () => {
  await stoppedPicture('p1', false)
  chat()['screen']!.composer.restore({ text: '', attachments: [imageAttachment] })
  await plus()
  shown(screen(), '.ai-chat__tab-row [role="tab"]').click()
  await wait()
  expect(chat()['screen']!.composer.draft.attachments).toEqual([imageAttachment])
  expect(visibleMessages()).toEqual({ box: 'p1', rows: ['m0'], heard: ['m0'] })
  await hit('.ai-chat__send')
  expect(heard()).toEqual(['m0', 'p1'])
  expect(JSON.stringify(w.processes.at(-1)!.prompts.at(-1))).toContain('AAAA')
  expect(lines()).not.toContain('p1')
  expect(inputText()).toBe('')
})

test('closing during another row’s startup leaves one picture caption and no second send after restart', async () => {
  await stoppedPicture('p2')
  const release = slowStart()
  await sendOne('m1')
  await close()
  release()
  await wait()
  await openSaved()
  expect(visibleMessages()).toEqual({ box: 'p2', rows: ['m0', 'm1'], heard: ['m0'] })
  await hit('.ai-chat__send')
  await reply()
  await restart('window')
  await openSaved()
  expect(visibleMessages()).toEqual({ box: '', rows: ['m0', 'm1'], heard: ['m0', 'p2'] })
})

test.each([false, true])('a picture stays in the box exactly once after sending another row, second stop=%s', async again => {
  const text = again ? 'p2' : 'p3'
  await stoppedPicture(text)
  await sendOne('m1')
  if (again) await stopTaskRow()
  else await reply()
  expect(inputText()).toBe(text)
  expect(lines()).not.toContain(text)
  await restart('window')
  await openSaved()
  expect(visibleMessages()).toEqual({ box: text, rows: again ? ['m1', 'm0'] : ['m0'], heard: ['m0', 'm1'] })
  await hit('.ai-chat__send')
  await reply()
  expect(heard()).toEqual(['m0', 'm1', text])
  expect(inputText()).toBe('')
  expect(lines()).not.toContain(text)
})

describe.each(['window', 'kill'] as const)('right Bot image after %s', exit => {
  test.each([['die', false], ['die', true], ['stop', false], ['stop', true]] as const)(
    '%s, another message waits=%s: an unconfirmed image never returns to the box', async (end, waiting) => {
      await rightWithBot()
      const pane = w.pane!
      pane.view['screen']!.composer.restore({ text: 'm4', attachments: [imageAttachment] })
      shown(pane.el, '.ai-chat__send').click()
      await wait()
      if (waiting) await write('m5', pane.el)
      expect(heard()).toEqual(['m4'])
      if (end === 'die') w.processes.at(-1)!.die()
      else shown(pane.el, '.ai-chat__send[aria-label="Stop"]').click()
      await wait()
      const previous = World.leave
      try {
        World.leave = exit === 'window' ? 'quit' : 'killed'
        w.reload()
      } finally { World.leave = previous }
      await wait()
      const right = w.pane!.el
      shown(right, '[data-run] .ai-chat__row-self').click()
      await wait()
      const resume = button(right, 'Continue')
      if (resume) {
        resume.click()
        await wait()
        await reply()
      }
      const box = shown(right, 'textarea.ai-chat__input') as HTMLTextAreaElement
      expect(box.value).not.toContain('m4')
      const rows = visible(right, '.ai-chat__queued').map(r => [
        r.querySelector('.ai-chat__queued-label')?.textContent, r.querySelector('.ai-chat__queued-text')?.textContent,
      ])
      expect(rows).toContainEqual(['Delivery unconfirmed', 'm4'])
      expect(!!resume).toBe(end === 'die')
      if (waiting) expect(rows).toContainEqual(['Not sent', 'm5'])
      expect(heard().filter(t => t === 'm4' || t === 'm5')).toEqual(['m4'])
    })
})

describe.each(['stop', 'interruption'])('submitting from a Bot copy after %s', before => {
  async function prepare() {
    await plus()
    await write('m0')
    if (before === 'stop') await stopTaskRow()
    else await restart('window')
    expect(row('m0')?.textContent).toContain('Delivery unconfirmed')
  }

  const endings = ['window', 'kill', 'close', 'stop reply', 'stop run'] as const
  test.each(endings.flatMap(end => [true, false].map(image => ({ end, image }))))(
    'keeps one submission through $end during startup, image=$image', async ({ end, image }) => {
      await prepare()
      const release = slowStart()
      if (image) chat()['screen']!.composer.restore({ text: '', attachments: [imageAttachment] })
      await write('m1')
      expect(heard()).toEqual(['m0'])
      if (end === 'close') await close()
      if (end === 'stop reply') await stopReply()
      if (end === 'stop run') {
        const run = w.manager!.getRuns().find(r => r.status === 'running')!
        w.manager!.stopRun(run.id)
        await wait()
      }
      if (end === 'stop reply') {
        release()
        await wait()
      } else await restart(end === 'kill' ? 'kill' : 'window')
      await openSaved()
      expect(visibleMessages()).toEqual({ heard: ['m0'], box: image ? 'm1' : '', rows: image ? ['m0'] : ['m0', 'm1'] })
      if (image) {
        expect(chat()['screen']!.composer.draft.attachments).toEqual([])
        chat()['screen']!.composer.restore({ text: '', attachments: [imageAttachment] })
        await hit('.ai-chat__send')
      } else {
        expect(row('m1')?.textContent).toContain('Not sent')
        await sendOne('m1')
      }
      await reply()
      await restart('kill')
      await openSaved()
      expect(visibleMessages()).toEqual({ heard: ['m0', 'm1'], box: '', rows: ['m0'] })
    })

  test('a later draft stays separate when the start is stopped', async () => {
    await prepare()
    const release = slowStart()
    await write('m1')
    await write('later', screen(), false)
    w.manager!.stopRun(w.manager!.getRuns().find(r => r.status === 'running')!.id)
    release()
    await wait()
    await openSaved()
    expect(visibleMessages()).toEqual({ heard: ['m0'], box: 'later', rows: ['m0', 'm1'] })
  })

  test('the copy holds the submission before launch and retires it after delivery', async () => {
    await prepare()
    const snapshots: string[][] = []
    const manager = w.manager!
    const resume = manager.resumeAgentSession.bind(manager)
    jest.spyOn(manager, 'resumeAgentSession').mockImplementationOnce(options => {
      snapshots.push(manager.botCopies(coach).flatMap(c => c.rows.map(r => r.text)))
      return resume(options)
    })
    await write('m1')
    expect(snapshots).toEqual([['m0', 'm1']])
    await reply()
    await restart('window')
    await openSaved()
    expect(visibleMessages()).toEqual({ heard: ['m0', 'm1'], box: '', rows: ['m0'] })
  })

  test('failed saving before a start leaves the submission available for retry', async () => {
    await prepare()
    const writes = jest.spyOn(w.manager!['deps'].sessionState!, 'writeClosed').mockReturnValue('unsaved')
    await write('m1')
    expect(visibleMessages()).toEqual({ heard: ['m0'], box: 'm1', rows: ['m0'] })
    writes.mockRestore()
    await hit('.ai-chat__send')
    await reply()
    expect(heard()).toEqual(['m0', 'm1'])
  })
})

test.each(['window', 'kill'] as const)('Bot startup boundary after %s: handed messages always require confirmation', async exit => {
  await plus()
  await write('m0')
  await stopTaskRow()
  const release = slowStart()
  await write('m1')
  const saved = w.manager!.botCopies(coach).flatMap(c => c.rows).find(r => r.text === 'm1')
  expect(saved?.evidence).toBe('notDelivered')
  release()
  await wait()
  expect(heard()).toEqual(['m0', 'm1'])
  await restart(exit)
  await openSaved()
  expect(row('m1')?.textContent).toContain('Delivery unconfirmed')
  expect(button(row('m1')!, 'Send now')).toBeUndefined()
  expect(inputText()).toBe('')
  expect(heard()).toEqual(['m0', 'm1'])
})

test('Bot startup boundary after a failed connection keeps a retryable row instead of losing the submission', async () => {
  await plus()
  await write('m0')
  await stopTaskRow()
  jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockRejectedValueOnce(new Error('unavailable'))
  await write('m1')
  expect(visibleMessages()).toEqual({ heard: ['m0'], box: '', rows: ['m0', 'm1'] })
  expect(w.manager!.botCopies(coach).flatMap(c => c.rows.map(r => r.text))).toEqual(['m0', 'm1'])
  await sendOne('m1')
  await reply()
  expect(heard()).toEqual(['m0', 'm1'])
})

test('Bot startup boundary after reload keeps both submissions separate across another restart', async () => {
  await plus()
  await write('m0')
  await restart('window')
  slowStart()
  await write('m1')
  await write('m2')
  await restart('reload')
  await restart('kill')
  await openSaved()
  expect(visibleMessages()).toEqual({ heard: ['m0'], box: '', rows: ['m0', 'm1', 'm2'] })
  await sendOne('m2')
  await reply()
  expect(visibleMessages()).toEqual({ heard: ['m0', 'm2'], box: '', rows: ['m0', 'm1'] })
})

describe.each(['stop', 'restart'])('Bot resumes after %s', how => {
  test.each(['none', 'first', 'second'])('new submissions drain in order while older rows wait, image=%s', async image => {
    await plus()
    await write('m0')
    await write('older')
    if (how === 'stop') await stopTaskRow()
    else await restart('window')
    const release = slowStart()
    if (image === 'first') chat()['screen']!.composer.restore({ text: '', attachments: [imageAttachment] })
    await write('m1')
    if (image === 'second') chat()['screen']!.composer.restore({ text: '', attachments: [imageAttachment] })
    await write('m2')
    release()
    await wait()
    expect(visibleMessages()).toEqual({ heard: ['m0', 'm1'], box: '', rows: ['m0', 'older', 'm2'] })
    if (image === 'first') expect(JSON.stringify(w.processes.at(-1)!.prompts.at(-1))).toContain('AAAA')
    await reply()
    expect(visibleMessages()).toEqual({ heard: ['m0', 'm1', 'm2'], box: '', rows: ['m0', 'older'] })
    if (image === 'second') expect(JSON.stringify(w.processes.at(-1)!.prompts.at(-1))).toContain('AAAA')
    await reply()
    await restart('kill')
    await openSaved()
    expect(visibleMessages()).toEqual({ heard: ['m0', 'm1', 'm2'], box: '', rows: ['m0', 'older'] })
  })
})

test.each(['m2', 'm2\nm2'])('Bot reopening a restored draft more than once preserves %j exactly', async text => {
  await plus()
  await write('m0')
  await stopTaskRow()
  const release = slowStart()
  await write('m1')
  await write(text, screen(), false)
  release()
  await wait()
  await reply()
  await restart('window', coach.id, true)
  expect(inputText()).toBe(text)
  await (await past(text))[0].open()
  await (await past(text))[0].open()
  expect(inputText()).toBe(text)
  await hit('.ai-chat__send')
  expect(heard()).toEqual(['m0', 'm1', text])
})

test.each(['box', 'row'])('Bot before a number keeps a submission while resuming from the %s', async start => {
  slowStart()
  await plus()
  await write('m2')
  await stopTaskRow()
  await openSaved()
  slowStart()
  if (start === 'row') await sendOne('m2')
  await write('m3')
  await restart('window')
  await openSaved()
  expect(visibleMessages()).toEqual({ heard: [], box: '', rows: ['m2', 'm3'] })
  await sendOne('m3')
  await reply()
  expect(heard()).toEqual(['m3'])
})

test('Bot startup boundary after a Send now selection protects subsequent input as its own row', async () => {
  await plus()
  await write('m0')
  await write('m1')
  await stopTaskRow()
  slowStart()
  await sendOne('m1')
  await write('m2')
  await restart('kill')
  await openSaved()
  expect(visibleMessages()).toEqual({ heard: ['m0'], box: '', rows: ['m0', 'm1', 'm2'] })
})

test('Bot startup boundary after a board switch and a task stop keeps the submitted row', async () => {
  const other = await store.create('Other', 'all', { host: 'codex' })
  await plus()
  await write('m0')
  await restart('kill')
  const release = slowStart()
  await write('m1')
  for (const id of [other.id, coach.id]) {
    board['botId'] = id
    board['drawMain']()
    await wait()
  }
  w.manager!.stopRun(w.manager!.getRuns().find(r => r.status === 'running')!.id)
  release()
  await wait()
  await restart('kill')
  await openSaved()
  expect(visibleMessages()).toEqual({ heard: ['m0'], box: '', rows: ['m0', 'm1'] })
})

test.each(['window', 'kill'] as const)('Bot startup boundary after %s keeps the image marker after handoff', async exit => {
  await plus()
  await write('m0')
  await stopTaskRow()
  chat()['screen']!.composer.restore({ text: 'p1', attachments: [imageAttachment] })
  await hit('.ai-chat__send')
  expect(heard()).toEqual(['m0', 'p1'])
  await restart(exit)
  await openSaved()
  expect(visibleMessages()).toEqual({ heard: ['m0', 'p1'], box: '', rows: expect.arrayContaining(['m0', 'p1']) })
  expect(row('p1')?.textContent).toContain('Delivery unconfirmed')
  expect(button(row('p1')!, 'Resend')).toBeUndefined()
  expect(w.manager!.botCopies(coach).flatMap(c => c.rows).find(r => r.text === 'p1')?.hasImage).toBe(true)
})

describe('281 Past chats without a local transcript', () => {
  test.each(['draft', 'rows', 'both', 'failure', 'tab', 'bot'])('%s preserves the copy and never sends while reading', async kind => {
    w.canRead = false
    await plus()
    await write('Question')
    await reply()
    if (kind !== 'draft') {
      await write('Working')
      await write('Keep')
    }
    if (kind !== 'rows') await write('Half written', screen(), false)
    await close()
    const previous = heard()
    const release = kind === 'bot' || kind === 'tab' ? slowStart() : undefined
    if (kind === 'failure') jest.spyOn(FakeAcpClient.prototype, 'start').mockRejectedValueOnce(new Error('offline'))
    const calls = jest.spyOn(FakeAcpClient.prototype, 'resumeSession')
    await openSaved()
    if (release) {
      if (kind === 'tab') await plus()
      else board = await mount(await store.create('Other', 'all', { host: 'codex' }))
      release()
      await wait()
      expect(screen().textContent).not.toContain('Reply 1')
      expect(lines()).not.toContain('Keep')
      if (kind === 'bot') board = await mount(coach)
      await openSaved()
    }
    expect(inputText()).toBe(kind === 'rows' ? '' : 'Half written')
    if (kind !== 'draft') expect(lines().filter(t => t === 'Keep')).toHaveLength(1)
    if (kind !== 'failure') {
      expect(calls).toHaveBeenCalled()
      expect(screen().textContent).toContain('Reply 1')
    }
    expect(heard()).toEqual(previous)
  })
})

test('281 draft already on a resumed tab is not restored twice at task stop', async () => {
  await plus()
  await write('first')
  await write('one')
  await stopTaskRow()
  await write('draft', screen(), false)
  await sendOne('one')
  await stopTaskRow()
  expect(inputText()).toBe('draft')
  await hit('.ai-chat__send')
  expect(heard()).toEqual(['first', 'one', 'draft'])
})

test('281 reattached picture submitted during opening survives the next submission', async () => {
  await stoppedPicture('picture')
  const release = slowStart()
  await sendOne('m1')
  chat()['screen']!.composer.restore({ text: '', attachments: [imageAttachment] })
  await hit('.ai-chat__send')
  await write('new', screen(), false)
  release()
  await wait()
  expect(inputText()).toBe('new')
  expect(row('picture')!.textContent).not.toContain('Images were not saved')
  await hit('.ai-chat__send')
  await reply()
  await reply()
  expect(heard()).toEqual(['m0', 'm1', 'picture', 'new'])
  expect(JSON.stringify(w.processes.at(-1)!.prompts[1])).toContain('AAAA')
})

describe('281 start failure', () => {
  test.each(['window', 'kill', 'close', 'retry'])('both submissions stay in their rows after %s', async how => {
    await plus()
    await write('first')
    await write('held')
    await stopTaskRow()
    const notice = jest.spyOn(jest.requireMock('obsidian'), 'Notice')
    const release = slowStart()
    jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockRejectedValueOnce(new Error('offline'))
    await write('one')
    await write('two')
    release()
    await wait()
    expect(notice.mock.calls.some(([text]) => text === 'offline')).toBe(true)
    if (how === 'close') await close()
    if (how !== 'retry') {
      await restart(how === 'kill' ? 'kill' : 'window')
      await openSaved()
    }
    expect(visibleMessages()).toEqual({ box: '', rows: ['first', 'held', 'one', 'two'], heard: ['first'] })
    await sendOne('two')
    await reply()
    expect(heard()).toEqual(['first', 'two'])
    expect(lines()).toEqual(['first', 'held', 'one'])
  })

  test.each([false, true])('sign in on a selected row, cancelled=%s', async cancel => {
    await plus()
    await write('first')
    await write('one')
    await write('two')
    await stopTaskRow()
    const start = FakeAcpClient.prototype.start
    jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(async function (this: FakeAcpClient) {
      this.auth = 'unauthenticated'
      this.signInMethods = [{ id: 'browser', name: 'Browser' }]
      await start.call(this)
    })
    if (cancel) jest.spyOn(FakeAcpClient.prototype, 'signIn').mockImplementationOnce(() => new Promise(() => {}))
    await sendOne('one')
    button(screen(), 'Sign in')!.click()
    await wait()
    if (cancel) {
      button(screen(), 'Cancel')!.click()
      await wait()
      expect(lines()).toContain('one')
      expect(heard()).toEqual(['first'])
    } else {
      await reply()
      expect(heard()).toEqual(['first', 'one'])
      expect(lines()).toContain('two')
    }
  })

  test('a reattached picture can be retried on the same tab', async () => {
    await stoppedPicture('picture')
    jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockRejectedValueOnce(new Error('offline'))
    const attach = () => chat()['screen']!.composer.restore({ text: '', attachments: [imageAttachment] })
    attach()
    await hit('.ai-chat__send')
    expect(inputText()).toBe('picture')
    expect(lines()).not.toContain('picture')
    attach()
    await hit('.ai-chat__send')
    await reply()
    expect(heard()).toEqual(['m0', 'picture'])
    expect(JSON.stringify(w.processes.at(-1)!.prompts)).toContain('AAAA')
  })
})

test('281 missing setup is visible and never releases a pending message', async () => {
  await queue()
  await stopTaskRow()
  const factory = w.manager!['deps'].chat!
  const create = factory.createConversation.bind(factory)
  jest.spyOn(factory, 'createConversation').mockImplementationOnce(options => {
    const reader = create(options)
    jest.spyOn(reader['deps'], 'checkSetup').mockResolvedValue([{ id: 'cli', state: { kind: 'missing' } }])
    return reader
  })
  jest.spyOn(FakeAcpClient.prototype, 'start').mockRejectedValueOnce(new Error('missing'))
  await sendOne('waiting A')
  expect(shown(screen(), '.ai-chat__card.is-setup').textContent).toContain('was not found')
  expect(lines()).toContain('waiting A')
  expect(heard()).toEqual(['first'])
})

test('281 before first close during startup stops the selected submission', async () => {
  slowStart()
  await plus()
  await write('held')
  await stopTaskRow()
  await openSaved()
  const release = slowStart()
  await write('next')
  await close()
  release()
  await wait()
  expect(heard()).toEqual([])
  await openSaved()
  expect(lines()).toEqual(['held', 'next'])
})

test('281 before first stopped copy permits a draft when closed after migration', async () => {
  slowStart()
  await plus()
  await write('held')
  await stopTaskRow()
  await past()
  await write('draft', screen(), false)
  await close()
  expect(visible(screen(), '.ai-chat__start')).toHaveLength(1)
  await restart('kill')
  await openSaved()
  expect(visibleMessages()).toEqual({ heard: [], rows: ['held'], box: 'draft' })
})

test.each([false, true])('281 restoring the Bot board before the right chat keeps the same warning, picture=%s', async picture => {
  await rightWithBot()
  if (picture) w.pane!.view['screen']!.composer.restore({ text: '', attachments: [imageAttachment] })
  await write('question', w.pane!.el)
  w.processes.at(-1)!.die()
  await wait()
  await restart('reload')
  await findRow('question')
  const right = w.pane!.el
  shown(right, '[data-run] .ai-chat__row-self').click()
  await wait()
  expect(lines(right)).toEqual(['question'])
  button(right, 'Continue')!.click()
  await wait()
  await reply()
  expect(lines(right)).toEqual(['question'])
  expect(visible(right, '.ai-chat__queued')[0].textContent).toContain('Delivery unconfirmed')
  expect(heard().filter(t => t === 'question')).toHaveLength(1)
})

test('281 a submission in the right Bot before agent startup survives a renderer reload', async () => {
  await rightWithBot()
  slowStart()
  await write('before ready', w.pane!.el)
  expect(heard()).toEqual([])
  await restart('reload')
  await findRow('before ready')
  expect(heard()).toEqual([])
})

test('281 both forms of an unconfirmed row allow the caption to wrap', async () => {
  await queue()
  await stopTaskRow()
  expect(row('first')!.hasClass('has-warning')).toBe(true)
  expect(row('first')!.parentElement!.hasClass('has-warning')).toBe(true)
  await sendOne('waiting B')
  await reply()
  expect(row('first')!.hasClass('has-warning')).toBe(true)
  expect(row('waiting A')!.hasClass('has-warning')).toBe(false)
})

test.each(['sent', 'waiting', 'only'])('281 right Bot keeps the reattach warning for a %s image', async kind => {
  await rightWithBot()
  if (kind !== 'sent') await write('working', w.pane!.el)
  w.pane!.view['screen']!.composer.restore({ text: kind === 'only' ? '' : 'picture', attachments: [imageAttachment] })
  shown(w.pane!.el, '.ai-chat__send').click()
  await wait()
  const before = heard()
  w.reload()
  await wait()
  const right = w.pane!.el
  shown(right, '[data-run] .ai-chat__row-self').click()
  await wait()
  button(right, 'Continue')!.click()
  await wait()
  await reply()
  const line = visible(right, '.ai-chat__queued').at(-1)!
  expect(line.textContent).toContain('Images were not saved. Attach them again before sending.')
  expect(button(line, 'Resend') ?? button(line, 'Send now')).toBeUndefined()
  expect(heard().filter(t => t !== 'Continue')).toEqual(before)
  if (kind === 'waiting') {
    shown(line, '[aria-label="Edit"]').click()
    await wait()
    shown(right, '.ai-chat__send').click()
    await wait()
    expect(heard().filter(t => t !== 'Continue')).toEqual(before)
    w.pane!.view['screen']!.composer.restore({ text: '', attachments: [imageAttachment] })
    shown(right, '.ai-chat__send').click()
    await wait()
    expect(heard().filter(t => t === 'picture')).toHaveLength(1)
    expect(JSON.stringify(w.processes.at(-1)!.prompts.at(-1))).toContain('AAAA')
  }
})

test.each(['window', 'stop', 'before first'])('281 the owner can remove one held image after %s', async how => {
  if (how === 'before first') slowStart()
  await plus()
  await write('working')
  await write('keep')
  await write('remove')
  for (const text of ['first image', 'picture']) {
    chat()['screen']!.composer.restore({ text, attachments: [imageAttachment] })
    await hit('.ai-chat__send')
  }
  await write('draft', screen(), false)
  if (how !== 'window') await stopTaskRow()
  if (how === 'window') await restart('window')
  await findRow('remove')
  for (const name of ['remove', 'picture']) {
    shown(row(name)!, '[aria-label="Remove"]').click()
    await wait()
    expect(lines()).not.toContain(name)
  }
  await restart('kill')
  await findRow('keep')
  expect(lines()).not.toContain('remove')
  expect(lines()).not.toContain('picture')
  expect(inputText()).not.toBe('picture')
  expect(heard()).toEqual(how === 'before first' ? [] : ['working'])
})

test('281 removing a pending message on the right also updates the interrupted Bot record', async () => {
  await rightWithBot()
  for (const text of ['first', 'remove', 'keep']) await write(text, w.pane!.el)
  for (const remove of [true, false]) {
    w.reload()
    await wait()
    const right = w.pane!.el
    shown(right, '[data-run] .ai-chat__row-self').click()
    await wait()
    if (remove) {
      const line = visible(right, '.ai-chat__queued').find(r => r.textContent?.includes('remove'))!
      shown(line, '[aria-label="Remove"]').click()
      await wait()
    }
    expect(lines(right)).toEqual(['first', 'keep'])
    expect(heard()).toEqual(['first'])
  }
})

test('281 selecting a shared Bot row on the right consumes only that row once', async () => {
  await rightWithBot()
  for (const text of ['first', 'chosen', 'keep']) await write(text, w.pane!.el)
  await restart('reload')
  await findRow('chosen')
  const right = w.pane!.el
  shown(right, '[data-run] .ai-chat__row-self').click()
  await wait()
  const line = visible(right, '.ai-chat__queued').find(r => r.textContent?.includes('chosen'))!
  button(line, 'Send now')!.click()
  await wait()
  await reply()
  expect(heard()).toEqual(['first', 'chosen'])
  expect(lines(right)).toEqual(['first', 'keep'])
  await restart('kill')
  await findRow('keep')
  expect(lines()).not.toContain('chosen')
})

test('281 a text warning in the right Bot still asks before resending after Continue', async () => {
  await rightWithBot()
  await write('plain', w.pane!.el)
  w.processes.at(-1)!.die()
  await wait()
  w.reload()
  await wait()
  const right = w.pane!.el
  shown(right, '[data-run] .ai-chat__row-self').click()
  await wait()
  button(right, 'Continue')!.click()
  await wait()
  await reply()
  button(right, 'Resend')!.click()
  await wait()
  expect(w.confirm?.textContent).toMatch(/duplicate/i)
  button(w.confirm!, 'Cancel')!.click()
  await wait()
  expect(heard()).toEqual(['plain', 'Continue'])
})

test('281 Past chats restores a draft only once after resuming a saved row and reloading', async () => {
  await plus()
  await write('m0')
  await write('m1')
  await restart('kill')
  button(row('m1')!, 'Send now')!.click()
  await write('draft', screen(), false)
  await w.pass(1500)
  await restart('reload')
  await openSaved()
  board['botId'] = (await store.create('Other', 'all', { host: 'codex' })).id
  board['drawMain']()
  await wait()
  board['botId'] = coach.id
  board['drawMain']()
  await wait()
  await openSaved()
  expect(inputText()).toBe('draft')
  expect(heard()).toEqual(['m0', 'm1'])
})

describe('281 one Bot queue across both panes', () => {
  async function shared(rename = false) {
    await queue()
    if (rename) await store.rename(coach, 'Mentor')
    await restart('window')
    await findRow('waiting A')
    w.openPane()
    await wait()
    const right = w.pane!.el
    shown(right, '[data-run] .ai-chat__row-self').click()
    await wait()
    expect(lines(right)).toContain('waiting A')
    return right
  }

  function action(root: HTMLElement, name = 'Send now') {
    const line = visible(root, '.ai-chat__queued').find(r => r.textContent?.includes('waiting A'))!
    return name === 'Remove' ? shown(line, '[aria-label="Remove"]') : button(line, name)!
  }

  test.each(['middle', 'right', 'busy', 'rename', 'opening'])('a single selection, %s first', async kind => {
    const right = await shared(kind === 'rename')
    const first = kind === 'right' ? right : screen()
    const other = first === right ? screen() : right
    const release = kind === 'opening' ? slowStart() : undefined
    action(first).click()
    await wait()
    if (release) {
      expect(lines(other)).not.toContain('waiting A')
      release()
      await wait()
    }
    if (kind !== 'busy') await reply()
    expect(lines(other)).not.toContain('waiting A')
    await write('new', other)
    for (let i = 0; i < 2; i++) await reply()
    expect(heard()).toEqual(['first', 'waiting A', 'new'])
    for (const pane of [screen(), right]) {
      expect(lines(pane)).toEqual(['first', 'waiting B'])
    }
  })

  test.each([true, false])('right removes one while middle starting=%s', async opening => {
    const right = await shared()
    const release = opening ? slowStart() : undefined
    if (opening) await write('new')
    action(right, 'Remove').click()
    await wait()
    if (!opening) await write('new')
    release?.()
    await wait()
    await reply()
    expect(heard()).toEqual(['first', 'new'])
    expect(lines()).toEqual(['first', 'waiting B'])
    expect(lines(right)).toEqual(lines())
  })

  test('typing on the right while starting in the middle never replaces the offered picture', async () => {
    await plus()
    await write('working')
    await write('chosen')
    chat()['screen']!.composer.restore({ text: 'picture', attachments: [imageAttachment] })
    await hit('.ai-chat__send')
    await restart('window')
    expect(inputText()).toBe('picture')
    w.openPane()
    await wait()
    const right = w.pane!.el
    shown(right, '[data-run] .ai-chat__row-self').click()
    await wait()
    const release = slowStart()
    await sendOne('chosen')
    await write('from right', right)
    release()
    await wait()
    await reply()
    await reply()
    expect(heard()).toEqual(['working', 'chosen', 'from right'])
    await restart('kill')
    expect([...lines(), inputText()].filter(text => text === 'picture')).toHaveLength(1)
  })

  test('right removes a pending picture offered in the middle', async () => {
    await plus()
    await write('working')
    chat()['screen']!.composer.restore({ text: 'waiting A', attachments: [imageAttachment] })
    await hit('.ai-chat__send')
    await restart('window')
    expect(inputText()).toBe('waiting A')
    w.openPane()
    await wait()
    const right = w.pane!.el
    shown(right, '[data-run] .ai-chat__row-self').click()
    await wait()
    action(right, 'Remove').click()
    await wait()
    expect(inputText()).toBe('')
    expect(heard()).toEqual(['working'])
  })
})
