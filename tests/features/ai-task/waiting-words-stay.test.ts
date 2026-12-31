import { Notice, TFile } from 'obsidian'
import { AcpAuthRequiredError } from '@/features/ai-task/acp/AcpClient'
import { AcpRequestError } from '@/features/ai-task/acp/AcpConnection'
import { FakeAcpClient } from './chat/fakeAcpClient'
import { AgentSessionHistory } from '@/features/ai-task/sessions/AgentSessionHistory'
import { AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { ACTIONS } from './chatTabs/chatTabsActions'
import { COURSE, World } from './chatTabs/chatTabsWorld'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('./chatTabs/fakeObsidian')>('./chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('./chatTabs/fakeShells')>('./chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('./chatTabs/fakeShells')>('./chatTabs/fakeShells').FakeFitAddon }))

/** Everything the person was told in a notice. */
const notices = (): string => jest.mocked(Notice).mock.calls.map(([text]) => (typeof text === 'string' ? text : '')).join()

const TASK = 'Tasks/T.md'
const TASK_ID = '00000000-0000-4000-8000-000000000001'
const noteAt = (path: string) => Object.assign(new TFile(), { path, basename: 'T', stat: { mtime: 10, size: 20, ctime: 1 } })
let note = noteAt(TASK)
/** Every note with the id of the task; those in the folder of the tasks are looked through. */
let notes = [note]
const inTaskFolder = () => notes.filter(({ path }) => path.startsWith('Tasks/'))
/** What the index says of a note with the id. */
let meta: Record<string, unknown> | null
let project = COURSE
/** The pane lists the projects that are not finished. */
let projectIs: 'open' | 'finished' | 'deleted' = 'open'
/** A task of no project, only of a goal. */
let goal: string | undefined
/** What is asked for in the note of the task. */
let request = ''
let w: World

/** As in Obsidian: one app, and a task note that is there. */
function share(): void {
  const deps = w.manager!['deps']
  const app = w['app']
  const find = (path: string) => notes.find((each) => each.path === path) ?? null
  Object.assign(app.vault, deps.app.vault, { getAbstractFileByPath: find, getFileByPath: find })
  Object.assign(app.metadataCache, {
    getFileCache: (file: unknown) => (notes.includes(file as TFile) && meta ? { frontmatter: meta } : null),
  })
  Object.assign(deps, { app })
  deps.listTaskNotes = inTaskFolder
  deps.chatOriginProvider!.getOrigin = () => (goal ? { goal } : { project })
  Object.assign(app.vault, { cachedRead: () => Promise.resolve(request) })
}
async function openRight(): Promise<void> {
  w.openPane()
  Object.assign(w.pane!.view['host'], { projects: () => (projectIs === 'open' ? [{ path: project, name: 'Course' }] : []), projectName: (path: string) => (path === project && projectIs !== 'deleted' ? 'Course' : undefined) })
  // What the plugin does for a chat of a task whose note is there.
  w.pane!.view['host'].resumeTask = (async (chat: { host: 'claude'; sessionId?: string; cwd?: string; taskPath?: string }) => {
    if (chat.taskPath !== note.path) return undefined
    const manager = w.manager!
    const session = { prompt: '', cwd: chat.cwd ?? '/vault', resumeSessionId: chat.sessionId }
    const options = { host: chat.host, modelId: '', effort: 'automatic', mode: 'brainstorm', session }
    // The timer of a task that Obsidian cut off kept running, and is taken over.
    const recoveringTimer = manager.getRuns().some((run) => run.status === 'interrupted' && run.taskPath === note.path && run.host === chat.host && run.sessionId === chat.sessionId)
    return (await manager.startPreparedRun(await manager.prepareSessionRun(note, options as never), { recoveringTimer })).id
  }) as never
  await w.pass(500)
}
/** Obsidian starts anew: of what was in memory nothing is left. */
async function restart(): Promise<void> {
  if (World.leave === 'handled') while (w.panes.length) w.closePane()
  w.reload()
  while (w.panes.length) w.closePane()
  share()
  await openRight()
}

beforeEach(() => {
  jest.useFakeTimers()
  note = noteAt(TASK)
  notes = [note]
  meta = { taskId: TASK_ID, ai_task: true, ai_task_host: 'claude' }
  project = COURSE
  projectIs = 'open'
  goal = undefined
  request = ''
  jest.mocked(Notice).mockClear()
  Object.assign(AiTaskManager, { cardOwners: new WeakMap(), copiedNow: new Set() })
  w = new World()
  w.canRead = true
})
afterEach(() => {
  while (w.panes.length) w.closePane()
  w.manager?.dispose()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

const all = <T extends HTMLElement = HTMLElement>(selector: string): T[] => Array.from(w.pane!.el.querySelectorAll<T>(selector))
const sent = (): string[] => w.processes.flatMap(({ messages }) => messages)
/** A row that is not shown is still in the page. Nobody can press it. */
const isShown = (el: Element | null | undefined) => !!el && !el.closest('.ai-chat__list .is-hidden')
async function press(el: HTMLElement | null | undefined, what: string): Promise<void> {
  if (!el || !isShown(el)) throw new Error(`Nothing to press for ${what}`)
  el.click()
  await w.pass(500)
}
const button = (text: string, near: ParentNode = w.pane!.el) =>
  Array.from(near.querySelectorAll<HTMLButtonElement>('button:enabled')).find((each) => each.textContent === text)
async function type(text: string): Promise<void> {
  const { input } = w.pane!
  if (!input || input.readOnly) throw new Error('Nothing to write in')
  input.value = text
  input.dispatchEvent(new Event('input'))
  await w.pass(500)
}
async function say(text: string): Promise<void> {
  await type(text)
  ACTIONS.send(w, w.pane!)
  await w.pass(500)
}
/** To the chat with that number: by its row, or, while the row of its copy stands for it, by its tab or from the chats on the page of its project. */
const pastRow = async (id: string) => {
  const row = w.pane!.find(`[data-session="${id}"] .ai-chat__row-self`)
  const thread = w.manager!.getChatThreads()!.list().find(({ sessionId }) => sessionId === id)
  const at = isShown(row) ? -1 : (w.pane!.view['paneTabs'] as { recovery?: unknown; sessionId?: string; conversation?: { sessionId?: string } | null }[])
    .findIndex((tab) => !tab.recovery && (tab.conversation?.sessionId ?? tab.sessionId) === id)
  if (at >= 0) return press(w.pane!.tabs[at].button, id)
  if (isShown(row) || !thread?.project) return press(row, id)
  await w.pane!.view.openShared(thread.id)
  await w.pass(500)
}
/** False while only the row of its copy leads to it. */
const hasWay = (id: string) => isShown(w.pane!.find(`[data-session="${id}"] .ai-chat__row-self`)) || !!w.manager!.getChatThreads()!.list().find(({ sessionId }) => sessionId === id)?.project
async function close(): Promise<void> {
  const { tabs, shown } = w.pane!
  await press(tabs.find(({ id }) => id === shown)?.close, '×')
  if (w.confirm) await press(button('Stop and close', w.confirm), 'the confirmation')
}
/** The rows that lead back to words that were not sent. */
const copies = () => all('[data-run]').filter((row) => /Delivery unconfirmed|Not sent|Draft|Not saved/.test(row.textContent ?? ''))

/**
 * The words that a person sent in a chat on the right are not lost: once
 * Obsidian was started again each can be read in full from the row of its chat
 * or of its copy, and goes out once, to that chat, only when it is chosen.
 */
const KEY = 'taskchute-plus.ai-chat-recovery.v1'
const FIRST = `${KEY}.before`
const live = () => w.manager!.getRuns().filter(({ status }) => status === 'running').pop()
const agent = () => w.processes[w.processes.length - 1]
const answer = async () => { ACTIONS.reply(w); await w.pass(60_000) }
const over = async () => { await restart(); await w.pass(60_000) }
const has = (text: string) => (value?: string | null) => !!value?.split('\n').includes(text)
/** The numbers of the chats that `text` went to, once for each time. */
const reached = (text: string) => w.processes.flatMap(({ session, messages }) => messages.filter(has(text)).map(() => session?.id))
const isStored = (text: string) => [...(w['storage'])].some(([key, value]) => /recovery|drafts|session/.test(key) && JSON.stringify(value ?? null).includes(JSON.stringify(text).slice(1, -1)))
const goTo = async (id: string) => { await pastRow(id); await w.pass(1000) }
const inQueue = (text: string) => all('.ai-chat__queued').find((row) => has(text)(row.querySelector('.ai-chat__queued-text')?.textContent))
/** Two copies can be of one run, once its chat got a new number. */
const keyOf = (row: HTMLElement) => `${row.dataset.run}|${copies().filter(({ dataset }) => dataset.run === row.dataset.run).indexOf(row)}`
const openCopy = async (key: string) => {
  const row = copies().find((each) => keyOf(each) === key)
  if (!row) return false
  await press(row.querySelector<HTMLElement>('.ai-chat__row-self'), 'the row of the copy')
  await w.pass(1000)
  return true
}
const swap = () => void w.panes.push(w.panes.shift()!)
function rename(from: string, to: string): void {
  const moved = (path: string) => (path === from ? to : path.startsWith(`${from}/`) ? to + path.slice(from.length) : path)
  for (const each of notes) each.path = moved(each.path)
  project = moved(project)
  w.manager!['followRename'](from, to)
  w.manager!.getChatThreads()!.rename(from, to)
}
/** This device refuses what `isNow` says. */
function fail(isNow: (key: string) => boolean): void {
  const storage = w['storage']
  const set = storage.set.bind(storage)
  jest.spyOn(storage, 'set').mockImplementation((...args) => {
    if (isNow(args[0])) throw new Error('full')
    return set(...args)
  })
}

const LOST = 'is lost'
const HIDDEN = 'is on this device, and no row leads to it'
const READ = 'can be read, not sent'
const BLANK = 'has a row that does not show it'
const SENT = 'is sent once, to its own chat'
const WRONG = 'went out wrongly: '
const NONE = 'no number that its AI knows'
const own = (id: string) => (w.sessions.get(id)?.said.length ? id : NONE)
type Found = { from: string; label: string }

/** Every row that can lead to the words: first those of the copies, then those of the chats. */
async function find(text: string): Promise<Found | undefined> {
  const look = (from: string): Found | undefined => {
    const row = inQueue(text)
    if (row) return { from, label: row.querySelector('.ai-chat__queued-label')?.textContent ?? '' }
    if (has(text)(w.pane!.input?.value)) return { from, label: 'in the box' }
  }
  for (const key of copies().map((row) => keyOf(row))) {
    if (await openCopy(key)) { const found = look(`copy ${key}`); if (found) return found }
  }
  for (const run of all('[data-run]').filter((row) => !copies().includes(row)).map(({ dataset }) => dataset.run!)) {
    await press(w.pane!.find(`[data-run="${run}"] .ai-chat__row-self`), 'the row of the run')
    await w.pass(1000)
    const found = look(`run ${run}`) ?? (all('.ai-chat__user-text').some((each) => has(text)(each.textContent)) ? { from: `run ${run}`, label: 'in the chat that was cut off' } : undefined)
    if (found) return found
  }
  for (const id of [...[...w.sessions.keys()].filter((each) => each.startsWith('new-')), 'past-a']) {
    if (!isShown(w.pane!.find(`[data-session="${id}"] .ai-chat__row-self`))) continue
    await goTo(id)
    const found = look(`chat ${id}`)
    if (found) return found
  }
  for (const { button: tab } of w.pane!.tabs) {
    tab?.click()
    await w.pass(500)
    if (has(text)(w.pane!.input?.value)) return { from: 'a tab', label: 'in the box' }
  }
}
async function send(text: string, { from }: Found): Promise<void> {
  const again = async () => { if (from.startsWith('copy')) await openCopy(from.slice(5)) }
  if (button('Resume conversation')) { await press(button('Resume conversation'), 'Resume conversation'); await w.pass(1000); await again() }
  if (from.startsWith('run') && button('Continue')) { await press(button('Continue'), 'Continue'); await answer() }
  const row = inQueue(text)
  const name = row && ['Send now', 'Resend'].find((each) => button(each, row))
  if (row && name) await press(button(name, row), name)
  else if (button('Send draft')) await press(button('Send draft'), 'Send draft')
  else if (has(text)(w.pane!.input?.value) && !w.pane!.input!.readOnly) ACTIONS.send(w, w.pane!)
  await w.pass(500)
  for (const yes of ['Resend', 'Send text only', 'Send']) if (w.confirm && button(yes, w.confirm)) await press(button(yes, w.confirm), 'the confirmation')
  await w.pass(1000)
}
/** Obsidian is started again, and each is looked for, and sent. `to`: the number of the chat it was written in. */
async function whatBecomesOf(texts: readonly string[], number: () => string): Promise<Record<string, string>> {
  let started: string | undefined
  /** Its AI has nothing of a number that nothing was ever sent to: the first press starts one, and the rest go to that. */
  const to = () => (number() === NONE ? started ??= [...w.sessions.keys()].filter((id) => !earlier.has(id)).join() : number())
  const earlier = new Set(w.sessions.keys())
  const result: Record<string, string> = {}
  const already = new Map(texts.map((text) => [text, reached(text).length]))
  const before = sent().length
  await over()
  let known = before
  for (const text of texts) {
    if (sent().length !== known) { result[text] = WRONG + 'by itself'; break }
    const gone = reached(text).slice(already.get(text))
    if (gone.length) {
      result[text] = gone.length === 1 && gone[0] === to() ? SENT : `${WRONG}${gone.join()} for ${to()}`
      continue
    }
    const found = await find(text)
    if (found) {
      await send(text, found)
      const went = reached(text).slice(already.get(text))
      result[text] = !went.length ? READ : went.length === 1 && went[0] === to() ? SENT : `${WRONG}${went.join()} for ${to()}`
      await answer()
    } else result[text] = isStored(text) ? HIDDEN : LOST
    known = sent().length
    await over()
  }
  return result
}
const allSent = (texts: readonly string[]) => Object.fromEntries(texts.map((text) => [text, SENT]))

type Chat = 'a new chat' | 'a new chat of a task' | 'a new chat of a project'
const CHATS: Chat[] = ['a new chat', 'a new chat of a task']
/** The first message is with its AI. From the copy: the chat was closed before it had a number, and `next` and `later` are still in that copy. */
const starts = {
  async 'from its copy'(chat: Chat): Promise<string[]> {
    request = '## Prompt\nDo the thing'
    share()
    await openRight()
    let give = () => undefined as void
    const later = new Promise<void>((resolve) => { give = resolve })
    const { newSession } = FakeAcpClient.prototype
    jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementationOnce(async function (this: FakeAcpClient) {
      await later
      return newSession.call(this)
    })
    await open(chat)
    await say('first')
    await say('next')
    await type('later')
    await close()
    give()
    await w.pass(60_000)
    await press(copies()[0]?.querySelector<HTMLElement>('.ai-chat__row-self'), 'the row')
    await press(button('Send now'), 'Send now')
    await press(button('Send', w.confirm), 'the confirmation')
    await w.pass(1000)
    w.pane!.view.openRun(live()!.id)
    await w.pass(500)
    expect(sent()).toEqual(['first'])
    return ['next', 'later']
  },
  /** Nothing of it was ever in a copy. The request of a task is answered. */
  async 'as usual'(chat: Chat): Promise<string[]> {
    request = '## Prompt\nDo the thing'
    share()
    await openRight()
    await open(chat)
    if (chat !== 'a new chat') await answer()
    await say('first')
    return []
  },
}
async function open(chat: Chat): Promise<void> {
  if (chat === 'a new chat') ACTIONS.new(w, w.pane!)
  else if (chat === 'a new chat of a project') w.pane!.view.openNew({ project })
  else {
    const run = await w.manager!.startRun(note, { mode: 'chat' })
    await w.pass(500)
    w.pane!.view.openRun(run.id)
  }
  await w.pass(500)
}
const from = Object.keys(starts) as (keyof typeof starts)[]
const ends: Record<string, () => Promise<void>> = {
  '×': async () => { await close(); await w.pass(60_000) },
  '■ of the task': async () => { w.manager!.stopRun(live()!.id); await w.pass(2000) },
}
const refuse = async () => { agent().auth = 'unauthenticated'; agent().fail(new AcpAuthRequiredError('', [])); await w.pass(1000) }
const signIn = async () => { agent().auth = 'authenticated'; await press(button('Check again'), 'Check again'); await w.pass(5000) }
const number = () => agent().session!.id
const each = <A extends readonly unknown[], B extends readonly unknown[]>(a: A, b: B) => a.flatMap((x) => b.map((y) => [x, y] as [A[number], B[number]]))

describe('what its chat was started from is renamed before the reply', () => {
  const changes: Record<string, () => void> = {
    'the note of its task': () => rename(TASK, 'Tasks/Renamed.md'),
    'the folder of its task': () => rename('Tasks', 'TaskChute/Tasks'),
    'its project': () => rename(COURSE, 'Projects/Renamed.md'),
  }
  test.each(from.flatMap((way) => each(Object.keys(changes), Object.keys(ends)).map((rest) => [way, ...rest] as const)))('%s, %s, %s', async (way, change, end) => {
    const rest = await starts[way]('a new chat of a task')
    await say('behind')
    const id = number()
    changes[change]()
    await ends[end]()
    const texts = [...rest, 'behind']
    expect(await whatBecomesOf(texts, () => id)).toEqual(allSent(texts))
  })
})

describe('this device cannot be written to in the moment it is closed', () => {
  test.each(CHATS)('%s: only what is left of the old copy cannot be written', async (chat) => {
    const rest = await starts['from its copy'](chat)
    await say('behind')
    const id = number()
    let isFull = true
    fail((key) => isFull && key === FIRST)
    await ends['×']()
    isFull = false
    const texts = [...rest, 'behind']
    expect(await whatBecomesOf(texts, () => id)).toEqual(allSent(texts))
  })
  test.each(each(from, CHATS))('%s, %s: nothing can be written, and Retry saving is pressed once it can', async (way, chat) => {
    const rest = await starts[way](chat)
    await say('behind')
    const id = number()
    let isFull = true
    fail((key) => isFull && (key === FIRST || key === KEY))
    await ends['×']()
    isFull = false
    expect(w.pane!.el.textContent).toContain('Not saved')
    expect(all('.ai-chat__queued-text').map(({ textContent }) => textContent)).toContain('behind')
    await press(button('Retry saving'), 'Retry saving')
    const texts = [...rest, 'behind']
    expect(await whatBecomesOf(texts, () => id)).toEqual(allSent(texts))
  })
})

describe('its AI asks to sign in for the first message, and the chat is closed before that is sent again', () => {
  const writes: Record<string, () => Promise<void>> = { 'behind waits': () => say('behind'), 'behind is being written': () => type('behind') }
  test.each(from.flatMap((way) => CHATS.flatMap((chat) => [false, true].flatMap((isIn) => Object.keys(writes).map((what) => [way, chat, isIn, what] as const)))))(
    '%s, %s, signed in: %s, %s', async (way, chat, isIn, what) => {
      const rest = await starts[way](chat)
      await refuse()
      if (isIn) await signIn()
      await writes[what]()
      const target = own(number())
      await ends['×']()
      const texts = [...rest, 'behind']
      expect(await whatBecomesOf(texts, () => target)).toEqual(allSent(texts))
    })
})

describe('Obsidian is closed while the first message, sent from its copy, is with its AI', () => {
  const states: Record<string, () => Promise<void>> = {
    'no word of an answer': () => Promise.resolve(),
    'answered': async () => { await answer() },
    'its AI asks to sign in': refuse,
    'its AI asked to sign in, and the person did': async () => { await refuse(); await signIn() },
  }
  const writes: Record<string, () => Promise<void>> = {
    'nothing after it': () => Promise.resolve(),
    'behind waits': async () => { if (!agent().isWorking) await say('more'); await say('behind') },
    'behind is being written': () => type('behind'),
  }
  test.each(CHATS.flatMap((chat) => Object.keys(states).flatMap((state) => Object.keys(writes).map((what) => [chat, state, what] as const))))(
    '%s: %s, %s', async (chat, state, what) => {
      const rest = await starts['from its copy'](chat)
      await states[state]()
      await writes[what]()
      const target = own(number())
      const texts = [...rest, ...(what === 'nothing after it' ? [] : ['behind'])]
      expect(await whatBecomesOf(texts, () => target)).toEqual(allSent(texts))
    })
})

describe('its AI refused the first message and has nothing of the chat, and the person did not sign in', () => {
  const EVERY: Chat[] = [...CHATS, 'a new chat of a project']
  const writes: Record<string, () => Promise<void>> = {
    'nothing after it': () => Promise.resolve(),
    'behind waits': () => say('behind'),
    'behind is being written': () => type('behind'),
  }
  const closings: Record<string, () => Promise<void>> = { ...ends, 'Obsidian is closed': () => Promise.resolve() }
  beforeEach(() => {
    const { resumeSession } = FakeAcpClient.prototype
    jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockImplementation(async function (this: FakeAcpClient, id: string) {
      if (!w.sessions.get(id)?.said.length) throw new AcpRequestError(-32002, 'Resource not found')
      return resumeSession.call(this, id)
    })
  })
  /** As an AI does that writes nothing down before it answers. */
  const refuseAll = async () => { await refuse(); agent().session!.said.length = 0 }
  const begin = async (way: string, chat: Chat): Promise<string[]> => {
    if (way === 'from its copy') return starts['from its copy'](chat)
    share()
    await openRight()
    await open(chat)
    await say('first')
    return ['first']
  }
  const all3 = from.flatMap((way) => EVERY.flatMap((chat) => Object.keys(closings).flatMap((end) => Object.keys(writes).map((what) => [way, chat, end, what] as const))))
  test.each(all3)('%s, %s: %s, %s', async (way, chat, end, what) => {
    const texts = [...await begin(way, chat), ...(what === 'nothing after it' ? [] : ['behind'])]
    await refuseAll()
    await writes[what]()
    await closings[end]()
    expect(await whatBecomesOf(texts, () => NONE)).toEqual(allSent(texts))
  })
  test.each(EVERY)('%s: nobody is signed in when it is sent from its copy either, and then the person signs in', async (chat) => {
    await begin('as usual', chat)
    await refuseAll()
    await close()
    await over()
    const found = await find('first')
    await send('first', found!)
    w.pane!.view.openRun(live()!.id)
    await w.pass(500)
    await refuseAll()
    await signIn()
    // It was refused once more. Only the person sends it again.
    expect(reached('first').length).toBe(2)
    await send('first', { from: `run ${live()!.id}`, label: '' })
    expect([...w.sessions.values()].filter(({ said }) => said.some(({ text }) => has('first')(text))).map(({ id }) => id)).toEqual([number()])
    await answer()
    await over()
    expect(copies()).toEqual([])
  })
  test.each(EVERY)('%s: its AI asks to sign in before it starts a chat for its copy', async (chat) => {
    await begin('as usual', chat)
    await refuseAll()
    await close()
    await over()
    const found = await find('first')
    jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementationOnce(() => Promise.reject(new AcpAuthRequiredError('', [])))
    await send('first', found!)
    expect(reached('first').length).toBe(1)
    expect(await whatBecomesOf(['first'], () => NONE)).toEqual(allSent(['first']))
  })
  test.each(EVERY)('%s: this device cannot be written to while its copy is pressed', async (chat) => {
    await begin('as usual', chat)
    await refuseAll()
    await say('behind')
    await close()
    await over()
    let isFull = true
    fail((key) => isFull && key === KEY)
    const key = keyOf(copies()[0])
    await openCopy(key)
    isFull = false
    expect(await whatBecomesOf(['first', 'behind'], () => NONE)).toEqual(allSent(['first', 'behind']))
    expect(copies()).toEqual([])
  })
  test.each(EVERY.flatMap((chat) => Object.keys(closings).map((end) => [chat, end] as const)))('%s: more is written in it after Obsidian was started again, and then %s', async (chat, end) => {
    await begin('as usual', chat)
    await refuseAll()
    const { id } = live()!
    await over()
    // Its tab is still open, as after Obsidian was closed with it.
    w.pane!.view.openRun(id)
    await w.pass(1000)
    await say('more')
    if (live()) await closings[end]()
    expect(await whatBecomesOf(['first', 'more'], () => NONE)).toEqual(allSent(['first', 'more']))
  })
  test.each(EVERY)('%s: more is written in it, it is stopped, and the window is loaded again', async (chat) => {
    await begin('as usual', chat)
    await refuseAll()
    const { id } = live()!
    await over()
    w.pane!.view.openRun(id)
    await w.pass(1000)
    await say('more')
    w.manager!.stopRun(live()!.id)
    await w.pass(2000)
    // What ran the chats goes before the pane does.
    w.reload()
    expect(await whatBecomesOf(['first', 'more'], () => NONE)).toEqual(allSent(['first', 'more']))
    expect([reached('first').length, reached('more').length]).toEqual([2, 1])
    expect(copies()).toEqual([])
  })
  const leaves: Record<string, () => Promise<void>> = {
    'another tab is opened': async () => { ACTIONS.new(w, w.pane!); await w.pass(1000) },
    'the pane is closed and opened': async () => { while (w.panes.length) w.closePane(); await openRight() },
    'AI is turned off and on': async () => { w.turnOff(); await w.pass(1000); await w.turnOn(); share(); while (w.panes.length) w.closePane(); await openRight() },
  }
  test.each(EVERY.flatMap((chat) => Object.keys(leaves).map((leave) => [chat, leave] as const)))('%s: it is stopped, and %s: both are there at once, and each goes out once', async (chat, leave) => {
    await begin('as usual', chat)
    await refuseAll()
    await say('behind')
    w.manager!.stopRun(live()!.id)
    await w.pass(2000)
    await leaves[leave]()
    // In no box as well.
    expect(w.pane!.input?.value ?? '').toBe('')
    for (const text of ['first', 'behind']) {
      const before = reached(text).length
      const found = await find(text)
      expect(found?.from).toMatch(/^copy/)
      await send(text, found!)
      expect(reached(text).length).toBe(before + 1)
      await answer()
    }
    await over()
    expect(copies()).toEqual([])
  })
  test.each(Object.keys(closings))('it was the request of the task, and behind waits: %s', async (end) => {
    request = '## Prompt\nDo the thing'
    share()
    await openRight()
    await open('a new chat of a task')
    const asked = sent().length
    expect(asked).toBe(1)
    await refuseAll()
    await say('behind')
    await closings[end]()
    await over()
    const found = await find('behind')
    expect(found).toBeDefined()
    // Neither goes out before the person sends it.
    expect([sent().length, reached('behind').length]).toEqual([asked, 0])
    await send('behind', found!)
    expect(reached('behind').length).toBe(1)
    await answer()
    await over()
    expect(reached('behind').length).toBe(1)
    expect(inQueue('behind')).toBeUndefined()
  })
  test.each(EVERY)('%s: it is closed, and its copy is pressed before Obsidian is started again', async (chat) => {
    await begin('as usual', chat)
    await refuseAll()
    await say('behind')
    await close()
    const found = await find('behind')
    expect(found?.from).toMatch(/^copy/)
    await send('behind', found!)
    await answer()
    expect(await whatBecomesOf(['first'], number)).toEqual(allSent(['first']))
    expect(reached('behind').length).toBe(1)
  })
})

describe('its AI has the first message, and has put nothing of the chat down when it ends', () => {
  const EVERY: Chat[] = [...CHATS, 'a new chat of a project']
  const writes: Record<string, () => Promise<void>> = {
    'nothing after it': () => Promise.resolve(),
    'behind waits': () => say('behind'),
    'behind is being written': () => type('behind'),
  }
  const closings: Record<string, () => Promise<void>> = { ...ends, 'Obsidian is closed': () => Promise.resolve(),
    '■ of the chat': async () => { w.manager!.getConversation(live()!.id)!.stopReply(); await w.pass(2000) } }
  beforeEach(() => {
    const { resumeSession } = FakeAcpClient.prototype
    jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockImplementation(async function (this: FakeAcpClient, id: string) {
      if (!w.sessions.get(id)?.said.length) throw new AcpRequestError(-32002, 'Resource not found')
      return resumeSession.call(this, id)
    })
  })
  const begin = async (way: string, chat: Chat): Promise<string[]> => {
    if (way === 'from its copy') return ['first', ...await starts['from its copy'](chat)]
    share()
    await openRight()
    await open(chat)
    await say('first')
    return ['first']
  }
  test.each(from.flatMap((way) => EVERY.flatMap((chat) => Object.keys(closings).flatMap((end) => Object.keys(writes).map((what) => [way, chat, end, what] as const)))))('%s, %s: %s, %s', async (way, chat, end, what) => {
    const texts = [...await begin(way, chat), ...(what === 'nothing after it' ? [] : ['behind'])]
    await writes[what]()
    const { said } = agent().session!
    said.length = 0
    await closings[end]()
    said.length = 0
    expect(await whatBecomesOf(texts, () => NONE)).toEqual(allSent(texts))
  })
  test('some of it is in the box of another pane when the row of its copy is pressed', async () => {
    await starts['from its copy']('a new chat')
    const { id, said } = agent().session!
    ACTIONS.new(w, w.pane!)
    await w.pass(500)
    await ends['■ of the task']()
    // Its tab, which was behind, is opened from the list: some of it is in its box.
    await pastRow(id)
    expect(w.pane!.input?.value).toBeTruthy()
    said.length = 0
    await openRight()
    await openCopy(keyOf(copies()[0]))
    expect(await whatBecomesOf(['first', 'next', 'later'], () => NONE)).toEqual(allSent(['first', 'next', 'later']))
  })
  test.each(each(EVERY, ['it is closed', 'it is stopped']))('%s is in two panes: %s in one, its copy is opened there, and the other goes on', async (chat, how) => {
    await begin('as usual', chat)
    await say('behind')
    await openRight()
    w.pane!.view.openRun(live()!.id)
    await w.pass(500)
    const { said } = agent().session!
    said.length = 0
    if (how === 'it is closed') await close()
    else { w.manager!.stopRun(live()!.id); await w.pass(2000); ACTIONS.new(w, w.pane!) }
    await w.pass(1000)
    said.length = 0
    await openCopy(keyOf(copies()[0]))
    expect(inQueue('behind')).toBeDefined()
    swap()
    await say('more')
    await over()
    const texts = ['first', 'behind', 'more']
    const seen = new Set<string>()
    // Pressing the one with the number brings out what the other left.
    for (let i = 0; i < 2; i += 1) for (const key of copies().map(keyOf)) { await openCopy(key); texts.filter(inQueue).forEach((text) => seen.add(text)) }
    expect([...seen].sort()).toEqual([...texts].sort())
    // Its AI has no such chat, so each of the two copies begins one. The first message was with the AI once already.
    await whatBecomesOf(texts, () => NONE)
    expect(texts.map((text) => reached(text).length)).toEqual([2, 1, 1])
    expect(copies()).toEqual([])
  })
  // The two copies are put together in three writes: any of them can fail, and so can all.
  test.each(each(['it is closed', 'it is stopped'], ['the first copy', 'every write of it', 'only the first', 'only the second']))('a chat is in two panes and %s in one: %s cannot be written when the copies are opened, and both keep the words', async (how, what) => {
    await begin('as usual', 'a new chat')
    await say('behind')
    await openRight()
    w.pane!.view.openRun(live()!.id)
    await w.pass(500)
    const { said } = agent().session!
    said.length = 0
    if (how === 'it is closed') await close()
    else { w.manager!.stopRun(live()!.id); await w.pass(2000); ACTIONS.new(w, w.pane!) }
    await w.pass(1000)
    said.length = 0
    await openCopy(keyOf(copies()[0]))
    swap()
    await say('more')
    await over()
    const texts = ['first', 'behind', 'more']
    let isFull = true
    let nth = 0
    fail((key) => {
      if (!isFull || key !== (what === 'the first copy' ? FIRST : KEY)) return false
      nth += 1
      return what === 'only the first' ? nth === 1 : what === 'only the second' ? nth === 2 : true
    })
    for (let i = 0; i < 2; i += 1) for (const key of copies().map(keyOf)) {
      await openCopy(key)
      expect(texts.filter((text) => !isStored(text))).toEqual([])
    }
    isFull = false
    // The row of the one leads to what the other left, once it can be written.
    for (const key of copies().map(keyOf)) await openCopy(key)
    await whatBecomesOf(texts, () => NONE)
    expect(texts.map((text) => reached(text).length)).toEqual([2, 1, 1])
    expect(copies()).toEqual([])
  })
})

describe('Obsidian was closed on a chat its AI had put nothing of down, more is sent in its tab, and that is stopped as well', () => {
  test.each(each(['a new chat', 'a new chat of a task', 'a new chat of a project'] as const, ['the row of its copy is pressed', 'nothing is pressed']))('%s: %s, and both can be read', async (chat, then) => {
    // As a real AI does, it opens no chat that it has nothing of.
    const { resumeSession } = FakeAcpClient.prototype
    jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockImplementation(async function (this: FakeAcpClient, id: string) {
      if (!w.sessions.get(id)?.said.length) throw new AcpRequestError(-32002, 'Resource not found')
      return resumeSession.call(this, id)
    })
    share()
    await openRight()
    await open(chat)
    await say('first')
    agent().session!.said.length = 0
    await over()
    await say('more')
    const went = reached('more').length
    if (live()) w.manager!.stopRun(live()!.id)
    await w.pass(2000)
    if (then === 'the row of its copy is pressed') {
      const row = copies()[0]
      if (row) await openCopy(keyOf(row))
      await w.pass(1000)
    }
    await over()
    const read = [w.pane!.input?.value]
    for (const { button: tab } of w.pane!.tabs) { tab?.click(); await w.pass(1000); read.push(w.pane!.input?.value, document.body.textContent) }
    for (const row of copies()) { await openCopy(keyOf(row)); await w.pass(1000); read.push(w.pane!.input?.value, document.body.textContent) }
    for (const text of ['first', 'more']) expect(read.join()).toContain(text)
    expect(await whatBecomesOf(went ? ['first'] : ['first', 'more'], () => NONE)).toEqual(allSent(went ? ['first'] : ['first', 'more']))
  })
})

describe('its AI has the chat, and nothing of that can be read when the copy is pressed', () => {
  const hides: Record<string, () => void> = {
    'the list of its chats cannot be read': () => { for (const source of sources()) jest.spyOn(source, 'listFiles').mockRejectedValue(new Error('EACCES')) },
    'the chat is listed, and what is in it cannot be read': () => {
      w.manager!['deps'].sessionHistory!['summaries'].clear()
      for (const source of sources()) jest.spyOn(source, 'summarize').mockResolvedValue(null)
    },
    'the folder it ran in is not there': () => {
      const { stat } = disk()
      jest.spyOn(disk(), 'stat').mockImplementation((path) => (path.endsWith('.jsonl') ? stat(path) : Promise.resolve(null)))
    },
  }
  const disk = () => w.manager!['deps'].sessionHistory!['fs']
  const sources = () => [...w.manager!['deps'].sessionHistory!['sources'].values()]
  const EVERY: Chat[] = [...CHATS, 'a new chat of a project']
  test.each(Object.keys(hides).flatMap((hide) => EVERY.map((chat) => [hide, chat] as const)))('%s, %s: nothing goes to another chat, and it goes to its own once it can be read', async (hide, chat) => {
    share()
    await openRight()
    await open(chat)
    await say('first')
    await say('behind')
    const id = number()
    const { said } = agent().session!
    await close()
    await w.pass(60_000)
    expect(said.map(({ by }) => by)).toEqual(['user'])
    await over()
    hides[hide]()
    const found = await find('behind')
    expect(found?.from).toMatch(/^copy/)
    await send('behind', found!)
    await w.pass(60_000)
    expect([...w.sessions.keys()].filter((each) => each.startsWith('new-'))).toEqual([id])
    expect(reached('behind').filter((to) => to !== id)).toEqual([])
    jest.restoreAllMocks()
    expect(await whatBecomesOf(['behind'], () => id)).toEqual(allSent(['behind']))
  })
})

describe('its AI has the chat where the list of chats does not look', () => {
  const EVERY: Chat[] = [...CHATS, 'a new chat of a project']
  const LEFT = ['×', 'Obsidian closed'] as const
  const start = async (chat: Chat, end: (typeof LEFT)[number]) => {
    share()
    await openRight()
    await open(chat)
    await say('first')
    await say('behind')
    const id = number()
    if (end === '×') { await close(); await w.pass(60_000) }
    return id
  }
  const news = () => [...w.sessions.keys()].filter((each) => each.startsWith('new-'))

  test.each(each(EVERY, LEFT))('%s, %s: its folder is another one, and nothing goes to another chat', async (chat, end) => {
    const id = await start(chat, end)
    const kept = process.env['CLAUDE_CONFIG_DIR']
    process.env['CLAUDE_CONFIG_DIR'] = '/elsewhere'
    try {
      await over()
      for (const source of w.manager!['deps'].sessionHistory!['sources'].values()) jest.spyOn(source, 'listFiles').mockResolvedValue([])
      const found = await find('behind')
      expect(found?.from).toMatch(/^copy/)
      await send('behind', found!)
      await w.pass(60_000)
      expect(news()).toEqual([id])
      expect(reached('behind').filter((to) => to !== id)).toEqual([])
    } finally {
      if (kept === undefined) delete process.env['CLAUDE_CONFIG_DIR']
      else process.env['CLAUDE_CONFIG_DIR'] = kept
    }
    jest.restoreAllMocks()
    expect(await whatBecomesOf(['behind'], () => id)).toEqual(allSent(['behind']))
  })

  test.each(each(EVERY, LEFT))('%s, %s: it is found by its number, and goes to that chat once', async (chat, end) => {
    const id = await start(chat, end)
    const { page } = AgentSessionHistory.prototype
    // As with Cursor, whose chats of the pane are never in the list.
    jest.spyOn(AgentSessionHistory.prototype, 'page').mockResolvedValue({ items: [], nextCursor: null })
    jest.spyOn(AgentSessionHistory.prototype, 'isMissing').mockResolvedValue(false)
    jest.spyOn(AgentSessionHistory.prototype, 'unlisted').mockImplementation(async function (this: AgentSessionHistory, host, number) {
      return (await page.call(this, { folder: '', only: new Set([`${host}:${number}`]) })).items[0]
    })
    expect(await whatBecomesOf(['behind'], () => id)).toEqual(allSent(['behind']))
    expect(news()).toEqual([id])
  })
})

describe('Continue, beside what waits in the copy of a chat that was cut off', () => {
  const EVERY: Chat[] = [...CHATS, 'a new chat of a project']
  const cut = async (chat: Chat, more = 'behind') => {
    share()
    await openRight()
    await open(chat)
    await say('first')
    await say(more)
    const id = number()
    await over()
    return id
  }
  const openIt = async () => {
    const found = await find('behind')
    expect(found?.from).toMatch(/^copy/)
    return found!
  }
  /** Its row, while a tab of the same chat is open. */
  const openBeside = async () => { for (const row of copies()) await openCopy(keyOf(row)); expect(inQueue('behind')).toBeTruthy() }

  test.each(EVERY)('%s: only Continue goes out, once and to that chat, and what waits stays and can be chosen', async (chat) => {
    const id = await cut(chat)
    const before = sent().length
    const found = await openIt()
    await press(button('Continue'), 'Continue')
    await w.pass(60_000)
    expect(sent().slice(before)).toEqual(['Continue'])
    expect(reached('Continue')).toEqual([id])
    expect(w.pane!.input?.value ?? '').toBe('')
    await answer()
    await w.pass(60_000)
    expect(sent().slice(before)).toEqual(['Continue'])
    await openCopy(found.from.slice(5))
    await press(button('Send now', inQueue('behind')), 'Send now')
    await w.pass(60_000)
    expect(sent().slice(before)).toEqual(['Continue', 'behind'])
    expect(reached('behind')).toEqual([id])
  })

  test.each(EVERY)('%s: Obsidian ends again right after it, and what waits is still there', async (chat) => {
    const id = await cut(chat)
    await openIt()
    await press(button('Continue'), 'Continue')
    await w.pass(1000)
    expect(await whatBecomesOf(['behind'], () => id)).toEqual(allSent(['behind']))
    expect(reached('Continue')).toEqual([id])
  })

  const goings: Record<string, () => Promise<void>> = {
    'Obsidian ends': () => Promise.resolve(),
    'what ran the chats goes before the pane does': async () => { w.reload(); await w.pass(1000) },
    'AI is turned off and on': async () => { w.turnOff(); await w.pass(1000); await w.turnOn(); share(); await w.pass(1000) },
  }
  test.each(EVERY.flatMap((chat) => each(['Continue', 'Resume conversation'], Object.keys(goings)).map((rest) => [chat, ...rest] as const)))('%s, %s beside the tab of a stopped run, then %s: what waits in that tab stays', async (chat, how, going) => {
    const id = await cut(chat)
    await openIt()
    await press(button('Resume conversation'), 'Resume conversation')
    await w.pass(1000)
    w.pane!.view.openRun(live()!.id)
    await w.pass(1000)
    await say('now')
    await say('behind it')
    w.manager!.stopRun(live()!.id)
    await w.pass(2000)
    expect(inQueue('behind it')).toBeTruthy()
    await openBeside()
    await press(button(how), how)
    await w.pass(1000)
    expect(live()?.sessionId).toBe(id)
    const before = [reached('behind').length, reached('behind it').length]
    await goings[going]()
    await over()
    expect([reached('behind').length, reached('behind it').length]).toEqual(before)
    expect(await whatBecomesOf(['behind', 'behind it'], () => id)).toEqual(allSent(['behind', 'behind it']))
    expect([reached('behind'), reached('behind it')]).toEqual([[id], [id]])
  })

  const lists = (files: () => Promise<never[]>) => {
    for (const source of w.manager!['deps'].sessionHistory!['sources'].values()) jest.spyOn(source, 'listFiles').mockImplementation(files)
  }

  test.each(EVERY)('%s: it is not there while nobody can tell whether its AI has the chat', async (chat) => {
    await cut(chat)
    lists(() => Promise.reject(new Error('EACCES')))
    await openIt()
    expect(button('Resume conversation')).toBeTruthy()
    expect(button('Continue')).toBeFalsy()
  })

  test.each(EVERY)('%s: it is not there when its AI has nothing of the chat', async (chat) => {
    await cut(chat)
    lists(() => Promise.resolve([]))
    await openIt()
    expect(button('Send now')).toBeTruthy()
    expect(button('Resume conversation')).toBeFalsy()
    expect(button('Continue')).toBeFalsy()
  })
})

describe('the task asks something itself, and its AI has put nothing of the chat down when it ends', () => {
  const closings: Record<string, () => Promise<void>> = { ...ends, 'Obsidian is closed': () => Promise.resolve(),
    '■ of the chat': async () => { w.manager!.getConversation(live()!.id)!.stopReply(); await w.pass(2000) } }
  beforeEach(() => {
    const { resumeSession } = FakeAcpClient.prototype
    jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockImplementation(async function (this: FakeAcpClient, id: string) {
      if (!w.sessions.get(id)?.said.length) throw new AcpRequestError(-32002, 'Resource not found')
      return resumeSession.call(this, id)
    })
  })
  test.each(Object.keys(closings).flatMap((end) => [1, 2].map((n) => [end, n] as const)))('%s, %s wait behind it', async (end, n) => {
    request = '## Prompt\nDo the thing'
    share()
    await openRight()
    await open('a new chat of a task')
    const texts = ['first', 'behind'].slice(0, n)
    for (const text of texts) await say(text)
    const { said } = agent().session!
    said.length = 0
    await closings[end]()
    said.length = 0
    expect(await whatBecomesOf(texts, () => NONE)).toEqual(allSent(texts))
  })
})

describe('a chat is open beside the list, and the row of a copy without a number is pressed', () => {
  const others: Record<string, () => Promise<void>> = {
    'its AI answers': async () => { ACTIONS.new(w, w.pane!); await w.pass(500); await say('other') },
    'it is a past one': () => goTo('past-a'),
    'more is being written in a new one': async () => { ACTIONS.new(w, w.pane!); await w.pass(500); await type('other') },
  }
  test.each(CHATS.flatMap((chat) => Object.keys(others).flatMap((other) => [false, true].map((isAgain) => [chat, other, isAgain] as const))))(
    '%s: %s, Obsidian was started again: %s', async (chat, other, isAgain) => {
      const rest = await starts['from its copy'](chat)
      await refuse()
      await signIn()
      await close()
      if (isAgain) await over()
      await others[other]()
      await press(copies().find((row) => row.textContent?.includes('Not sent'))?.querySelector<HTMLElement>('.ai-chat__row-self'), 'the copy')
      expect(rest.filter((text) => !inQueue(text) && !has(text)(w.pane!.input?.value))).toEqual([])
      expect([...rest.map((text) => reached(text).length), reached('other').length]).toEqual([...rest.map(() => 0), other === 'its AI answers' ? 1 : 0])
      await press(button('Send now', inQueue('next')), 'Send now')
      await press(button('Send', w.confirm), 'the confirmation')
      await w.pass(5000)
      expect(rest.map((text) => reached(text).length)).toEqual(rest.map((text) => (text === 'next' ? 1 : 0)))
    })
})

describe('its AI has not started when it is stopped, and Obsidian is started again', () => {
  const chats: Record<string, () => Promise<void>> = {
    'a new chat': async () => { ACTIONS.new(w, w.pane!); await w.pass(500) },
    'a new chat of a project': async () => { w.pane!.view.openNew({ project }); await w.pass(500) },
    'a new chat of a task': async () => { const run = await w.manager!.startRun(note, { mode: 'chat' }); await w.pass(500); w.pane!.view.openRun(run.id); await w.pass(500) },
    'a past chat': () => goTo('past-a'),
  }
  const leaves: Record<string, () => Promise<void>> = {
    'it is on screen': () => Promise.resolve(),
    'another tab is': async () => { ACTIONS.new(w, w.pane!); await w.pass(1000) },
    'it was closed': () => close(),
  }
  test.each(Object.keys(chats).flatMap((chat) => Object.keys(leaves).map((leave) => [chat, leave] as const)))('%s, %s', async (chat, leave) => {
    share()
    await openRight()
    let start = () => undefined as void
    const later = new Promise<void>((resolve) => { start = resolve })
    for (const name of ['newSession', 'resumeSession'] as const) {
      const real = FakeAcpClient.prototype[name] as (...args: unknown[]) => Promise<unknown>
      jest.spyOn(FakeAcpClient.prototype, name).mockImplementationOnce(async function (this: FakeAcpClient, ...args: unknown[]) { await later; return real.apply(this, args) } as never)
    }
    await chats[chat]()
    await say('one')
    await say('two')
    w.manager!.stopRun(live()!.id)
    await w.pass(2000)
    await leaves[leave]()
    start()
    await w.pass(1000)
    const to = chat === 'a past chat' ? 'past-a' : NONE
    expect(await whatBecomesOf(['one', 'two'], () => to)).toEqual(allSent(['one', 'two']))
  })
})

describe('its AI has not started when it is stopped, and AI is turned off and on', () => {
  const chats: Record<string, () => Promise<void>> = {
    'a new chat': async () => { await open('a new chat') },
    'a past chat': () => goTo('past-a'),
  }
  test.each(Object.keys(chats))('%s: each goes out once, wherever it is sent from', async (chat) => {
    share()
    await openRight()
    let start = () => undefined as void
    const later = new Promise<void>((resolve) => { start = resolve })
    for (const name of ['newSession', 'resumeSession'] as const) {
      const real = FakeAcpClient.prototype[name] as (...args: unknown[]) => Promise<unknown>
      jest.spyOn(FakeAcpClient.prototype, name).mockImplementationOnce(async function (this: FakeAcpClient, ...args: unknown[]) { await later; return real.apply(this, args) } as never)
    }
    await chats[chat]()
    await say('one')
    await say('two')
    w.manager!.stopRun(live()!.id)
    await w.pass(2000)
    w.turnOff()
    await w.pass(1000)
    await w.turnOn()
    share()
    await w.pass(1000)
    start()
    await w.pass(1000)
    // Whatever can be sent is sent, from every place, and again after a restart.
    for (let round = 0; round < 3; round += 1) {
      for (let i = 0; i < 6; i += 1) {
        if (w.pane!.input && !w.pane!.input.readOnly && w.pane!.input.value) { ACTIONS.send(w, w.pane!); await w.pass(1000); await answer(); continue }
        const row = all('.ai-chat__queued').find((each) => button('Send now', each))
        if (row) { await press(button('Send now', row), 'Send now'); if (w.confirm) await press(button('Send', w.confirm), 'the confirmation'); await w.pass(1000); await answer(); continue }
        const copy = copies()[i % Math.max(1, copies().length)]
        if (copy) await openCopy(keyOf(copy))
        if (button('Resume conversation')) { await press(button('Resume conversation'), 'Resume conversation'); await w.pass(1000) }
      }
      await over()
    }
    expect([reached('one').length, reached('two').length]).toEqual([1, 1])
    expect(copies()).toEqual([])
  })
})

describe('the first of a copy is answered, and its chat is still open', () => {
  test.each(CHATS)('%s: the rest goes out from the copy, one at a time', async (chat) => {
    const rest = await starts['from its copy'](chat)
    await answer()
    const id = number()
    await send('next', (await find('next'))!)
    expect(reached('next')).toEqual([id])
    await answer()
    // What was only being written can be read there. It is written on once the chat is closed.
    expect((await find('later'))?.label).toBe('in the box')
    expect(await whatBecomesOf(['later'], () => id)).toEqual(allSent(['later']))
    expect(reached('next').length).toBe(1)
    expect(copies()).toEqual([])
    expect(rest).toEqual(['next', 'later'])
  })
})

describe('one was put into the reply, and nobody knows whether it arrived, when Obsidian is closed', () => {
  const chats: Record<string, () => Promise<void>> = {
    'a new chat': async () => { await open('a new chat'); await say('first') },
    'a past chat': async () => { await goTo('past-a'); await say('first') },
  }
  test.each(Object.keys(chats).flatMap((chat) => [false, true].map((isMore) => [chat, isMore] as const)))('%s, another waits: %s', async (chat, isMore) => {
    share()
    await openRight()
    await chats[chat]()
    await say('put in')
    await press(button('Send now', inQueue('put in')), 'Send now')
    if (isMore) await say('waits')
    await refuse()
    expect(inQueue('put in')?.querySelector('.ai-chat__queued-label')?.textContent).toBe('Delivery unconfirmed')
    const already = reached('put in').length
    await over()
    const found = await find('put in')
    expect(found?.label).toBe('Delivery unconfirmed')
    expect(reached('put in').length).toBe(already)
    await send('put in', found!)
    expect(reached('put in').length).toBe(already + 1)
    if (!isMore) return
    await answer()
    const other = await find('waits')
    expect(other).toBeDefined()
    await send('waits', other!)
    expect(reached('waits').length).toBe(1)
  })
})

describe('its AI may have nothing of the chat', () => {
  const EVERY: Chat[] = [...CHATS, 'a new chat of a project']
  beforeEach(() => {
    const { resumeSession } = FakeAcpClient.prototype
    jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockImplementation(async function (this: FakeAcpClient, id: string) {
      if (!w.sessions.get(id)?.said.length) throw new AcpRequestError(-32002, 'Resource not found')
      return resumeSession.call(this, id)
    })
  })
  const times = (text: string) => all<HTMLTextAreaElement>('textarea').flatMap(({ value }) => value.split('\n')).concat(all('.ai-chat__queued-text').flatMap((row) => (row.textContent ?? '').split('\n'))).filter((line) => line === text).length

  test('it is closed in one of two panes after more was written, and that stays', async () => {
    request = '## Prompt\nDo the thing'
    share()
    await openRight()
    await open('a new chat of a task')
    const { id, said } = agent().session!
    said.length = 0
    await over()
    const run = w.manager!.getRuns().find(({ sessionId }) => sessionId === id)!.id
    w.pane!.view.openRun(run)
    await w.pass(1000)
    await say('behind')
    expect(inQueue('behind')).toBeTruthy()
    const { shown } = w.pane!
    await openRight()
    w.pane!.view.openRun(live()?.id ?? shown)
    await w.pass(1000)
    await close()
    await w.pass(60_000)
    expect(await whatBecomesOf(['behind'], () => NONE)).toEqual(allSent(['behind']))
  })

  test.each(['the pane is left as it is', 'another chat is opened there'])('a past chat is closed in one of two panes, and what waits in it stays: %s', async (then) => {
    share()
    await openRight()
    await goTo('past-a')
    await say('first')
    await say('behind')
    await openRight()
    w.pane!.view.openRun(live()!.id)
    await w.pass(1000)
    await close()
    await w.pass(60_000)
    swap()
    if (then === 'another chat is opened there') await goTo('past-b')
    const found = await whatBecomesOf(['behind'], () => 'past-a')
    expect(found).toEqual(allSent(['behind']))
  })

  test.each(EVERY)('%s asked to sign in and was stopped: opened from the list, each message is there once', async (chat) => {
    share()
    await openRight()
    await open(chat)
    await say('first')
    await refuse()
    await say('behind')
    const id = number()
    await ends['■ of the task']()
    await pastRow(id)
    await w.pass(1000)
    expect(['first', 'behind'].filter((text) => times(text) > 1)).toEqual([])
    expect(await whatBecomesOf(['first', 'behind'], () => id)).toEqual(allSent(['first', 'behind']))
  })
})

describe('a chat is in two panes, and each has something in its box', () => {
  const chats: Record<string, () => Promise<void>> = {
    'a new chat with its first message': async () => { await open('a new chat'); await say('first'); await answer() },
    'a past chat': () => goTo('past-a'),
  }
  const inBoxes = () => w.panes.flatMap(({ input }) => ['one', 'two'].filter((text) => has(text)(input?.value)))
  const both = async (chat: string) => {
    share()
    await openRight()
    await chats[chat]()
    const { shown } = w.pane!
    await openRight()
    if (chat === 'a past chat') await goTo('past-a')
    else { w.pane!.view.openRun(shown); await w.pass(500) }
    await type('one')
    swap()
    await type('two')
  }
  const isKept = () => Object.values((w['storage'] as Map<string, Record<string, string>>).get('taskchute-plus.ai-chat-drafts.v1') ?? {}).join('\n').split('\n').sort()
  test.each(Object.keys(chats))('%s: both are kept when Obsidian is closed', async (chat) => {
    await both(chat)
    await w.pass(5000)
    while (w.panes.length) w.closePane()
    expect(isKept()).toEqual(['one', 'two'])
  })
  test.each(Object.keys(chats))('%s: one is sent, and the other stays', async (chat) => {
    await both(chat)
    await w.pass(5000)
    ACTIONS.send(w, w.pane!)
    await answer()
    expect([reached('two').length, reached('one').length]).toEqual([1, 0])
    expect(inBoxes()).toEqual(['one'])
    while (w.panes.length) w.closePane()
    expect(isKept()).toEqual(['one'])
  })
  test.each(Object.keys(chats))('%s: one is emptied, and the other stays', async (chat) => {
    await both(chat)
    await w.pass(5000)
    await type('')
    await w.pass(5000)
    while (w.panes.length) w.closePane()
    expect(isKept()).toEqual(['one'])
  })
})

describe('the chat is in two panes', () => {
  test.each(from.flatMap((way) => CHATS.flatMap((chat) => [false, true].flatMap((isAnswered) => Object.keys(ends).map((end) => [way, chat, isAnswered, end] as const)))))(
    '%s, %s, the first is answered: %s, %s', async (way, chat, isAnswered, end) => {
      const rest = await starts[way](chat)
      w.openPane()
      Object.assign(w.pane!.view['host'], w.panes[0].view['host'])
      w.pane!.view.openRun(live()!.id)
      await w.pass(500)
      if (isAnswered) { await answer(); await say('more') }
      await say('behind')
      const id = number()
      await ends[end]()
      const texts = [...rest, 'behind']
      expect(await whatBecomesOf(texts, () => id)).toEqual(allSent(texts))
    })
})

describe('a chat got a new number when the person signed in', () => {
  /** Both numbers have a row. The one that was refused comes first. */
  async function begin(way: keyof typeof starts, chat: Chat): Promise<[string, string]> {
    if (way === 'as usual' && chat !== 'a new chat') {
      // It is the request of the task that is refused.
      request = '## Prompt\nDo the thing'
      share()
      await openRight()
      await open(chat)
    } else await starts[way](chat)
    const old = number()
    await refuse()
    await signIn()
    for (const row of all('.ai-chat__queued')) if (button('Send now', row)) { await press(button('Send now', row), 'Send now'); break }
    await w.pass(1000)
    await answer()
    if (way === 'as usual' && chat !== 'a new chat') { await say('first'); await answer() }
    expect(number()).not.toBe(old)
    return [old, number()]
  }
  /** `next` waits in the chat with the right number, and is in a copy once Obsidian was started again. */
  async function withCopy(way: keyof typeof starts, chat: Chat): Promise<[string, string]> {
    const numbers = await begin(way, chat)
    if (way === 'as usual') { await say('more'); await say('next'); await ends['×']() }
    await over()
    return numbers
  }

  describe('the other of the two has a copy', () => {
    test.each(from.flatMap((way) => CHATS.flatMap((chat) => Object.keys(ends).map((end) => [way, chat, end] as const))))('%s, %s: the one that was refused goes on, %s', async (way, chat, end) => {
      const [old, own] = await withCopy(way, chat)
      await goTo(old)
      await say('mine')
      await say('mine2')
      await ends[end]()
      expect(await whatBecomesOf(['mine2'], () => old)).toEqual(allSent(['mine2']))
      expect(await whatBecomesOf(['next'], () => own)).toEqual(allSent(['next']))
    })
    test.each(from.flatMap((way) => CHATS.flatMap((chat) => Object.keys(ends).map((end) => [way, chat, end] as const))))('%s, %s: the right one goes on, %s', async (way, chat, end) => {
      const [old, own] = await begin(way, chat)
      await over()
      await goTo(old)
      await say('mine')
      await say('mine2')
      await ends['×']()
      await over()
      await goTo(own)
      if (w.pane!.input?.value) await type('')
      await say('yours')
      await say('yours2')
      await ends[end]()
      expect(await whatBecomesOf(['yours2'], () => own)).toEqual(allSent(['yours2']))
      expect(await whatBecomesOf(['mine2'], () => old)).toEqual(allSent(['mine2']))
    })
    test.each(each(CHATS, Object.keys(ends)))('as usual, %s: no copy is there yet, and the one that was refused goes on, %s', async (chat, end) => {
      const [old] = await begin('as usual', chat)
      await over()
      await goTo(old)
      await say('mine')
      await say('mine2')
      await ends[end]()
      expect(await whatBecomesOf(['mine2'], () => old)).toEqual(allSent(['mine2']))
    })
  })

  describe('both of the two go on at once', () => {
    test.each(from.flatMap((way) => CHATS.flatMap((chat) => ['×', 'Obsidian is closed'].map((end) => [way, chat, end] as const))))('%s, %s: %s', async (way, chat, end) => {
      const [old, right] = await begin(way, chat)
      await over()
      const written: [string, string][] = [['mine', old], ['yours', right]]
      for (const [text, id] of written) {
        await goTo(id)
        if (w.pane!.input?.value) await type('')
        await say(text)
        await say(`${text}2`)
      }
      if (end === '×') for (const [, id] of written) { await goTo(id); await ends['×']() }
      expect(await whatBecomesOf(['yours2'], () => right)).toEqual(allSent(['yours2']))
      expect(await whatBecomesOf(['mine2'], () => old)).toEqual(allSent(['mine2']))
    })
  })

  /** Each row that says that words were not sent leads to them. */
  async function rowsShow(texts: readonly string[]): Promise<Record<string, string>> {
    const shown: string[] = []
    for (const key of copies().map((row) => keyOf(row))) {
      await openCopy(key)
      const here = [...all('.ai-chat__queued-text').map(({ textContent }) => textContent ?? ''), w.pane!.input?.value ?? ''].flatMap((text) => text.split('\n')).filter(Boolean)
      shown.push(...(here.length ? here : [BLANK]))
    }
    const result = Object.fromEntries(texts.map((text) => [text, shown.includes(text) ? 'is there' : isStored(text) ? HIDDEN : LOST]))
    if (shown.includes(BLANK)) result.row = BLANK
    return result
  }
  const states = ['nothing runs', 'the AI of the other answers', 'the AI of the other has answered']
  const run = async (state: string, id: string) => {
    if (state === states[0]) return
    await goTo(id)
    if (w.pane!.input?.value) await type('')
    await say('busy')
    if (state === states[2]) await answer()
  }
  test.each(from.flatMap((way) => CHATS.flatMap((chat) => states.map((state) => [way, chat, state] as const))))('%s, %s: the row of the copy of the one that was refused, %s', async (way, chat, state) => {
    const [old, own] = await begin(way, chat)
    await over()
    await goTo(own)
    if (w.pane!.input?.value) { await say(w.pane!.input.value); await answer() }
    await over()
    await goTo(old)
    await say('mine')
    await say('mine2')
    await ends['×']()
    await over()
    await run(state, own)
    expect(await rowsShow(['mine2'])).toEqual({ mine2: 'is there' })
    expect(reached('mine2')).toEqual([])
  })
  test.each(from.flatMap((way) => CHATS.flatMap((chat) => ['is only opened', ...states.slice(1)].map((state) => [way, chat, state] as const))))('%s, %s: the row of the one that was refused is opened first (%s), then that of the copy of the right one', async (way, chat, state) => {
    const [old] = await withCopy(way, chat)
    await goTo(old)
    await run(state === 'is only opened' ? states[0] : state, old)
    expect(await rowsShow(['next'])).toEqual({ next: 'is there' })
    expect(reached('next')).toEqual([])
  })
})

describe('what is said of a message, by how far it got', () => {
  const far: Record<string, { go(): Promise<void>; closed: string; left: string }> = {
    'its AI was never given it': { go: async () => undefined, closed: 'Not sent', left: 'Not sent' },
    'its AI was given it, and did not say a word': { go: async () => undefined, closed: 'Delivery unconfirmed', left: 'Delivery unconfirmed' },
    // Half a reply is only written down when Obsidian says that it is closed. It is known to have been read once the AI ends its turn. Until then × says so, and the chat itself shows the half reply.
    'its AI began to answer, and was cut off': { go: async () => { agent().say('Half'); await w.pass(1000) }, closed: 'Delivery unconfirmed', left: World.leave === 'handled' ? 'nothing' : 'Delivery unconfirmed' },
    'its AI answered': { go: answer, closed: 'nothing', left: 'nothing' },
  }
  const label = (text: string): string | undefined => {
    const row = inQueue(text)
    if (row) return row.querySelector('.ai-chat__queued-label')?.textContent ?? ''
    const said = all('.ai-chat__user-text, .ai-chat__items [class*="notice"]')
    const at = said.findIndex((each) => each.textContent === text)
    return at >= 0 && said[at + 1]?.className.includes('notice') ? said[at + 1].textContent ?? '' : undefined
  }
  test.each(CHATS.flatMap((chat) => Object.keys(far).flatMap((how) => (['closed', 'left'] as const).map((end) => [chat, how, end] as const))))('%s, %s: %s', async (chat, how, end) => {
    await starts['as usual'](chat)
    // Behind the first it is not handed over.
    const text = how.includes('never') ? 'behind' : 'first'
    if (how.includes('never')) await say('behind')
    await far[how].go()
    const before = sent()
    if (end === 'closed') await ends['×']()
    await over()
    const labels = new Set<string | undefined>()
    for (const key of copies().map((row) => keyOf(row))) { await openCopy(key); labels.add(label(text)) }
    const row = all('[data-run] .ai-chat__row-self')[0]
    if (!labels.size && row) { await press(row, 'the row of the run'); await w.pass(1000); labels.add(label(text)) }
    labels.delete(undefined)
    const is = [...labels]
    // The chat that was cut off says it in one sentence with the warning.
    expect(is.map((each) => each?.replace('. Resending may create a duplicate.', ''))).toEqual(far[how][end] === 'nothing' ? [] : [far[how][end]])
    expect(sent()).toEqual(before)
  })
})

describe('what a chat was of is finished or deleted once it waits', () => {
  const chats: Record<string, () => Promise<void>> = {
    'a new chat of a project': async () => { w.pane!.view.openNew({ project }); await w.pass(500) },
    'a new chat of a task': async () => { const run = await w.manager!.startRun(note, { mode: 'chat' }); await w.pass(500); w.pane!.view.openRun(run.id); await w.pass(500) },
  }
  const whens: Record<string, (start: () => void) => Promise<void>> = {
    'closed before it has a number': async (start) => { await close(); start(); await w.pass(60_000) },
    'cut off before its AI wrote it down': async (start) => { start(); await w.pass(1000); w.sessions.forEach((each) => { each.said.length = 0 }) },
  }
  const changes: Record<string, () => void> = {
    'its project is finished': () => { projectIs = 'finished' },
    'its project is deleted': () => { projectIs = 'deleted' },
  }
  test.each(Object.keys(chats).flatMap((chat) => Object.keys(whens).flatMap((when) => Object.keys(changes).flatMap((change) => ['before it is opened', 'after it was opened'].map((order) => [chat, when, change, order] as const)))))(
    '%s, %s; %s %s', async (chat, when, change, order) => {
      request = '## Prompt\nDo the thing'
      share()
      await openRight()
      let start = () => undefined as void
      const later = new Promise<void>((resolve) => { start = resolve })
      const real = FakeAcpClient.prototype.newSession
      jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementationOnce(async function (this: FakeAcpClient) { await later; return real.call(this) })
      await chats[chat]()
      await say('one')
      await say('two')
      await whens[when](start)
      await over()
      w.sessions.forEach((each, id) => { if (id.startsWith('new-')) each.said.length = 0 })
      if (order === 'after it was opened') { expect(await find('two')).toBeDefined(); await over() }
      const back = projectIs
      changes[change]()
      await over()
      const before = sent()
      for (const text of ['one', 'two']) {
        const found = await find(text)
        expect([text, !!found]).toEqual([text, true])
        const isThere = change === 'its project is finished'
        await send(text, found!)
        await w.pass(1000)
        // It is sent only where it belongs.
        if (!isThere) expect(sent()).toEqual(before)
        await over()
      }
      projectIs = back
      if (change !== 'its project is finished') expect(await whatBecomesOf(['one', 'two'], () => NONE)).toEqual(allSent(['one', 'two']))
      else expect([reached('one').length - before.filter(has('one')).length, reached('two').length]).toEqual([1, 1])
    })
})

describe('the version before left its copies on this device', () => {
  type Saved = Record<string, unknown> & { owner?: { runId: string } }
  const at = (key: string) => (w['storage'].get(key) ?? []) as Saved[]
  /** As that version writes them: a copy says nothing of its AI, and what stands for one that is gone has no number of a chat. */
  const older = (all: Saved[]): Saved[] => all.map((each) => { const rest = { ...each }; delete rest.blank; delete rest.sessionId; return rest })

  test.each(CHATS)('%s: a copy with a number, beside one that is gone', async (chat) => {
    await starts['as usual'](chat)
    await answer()
    await say('more')
    await say('next')
    await say('last')
    await type('later')
    const id = number()
    await ends['×']()
    const [copy] = older(at(KEY))
    expect(Object.keys(copy).sort()).toEqual(['draft', 'draftHadAttachments', 'owner', 'place', 'revision', 'rows'])
    const gone = { runId: 'gone', revision: 2 }
    w['storage'].set(KEY, [gone, copy])
    await over()
    // It is only read until the person does something with it.
    expect(at(KEY)).toEqual([gone, copy])
    expect(await whatBecomesOf(['next', 'last', 'later'], () => id)).toEqual(allSent(['next', 'last', 'later']))
    expect(at(KEY)).toContainEqual(gone)
  })

  test.each(CHATS)('%s: one without a number, which nothing was sent from', async (chat) => {
    await starts['from its copy'](chat)
    // What it was before the first of it was sent.
    const [sentFrom] = at(FIRST).map((each) => ({ ...each }))
    delete sentFrom.targetRun
    const copy = { ...sentFrom, revision: 1, rows: (sentFrom.rows as Record<string, unknown>[]).map((row) => ({ ...row, attempt: 1, evidence: 'notDelivered', intent: 'closed' })) }
    await answer()
    await close()
    await over()
    w['storage'].set(KEY, [])
    w['storage'].set(FIRST, [copy])
    await over()
    expect(at(FIRST)).toEqual([copy])
    const before = sent()
    await press(copies()[0]?.querySelector<HTMLElement>('.ai-chat__row-self'), 'the row')
    expect(all('.ai-chat__queued-text').map(({ textContent }) => textContent)).toEqual(['first', 'next'])
    expect(w.pane!.input?.value).toBe('later')
    await press(button('Send now', inQueue('next')), 'Send now')
    await press(button('Send', w.confirm), 'the confirmation')
    await w.pass(1000)
    await answer()
    expect(sent()).toEqual([...before, 'next'])
  })

  test.each(each(CHATS, ['it can be written to', 'it cannot be written to at first']))('%s: one whose first message was with its AI when Obsidian was closed, and %s', async (chat, disk) => {
    await starts['from its copy'](chat)
    const id = number()
    const linked = at(FIRST)
    await over()
    w['storage'].set(KEY, [])
    w['storage'].set(FIRST, linked)
    let isFull = disk !== 'it can be written to'
    fail((key) => isFull && key === KEY)
    await over()
    const before = sent()
    for (const text of ['next', 'later', 'first']) expect([text, await find(text)]).toEqual([text, expect.anything()])
    // The old one goes once the new one is there, and not before.
    expect([at(FIRST), at(KEY).length]).toEqual(isFull ? [linked, 0] : [[], 1])
    expect(sent()).toEqual(before)
    isFull = false
    expect(await whatBecomesOf(['next', 'later', 'first'], () => id)).toEqual(allSent(['next', 'later', 'first']))
  })
})

/** Its AI does not start, or start a chat, until this is called. */
function holdStart(): () => void {
  let start = () => undefined as void
  const later = new Promise<void>((resolve) => { start = resolve })
  const { newSession } = FakeAcpClient.prototype
  jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementationOnce(async function (this: FakeAcpClient) { await later; return newSession.call(this) })
  return start
}
const leavings: Record<string, () => Promise<void>> = {
  '×': async () => { await close(); await w.pass(2000) },
  '■ of the chat': async () => { await press(w.pane!.find('.ai-chat__send[aria-label="Stop"]'), '■'); await w.pass(2000) },
  '■ of the task': async () => { w.manager!.stopRun(live()!.id); await w.pass(2000) },
  'only Obsidian is closed': () => Promise.resolve(),
}

/** What was with its AI when Obsidian was closed on it is in its chat, and is not sent again from there. */
const isAsked = (leave: string) => (leave === 'only Obsidian is closed' ? READ : SENT)

describe('the note of the task says another AI or folder than the chat was started with', () => {
  const NO_AI = 'the note is of no AI any more'
  const PICKED = { host: 'codex', modelId: '', effort: 'automatic', mode: 'advance' } as const
  const run = async (starting: Promise<{ id: string }>) => { const { id } = await starting; await w.pass(500); w.pane!.view.openRun(id); await w.pass(500) }
  const starting = { asTheNote: () => run(w.manager!.startRun(note, { mode: 'chat' })) }
  const elsewhere = { ai_task_host: 'codex' }
  const mismatches: Record<string, { before?: object; start(): Promise<void>; after?: object }> = {
    'nothing is changed': { start: starting.asTheNote },
    'the AI of the note is changed after it': { start: starting.asTheNote, after: elsewhere },
    'the folder of the note is changed after it': { start: starting.asTheNote, after: { ai_task_cwd: '/elsewhere' } },
    'it is in a folder of its own, and the note is changed back to the vault': { before: { ai_task_cwd: '/elsewhere' }, start: starting.asTheNote, after: { ai_task_cwd: undefined } },
    [NO_AI]: { start: starting.asTheNote, after: { ai_task: false } },
    'another AI than that of the note was picked for it': {
      start: () => run(w.manager!.preparePickedRun(note, PICKED, { mode: 'chat' }).then((prepared) => w.manager!.startPreparedRun(prepared))),
    },
  }
  const change = (to: object = {}) => { meta = { ...meta, ...to } }
  /** Every process of an AI, by where it works. */
  const places = () => new Set(w.processes.map((process) => `${process.host} ${process.cwd}`))

  test.each(each(Object.keys(mismatches), Object.keys(leavings)))('%s, %s: one is with its AI and one waits', async (name, leave) => {
    const { before, start, after } = mismatches[name]
    request = '## Prompt\nDo the thing'
    change(before)
    share()
    await openRight()
    await start()
    await answer()
    await say('first')
    await say('waits')
    const id = number()
    const host = agent().host
    const where = places()
    await leavings[leave]()
    change(after)
    const { first = isAsked(leave), waits = SENT } = name === NO_AI ? { first: READ, waits: leave === '■ of the task' ? SENT : READ } : {}
    expect(await whatBecomesOf(['first', 'waits'], () => id)).toEqual({ first, waits })
    if (name === NO_AI) expect(notices().includes('is not configured as an AI task')).toBe(true)
    expect(agent().host).toBe(host)
    expect(places()).toEqual(where)
  })

  test.each(each(Object.keys(mismatches), Object.keys(leavings)))('%s, %s: its AI has not started', async (name, leave) => {
    const { before, start, after } = mismatches[name]
    request = '## Prompt\nDo the thing'
    change(before)
    share()
    await openRight()
    const go = holdStart()
    await start()
    await say('one')
    await say('two')
    const where = places()
    const host = agent().host
    await leavings[leave]()
    change(after)
    // An Obsidian that is closed answers nothing any more.
    if (leave !== 'only Obsidian is closed') go()
    await w.pass(1000)
    // Its AI is asked to go on in the chat of the note, and that says that it is of none.
    // What ■ left is one message each. The first starts a new chat, and the second is asked for in that chat, which its note is not for.
    const isRead = name === NO_AI && leave !== '■ of the task'
    expect(await whatBecomesOf(['one', 'two'], () => NONE)).toEqual({ one: isRead && leave !== '×' ? READ : SENT, two: isRead || (name === NO_AI && (leave === '■ of the task' || World.leave !== 'handled')) ? READ : SENT })
    expect(agent().host).toBe(host)
    expect(places()).toEqual(where)
  })

  test.each(Object.keys(mismatches))('%s, while the chat is open, and then it is closed', async (name) => {
    const { before, start, after } = mismatches[name]
    request = '## Prompt\nDo the thing'
    change(before)
    share()
    await openRight()
    await start()
    await answer()
    await say('first')
    await say('waits')
    const id = number()
    change(after)
    await leavings['×']()
    expect(w.pane!.el.textContent).not.toContain('Not saved')
    const state = name === NO_AI ? READ : SENT
    expect(await whatBecomesOf(['first', 'waits'], () => id)).toEqual({ first: state, waits: state })
  })

  test.each(Object.keys(leavings))('a past chat of another AI than that of the note is gone on with, %s', async (leave) => {
    request = '## Prompt\nDo the thing'
    share()
    await openRight()
    await starting.asTheNote()
    await answer()
    const id = number()
    await leavings['×']()
    change(elsewhere)
    await over()
    await goTo(id)
    await say('first')
    await say('waits')
    expect(agent().host).toBe('claude')
    await leavings[leave]()
    expect(await whatBecomesOf(['first', 'waits'], () => id)).toEqual({ first: isAsked(leave), waits: SENT })
  })
})

describe('the note of the task has no number yet when it is started', () => {
  beforeEach(() => {
    meta = { ai_task: true, ai_task_host: 'claude' }
    share()
    Object.assign(w['app'], { fileManager: { processFrontMatter: async (_: unknown, change: (fields: Record<string, unknown>) => void) => {
      await Promise.resolve()
      const next = { ...meta }
      change(next)
      meta = next
      note.stat.mtime += 1
    } } })
  })
  test.each(Object.keys(leavings))('one is with its AI and one waits, %s', async (leave) => {
    request = '## Prompt\nDo the thing'
    await openRight()
    await open('a new chat of a task')
    await answer()
    await say('first')
    await say('waits')
    const id = number()
    await leavings[leave]()
    expect(await whatBecomesOf(['first', 'waits'], () => id)).toEqual({ first: isAsked(leave), waits: SENT })
    expect(meta).toHaveProperty('taskId')
  })
  test.each(Object.keys(leavings))('its AI has not started, %s', async (leave) => {
    request = '## Prompt\nDo the thing'
    await openRight()
    const go = holdStart()
    await open('a new chat of a task')
    await say('one')
    await say('two')
    await leavings[leave]()
    if (leave !== 'only Obsidian is closed') go()
    await w.pass(1000)
    expect(await whatBecomesOf(['one', 'two'], () => NONE)).toEqual({ one: SENT, two: SENT })
  })
})

describe('Obsidian is closed before its AI has started', () => {
  const befores: Record<string, () => Promise<void>> = {
    'nothing is stopped': () => Promise.resolve(),
    '■ of the chat after the first': () => leavings['■ of the chat'](),
  }
  const ends: Record<string, () => Promise<void>> = {
    'its pane is open': () => Promise.resolve(),
    'its pane was closed': async () => { w.closePane(); await w.pass(2000) },
    'AI is turned off': async () => { w.manager!.dispose(); await w.pass(2000) },
  }
  const start = async (chat: Chat, before: string, picture = false) => {
    request = '## Prompt\nDo the thing'
    share()
    await openRight()
    holdStart()
    await open(chat)
    if (picture) w.pane!.view['screen']!.composer.restore({ text: '', attachments: [{ kind: 'image', name: 'p.png', mimeType: 'image/png', data: 'AAAA' }] } as never)
    await say('one')
    await befores[before]()
    await say('two')
  }
  test.each(each(CHATS, Object.keys(befores)).flatMap(([chat, before]) => Object.keys(ends).map((end) => [chat, before, end] as const)))('%s, %s, %s', async (chat, before, end) => {
    await start(chat, before)
    await ends[end]()
    expect(await whatBecomesOf(['one', 'two'], () => NONE)).toEqual({ one: SENT, two: SENT })
  })
  test.each(Object.keys(befores))('a new chat of a project, %s: one row leads to it, and what is in the box stays there', async (before) => {
    await start('a new chat of a project', before)
    await type('in the box')
    await over()
    expect(all('[data-run]').map(({ textContent }) => textContent)).toEqual([expect.stringContaining('Not sent')])
    expect(await find('in the box')).toEqual({ from: expect.any(String), label: 'in the box' })
    await type('')
    expect(await whatBecomesOf(['one', 'two'], () => NONE)).toEqual({ one: SENT, two: SENT })
  })
  // As after ×: a picture is not kept, and its message waits for that to be attached again.
  test.each(Object.keys(befores))('a new chat, %s, and the first has a picture', async (before) => {
    await start('a new chat', before, true)
    expect(await whatBecomesOf(['one', 'two'], () => NONE)).toEqual({ one: READ, two: SENT })
  })
})

describe('its AI was stopped before the chat had a number, and what it was of is renamed while its tab is open', () => {
  const renames: Record<string, [string, string][]> = {
    'the note of its task': [[TASK, 'Tasks/Renamed.md']],
    'the folder of its task': [['Tasks', 'TaskChute/Tasks']],
    'its project': [[COURSE, 'Projects/Renamed.md']],
    'its project, twice': [[COURSE, 'Projects/Renamed.md'], ['Projects/Renamed.md', 'Projects/Again.md']],
  }
  test.each(each(['a new chat of a task', 'a new chat of a project'] as const, Object.keys(renames)))('%s, %s', async (chat, what) => {
    request = '## Prompt\nDo the thing'
    share()
    const told: ((file: { path: string }, from: string) => void)[] = []
    Object.assign(w['app'].vault, { on: (name: string, tell: (typeof told)[number]) => { if (name === 'rename') told.push(tell); return {} }, offref: () => undefined })
    await openRight()
    holdStart()
    await open(chat)
    await say('one')
    await say('two')
    await leavings['■ of the task']()
    for (const [from, to] of renames[what]) {
      rename(from, to)
      for (const tell of told) tell({ path: to }, from)
    }
    expect(await whatBecomesOf(['one', 'two'], () => NONE)).toEqual({ one: SENT, two: SENT })
  })
})

describe('a task was started and the person wrote nothing in its chat: × closes it, whatever this device does', () => {
  test.each(each(['its AI starts', '■ of the chat as its AI starts', 'its AI is at work', '■ of the chat at work'] as const, [false, true]))('%s, no room: %s', async (what, isFull) => {
    request = '## Prompt\nDo the thing'
    share()
    await openRight()
    if (what.includes('starts')) holdStart()
    await open('a new chat of a task')
    if (what.startsWith('■')) await leavings['■ of the chat']()
    if (isFull) fail((key) => key === KEY || key === FIRST)
    const { shown } = w.pane!
    await close()
    await w.pass(2000)
    expect(w.pane!.tabs.some(({ id }) => id === shown)).toBe(false)
    expect(w.pane!.el.textContent).not.toContain('Not saved')
    expect(live()).toBeUndefined()
  })
})

describe('all of a copy was sent, and more waits in the same chat', () => {
  const lasts: Record<string, () => Promise<void>> = {
    ...leavings,
    'the pane is closed': async () => { w.closePane(); await w.pass(2000); w.openPane(); await w.pass(500) },
    '×, and it is gone on with': async () => {
      const id = number()
      await leavings['×']()
      if (hasWay(id)) await goTo(id)
      if (!(await find('waits'))) throw new Error('It is not there')
    },
    '×, and the list is drawn before its AI has ended': async () => {
      const closing = close()
      w.manager!.chatRecoveries()
      await closing
      w.manager!.chatRecoveries()
      await w.pass(2000)
    },
    '■ of the chat, and then ×': async () => { await leavings['■ of the chat'](); await close(); await w.pass(2000) },
  }
  test.each(each(CHATS, Object.keys(lasts)))('%s, %s', async (chat, last) => {
    request = '## Prompt\nDo the thing'
    share()
    await openRight()
    const go = holdStart()
    await open(chat)
    await say('first')
    await say('next')
    await close()
    go()
    await w.pass(60_000)
    await openCopy(keyOf(copies()[0]))
    await press(button('Send now'), 'Send now')
    await press(button('Send', w.confirm), 'the confirmation')
    await w.pass(1000)
    await answer()
    const id = number()
    await send('next', (await find('next'))!)
    expect(reached('next')).toEqual([id])
    await answer()
    expect(copies()).toEqual([])
    w.pane!.view.openRun(live()!.id)
    await w.pass(500)
    await say('then')
    await say('waits')
    await lasts[last]()
    expect(await whatBecomesOf(['then', 'waits'], () => id)).toEqual({ then: chat === 'a new chat' && (last === 'the pane is closed' || last === 'only Obsidian is closed') ? READ : SENT, waits: SENT })
    expect(reached('next')).toEqual([id])
    expect(reached('first')).toEqual([id])
  })
})

describe('the first of a copy arrived, and this device cannot be written to', () => {
  const troubles: Record<string, (isOn: () => boolean) => void> = {
    'nothing can be written': (isOn) => fail((key) => isOn() && (key === FIRST || key === KEY)),
    'the old copy cannot be read': (isOn) => {
      const storage = w['storage']
      const get = storage.get.bind(storage)
      jest.spyOn(storage, 'get').mockImplementation((key) => { if (isOn() && key === FIRST) throw new Error('unreadable'); return get(key) })
      fail((key) => isOn() && key === FIRST)
    },
  }
  test.each(each(Object.keys(troubles), CHATS))('%s, %s: it is closed, the list is drawn, and the copy of another chat is there all the same', async (trouble, chat) => {
    const rest = await starts['from its copy'](chat)
    const [id, first] = [number(), live()!.id]
    const process = agent()
    await goTo('past-a')
    await say('of another')
    await say('another waits')
    await close()
    await w.pass(2000)
    w.pane!.view.openRun(first)
    await w.pass(500)
    let isOn = true
    troubles[trouble](() => isOn)
    process.reply()
    await w.pass(60_000)
    await close()
    await w.pass(2000)
    expect(() => w.manager!.chatRecoveries()).not.toThrow()
    expect(copies().filter((row) => /Not sent|Delivery unconfirmed/.test(row.textContent ?? '')).length).toBeGreaterThan(0)
    isOn = false
    if (button('Retry saving')) await press(button('Retry saving'), 'Retry saving')
    expect(await whatBecomesOf(['another waits'], () => 'past-a')).toEqual({ 'another waits': SENT })
    expect(await whatBecomesOf(rest, () => id)).toEqual(allSent(rest))
  })
})

describe('Send now is pressed for one in a copy, and the list is drawn at once', () => {
  test.each(Array.from({ length: 80 }, (_, ticks) => ticks))('after %i ticks', async (ticks) => {
    share()
    await openRight()
    await goTo('past-a')
    await say('first')
    await say('waits')
    await close()
    await w.pass(2000)
    await openCopy(keyOf(copies()[0]))
    await press(button('Resume conversation'), 'Resume conversation')
    await w.pass(1000)
    await openCopy(keyOf(copies()[0]))
    const now = button('Send now', inQueue('waits'))
    expect(now).toBeDefined()
    now!.click()
    for (let i = 0; i < ticks; i += 1) await Promise.resolve()
    const wasReached = reached('waits').length
    w.manager!.chatRecoveries()
    await w.pass(2000)
    if (wasReached) expect(reached('waits')).toHaveLength(1)
    // It went, and is not offered again. Or it did not, and is there to be sent.
    const went = reached('waits').length
    if (went) expect(inQueue('waits') && button('Send now', inQueue('waits'))).toBeFalsy()
    else {
      expect(inQueue('waits')?.querySelector('.ai-chat__queued-label')?.textContent).toBe('Not sent')
      await press(button('Send now', inQueue('waits')), 'Send now')
      await w.pass(2000)
    }
    expect(reached('waits')).toEqual(['past-a'])
    await answer()
    await over()
    expect(reached('waits')).toEqual(['past-a'])
  })
})

describe('a chat is closed, and what waits in it cannot be saved', () => {
  const lossOf = () => w.confirm?.textContent ?? ''
  test.each(CHATS)('%s: it goes only when the person says so, and can be saved until then', async (chat) => {
    await starts['as usual'](chat)
    await say('waits')
    const id = number()
    let isFull = true
    fail((key) => isFull && (key === KEY || key === FIRST))
    await close()
    await w.pass(2000)
    expect(w.pane!.el.textContent).toContain('Not saved')
    const closeTab = async () => press(w.pane!.tabs.find((tab) => tab.id === w.pane!.shown)?.close, '×')
    await closeTab()
    for (const text of ['first', 'waits']) expect(lossOf()).toContain(text)
    await press(button('Cancel', w.confirm), 'Cancel')
    for (const text of ['first', 'waits']) expect(w.pane!.el.textContent).toContain(text)
    isFull = false
    await closeTab()
    expect(w.confirm).toBeFalsy()
    expect(w.pane!.el.textContent).not.toContain('Not saved')
    expect(await whatBecomesOf(['first', 'waits'], () => id)).toEqual(allSent(['first', 'waits']))
  })

  test.each(CHATS)('%s: the person lets it go', async (chat) => {
    await starts['as usual'](chat)
    await say('waits')
    fail((key) => key === KEY || key === FIRST)
    await close()
    await w.pass(2000)
    const { shown } = w.pane!
    await press(w.pane!.tabs.find((tab) => tab.id === shown)?.close, '×')
    await press(button('Close without saving', w.confirm), 'the confirmation')
    expect(w.pane!.tabs.some(({ id }) => id === shown)).toBe(false)
    expect(copies()).toEqual([])
  })

  test.each(CHATS)('%s: the other pane has it, and only the tab goes', async (chat) => {
    await starts['as usual'](chat)
    await say('waits')
    const id = number()
    const run = live()!.id
    await openRight()
    w.pane!.view.openRun(run)
    await w.pass(1000)
    await close()
    await w.pass(2000)
    expect(w.confirm).toBeFalsy()
    expect(w.pane!.el.textContent).not.toContain('Not saved')
    expect(w.pane!.tabs.some((tab) => tab.id === run)).toBe(false)
    swap()
    expect(inQueue('waits')).toBeDefined()
    expect(await whatBecomesOf(['first', 'waits'], () => id)).toEqual(allSent(['first', 'waits']))
  })
})

describe('the run is stopped with ■ of the task, and this device cannot be written to just then', () => {
  const later: Record<string, () => Promise<void>> = {
    'only Obsidian is closed': () => Promise.resolve(),
    'the pane is closed': async () => { w.closePane(); await w.pass(500) },
    '×': async () => { await close(); await w.pass(2000) },
    'another chat is looked at': async () => { ACTIONS.new(w, w.pane!); await w.pass(500) },
  }
  test.each(each(CHATS, each(from, Object.keys(later))).map(([chat, [how, leave]]) => [chat, how, leave] as const))('%s, %s: that is said, and it is saved when %s', async (chat, how, leave) => {
    const rest = await starts[how](chat)
    await say('waits')
    const id = number()
    let isFull = true
    fail((key) => isFull && (key === KEY || key === FIRST))
    jest.mocked(Notice).mockClear()
    await ends['■ of the task']()
    expect(notices()).toContain('Not saved')
    expect(inQueue('waits')).toBeDefined()
    isFull = false
    await later[leave]()
    const texts = ['first', 'waits', ...rest]
    expect(await whatBecomesOf(texts, () => id)).toEqual(allSent(texts))
  })

  test.each(each(CHATS, from))('%s, %s: it is closed with ×, still with no room, and stays on screen until it can be saved', async (chat, how) => {
    const rest = await starts[how](chat)
    await say('waits')
    const id = number()
    let isFull = true
    fail((key) => isFull && (key === KEY || key === FIRST))
    await ends['■ of the task']()
    await close()
    await w.pass(2000)
    expect(w.pane!.el.textContent).toContain('Not saved')
    for (const text of ['first', 'waits']) expect(w.pane!.el.textContent).toContain(text)
    isFull = false
    await press(button('Retry saving'), 'Retry saving')
    const texts = ['first', 'waits', ...rest]
    expect(await whatBecomesOf(texts, () => id)).toEqual(allSent(texts))
  })
})

describe('its AI asked to sign in, and the task is stopped with ■ while this device cannot be written to', () => {
  test.each(each(CHATS, ['only Obsidian is closed', 'the pane is closed', '×'] as const))('%s: it is saved when %s', async (chat, leave) => {
    await starts['as usual'](chat)
    await refuse()
    await say('waits')
    let isFull = true
    fail((key) => isFull && (key === KEY || key === FIRST))
    jest.mocked(Notice).mockClear()
    await ends['■ of the task']()
    expect(notices()).toContain('Not saved')
    isFull = false
    if (leave === '×') { await close(); await w.pass(2000) } else if (leave === 'the pane is closed') { w.closePane(); await w.pass(500) }
    expect(await whatBecomesOf(['first', 'waits'], () => own(number()))).toEqual(allSent(['first', 'waits']))
  })
})

describe('■ of the task could not keep what waits, and the person goes on in that tab', () => {
  const states: Record<string, () => Promise<void>> = { 'its AI is at work': () => Promise.resolve(), 'its AI asked to sign in': refuse }
  const later: Record<string, () => Promise<void>> = {
    'the pane is closed, and there is room': async () => { w.closePane(); await w.pass(500) },
    'there is room when Obsidian is closed': () => Promise.resolve(),
    'another tab is on screen, and there is room when Obsidian is closed': async () => { ACTIONS.new(w, w.pane!); await w.pass(500) },
    'it is opened in another pane too, and the first is closed': async () => { const { shown } = w.pane!; await openRight(); w.pane!.view.openRun(shown); await w.pass(500); swap(); w.closePane(); await w.pass(500) },
    'another tab is on screen, it is opened in another pane too, and the first is closed': async () => { const { shown } = w.pane!; ACTIONS.new(w, w.pane!); await w.pass(500); await openRight(); w.pane!.view.openRun(shown); await w.pass(500); swap(); w.closePane(); await w.pass(500) },
  }
  test.each(each(each(CHATS, Object.keys(states)), Object.keys(later)).map(([[chat, state], leave]) => [chat, state, leave] as const))('%s, %s: %s', async (chat, state, leave) => {
    await starts['as usual'](chat)
    await states[state]()
    await say('removed')
    await say('waits')
    let isFull = true
    fail((key) => isFull && (key === KEY || key === FIRST))
    await ends['■ of the task']()
    // While it is still to be kept, a message of a chat with a number cannot be removed.
    await press(inQueue('removed')?.querySelector<HTMLElement>('[aria-label="Remove"]'), 'Remove')
    const isRemoved = !inQueue('removed')
    await type('in the box')
    isFull = false
    await later[leave]()
    const target = own(number())
    await over()
    // Each is in one place alone: a copy, or what is in the box.
    const copy = JSON.stringify([KEY, FIRST, 'taskchute-plus.ai-chat-drafts.v1'].map((key) => w['storage'].get(key)))
    expect(['first', 'waits', 'removed'].map((text) => copy.split(text).length - 1)).toEqual([1, 1, isRemoved ? 0 : 1])
    expect(await whatBecomesOf(['first', 'waits', 'in the box'], () => target)).toEqual(allSent(['first', 'waits', 'in the box']))
  })
})

describe('■ of the task could not keep what was sent, and the person sends more in that tab', () => {
  test.each(each(CHATS, ['only Obsidian is closed', '×', '■ of the task']))('%s, %s: what each of the two left is kept once', async (chat, leave) => {
    await starts['as usual'](chat)
    agent().session!.said.length = 0
    let isFull = true
    fail((key) => isFull && (key === KEY || key === FIRST))
    await ends['■ of the task']()
    await say('more')
    await say('behind')
    isFull = false
    await leavings[leave]()
    const target = own(number())
    await over()
    // Only closing Obsidian leaves the rest in the record of the run that was cut off.
    if (leave !== 'only Obsidian is closed') {
      const copy = JSON.stringify([KEY, FIRST, 'taskchute-plus.ai-chat-drafts.v1'].map((key) => w['storage'].get(key)))
      expect(['first', 'more', 'behind'].map((text) => copy.split(`"${text}"`).length - 1)).toEqual([1, 1, 1])
    }
    for (const [text, found] of Object.entries(await whatBecomesOf(['first', 'more', 'behind'], () => target))) expect([text, [SENT, READ].includes(found) || found]).toEqual([text, true])
  })
})

describe('its AI asked to sign in, and what waits was kept with ■ of the task', () => {
  test.each(CHATS)('%s: more is written in its box, and × closes it without another question', async (chat) => {
    await starts['as usual'](chat)
    await refuse()
    await say('waits')
    await ends['■ of the task']()
    await type('in the box')
    const target = own(number())
    await close()
    await w.pass(2000)
    expect(document.body.textContent).not.toContain('Not saved')
    expect(document.querySelectorAll('.taskchute-confirm-modal')).toHaveLength(0)
    expect(await whatBecomesOf(['first', 'waits', 'in the box'], () => target)).toEqual(allSent(['first', 'waits', 'in the box']))
  })
})

describe('Obsidian was closed as the AI of a task started, and the person writes in that chat', () => {
  test.each(Object.keys(leavings))('%s: the list has its copy at once, and each is sent once', async (leave) => {
    request = '## Prompt\nDo the thing'
    share()
    await openRight()
    holdStart()
    await open('a new chat of a task')
    await over()
    const cut = w.manager!.getRuns().find(({ status }) => status === 'interrupted')!
    w.pane!.view.openRun(cut.id)
    await w.pass(500)
    await say('first')
    await w.pass(1000)
    await say('waits')
    const id = number()
    expect(reached('first')).toEqual([id])
    await leavings[leave]()
    if (/×|task/.test(leave)) expect(copies()).toHaveLength(1)
    expect(await whatBecomesOf(['first', 'waits'], () => id)).toEqual(allSent(['first', 'waits']))
  })
})

describe('a chat is stopped before it has a number, and no copy can be written until Obsidian is started again', () => {
  const stops = ['×', '■ of the task', 'only Obsidian is closed'] as const
  test.each(each(each(['a new chat', 'a new chat of a project', 'a new chat of a task'] as const, ['it asks something', 'it asks nothing']), stops).map(([[chat, what], stop]) => [chat, what, stop] as const))('%s, %s, %s', async (chat, what, stop) => {
    request = what === 'it asks something' ? '## Prompt\nDo the thing' : ''
    share()
    await openRight()
    holdStart()
    await open(chat)
    await say('first')
    await say('waits')
    let isFull = true
    fail((key) => isFull && (key === KEY || key === FIRST))
    await leavings[stop]()
    const isTold = (w.pane!.el.textContent + notices()).includes('Not saved')
    if (isTold) {
      const shown = [...all('.ai-chat__queued-text, .ai-chat__user-text').map(({ textContent }) => textContent), w.pane!.input?.value]
      for (const text of ['first', 'waits']) expect(shown.some(has(text))).toBe(true)
    }
    while (w.panes.length) w.closePane()
    w.reload()
    isFull = false
    // Without room for it nothing can outlive Obsidian, and that is said while it can still be copied.
    for (const found of Object.values(await whatBecomesOf(['first', 'waits'], () => NONE))) expect([SENT, READ, ...(isTold ? [LOST] : [])]).toContain(found)
  })
})

describe('what a copy is of is renamed, and this device cannot be written to just then', () => {
  test('281 follow-up: a rename that could not be saved survives a runtime handoff', async () => {
    request = '## Prompt\nDo the thing'
    share()
    await openRight()
    await open('a new chat of a task')
    await say('first')
    await say('waits')
    const id = number()
    await close()
    let full = true
    fail(key => full && /recovery|session/.test(key))
    rename(TASK, 'Tasks/Renamed.md')
    const manager = w.manager!
    expect(manager['deps'].sessionState!.renames).toHaveLength(1)
    manager.rebindRuntimeDependencies({ ...manager['deps'], sessionState: new AiRunSessionStateStore(w['app']) })
    full = false
    await over()
    expect(reached('waits')).toEqual([])
    const visible = copies().filter(row => !row.closest('.is-hidden,[hidden],[inert],[aria-hidden="true"]'))
    expect(visible).toHaveLength(1)
    await openCopy(keyOf(visible[0]))
    await press(button('Resume conversation'), 'Resume conversation')
    await w.pass(2000)
    expect(live()?.taskPath).toBe('Tasks/Renamed.md')
    const row = inQueue('waits')
    expect(row?.closest('.is-hidden,[hidden],[inert],[aria-hidden="true"]')).toBeNull()
    await press(button('Send now', row), 'Send now')
    await w.pass(2000)
    await answer()
    expect(reached('first')).toEqual([])
    const first = inQueue('first')
    expect(first?.closest('.is-hidden,[hidden],[inert],[aria-hidden="true"]')).toBeNull()
    await press(button('Send now', first), 'first')
    await w.pass(2000)
    await answer()
    await over()
    expect(reached('waits')).toEqual([id])
    expect(reached('first')).toEqual([id])
    expect(copies()).toHaveLength(0)
  })

  const chats = { 'the task': 'a new chat of a task', 'its project': 'a new chat of a task', 'the project': 'a new chat of a project' } as const
  const later: Record<string, () => Promise<void>> = {
    'it can be, before Obsidian is started again': async () => { ACTIONS.new(w, w.pane!); await w.pass(500); expect(copies().length).toBeGreaterThan(0) },
    'it can be only once Obsidian is started again': () => Promise.resolve(),
  }
  test.each(each(Object.keys(chats) as (keyof typeof chats)[], each(['with a number', 'without one'], Object.keys(later))).map(([what, [how, when]]) => [what, how, when] as const))('%s, %s, %s', async (what, how, when) => {
    request = '## Prompt\nDo the thing'
    share()
    await openRight()
    const start = how === 'without one' ? holdStart() : undefined
    await open(chats[what])
    await say('first')
    await say('waits')
    const id = start ? NONE : number()
    await close()
    start?.()
    await w.pass(2000)
    let isFull = true
    fail((key) => isFull && (key === KEY || key === FIRST))
    const from = what === 'the task' ? note.path : project
    const to = from.replace('.md', ' renamed.md')
    rename(from, to)
    await w.pass(500)
    if (when.includes('before')) { isFull = false; await later[when]() }
    // Nothing more can be written until Obsidian is closed.
    else { while (w.panes.length) w.closePane(); w.reload(); isFull = false }
    expect(await whatBecomesOf(['first', 'waits'], () => id)).toEqual(allSent(['first', 'waits']))
  })
})

describe('the note of the task gets its number as its chat is started', () => {
  const OTHER = '00000000-0000-4000-8000-00000000000f'
  let write: () => void
  let isRefused: boolean
  beforeEach(() => {
    meta = { ai_task: true, ai_task_host: 'claude' }
    request = '## Prompt\nDo the thing'
    isRefused = false
    share()
    const later = new Promise<void>((resolve) => { write = resolve })
    Object.assign(w['app'], { fileManager: { processFrontMatter: async (_: unknown, change: (fields: Record<string, unknown>) => void) => {
      await later
      if (isRefused) throw new Error('read-only')
      const next = { ...meta }
      change(next)
      meta = next
    } } })
  })
  const start = async (meanwhile: () => void) => {
    await openRight()
    const starting = w.manager!.startRun(note, { mode: 'chat' })
    await w.pass(500)
    // Nothing can be written in it, or sent, before the number is settled.
    expect([w.processes.length, w.manager!.getRuns().length]).toEqual([0, 0])
    meanwhile()
    write()
    await w.pass(4000)
    const { id } = await starting
    await w.pass(500)
    w.pane!.view.openRun(id)
    await w.pass(500)
    await answer()
    await say('first')
    await say('waits')
    return number()
  }

  test('it is renamed meanwhile', async () => {
    const id = await start(() => rename(TASK, 'Tasks/Renamed.md'))
    await leavings['×']()
    expect(w['storage'].get(KEY)).toEqual([expect.objectContaining({ owner: expect.objectContaining({ taskPath: 'Tasks/Renamed.md', taskId: meta?.taskId }) })])
    expect(await whatBecomesOf(['first', 'waits'], () => id)).toEqual(allSent(['first', 'waits']))
  })

  test('another note comes to its place meanwhile', async () => {
    await start(() => { notes = [noteAt(TASK)]; meta = { ...meta, taskId: OTHER } })
    await close()
    await w.pass(2000)
    expect(JSON.stringify([w['storage'].get(KEY), w['storage'].get(FIRST)])).not.toContain(OTHER)
    // They are of no note that can be found again, so the person is asked.
    expect(w.pane!.el.textContent).toContain('Not saved')
    await press(w.pane!.tabs.find((tab) => tab.id === w.pane!.shown)?.close, '×')
    expect(w.confirm?.textContent).toContain('waits')
  })

  test.each(['nothing', 'another note, later'])('it is deleted meanwhile, and %s comes to its place', async (what) => {
    await start(() => { notes = [] })
    if (what !== 'nothing') { notes = [noteAt(TASK)]; meta = { ...meta, taskId: OTHER } }
    await close()
    await w.pass(2000)
    expect(JSON.stringify([w['storage'].get(KEY), w['storage'].get(FIRST)])).not.toContain(OTHER)
    expect(w.pane!.el.textContent).toContain('Not saved')
    await press(w.pane!.tabs.find((tab) => tab.id === w.pane!.shown)?.close, '×')
    for (const text of ['first', 'waits']) expect(w.confirm?.textContent).toContain(text)
  })

  test('the note cannot be written to: the chat starts, and × asks once', async () => {
    await start(() => { isRefused = true })
    expect(meta).not.toHaveProperty('taskId')
    await close()
    await w.pass(2000)
    expect(w.pane!.el.textContent).toContain('Not saved')
    const { shown } = w.pane!
    await press(w.pane!.tabs.find((tab) => tab.id === shown)?.close, '×')
    for (const text of ['first', 'waits']) expect(w.confirm?.textContent).toContain(text)
    await press(button('Close without saving', w.confirm), 'the confirmation')
    expect(w.pane!.tabs.some(({ id }) => id === shown)).toBe(false)
  })
})

describe('Obsidian is closed, and the copy of one chat cannot be written', () => {
  test('those of the others are', async () => {
    share()
    await openRight()
    for (const id of ['past-a', 'past-b']) {
      await goTo(id)
      await say(`asked ${id}`)
      await say(`waits ${id}`)
      await leavings['■ of the chat']()
    }
    const storage = w['storage']
    const set = storage.set.bind(storage)
    let refused = 0
    jest.spyOn(storage, 'set').mockImplementation((...args) => {
      if (args[0] === KEY && !refused) { refused += 1; throw new Error('full') }
      return set(...args)
    })
    await over()
    expect(refused).toBe(1)
    const texts = ['past-a', 'past-b'].map((id) => `waits ${id}`)
    const found = []
    for (const text of texts) found.push(!!(await find(text)))
    expect(found.filter(Boolean).length).toBeGreaterThan(0)
  })
})

test('a chat that its AI had nothing of goes on under another number: what waits is in one place, and goes out once', async () => {
  request = '## Prompt\nDo the thing'
  share()
  await openRight()
  const run = await w.manager!.startRun(note, { mode: 'chat' })
  await w.pass(500)
  w.pane!.view.openRun(run.id)
  await w.pass(500)
  await say('waits')
  await refuse()
  const old = number()
  await leavings['■ of the task']()
  await say('more')
  await w.pass(1000)
  const now = number()
  expect(now).not.toBe(old)
  await over()
  const kept = (w['storage'].get(KEY) as { rows?: { text: string }[] }[]).flatMap(({ rows = [] }) => rows).filter(({ text }) => text === 'waits')
  expect(kept).toHaveLength(1)
  expect(await whatBecomesOf(['waits'], () => now)).toEqual(allSent(['waits']))
  expect((await find('waits'))?.label).toBe('in the chat that was cut off')
})

test.each([['past-a', false], ['past-a', true], ['past-b', false], ['past-b', true]] as const)('%s: ■ kept what may have arrived, beside an earlier copy: %s: × of its tab says nothing of not saved', async (id, isEarlier) => {
  share()
  await openRight()
  await goTo(id)
  if (isEarlier) {
    await say('old')
    // Without a project its own row is there beside that of its copy only while words with a picture are to go out from its box.
    if (id === 'past-a') {
      await leavings['■ of the chat']()
      w.pane!.view['screen']!.composer.restore({ text: 'half', attachments: [{ kind: 'image', name: 'p.png', mimeType: 'image/png', data: 'AAAA' }] })
      await w.pass(500)
    }
    await leavings['×']()
    await over()
    expect(copies()).toHaveLength(1)
    await goTo(id)
  }
  await say('last')
  await leavings['■ of the chat']()
  await leavings['■ of the task']()
  await close()
  await w.pass(2000)
  expect(w.pane!.el.textContent).not.toContain('Not saved')
  await over()
  expect(await find('last')).toBeDefined()
  if (isEarlier) expect(await find('old')).toBeDefined()
})

test.each(CHATS)('%s: once the chat of a copy is resumed, what waits in that can be sent, without opening it again', async (chat) => {
  share()
  await openRight()
  await open(chat)
  for (const text of ['zero', 'first', 'second']) await say(text)
  const id = number()
  await leavings['×']()
  await over()
  await openCopy(keyOf(copies()[0]))
  await press(button('Resume conversation'), 'Resume conversation')
  await w.pass(5000)
  const go = button('Send now', inQueue('second'))
  expect(go?.disabled).toBe(false)
  await press(go, 'Send now')
  await w.pass(1000)
  expect([reached('zero').length, reached('first'), reached('second')]).toEqual([1, [], [id]])
})

test.each(each(CHATS, [['one'], ['one', 'two']]))('%s: its AI answers one of %j while its chat is looked for again: the rest stays on screen, and nothing is said', async (chat, texts) => {
  share()
  await openRight()
  await open(chat)
  for (const text of ['zero', ...texts]) await say(text)
  await leavings['×']()
  await over()
  await openCopy(keyOf(copies()[0]))
  await press(button('Resume conversation'), 'Resume conversation')
  await w.pass(5000)
  const real = AiTaskManager.prototype.checkRecoveryTarget
  let isAnswered = false
  jest.spyOn(AiTaskManager.prototype, 'checkRecoveryTarget').mockImplementation(async function (this: AiTaskManager, item) {
    if (reached('one').length && !isAnswered) { isAnswered = true; ACTIONS.reply(w); await new Promise((resolve) => setTimeout(resolve, 100)) }
    return real.call(this, item)
  })
  jest.mocked(Notice).mockClear()
  await press(button('Send now', inQueue('one')), 'Send now')
  await w.pass(5000)
  expect([isAnswered, reached('one').length, notices()]).toEqual([true, 1, ''])
  expect(all('.ai-chat__queued-text').map(({ textContent }) => textContent)).toEqual(['zero', ...texts.slice(1)])
  if (texts.length > 1) expect(button('Send now', inQueue('two'))?.disabled).toBe(false)
})

describe('messages are put into a reply that has said nothing yet', () => {
  test.each([1, 2])('%i of them: the log of the task has each message once', async (count) => {
    request = '## Prompt\nDo the thing'
    share()
    await openRight()
    const logged: string[][] = []
    jest.spyOn(w.manager!['deps'].logWriter, 'writeRunLog').mockImplementation(({ events }) => {
      logged.push(events.flatMap((event) => (event.kind === 'user-text' ? [event.text] : event.kind === 'result' && event.subtype === 'cut off' ? ['cut off'] : [])))
      return Promise.resolve('Logs/run.md')
    })
    await open('a new chat of a task')
    const inside = ['one', 'two'].slice(0, count)
    for (const text of inside) {
      await say(text)
      await press(button('Send now', inQueue(text)), 'Send now')
    }
    expect(sent()).toEqual(['Do the thing', ...inside])
    await answer()
    await say('after')
    await answer()
    await leavings['■ of the task']()
    expect(logged).toEqual([['Do the thing', ...inside, 'after']])
  })
})

describe.each(['quit', 'killed'] as const)('Obsidian ends without telling the panes: %s', (leave) => {
  const RUNS = 'taskchute-plus.ai-run-session-state.v1'
  const usual = World.leave
  beforeEach(() => { World.leave = leave })
  afterEach(() => { World.leave = usual })
  const chats: Record<string, () => Promise<void>> = {
    'a new chat': () => open('a new chat'),
    'a new chat of a project': () => open('a new chat of a project'),
    'a new chat of a task': () => open('a new chat of a task'),
    'a past chat': () => goTo('past-a'),
  }
  const names = Object.keys(chats)
  const begin = async (chat: string, asks = '') => { request = asks; share(); await openRight(); await chats[chat]() }
  const stored = () => JSON.stringify(w['storage'].get(RUNS) ?? null)
  const texts = () => all('.ai-chat__queued').map((row) => `${row.querySelector('.ai-chat__queued-label')?.textContent}: ${row.querySelector('.ai-chat__queued-text')?.textContent}`)

  test.each(each(names, ['nothing is stopped', '■ of the chat', '■ of the task']))('%s, its AI has not started, %s: two wait, and each goes out once', async (chat, stop) => {
    if (chat === 'a past chat') {
      const real = FakeAcpClient.prototype.resumeSession
      jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockImplementationOnce(function (this: FakeAcpClient) { return new Promise(() => undefined) }).mockImplementation(real)
    } else holdStart()
    await begin(chat)
    await say('one')
    await say('two')
    await leavings[stop]?.()
    expect(await whatBecomesOf(['one', 'two'], () => (chat === 'a past chat' ? 'past-a' : NONE))).toEqual(allSent(['one', 'two']))
  })

  test.each(each(names, ['nothing is stopped', '■ of the chat', '■ of the task']))('%s, its AI answers one, %s: two wait, and each goes out once', async (chat, stop) => {
    await begin(chat)
    await say('first')
    const to = own(number())
    await say('one')
    await say('two')
    await leavings[stop]?.()
    expect(await whatBecomesOf(['one', 'two'], () => (to === NONE ? own(number()) : to))).toEqual(allSent(['one', 'two']))
  })

  test.each(names)('%s: one of two was just put into the reply, and may have arrived', async (chat) => {
    await begin(chat)
    await say('first')
    const to = number()
    await say('put in')
    await say('waits')
    w.holding = 'the reply'
    await press(button('Send now', inQueue('put in')), 'Send now')
    w.holding = null
    const already = reached('put in').length
    await over()
    const found = await find('put in')
    expect(found?.label).toBe('Delivery unconfirmed')
    expect(texts().sort()).toEqual(expect.arrayContaining(['Delivery unconfirmed: put in', 'Not sent: waits']))
    expect([reached('put in').length, reached('waits').length]).toEqual([already, 0])
    await send('waits', (await find('waits'))!)
    expect([reached('put in').length, reached('waits')]).toEqual([already, [to]])
  })

  test.each(names)('%s: when its AI gets a message, this device says no more that it did not', async (chat) => {
    const seen: string[] = []
    const { prompt } = FakeAcpClient.prototype
    jest.spyOn(FakeAcpClient.prototype, 'prompt').mockImplementation(function (this: FakeAcpClient, ...args) {
      const text = (args[0][0] as { text: string }).text
      const { runs, copies: apart = [] } = JSON.parse(stored()) as { runs: { record: { waiting?: { text: string; evidence: string }[]; events: { kind: string; text?: string }[] } }[]; copies?: { copy: { rows: { text: string; evidence: string }[] } }[] }
      const rows = runs.flatMap(({ record }) => record.waiting ?? []).filter((row) => row.text === text)
      const lines = runs.flatMap(({ record }) => record.events).filter((event) => event.kind === 'user-text' && event.text === text)
      seen.push(`${text}: ${lines.length} line, ${rows.map(({ evidence }) => evidence).join()}, ${apart.some(({ copy }) => copy.rows.some((row) => row.text === text && row.evidence !== 'unknown'))}`)
      return prompt.apply(this, args)
    })
    await begin(chat)
    await say('one')
    await say('two')
    await answer()
    expect(seen).toEqual(['one: 1 line, , false', 'two: 1 line, , false'])
  })

  test.each(names)('%s: it ends in the moment its AI gets the message: that may have arrived, and what waits did not', async (chat) => {
    await begin(chat)
    await say('one')
    await say('two')
    const to = number()
    const already = reached('one').length
    const { prompt } = FakeAcpClient.prototype
    let isGone = false
    jest.spyOn(FakeAcpClient.prototype, 'prompt').mockImplementation(function (this: FakeAcpClient, ...args) {
      // Nothing of this window is saved from here on.
      if (!isGone) { isGone = true; w['window'] = {} }
      return prompt.apply(this, args)
    })
    await say('three')
    await answer()
    expect(isGone).toBe(true)
    const went = reached('two').length
    await over()
    for (const text of ['two', 'three']) expect(await find(text)).toBeDefined()
    expect([reached('one').length, reached('two').length, reached('three').length]).toEqual([already, went, 0])
    await send('three', (await find('three'))!)
    expect(reached('three')).toEqual([to])
  })

  test.each(['a new chat', 'a new chat of a task'])('%s: it ends again after the copy was written, and before that was put down', async (chat) => {
    holdStart()
    await begin(chat)
    await say('one')
    await say('two')
    await leavings['■ of the task']()
    const set = w['storage'].set.bind(w['storage'])
    let isRefused = true
    jest.spyOn(w['storage'], 'set').mockImplementation((key, value) => (isRefused && key === RUNS ? w['storage'] : set(key, value)))
    await over()
    expect(stored()).toContain('"copies"')
    isRefused = false
    await over()
    expect(stored()).not.toContain('"copies"')
    expect((w['storage'].get(FIRST) as { rows: { text: string }[] }[]).map(({ rows }) => rows.map(({ text }) => text))).toEqual([['one', 'two']])
    expect(w.manager!.getRuns()).toEqual([])
    expect(await whatBecomesOf(['one', 'two'], () => NONE)).toEqual(allSent(['one', 'two']))
  })

  test.each(each(['one that is gone on with', 'a new one'], ['nothing is stopped', '■ of the chat', '■ of the task']))('a chat with a Bot, %s, %s: what waits is kept, is in no copy of the right, and goes nowhere by itself', async (which, stop) => {
    share()
    await openRight()
    if (which === 'a new one') { holdStart(); w.pane!.openBot(); await w.pass(500) } else await goTo('past-bot')
    await say('one')
    await say('waits')
    await leavings[stop]?.()
    const before = sent()
    for (let i = 0; i < 2; i += 1) {
      await over()
      expect(copies()).toEqual([])
      expect(JSON.stringify([KEY, FIRST].map((key) => w['storage'].get(key) ?? []))).not.toMatch(/"(one|waits)"/)
      expect(JSON.stringify([...w['storage']])).toContain('waits')
      expect(sent()).toEqual(before)
    }
  })

  test.each(each(['a new chat', 'a new chat of a project', 'a new chat of a task'], ['■ of the chat', '■ of the task']))('%s: its AI said nothing about the only message, and %s was pressed: it may have arrived, and can be read', async (chat, stop) => {
    await begin(chat)
    await say('only')
    await leavings[stop]()
    const already = reached('only').length
    await over()
    expect(await find('only')).toBeDefined()
    expect(reached('only')).toHaveLength(already)
  })

  test.each(each(['a new chat of a project', 'a new chat of a task'], ['its project', 'the note of its task', 'the folder of its task']).filter(([chat, what]) => chat.endsWith('task') || what === 'its project'))('%s: %s is renamed while a message waits: that is there, and goes out once', async (chat, what) => {
    await begin(chat, '## Prompt\nDo the thing')
    await say('first')
    await say('waits')
    const to = number()
    if (what === 'its project') rename(COURSE, 'Projects/Renamed.md')
    else if (what === 'the note of its task') rename(TASK, 'Tasks/Renamed.md')
    else rename('Tasks', 'TaskChute/Tasks')
    await w.pass(500)
    expect(await whatBecomesOf(['waits'], () => to)).toEqual(allSent(['waits']))
  })

  test.each(each(['a new chat of a project', 'a past chat of a project'], ['nothing is stopped', '■ of the chat', '■ of the task']))('%s, %s: its project is renamed after that, and what waits goes out once', async (chat, stop) => {
    share()
    await openRight()
    if (chat === 'a new chat of a project') await open(chat)
    else await goTo('past-b')
    await say('first')
    await say('waits')
    const to = number()
    await leavings[stop]?.()
    rename(COURSE, 'Projects/Renamed.md')
    await w.pass(500)
    expect(await whatBecomesOf(['waits'], () => to)).toEqual(allSent(['waits']))
  })

  test('its copy cannot be written at the start: it is kept, and is there once it can', async () => {
    holdStart()
    await begin('a new chat')
    await say('one')
    await leavings['■ of the task']()
    let isFull = true
    fail((key) => isFull && key === FIRST)
    await over()
    expect(stored()).toContain('"copies"')
    isFull = false
    expect(await whatBecomesOf(['one'], () => NONE)).toEqual(allSent(['one']))
    expect(stored()).not.toContain('"copies"')
  })

  test.each(names)('%s: ■ of the task while nothing can be written: that is said, and all of it stays on screen', async (chat) => {
    holdStart()
    await begin(chat)
    if (chat === 'a past chat') await say('first')
    fail(() => true)
    await say('one')
    await say('two')
    await leavings['■ of the task']()
    expect(jest.mocked(Notice).mock.calls.filter(([text]) => text === 'Not saved. Copy your text before leaving this pane.')).toHaveLength(1)
    expect(texts()).toEqual(expect.arrayContaining(['Not sent: one', 'Not sent: two']))
  })

  test('the message has a picture: its text is there, and goes nowhere until that is attached again', async () => {
    await begin('a new chat')
    await say('first')
    w.pane!.view['screen']!.composer.restore({ text: '', attachments: [{ kind: 'image', name: 'p.png', mimeType: 'image/png', data: 'AAAA' }] } as never)
    await say('one')
    await say('two')
    await over()
    expect(await find('one')).toBeDefined()
    expect(texts()).toContain('Not sent: two')
    expect([reached('one').length, reached('two').length]).toEqual([0, 0])
    await over()
    expect(await find('one')).toBeDefined()
    expect(await find('two')).toBeDefined()
  })
})

describe('something happens while it is looked up whether the chat of a copy is still the same', () => {
  /** `then` happens in the middle of the look-up number `nth` from now on. */
  const inLookup = (nth: number, then: () => void) => {
    const { checkRecoveryTarget } = AiTaskManager.prototype
    let left = nth
    jest.spyOn(AiTaskManager.prototype, 'checkRecoveryTarget').mockImplementation(async function (this: AiTaskManager, item) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      if (left-- === 0) then()
      await new Promise((resolve) => setTimeout(resolve, 100))
      return checkRecoveryTarget.call(this, item)
    })
  }
  const draw = () => { for (const { record } of w.manager!['runs'].values()) w.manager!['notifyChange'](record, 'update') }
  const COPY_CHANGED = 'Could not prepare this message. Check the conversation and try again.'
  const NOT_RESUMED = 'Could not resume this conversation. No message was sent.'
  /** Another pane took the last message out of it. */
  const change = () => {
    const saved = w['storage'].get(KEY) as { revision: number; rows: unknown[] }[]
    w['storage'].set(KEY, saved.map((copy) => ({ ...copy, revision: copy.revision + 1, rows: copy.rows.slice(0, -1) })))
  }
  const openIt = async (chat: Chat) => {
    share()
    await openRight()
    await open(chat)
    for (const text of ['first', 'second', 'third']) await say(text)
    await close()
    await over()
    await openCopy(keyOf(copies()[0]))
    jest.mocked(Notice).mockClear()
  }
  const resume = async () => { await press(button('Resume conversation'), 'Resume conversation'); await w.pass(2000) }

  test.each(['Elsewhere.md', 'Elsewhere'])('281 follow-up: renaming unrelated %s keeps the selected chat sendable', async from => {
    await openIt('a new chat of a task')
    await resume()
    const id = number()
    const row = inQueue('second')
    expect(row).toBeDefined()
    const send = button('Send now', row)
    expect(send?.closest('.is-hidden,[hidden],[inert],[aria-hidden="true"]')).toBeNull()
    rename(from, 'Other')
    expect(w.pane!.el.contains(send!)).toBe(true)
    await press(send, 'Send now')
    await w.pass(2000)
    await answer()
    await over()
    expect(reached('second')).toEqual([id])
    expect(reached('third')).toEqual([])
    await openCopy(keyOf(copies()[0]))
    expect(inQueue('second')).toBeUndefined()
    expect(inQueue('third')?.closest('.is-hidden,[hidden],[inert],[aria-hidden="true"]')).toBeNull()
  })

  test.each(each(['a new chat', 'a new chat of a task'] as const, [0, 1, 2]))('%s: the screen is drawn in look-up %s of what is sent now, and it goes out once', async (chat, nth) => {
    await openIt(chat)
    await resume()
    inLookup(nth, draw)
    await press(button('Send now', inQueue('second')), 'Send now')
    await w.pass(5000)
    expect([reached('first').length, reached('second').length, reached('third').length]).toEqual([1, 1, 0])
    expect(inQueue('third')).toBeDefined()
  })

  test.each([0, 1, 2, 'while it is asked'])('the screen is drawn in look-up %s of what is sent again, and it goes out once more', async (nth) => {
    await openIt('a new chat of a task')
    await resume()
    if (typeof nth === 'number') inLookup(nth, draw)
    await press(button('Resend', inQueue('first')), 'Resend')
    await w.pass(1000)
    if (typeof nth !== 'number') { draw(); await w.pass(1000) }
    await press(button('Resend', w.confirm), 'the confirmation')
    await w.pass(5000)
    expect([reached('first').length, reached('second').length]).toEqual([2, 0])
  })

  test.each(['a new chat', 'a new chat of a task'] as const)('%s: the copy changes, so nothing is sent, that is said, and it goes out once when it is pressed again', async (chat) => {
    await openIt(chat)
    await resume()
    inLookup(0, change)
    await press(button('Send now', inQueue('second')), 'Send now')
    await w.pass(5000)
    expect(reached('second')).toEqual([])
    expect(notices()).toContain(COPY_CHANGED)
    expect(inQueue('second')).toBeDefined()
    expect(isStored('second')).toBe(true)
    await press(button('Send now', inQueue('second')), 'Send now')
    await w.pass(5000)
    expect(reached('second')).toHaveLength(1)
  })

  test.each(['a new chat', 'a new chat of a task'] as const)('%s: the copy changes while the chat is resumed, that is said, and it can be resumed after that', async (chat) => {
    await openIt(chat)
    inLookup(0, change)
    await resume()
    expect(live()).toBeUndefined()
    expect(notices()).toContain(NOT_RESUMED)
    await resume()
    expect(live()).toBeDefined()
    await press(button('Send now', inQueue('second')), 'Send now')
    await w.pass(5000)
    expect(reached('second')).toHaveLength(1)
  })

  test.each(each(['a new chat', 'a new chat of a task'] as const, ['nothing else happens', 'the screen is drawn']))('%s: its AI takes a while to open the chat, %s, and it is sent with the first press that can be made', async (chat, what) => {
    await openIt(chat)
    const { resumeSession } = FakeAcpClient.prototype
    jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockImplementation(async function (this: FakeAcpClient, id: string) {
      await new Promise((resolve) => setTimeout(resolve, 3000))
      return resumeSession.call(this, id)
    })
    await press(button('Resume conversation'), 'Resume conversation')
    let at = 0
    for (; at < 60 && button('Send now', inQueue('second'))?.disabled !== false; at += 1) {
      if (what === 'the screen is drawn' && at % 3 === 0) draw()
      await w.pass(100)
    }
    expect(at).toBeGreaterThan(20)
    await press(button('Send now', inQueue('second')), 'Send now')
    await w.pass(2000)
    expect(notices()).toBe('')
    expect(reached('second')).toHaveLength(1)
  })

  test.each(['a new chat', 'a new chat of a task'] as const)('%s: its AI has opened the chat, × is pressed on the copy, and the row of the copy leads to Send now again', async (chat) => {
    await openIt(chat)
    const key = keyOf(copies()[0])
    await press(button('Resume conversation'), 'Resume conversation')
    await w.pass(2000)
    expect(button('Send now', inQueue('second'))?.disabled).toBe(false)
    await close()
    await w.pass(2000)
    expect(reached('second')).toEqual([])
    await openCopy(key)
    expect(notices()).toBe('')
    if (button('Resume conversation')) { await press(button('Resume conversation'), 'Resume conversation'); await w.pass(2000) }
    await press(button('Send now', inQueue('second')), 'Send now')
    await w.pass(3000)
    expect(reached('second')).toHaveLength(1)
    expect(reached('third')).toEqual([])
    expect(isStored('third')).toBe(true)
  })

  const failures: Record<string, () => Promise<void>> = {
    'cannot open it': () => Promise.resolve(),
    'ends': async () => { endOpening(new Error('ended')); agent().die(); await w.pass(2000) },
    'asks to sign in, and that is left': async () => { await refuseOpening(); await w.pass(2000) },
    'does not answer, and ■ of the task is pressed': async () => { w.manager!.stopRun(live()!.id); await w.pass(2000) },
    'takes a while, and × is pressed before that': async () => {
      await close()
      await w.pass(500)
      await openCopy(keyOf(copies()[0]))
      expect(button('Send now', inQueue('second'))).toBeUndefined()
      comeThrough()
    },
    'does not answer, × is pressed, and then Obsidian is closed': async () => { await close(); await w.pass(2000); await over() },
    'does not answer, and Obsidian is closed': () => over(),
  }
  let refuseOpening: () => Promise<void>
  let endOpening: (error: Error) => void
  let comeThrough: () => void
  test.each(each(['a new chat', 'a new chat of a task'] as const, Object.keys(failures)))('%s: its AI %s while the chat is opened: the words stay, and it can be tried again', async (chat, what) => {
    await openIt(chat)
    const key = keyOf(copies()[0])
    const { resumeSession } = FakeAcpClient.prototype
    const opening = jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockImplementationOnce(function (this: FakeAcpClient, id: string) { return new Promise((resolve, reject) => {
      endOpening = reject
      comeThrough = () => resolve(resumeSession.call(this, id))
      if (what === 'cannot open it') setTimeout(() => reject(new Error('busy')), 1000)
      refuseOpening = async () => { agent().auth = 'unauthenticated'; reject(new AcpAuthRequiredError('', [])); await w.pass(500) }
    }) })
    await press(button('Resume conversation'), 'Resume conversation')
    expect(button('Send now', inQueue('second'))).toBeUndefined()
    await failures[what]()
    await w.pass(5000)
    expect(opening).toHaveBeenCalledTimes(1)
    expect(reached('second')).toEqual([])
    expect([isStored('second'), isStored('third')]).toEqual([true, true])
    if (what.includes('sign in')) agent().auth = 'authenticated'
    if (!inQueue('second')) await openCopy(copies().map(keyOf).find((each) => each === key) ?? keyOf(copies()[0]))
    const before = button('Send now', inQueue('second')) ? 'Send now' : button('Resume conversation') ? 'Resume conversation' : undefined
    expect(before).toBeDefined()
    if (before === 'Send now') { await press(button('Send now', inQueue('second')), 'Send now'); await w.pass(3000) }
    if (!reached('second').length) {
      // What it was opened for is over. It is opened once more by hand.
      if (live()) { w.manager!.stopRun(live()!.id); await w.pass(2000) }
      if (!button('Resume conversation')) await openCopy(keyOf(copies()[0]))
      await press(button('Resume conversation'), 'Resume conversation')
      await w.pass(3000)
      await press(button('Send now', inQueue('second')), 'Send now')
      await w.pass(3000)
    }
    expect(reached('second')).toHaveLength(1)
    expect(reached('third')).toEqual([])
    expect(isStored('third')).toBe(true)
  })

  test.each(each(['a new chat', 'a new chat of a task'] as const, ['nothing else happens', 'the screen is drawn']))('%s: it is pressed again, %s, and it goes out once', async (chat, what) => {
    await openIt(chat)
    await resume()
    const again = () => { inQueue('second')?.querySelectorAll('button').forEach((each) => { if (each.textContent === 'Send now') each.click() }) }
    inLookup(0, () => { if (what === 'the screen is drawn') draw(); again() })
    again()
    again()
    await w.pass(1000)
    again()
    await w.pass(5000)
    expect(reached('second')).toHaveLength(1)
  })
})

test.each(['nothing', 'something'])('Obsidian is closed on a new chat of a task before its AI has started, and Continue leaves what waits in the one tab of the chat, with %s written in the other', async (written) => {
  request = '## Prompt\nREQ'
  jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementationOnce(() => new Promise(() => undefined))
  share()
  await openRight()
  await open('a new chat of a task')
  await say('second')
  await over()
  // Beside the list of tasks, the chat of a task that starts is brought up in the pane.
  const { host } = w.pane!.view as unknown as { host: { resumeTask(chat: unknown): Promise<string> } }
  const { resumeTask } = host
  host.resumeTask = async (chat) => { const id = await resumeTask(chat); w.pane!.view.openRun(id); if (written === 'something') await type('half'); return id }
  await press(button('Continue'), 'Continue')
  await w.pass(5000)
  expect(reached('second')).toEqual([])
  expect(w.pane!.tabs).toHaveLength(1)
  await press(w.pane!.tabs[0].button, 'its tab')
  expect((await find('second'))?.label).toMatch(/^(in the box|Not sent)$/)
  if (written === 'something') expect((await find('half'))?.label).toBe('in the box')
  const found = await find('second')
  await send('second', found!)
  expect(reached('second')).toHaveLength(1)
})

describe('the task is stopped with ■ of its row, and Obsidian is opened again', () => {
  const labels = () => all('.ai-chat__queued').map((row) => `${row.querySelector('.ai-chat__queued-label')?.textContent}: ${row.querySelector('.ai-chat__queued-text')?.textContent}`)
  const mine = () => labels().filter((each) => each.startsWith('Not sent'))
  const box = () => w.pane!.input?.value ?? ''
  const stopWith = async (chat: Chat, texts: readonly string[], written = '', more?: () => Promise<void>) => {
    share()
    await openRight()
    await open(chat)
    await say('first')
    for (const text of texts) await say(text)
    if (written) await type(written)
    await more?.()
    await leavings['■ of the task']()
  }
  const openThem = async () => { await openCopy(keyOf(copies()[0])) }
  const sendNow = async (text: string) => {
    if (button('Resume conversation')) { await press(button('Resume conversation'), 'Resume conversation'); await w.pass(2000) }
    await press(button('Send now', inQueue(text)), 'Send now')
    await w.pass(2000)
    await answer()
  }

  /** No two of them were ever in one message or in one box. */
  const neverJoined = (texts: readonly string[]) => {
    const both = (value: string) => texts.filter((text) => value.split('\n').includes(text)).length > 1
    return { look: () => { expect(both(box())).toBe(false) }, end: () => { expect(sent().filter(both)).toEqual([]) } }
  }
  const visitAll = async (id: string | undefined, look: () => void) => {
    look()
    if (id && hasWay(id)) { await goTo(id); look() }
    for (const { button: tab } of w.pane!.tabs) { tab?.click(); await w.pass(500); look() }
  }

  const PICTURE = { kind: 'image', name: 'p.png', mimeType: 'image/png', data: 'AAAA' }
  /** A picture is not kept, so the text of its message goes out from the box alone. */
  const stopWithPictures = async (chat: Chat, waiting: readonly (readonly [text: string, hasPicture: boolean])[]) => {
    await stopWith(chat, [], '', async () => {
      for (const [text, hasPicture] of waiting) {
        w.pane!.view['screen']!.composer.restore({ text, attachments: hasPicture ? [PICTURE] : [] } as never)
        await w.pass(300)
        await press(w.pane!.find('.ai-chat__send'), 'Send')
      }
    })
  }
  /** A tab that is open is closed first: what waits is put in the box when the chat is opened. */
  const openAnew = async (id: string) => {
    for (let left = w.pane!.tabs.length; left > 0; left -= 1) {
      await press(w.pane!.tabs[0].close, '×')
      if (w.confirm) await press(button('Stop and close', w.confirm), 'the confirmation')
    }
    await w.pass(2000)
    await goTo(id)
  }
  const sendFromBox = async (text: string) => {
    expect(box()).toBe(text)
    await press(w.pane!.find('.ai-chat__send'), 'Send')
    await w.pass(2000)
    await answer()
  }
  /** How often the device holds the words. */
  const timesStored = (text: string) => [...(w['storage'])].filter(([key]) => /recovery|drafts|session/.test(key))
    .reduce((times, [, value]) => times + JSON.stringify(value ?? null).split(text).length - 1, 0)

  test.each(each(['a new chat', 'a new chat of a task'] as const, [[true, true], [true, false], [false, true]]))('%s: two wait, with pictures: %s, and each goes out alone', async (chat, [isFirst, isSecond]) => {
    await stopWithPictures(chat, [['second', isFirst], ['third', isSecond]])
    const id = number()
    await over()
    for (const [text, hasPicture] of ([['second', isFirst], ['third', isSecond]] as const).slice().sort((a, b) => Number(a[1]) - Number(b[1]))) {
      if (hasPicture) { await openAnew(id); await sendFromBox(text) } else { await openThem(); await sendNow(text) }
      expect(reached(text)).toEqual([id])
      await over()
    }
    expect(sent().slice(1).sort()).toEqual(['second', 'third'])
    expect([timesStored('second'), timesStored('third')].every((times) => times <= 1)).toBe(true)
  })

  const leaves: Record<string, () => Promise<void>> = {
    '×': async () => { await close(); await w.pass(2000) },
    '■ of the task': async () => { await openThem(); await press(button('Resume conversation'), 'Resume conversation'); await w.pass(2000); await leavings['■ of the task']() },
    'the pane is closed': async () => { while (w.panes.length) w.closePane(); await w.pass(2000); await openRight() },
    'only Obsidian is closed': () => Promise.resolve(),
  }
  test.each(each(['a new chat', 'a new chat of a task'] as const, Object.keys(leaves)))('%s: two with pictures wait, the first was put in the box and not sent, then %s: both are read, apart and once each', async (chat, how) => {
    await stopWithPictures(chat, [['second', true], ['third', true]])
    const id = number()
    const apart = neverJoined(['second', 'third'])
    await over()
    await goTo(id)
    expect(box()).toBe('second')
    await leaves[how]()
    apart.look()
    await over()
    expect([timesStored('second'), timesStored('third')]).toEqual([1, 1])
    await visitAll(id, apart.look)
    expect(await find('third')).toBeDefined()
    apart.look()
    expect(await find('second')).toBeDefined()
    expect(sent()).toEqual(['first'])
    await over()
    await openAnew(id)
    await sendFromBox('second')
    await openAnew(id)
    await sendFromBox('third')
    expect([reached('second'), reached('third')]).toEqual([[id], [id]])
    apart.end()
  })

  test.each(['a new chat', 'a new chat of a task'] as const)('%s: two wait, each in a row of its own, and each goes out alone', async (chat) => {
    await stopWith(chat, ['second', 'third'])
    const id = number()
    await over()
    await goTo(id)
    expect(box()).toBe('')
    await openThem()
    expect(mine()).toEqual(['Not sent: second', 'Not sent: third'])
    await sendNow('second')
    expect([reached('second'), reached('third')]).toEqual([[id], []])
    await over()
    await openThem()
    expect(mine()).toEqual(['Not sent: third'])
    await sendNow('third')
    expect([reached('second'), reached('third')]).toEqual([[id], [id]])
    expect(sent().filter((text) => text.includes('second') && text.includes('third'))).toEqual([])
  })

  test.each((['a new chat', 'a new chat of a task'] as const).flatMap((chat) => ['before it is stopped', 'after it was stopped'].flatMap((when) => [['half', 'second'], ['second', 'half']].map((order) => [chat, when, order] as const))))('%s: one waits and something was written in the box %s: they are not joined, and each goes out alone: %s', async (chat, when, order) => {
    await stopWith(chat, ['second'], when === 'before it is stopped' ? 'half' : '')
    if (when === 'after it was stopped') await type('half')
    const id = number()
    await over()
    const values = new Set<string>()
    const seen = async (go: () => Promise<unknown>) => { await go(); values.add(box()) }
    await seen(() => goTo(id))
    for (const key of copies().map(keyOf)) await seen(() => openCopy(key))
    expect([...values].filter((value) => value.includes('second') && value.includes('half'))).toEqual([])
    for (const text of order) {
      const found = await find(text)
      expect(found).toBeDefined()
      await send(text, found!)
      await answer()
      await over()
    }
    expect([reached('half'), reached('second')]).toEqual([[id], [id]])
    expect(sent().filter((text) => text.includes('second') && text.includes('half'))).toEqual([])
  })

  test.each(['a new chat', 'a new chat of a task'] as const)('%s: two wait, and what is written anew in the chat goes out alone', async (chat) => {
    await stopWith(chat, ['second', 'third'])
    const id = number()
    await over()
    await goTo(id)
    await say('new')
    await answer()
    expect([reached('new'), reached('second'), reached('third')]).toEqual([[id], [], []])
    expect(sent().at(-1)).toBe('new')
    await over()
    await openThem()
    expect(mine()).toEqual(['Not sent: second', 'Not sent: third'])
  })

  test.each((['a new chat', 'a new chat of a task'] as const).flatMap((chat) => ['its AI is at work', 'its AI answered'].flatMap((state) => ['nothing', 'something'].flatMap((what) => ['the copy', 'the box'].map((where) => [chat, state, what, where] as const)))))(
    '%s: three wait, one goes out, and Obsidian is closed while %s and %s is being written in %s: each is still sent once', async (chat, state, what, where) => {
    await stopWith(chat, ['second', 'third', 'fourth'])
    const id = number()
    await over()
    if (where === 'the copy') {
      await openThem()
      await press(button('Resume conversation'), 'Resume conversation')
      await w.pass(2000)
      await press(button('Send now', inQueue('second')), 'Send now')
      await w.pass(2000)
    } else { await goTo(id); await say('new') }
    if (state === 'its AI answered') await answer()
    if (what === 'something') { w.pane!.view.openRun(live()!.id); await w.pass(500); await type('behind') }
    const texts = [...(where === 'the box' ? ['second'] : []), 'third', 'fourth', ...(what === 'something' ? ['behind'] : [])]
    expect(await whatBecomesOf(texts, () => id)).toEqual(allSent(texts))
  })

  test.each(['a new chat', 'a new chat of a task'] as const)('%s: one waits, and it is in the box in full and goes out once', async (chat) => {
    await stopWith(chat, ['second\nand its end'])
    const id = number()
    await over()
    await goTo(id)
    expect(box()).toBe('second\nand its end')
    await openThem()
    expect(mine()).toEqual([])
    await goTo(id)
    await press(w.pane!.find('.ai-chat__send'), 'Send')
    await w.pass(2000)
    await answer()
    expect(reached('second')).toEqual([id])
    await over()
    // It is in the chat that has it, and nowhere to be sent.
    expect((await find('second'))?.label).toBe('in the chat that was cut off')
  })

  test.each(each(['a new chat', 'a new chat of a task'] as const, ['×', 'Obsidian again', '× twice']))('%s: two wait, the chat is opened and left with %s, and they are still apart', async (chat, how) => {
    await stopWith(chat, ['second', 'third'])
    const id = number()
    const apart = neverJoined(['second', 'third'])
    for (let turn = 0; turn < (how === '× twice' ? 2 : 1); turn += 1) {
      await over()
      await visitAll(id, apart.look)
      if (turn > 0 && !hasWay(id)) await openThem()
      else await goTo(id)
      if (how !== 'Obsidian again') await close()
      await w.pass(2000)
    }
    await over()
    await visitAll(id, apart.look)
    expect(await whatBecomesOf(['second', 'third'], () => id)).toEqual(allSent(['second', 'third']))
    apart.end()
  })

  const PLAN = { kind: 'note', path: 'Notes/Plan.md', name: 'Plan' }
  test('281 follow-up: after ■ before a number, blanks alone do not ask to discard a draft', async () => {
    jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementationOnce(() => new Promise(() => undefined))
    share()
    await openRight()
    await open('a new chat of a task')
    await leavings['■ of the task']()
    await type(' \n ')
    const { tabs, shown } = w.pane!
    await press(tabs.find(tab => tab.id === shown)?.close, '×')
    expect(w.confirm).toBeFalsy()
    await over()
    expect(sent()).toEqual([])
    expect(copies()).toHaveLength(0)
  })

  test.each(['blank', 'note', 'image'])('281 follow-up: after ■ before a number, whitespace with %s does not prevent ×', async kind => {
    jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementationOnce(() => new Promise(() => undefined))
    share()
    await openRight()
    await open('a new chat')
    await say('second')
    await say('third')
    await leavings['■ of the task']()
    const attachments = kind === 'note' ? [PLAN] : kind === 'image' ? [PICTURE] : []
    w.pane!.view['screen']!.composer.restore({ text: ' \n ', attachments } as never)
    await w.pass(300)
    const { tabs, shown } = w.pane!
    await press(tabs.find(tab => tab.id === shown)?.close, '×')
    expect(w.confirm).toBeFalsy()
    await over()
    expect(sent()).toEqual([])
    await openThem()
    const texts = kind === 'note' ? ['second', 'third', 'Plan'] : ['second', 'third']
    expect(mine()).toEqual(texts.map(text => `Not sent: ${text}`))
    for (const [i, text] of texts.entries()) {
      if (i) { await over(); await openThem() }
      if (button('Resume conversation')) { await press(button('Resume conversation'), 'Resume conversation'); await w.pass(2000) }
      const row = inQueue(text)
      expect(row?.closest('.is-hidden,[hidden],[inert],[aria-hidden="true"]')).toBeNull()
      await press(button('Send now', row), text)
      if (w.confirm) await press(button('Send', w.confirm), 'the confirmation')
      await w.pass(2000)
      await answer()
      expect(sent()).toEqual(['second', 'third', ''].slice(0, i + 1))
      expect(JSON.stringify(agent().prompts.at(-1)).includes('Notes/Plan.md')).toBe(text === 'Plan')
    }
    await over()
    expect(sent()).toHaveLength(texts.length)
    expect(new Set(w.processes.flatMap(({ session, messages }) => messages.map(() => session?.id))).size).toBe(1)
    expect(copies()).toHaveLength(0)
  })

  const writings: Record<string, [text: string, ...attached: (typeof PLAN)[]]> = { 'words': ['half'], 'a blank': ['  '], 'a note': ['', PLAN], 'words and a note': ['half', PLAN] }
  // Its tab is closed after ■, before the chat ever had a number. What is in the box does not decide whether the rest is kept.
  test.each(each(['a new chat', 'a new chat of a task'] as const, Object.keys(writings)))('%s: ■ before its AI has started, with %s in the box, then ×: each is there again, and goes out alone', async (chat, what) => {
    jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementationOnce(() => new Promise(() => undefined))
    share()
    await openRight()
    await open(chat)
    await say('second')
    await say('third')
    const [words, ...attachments] = writings[what]
    w.pane!.view['screen']!.composer.restore({ text: words, attachments } as never)
    await w.pass(300)
    await leavings['■ of the task']()
    const { tabs, shown } = w.pane!
    await press(tabs.find(({ id }) => id === shown)?.close, '×')
    expect(w.confirm).toBeFalsy()
    expect(w.pane!.el.textContent).not.toContain('Not saved')
    await over()
    expect(sent()).toEqual([])
    const third = [words.trim(), attachments.length ? 'Plan' : ''].filter(Boolean).join('\n')
    const texts = ['second', 'third', ...(third ? [third] : [])]
    await openThem()
    expect(mine()).toEqual(texts.map((text) => `Not sent: ${text}`))
    for (const [at, text] of texts.entries()) {
      if (at) { await over(); await openThem() }
      if (button('Resume conversation')) { await press(button('Resume conversation'), 'Resume conversation'); await w.pass(2000) }
      await press(button('Send now', all('.ai-chat__queued').find((row) => row.querySelector('.ai-chat__queued-text')?.textContent === text)), 'Send now')
      if (w.confirm) await press(button('Send', w.confirm), 'the confirmation')
      await w.pass(2000)
      await answer()
      expect(sent()).toEqual(['second', 'third', words.trim()].slice(0, at + 1))
      expect(JSON.stringify(agent().prompts.at(-1)).includes('Notes/Plan.md')).toBe(at === 2 && attachments.length > 0)
    }
    await over()
    expect(sent()).toHaveLength(texts.length)
    expect(new Set(w.processes.flatMap(({ session, messages }) => messages.map(() => session?.id))).size).toBe(1)
    expect(copies()).toHaveLength(0)
  })

  /** Each returns what else is there to be kept. */
  const others: Record<string, () => Promise<string[]>> = {
    'its AI ends by itself': async () => { const { text } = w.pane!.view['screen']!.composer.draft; agent().die(); await w.pass(2000); return [text] },
    'it is stopped and started again': async () => {
      const { text } = w.pane!.view['screen']!.composer.draft
      await leavings['■ of the task']()
      jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementation(() => new Promise(() => undefined))
      await say('again')
      // A chat that has no task and no number is not started again: the message is in its box again.
      if (box() === 'again') return ['again']
      await type(text)
      return ['again', text]
    },
  }
  test.each(each(['a new chat', 'a new chat of a task'] as const, Object.keys(others)).flatMap(([chat, how]) => ['half', '  ', ''].map((words) => [chat, how, words] as const)))('%s: %s before it has a number, with %j in the box, then ×: nothing of it is lost', async (chat, how, words) => {
    jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementationOnce(() => new Promise(() => undefined))
    share()
    await openRight()
    await open(chat)
    await say('second')
    await say('third')
    if (words) await type(words)
    const more = await others[how]()
    jest.spyOn(FakeAcpClient.prototype, 'newSession').mockRestore()
    await close()
    await w.pass(2000)
    expect(w.pane!.el.textContent).not.toContain('Not saved')
    const texts = ['second', 'third', ...more.filter((text) => text.trim())]
    expect(await whatBecomesOf(texts, () => NONE)).toEqual(allSent(texts))
  })

  // Before its AI has a number for the chat, or has put anything of it down, the copy is one without a number.
  test.each((['a new chat', 'a new chat of a task'] as const).flatMap((chat) => ['its AI has not started', 'its AI has nothing of it'].flatMap((when) => ['×', '■ of the task', 'Obsidian again'].map((then) => [chat, when, then] as const))))('%s, %s: three wait, one goes out from the copy, then %s, and the two left are still apart', async (chat, when, then) => {
    if (when === 'its AI has not started') jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementationOnce(() => new Promise(() => undefined))
    share()
    await openRight()
    await open(chat)
    const texts = ['second', 'third', 'fourth']
    if (when === 'its AI has nothing of it') await say('first')
    for (const text of texts) await say(text)
    await leavings['■ of the task']()
    if (when === 'its AI has nothing of it') agent().session!.said.length = 0
    const apart = neverJoined(texts)
    await over()
    await visitAll(undefined, apart.look)
    const found = await find('second')
    await send('second', found!)
    expect(reached('second')).toHaveLength(1)
    const [id] = reached('second')
    await answer()
    if (then !== 'Obsidian again') { w.pane!.view.openRun(live()!.id); await w.pass(500); await leavings[then]() }
    await over()
    await visitAll(id, apart.look)
    expect(await whatBecomesOf(['third', 'fourth'], () => id!)).toEqual(allSent(['third', 'fourth']))
    apart.end()
  })

  test.each((['a new chat', 'a new chat of a task'] as const).flatMap((chat) => ['', ' ', '\n'].map((blank) => [chat, blank] as const)))('%s: one waits and the box has nothing but blanks, and it is in the box as before: %j', async (chat, blank) => {
    await stopWith(chat, ['second'], blank)
    const id = number()
    await over()
    await goTo(id)
    expect(box().trim()).toBe('second')
  })
})

// The row of a copy stands for its chat, and the row of the chat itself is hidden. Only what is shown is pressed here.
describe('the row of a copy stands for its chat', () => {
  const TWO = ['a new chat', 'a new chat of a task'] as const
  const box = () => w.pane!.input?.value ?? ''
  const stop = () => leavings['■ of the task']()
  const shut = async () => { await close(); await w.pass(2000) }
  /** Of the chat itself, not of its copy. */
  const own = () => all('[data-session^="new-"]').filter(isShown)
  const PICTURE = { kind: 'image', name: 'p.png', mimeType: 'image/png', data: 'AAAA' }
  const sayWithPicture = async (text: string) => {
    w.pane!.view['screen']!.composer.restore({ text, attachments: [PICTURE] } as never)
    await w.pass(300)
    await press(w.pane!.find('.ai-chat__send'), 'Send')
  }
  const begin = async (chat: Chat, ...waiting: string[]) => {
    share()
    await openRight()
    await open(chat)
    await say('first')
    for (const text of waiting) await say(text)
  }
  /** Everything a person can get to, one after the other. */
  const look = async () => {
    const seen = new Set<string>()
    const add = () => { if (box().trim()) seen.add(`box: ${box()}`); all('.ai-chat__queued').forEach((row) => seen.add(`${row.querySelector('.ai-chat__queued-label')?.textContent}: ${row.querySelector('.ai-chat__queued-text')?.textContent}`)) }
    add()
    for (const { button: tab } of w.pane!.tabs) { await press(tab, 'a tab'); add() }
    for (const session of own().map(({ dataset }) => dataset.session!)) { await goTo(session); add() }
    for (const run of all('[data-run]').filter((row) => isShown(row) && !copies().includes(row)).map(({ dataset }) => dataset.run!)) { await press(w.pane!.find(`[data-run="${run}"] .ai-chat__row-self`), 'a chat'); add() }
    for (const key of copies().map(keyOf)) { await openCopy(key); add() }
    return [...seen]
  }
  const openThem = async () => { await openCopy(keyOf(copies()[0])) }
  const again = async (isAgain: boolean) => { if (isAgain) await over() }

  const writings: Record<string, () => Promise<void>> = {
    'written after ■': async () => { await stop(); await type('half') },
    'written before ■': async () => { await type('half'); await stop() },
    'written before ■, and Obsidian is started again': async () => { await type('half'); await stop(); await over() },
    'written after ■, and Obsidian is started again': async () => { await stop(); await type('half'); await over() },
  }
  test.each(each(each(TWO, Object.keys(writings)), [false, true]).flatMap(([[chat, how], isAgain]) => [['half', 'waits'], ['waits', 'half']].map((order) => [chat, how, isAgain, order] as const)))(
    '%s: one waits and something is %s, then × (and Obsidian again: %s): both are read apart, and go out once in the order %j', async (chat, how, isAgain, order) => {
      await begin(chat, 'waits')
      await writings[how]()
      const wasJoined = box().includes('waits')
      await shut()
      await again(isAgain)
      const seen = await look()
      expect(wasJoined || seen.some((each) => each.includes('waits') && each.includes('half'))).toBe(false)
      for (const [at, text] of order.entries()) {
        const found = await find(text)
        expect(found).toBeDefined()
        await send(text, found!)
        await answer()
        expect(sent()).toEqual(['first', ...order.slice(0, at + 1)])
        await shut()
      }
      await over()
      expect((await look()).filter((each) => /waits|half/.test(each))).toEqual([])
      expect(sent()).toEqual(['first', ...order])
    })

  test.each(each(TWO, ['what may have arrived is removed', 'the box is emptied', 'the copy is thrown away', 'the box is sent', 'what may have arrived is sent again']))('%s: %s, and the other one is still there', async (chat, what) => {
    await begin(chat)
    await stop()
    await type('half')
    await shut()
    expect(own()).toHaveLength(1)
    const isOfBox = what.startsWith('the box')
    if (isOfBox) {
      await goTo(own()[0].dataset.session!)
      expect(box()).toBe('half')
      if (what.endsWith('emptied')) await type('')
      else { await press(w.pane!.find('.ai-chat__send'), 'Send'); await w.pass(2000); await answer() }
    } else {
      await openThem()
      const row = () => all('.ai-chat__queued').find((each) => each.textContent?.includes('first'))
      if (what.endsWith('thrown away')) await press(button('Discard local copy'), 'Discard')
      else if (what.endsWith('removed')) await press(row()?.querySelector<HTMLElement>('[aria-label="Remove"]'), 'Remove')
      else { await press(button('Resume conversation'), 'Resume conversation'); await w.pass(2000); await openThem(); await press(button('Resend', row()), 'Resend') }
      if (w.confirm) await press(w.confirm.querySelector<HTMLElement>('.modal-button-container button:not(.mod-cancel)'), 'yes')
      await w.pass(2000)
      if (what.endsWith('again')) await answer()
    }
    if (w.pane!.tabs.length) await shut()
    await over()
    const seen = await look()
    expect(seen.some((each) => each.endsWith('first'))).toBe(isOfBox)
    expect(seen.some((each) => each.endsWith('half'))).toBe(!isOfBox)
    expect(sent()).toEqual(['first', ...(what === 'the box is sent' ? ['half'] : what.endsWith('again') ? ['first'] : [])])
    // With nothing of its own left, the copy stands for the chat again.
    if (what.endsWith('emptied')) expect(own()).toEqual([])
  })

  test.each(each(TWO, ['', '  ', '\n']))('%s: with %j in its box the row of the chat stays hidden', async (chat, words) => {
    await begin(chat, 'waits', 'more')
    await stop()
    if (words) await type(words)
    await shut()
    for (const isAgain of [false, true]) { await again(isAgain); expect(copies()).toHaveLength(1); expect(own()).toEqual([]) }
  })

  test.each(each(TWO, [false, true]))('%s: the search shows the row of the chat as the list does (something is in its box: %s)', async (chat, isWritten) => {
    await begin(chat)
    await stop()
    if (isWritten) await type('half')
    await shut()
    expect(own()).toHaveLength(isWritten ? 1 : 0)
    const list = w.pane!.view['list']!
    list['search'].getValue = () => 'first'
    await list['reload']()
    // It finds the chat by its words, whether its row is shown or not.
    expect(all('[data-session^="new-"]')).toHaveLength(1)
    expect(own()).toHaveLength(isWritten ? 1 : 0)
  })

  const quick: Record<string, () => Promise<void>> = {
    '■, then ×': async () => { await stop(); await shut() },
    '■, a minute, then ×': async () => { await stop(); await w.pass(60_000); await shut() },
    '■, another chat is looked at, then ×': async () => { const [{ button: tab }] = w.pane!.tabs; await stop(); await press(all('[data-session="past-a"] .ai-chat__row-self')[0], 'another'); await press(tab, 'its tab'); await shut() },
    '■, the pane is closed, then ×': async () => { await stop(); while (w.panes.length) w.closePane(); await w.pass(500); await openRight(); await shut() },
    '×': async () => { await shut() },
  }
  test.each(each(TWO, Object.keys(quick)))('%s, %s: the row of the copy opens at once, and what waits goes out once', async (chat, how) => {
    await begin(chat, 'waits')
    await quick[how]()
    await openThem()
    expect(all('.ai-chat__queued-text').map(({ textContent }) => textContent)).toContain('waits')
    await send('waits', (await find('waits'))!)
    await answer()
    await over()
    expect(sent()).toEqual(['first', 'waits'])
  })

  // Its words go out from the box of the chat alone, so the row of the chat is there for as long as one of them waits.
  test.each(each(each(TWO, ['×', '■, then ×', '■, Obsidian again, then ×']), [1, 2]).map(([[chat, how], count]) => [chat, how, count] as const))('%s, %s: %i with a picture waited, and the row of the chat leads to each', async (chat, how, count) => {
    await begin(chat)
    const texts = ['second', 'third'].slice(0, count)
    for (const text of texts) await sayWithPicture(text)
    if (how !== '×') await stop()
    if (how.includes('again')) await over()
    await shut()
    for (const text of texts) {
      expect(own()).toHaveLength(1)
      await goTo(own()[0].dataset.session!)
      // Until Obsidian is started again the chat still shows it as one that waits.
      const waits = all('.ai-chat__queued').find((row) => row.textContent?.includes(text))
      if (!box() && waits) await press(waits.querySelector<HTMLElement>('[aria-label="Edit"]'), 'Edit')
      const words = box()
      expect(words.split('\n')).toContain(text)
      if (how !== '×') expect(words).toBe(text)
      await press(w.pane!.find('.ai-chat__send'), 'Send')
      await w.pass(2000)
      await answer()
      await shut()
      if (how === '×') break
    }
    await over()
    expect(sent()).toEqual(['first', ...(how === '×' ? [texts.join('\n')] : texts)])
  })
})
