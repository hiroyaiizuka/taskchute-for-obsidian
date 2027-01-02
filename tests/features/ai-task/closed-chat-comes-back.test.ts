/**
 * A chat is closed while its AI still answers, or while something waits or is
 * being written. Its tab goes, and a row in the list leads back to those words,
 * whichever way the chat was started, also once Obsidian was started again.
 * Nothing is sent by itself. Looked at on the screen and at what the AI got.
 */
import { selectChatKindFor, visitChatRow } from './chatTabs/selectChatKind'
import { Notice, TFile } from 'obsidian'
import { AcpAuthRequiredError } from '@/features/ai-task/acp/AcpClient'
import { AcpRequestError } from '@/features/ai-task/acp/AcpConnection'
import { ChatThreadStore } from '@/features/ai-task/chat/ChatThreadStore'
import { AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import { setObsidianLanguage } from '@tests/utils/locale'
import { FakeAcpClient } from './chat/fakeAcpClient'
import { ACTIONS } from './chatTabs/chatTabsActions'
import { COURSE, World } from './chatTabs/chatTabsWorld'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('./chatTabs/fakeObsidian')>('./chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('./chatTabs/fakeShells')>('./chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('./chatTabs/fakeShells')>('./chatTabs/fakeShells').FakeFitAddon }))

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
  Object.assign(w.pane!.view['host'], { projects: () => [{ path: project, name: 'Course' }], projectName: (path: string) => (path === project ? 'Course' : undefined) })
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
  goal = undefined
  request = ''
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
  selectChatKindFor(el)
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
  selectChatKindFor(row)
  const at = isShown(row) ? -1 : (w.pane!.view['paneTabs'] as { recovery?: unknown; sessionId?: string; conversation?: { sessionId?: string } | null }[])
    .findIndex((tab) => !tab.recovery && (tab.conversation?.sessionId ?? tab.sessionId) === id)
  if (at >= 0) return press(w.pane!.tabs[at].button, id)
  if (isShown(row) || !thread?.project) return press(row, id)
  await w.pane!.view.openShared(thread.id)
  await w.pass(500)
}
async function close(): Promise<void> {
  const { tabs, shown } = w.pane!
  await press(tabs.find(({ id }) => id === shown)?.close, '×')
  if (w.confirm) await press(button('Stop and close', w.confirm), 'the confirmation')
}
/** × of what could not be saved: it stays, unless the person lets it go. */
async function closeAndKeep(): Promise<void> {
  const { tabs, shown } = w.pane!
  const x = tabs.find(({ id }) => id === shown)?.close
  x?.click()
  await press(x, '×')
  expect(document.querySelectorAll('.taskchute-confirm-modal')).toHaveLength(1)
  expect(button('Close without saving', w.confirm)).toBeDefined()
  await press(button('Cancel', w.confirm), 'Cancel')
}
/** The rows that lead back to words that were not sent. */
const copies = () => all('[data-run]').filter((row) => /Delivery unconfirmed|Not sent|Draft|Not saved/.test(row.textContent ?? ''))
const pressOn = (text: string, name: string) => press(all('.ai-chat__queued').find((row) => row.textContent?.includes(text))?.querySelector<HTMLElement>(`[aria-label="${name}"]`), `${name} of ${text}`)
const waiting = () => all('.ai-chat__queued').map((row) =>
  `${row.querySelector('.ai-chat__queued-label')?.textContent}: ${row.querySelector('.ai-chat__queued-text')?.textContent}`)
const seen = () => ({ rows: waiting(), written: w.pane!.input?.value })

const chats: Record<string, { ofTask?: true; ofBot?: true; open(): Promise<void> }> = {
  'a past chat of a project': { open: () => pastRow('past-b') },
  'a past chat that was started in a terminal': { open: () => pastRow('past-a') },
  'a new chat': {
    async open() {
      ACTIONS.new(w, w.pane!)
      await w.pass(500)
    },
  },
  'a past chat with a Bot': { ofBot: true, open: () => pastRow('past-bot') },
  'a past chat of a task': { ofTask: true, open: () => pastRow('past-b') },
  'a new chat of a task': {
    ofTask: true,
    async open() {
      const run = await w.manager!.startRun(note, { mode: 'chat' })
      await w.pass(500)
      w.pane!.view.openRun(run.id)
      await w.pass(500)
      // What the task itself asked for is answered.
      ACTIONS.reply(w)
      await w.pass(500)
    },
  },
}
/** The same task, of a goal and no project. */
for (const chat of ['a past chat of a task', 'a new chat of a task']) {
  chats[`${chat} that has only a goal`] = { ofTask: true, open: () => chats[chat].open() }
}
const ways: Record<string, { rows: string[]; written: string; go(): Promise<void> }> = {
  'one is being answered, one waits': {
    rows: ['Delivery unconfirmed: sent', 'Not sent: waits'],
    written: '',
    async go() {
      await say('sent')
      await say('waits')
    },
  },
  'one is being answered, more is being written': {
    rows: ['Delivery unconfirmed: sent'],
    written: 'half',
    async go() {
      await say('sent')
      await type('half')
    },
  },
  'the reply was stopped, and one was sent after it': {
    rows: ['Delivery unconfirmed: sent', 'Delivery unconfirmed: later'],
    written: '',
    async go() {
      await say('sent')
      w.manager!.getConversation(w.manager!.getRuns().find(({ status }) => status === 'running')!.id)!.stopReply()
      await w.pass(500)
      await say('later')
    },
  },
  'all is answered, more is being written': {
    rows: [],
    written: 'half',
    async go() {
      await say('sent')
      ACTIONS.reply(w)
      await w.pass(500)
      await type('half')
    },
  },
}

const openNew = async (chat: string) => {
  if (chat !== 'a new chat of a project') return chats[chat].open()
  w.pane!.view.openNew({ project })
  await w.pass(500)
}
async function start(chat: string): Promise<void> {
  if (chat.endsWith('only a goal')) goal = 'Goals/G.md'
  if (chat.startsWith('a past chat of a task')) {
    const stored = w['storage'].get('taskchute-plus.ai-chat-threads') as { threads: { task?: string; project?: string; goal?: string }[] }
    stored.threads[0].task = note.path
    if (goal) Object.assign(stored.threads[0], { project: undefined, goal })
    w.manager!.dispose()
    w.manager = w['newManager']()
  }
  share()
  await openRight()
  await openNew(chat)
}

describe.each(Object.keys(chats).filter((chat) => !chats[chat].ofBot))('%s', (chat) => {
  test.each(Object.keys(ways))('that is closed while %s', async (way) => {
    const { rows, written, go } = ways[way]
    await start(chat)
    await go()
    const before = sent()
    const { shown } = w.pane!
    await close()

    expect(w.pane!.tabs.map(({ id }) => id)).not.toContain(shown)
    expect(w.pane!.el.textContent).not.toContain('Not saved')
    expect(copies()).toHaveLength(1)
    await press(copies()[0].querySelector<HTMLElement>('.ai-chat__row-self'), 'the row')
    expect(seen()).toEqual({ rows, written })

    // Another chat has none of it.
    await pastRow('past-bot')
    expect(seen()).toEqual({ rows: [], written: '' })
    expect(sent()).toEqual(before)

    await restart()
    expect(copies()).toHaveLength(1)
    await press(copies()[0].querySelector<HTMLElement>('.ai-chat__row-self'), 'the row')
    expect(seen()).toEqual({ rows, written })
    expect(sent()).toEqual(before)
  })
})

describe.each(Object.keys(chats))('%s that was stopped and is gone on with', (chat) => {
  async function goOn(): Promise<void> {
    await start(chat)
    await say('sent')
    await say('waits')
    w.manager!.stopRun(w.manager!.getRuns().find(({ status }) => status === 'running')!.id)
    await w.pass(500)
    await say('more')
    ACTIONS.reply(w)
    await w.pass(500)
  }
  const row = (text: string) => all('.ai-chat__queued').find((each) => each.querySelector('.ai-chat__queued-text')?.textContent === text)

  test('what waited goes out once, when the person sends it', async () => {
    await goOn()
    const before = sent()
    expect(before.filter((text) => /^(sent|waits|more)$/.test(text))).toEqual(['sent', 'more'])
    expect(waiting()).toContain('Not sent: waits')
    await press(button('Send now', row('waits')), 'Send now')
    expect(sent()).toEqual([...before, 'waits'])
    ACTIONS.reply(w)
    await w.pass(500)
    expect(waiting()).not.toContain('Not sent: waits')
    expect(sent()).toEqual([...before, 'waits'])
    expect(all('.ai-chat__user-text').filter(({ textContent }) => textContent === 'waits')).toHaveLength(1)
  })
})

describe.each(Object.keys(chats).filter((chat) => !chats[chat].ofBot))('%s: its AI answers with an error', (chat) => {
  const overloaded = () => new AcpRequestError(-32603, 'Overloaded')
  const agent = () => w.processes[w.processes.length - 1]
  /** The words that are kept for this chat, wherever it is. */
  const kept = () => JSON.stringify(['taskchute-plus.ai-chat-recovery.v1', 'taskchute-plus.ai-chat-drafts.v1'].map((key) => w['storage'].get(key)))

  test('the chat goes on, and nothing of it comes back after the chat is closed', async () => {
    await start(chat)
    await say('sent')
    agent().isWorking = false
    agent().fail(overloaded())
    await w.pass(60_000)
    expect(seen()).toEqual({ rows: [], written: '' })
    expect(w.pane!.el.textContent).toContain('Overloaded')
    const before = sent()
    expect(before.filter((text) => text === 'sent')).toHaveLength(1)

    await close()
    expect(copies()).toEqual([])
    await restart()
    expect(copies()).toEqual([])
    expect(kept()).not.toContain('sent')
    await w.pass(60_000)
    expect(sent()).toEqual(before)
  })

  test('its AI says only in words that it is signed out: the message can be read in full, and Resend sends it once after signing in', async () => {
    const words = `sent ${'and more '.repeat(60)}\nthe last line`
    await start(chat)
    await say(words)
    const before = sent()
    agent().auth = 'unauthenticated'
    agent().isWorking = false
    // What AcpClient makes of -32603 "Not logged in": unlike -32000, not a refusal.
    agent().fail(new AcpAuthRequiredError('Not logged in', [], false))
    await w.pass(1000)
    expect(all('.ai-chat__user-text').at(-1)?.textContent).toBe(words)
    agent().auth = 'authenticated'
    await press(button('Check again'), 'Check again')
    await w.pass(60_000)
    // It may have been worked on, so it is not sent again by itself.
    expect(waiting()).toEqual([`Delivery unconfirmed: ${words}`])
    expect(sent()).toEqual(before)
    await press(button('Resend'), 'Resend')
    await press(button('Resend', w.confirm), 'the confirmation')
    await w.pass(1000)
    expect(sent()).toEqual([...before, words])
    await answer()
    expect(waiting()).toEqual([])
    for (let n = 0; n < 2; n++) {
      await restart()
      await w.pass(60_000)
      expect(copies()).toEqual([])
      expect(kept()).not.toContain('the last line')
      expect(sent()).toEqual([...before, words])
    }
  })

  test('what waited stays, and goes out after the next message, once', async () => {
    await start(chat)
    await say('sent')
    await say('waits')
    agent().isWorking = false
    agent().fail(overloaded())
    await w.pass(60_000)
    const before = sent()
    expect(waiting()).toEqual(['Send later: waits'])
    await say('next')
    expect(sent()).toEqual([...before, 'next'])
    ACTIONS.reply(w)
    await w.pass(500)
    expect(sent()).toEqual([...before, 'next', 'waits'])
    expect(waiting()).toEqual([])
  })

  test('a message that it did not take in the middle of a reply waits in one place until the person sends it, also once it was closed', async () => {
    await start(chat)
    await say('sent')
    await say('waits')
    Object.assign(agent(), { steering: () => Promise.reject(overloaded()) })
    await press(button('Send now'), 'Send now')
    ACTIONS.reply(w)
    await w.pass(60_000)
    const before = sent()
    expect(before).not.toContain('waits')
    expect(waiting()).toEqual(['Not sent: waits'])

    await close()
    await restart()
    expect(copies()).toHaveLength(1)
    await press(copies()[0].querySelector<HTMLElement>('.ai-chat__row-self'), 'the row')
    expect(seen()).toEqual({ rows: ['Not sent: waits'], written: '' })
    await w.pass(60_000)
    expect(sent()).toEqual(before)
  })
})

describe.each(Object.keys(chats))('%s: a message that may have arrived', (chat) => {
  const { ofBot } = chats[chat]
  const remove = (text: string) => press(
    all('.ai-chat__queued').find((each) => each.querySelector('.ai-chat__queued-text')?.textContent === text)?.querySelector<HTMLElement>('[aria-label="Remove"]'), `Remove of ${text}`)
  const stored = () => w.manager!.chatRecoveries().flatMap(({ rows }) => rows.map(({ text }) => text))

  if (!ofBot) test('is removed from the copy of a closed chat, alone and for good', async () => {
    await start(chat)
    await say('sent')
    await say('waits')
    await type('half')
    await close()
    await press(copies()[0].querySelector<HTMLElement>('.ai-chat__row-self'), 'the row')
    const before = sent()
    await remove('sent')
    expect(seen()).toEqual({ rows: ['Not sent: waits'], written: 'half' })
    expect(sent()).toEqual(before)

    await pastRow('past-bot')
    await press(copies()[0].querySelector<HTMLElement>('.ai-chat__row-self'), 'the row')
    expect(seen()).toEqual({ rows: ['Not sent: waits'], written: 'half' })
    await restart()
    await press(copies()[0].querySelector<HTMLElement>('.ai-chat__row-self'), 'the row')
    expect(seen()).toEqual({ rows: ['Not sent: waits'], written: 'half' })
    expect(sent()).toEqual(before)
  })

  if (!ofBot) test('is all that was left of a closed chat: the row in the list goes too', async () => {
    await start(chat)
    await say('sent')
    await close()
    await press(copies()[0].querySelector<HTMLElement>('.ai-chat__row-self'), 'the row')
    await remove('sent')
    expect(copies()).toEqual([])
    expect(stored()).toEqual([])
    expect(sent().filter((text) => text === 'sent')).toHaveLength(1)
  })

  test('is removed where it waits in a chat that is gone on with, and does not come back', async () => {
    await start(chat)
    await say('sent')
    w.processes[w.processes.length - 1].die()
    await w.pass(500)
    expect(waiting()).toEqual(['Delivery unconfirmed: sent'])
    await press(button('Continue'), 'Continue')
    const before = sent()
    await remove('sent')
    expect(waiting()).toEqual([])
    ACTIONS.reply(w)
    await w.pass(500)

    await say('last')
    await close()
    expect(stored()).toEqual(ofBot ? [] : ['last'])
    await restart()
    expect(stored()).toEqual(ofBot ? [] : ['last'])
    expect(sent()).toEqual([...before, 'last'])
  })
})

type Threads = { threads: { id: string; sessionId: string; project?: string; bot?: string }[] }
const changes: Record<string, (threads: Threads, of: () => Threads['threads'][number]) => void> = {
  'the chat is of another project': (_, of) => { of().project = 'Projects/Other.md' },
  'the chat is with a Bot': (_, of) => { of().bot = 'Bots/Other.md' },
  'the chat was put down as another': (_, of) => { of().id = 'someone-else' },
  'nothing is known of the chat': (all) => { all.threads = all.threads.filter(({ sessionId }) => sessionId !== 'past-b') },
  'its AI has no such chat': () => { w['sessions'].delete('past-b') },
}
test.each(['', ...Object.keys(changes)])('after Obsidian was started again the words are shown only in the chat they were written in: %s', async (change) => {
  await start('a past chat of a project')
  await say('sent')
  await say('waits')
  await close()
  const threads = w['storage'].get('taskchute-plus.ai-chat-threads') as Threads
  changes[change]?.(threads, () => threads.threads.find(({ sessionId }) => sessionId === 'past-b')!)
  await restart()
  const before = sent()
  const shown = new Set<string>()
  for (const key of all('[data-run], [data-session]').filter(visitChatRow).map(({ dataset }) => dataset.run ? `[data-run="${dataset.run}"]` : `[data-session="${dataset.session}"]`)) {
    const row = w.pane!.find(`${key} .ai-chat__row-self`)
    selectChatKindFor(row)
    row?.click()
    await w.pass(500)
    for (const text of [...waiting(), w.pane!.input?.value ?? '']) if (/sent|waits/.test(text)) shown.add(text)
  }
  if (change) expect([...shown]).toEqual([])
  else expect([...shown]).toEqual(expect.arrayContaining(['Delivery unconfirmed: sent', 'Not sent: waits']))
  expect(sent()).toEqual(before)
})

describe('the note of the task', () => {
  const openCopy = () => press(copies()[0]?.querySelector<HTMLElement>('.ai-chat__row-self'), 'the row')
  async function closedWithOneWaiting(): Promise<void> {
    await start('a new chat of a task')
    await say('sent')
    await say('waits')
    await close()
  }
  /** Goes on with the chat of the copy on screen and sends what waits in it. */
  async function sendIt(): Promise<void> {
    await press(button('Resume conversation'), 'Resume conversation')
    await openCopy()
    await press(button('Send now', all('.ai-chat__queued').find((each) => each.textContent?.includes('waits'))), 'Send now')
  }

  test('has a copy outside the task folder: only its own chat has the words, and they go out once, in it', async () => {
    const copy = noteAt('Elsewhere/T.md')
    notes.push(copy)
    await closedWithOneWaiting()
    const own = w.processes.find(({ messages }) => messages.includes('sent'))!.session!.id

    const other = await w.manager!.startRun(copy, { mode: 'chat' })
    await w.pass(500)
    w.pane!.view.openRun(other.id)
    await w.pass(500)
    ACTIONS.reply(w)
    await w.pass(500)
    expect(seen()).toEqual({ rows: [], written: '' })
    await close()
    // While the AI of the other one runs, neither of the two is given anything.
    expect(w.manager!.chatRecoveries().map(({ owner }) => [owner.taskPath, owner.sessionId])).toEqual([[TASK, own]])
    expect(copies()).toHaveLength(1)

    await openCopy()
    expect(waiting()).toEqual(['Delivery unconfirmed: sent', 'Not sent: waits'])
    await sendIt()
    const got = w.processes.filter(({ messages }) => messages.includes('waits'))
    expect(got.map(({ session }) => session?.id)).toEqual([own])
    expect(sent().filter((text) => text === 'waits')).toHaveLength(1)
  })

  test('is outside the task folder itself: its words come back and go out once', async () => {
    note = noteAt('Elsewhere/T.md')
    notes = [note]
    await closedWithOneWaiting()
    await openCopy()
    expect(waiting()).toEqual(['Delivery unconfirmed: sent', 'Not sent: waits'])
    await sendIt()
    expect(sent().filter((text) => text === 'waits')).toHaveLength(1)
  })

  test('has a copy in the task folder: the words stay on the screen, and nothing is sent', async () => {
    notes.push(noteAt('Tasks/Copy.md'))
    await closedWithOneWaiting()
    // It is not known whose they are: they stay on the screen to be copied.
    expect(w.pane!.el.textContent).toContain('Not saved. Copy your text')
    expect(waiting()).toEqual(['Delivery unconfirmed: sent', 'Not sent: waits'])
    expect(sent()).not.toContain('waits')
  })

  test('has a copy outside the task folder after Obsidian was started again: the note at the place it had gets the words', async () => {
    await closedWithOneWaiting()
    notes.push(noteAt('Elsewhere/T.md'))
    await restart()
    expect(w.manager!.chatRecoveries().map(({ owner }) => owner.taskPath)).toEqual([TASK])
    await openCopy()
    expect(waiting()).toEqual(['Delivery unconfirmed: sent', 'Not sent: waits'])
    expect(sent()).not.toContain('waits')
  })

  test('is one of two in the task folder after Obsidian was started again: neither gets the words', async () => {
    await closedWithOneWaiting()
    notes.push(noteAt('Tasks/Copy.md'))
    await restart()
    expect(w.manager!.chatRecoveries()).toEqual([])
    expect(copies()).toEqual([])
    expect(sent()).not.toContain('waits')
  })
})

describe('what could not be kept when the chat was closed', () => {
  const KEPT = 'taskchute-plus.ai-chat-recovery.v1'
  const rows = ['Delivery unconfirmed: sent', 'Not sent: waits']
  let isFailing = false
  /** Each makes keeping it fail, and is over once `isFailing` is false again. */
  const causes: Record<string, { ofTask?: true; begin(): void; end(): void }> = {
    'the device is full': { begin: () => fail('set'), end: () => undefined },
    'the device cannot be read': { begin: () => fail('get'), end: () => undefined },
    'another note has the id of the task': { ofTask: true, begin: () => void notes.push(noteAt('Tasks/Copy.md')), end: () => void notes.pop() },
    'the note of the task is away': { ofTask: true, begin: () => void notes.splice(0), end: () => void notes.push(note) },
  }
  function fail(what: 'get' | 'set'): void {
    const storage = w['storage']
    const real = storage[what].bind(storage) as (...args: unknown[]) => unknown
    Object.assign(storage, { [what]: (...args: unknown[]) => {
      if (isFailing && args[0] === KEPT) throw new Error('Not now')
      return real(...args)
    } })
  }
  const copiesKept = () => (w['storage'].get(KEPT) as unknown[] | undefined)?.length ?? 0
  const isUnsaved = () => /Not saved/.test(w.pane!.el.querySelector('.ai-chat__bottom')?.textContent ?? '')
  const open = () => press(copies()[0]?.querySelector<HTMLElement>('.ai-chat__row-self'), 'the row')

  const cases = Object.keys(causes).flatMap((cause) =>
    Object.keys(chats).filter((chat) => !chats[chat].ofBot && (chats[chat].ofTask || !causes[cause].ofTask)).map((chat) => [cause, chat]))
  test.each(cases)('%s, %s: it can be read, stays when its tab is closed, and is there once when it is saved after all', async (cause, chat) => {
    isFailing = false
    await start(chat)
    await say('sent')
    await say('waits')
    await type('half')
    const before = sent()
    causes[cause].begin()
    isFailing = true
    await close()
    const shows = () => {
      expect(isUnsaved()).toBe(true)
      expect(seen()).toEqual({ rows, written: 'half' })
      expect(w.pane!.input?.readOnly).toBe(true)
      expect(copies()).toHaveLength(1)
    }
    shows()

    await press(button('Retry saving'), 'Retry saving')
    shows()
    await closeAndKeep()
    shows()
    await pastRow('past-bot')
    expect(seen()).toEqual({ rows: [], written: '' })
    await open()
    shows()

    isFailing = false
    causes[cause].end()
    w.pane!.view['list']?.render()
    await w.pass(500)
    shows()
    await press(button('Retry saving'), 'Retry saving')
    expect(copies()).toHaveLength(1)
    expect(copies()[0].textContent).not.toContain('Not saved')
    expect(copiesKept()).toBe(1)
    await open()
    expect(isUnsaved()).toBe(false)
    expect(seen()).toEqual({ rows, written: 'half' })
    expect(sent()).toEqual(before)
  })

  test.each(Object.keys(chats).filter((chat) => !chats[chat].ofBot))('%s that was stopped before, with more written after it: × keeps that in the same copy too', async (chat) => {
    await start(chat)
    await say('sent')
    await say('waits')
    w.manager!.stopRun(w.manager!.getRuns().find(({ status }) => status === 'running')!.id)
    await w.pass(500)
    await type('half')
    const before = sent()
    await close()
    expect(isUnsaved()).toBe(false)
    expect(copies()).toHaveLength(1)
    expect(copiesKept()).toBe(1)
    await open()
    expect(isUnsaved()).toBe(false)
    expect(seen()).toEqual({ rows, written: 'half' })
    expect(sent()).toEqual(before)
  })

  test.each(Object.keys(ways).filter((way) => ways[way].rows.length > 0))('nothing need wait for it: %s', async (way) => {
    isFailing = false
    await start('a new chat')
    await ways[way].go()
    causes['the device cannot be read'].begin()
    isFailing = true
    await close()
    expect(isUnsaved()).toBe(true)
    isFailing = false
    await press(button('Retry saving'), 'Retry saving')
    expect(copiesKept()).toBe(1)
    await open()
    expect(isUnsaved()).toBe(false)
    expect(seen()).toEqual({ rows: ways[way].rows, written: ways[way].written })
  })

  test.each([
    ['another note with its name and id', true],
    ['a note with its name and an id of its own', false],
  ])('%s came in the place of the note of the task: its words are not kept as those of that note', async (_what, isSameId) => {
    isFailing = false
    await start('a new chat of a task')
    await say('sent')
    await say('waits')
    const original = note
    const other = noteAt(TASK)
    notes = [other]
    if (!isSameId) {
      const { metadataCache } = w['app'] as unknown as { metadataCache: { getFileCache(file: unknown): unknown } }
      const read = metadataCache.getFileCache
      metadataCache.getFileCache = (file) => (file === other ? { frontmatter: { taskId: '00000000-0000-4000-8000-000000000002', ai_task: true, ai_task_host: 'claude' } } : read(file))
    }
    const stays = () => {
      expect(isUnsaved()).toBe(true)
      expect(seen()).toEqual({ rows, written: '' })
      expect(copiesKept()).toBe(0)
    }
    await close()
    stays()
    for (let i = 0; i < 3; i++) {
      await press(button('Retry saving'), 'Retry saving')
      stays()
    }
    notes = [original]
    await press(button('Retry saving'), 'Retry saving')
    expect(copiesKept()).toBe(1)
    await open()
    expect(isUnsaved()).toBe(false)
    expect(seen()).toEqual({ rows, written: '' })
  })

  test('a message that was to go on with the chat is kept as well', async () => {
    await start('a past chat of a project')
    await say('sent')
    await say('waits')
    w.manager!.stopRun(w.manager!.getRuns().find(({ status }) => status === 'running')!.id)
    await w.pass(500)
    await type('more')
    // It is still being started when the tab is closed.
    const { resumeTask } = w.pane!.view['host'] as { resumeTask?: unknown }
    Object.assign(w.pane!.view['host'], { resumeTask: () => new Promise(() => undefined) })
    ACTIONS.send(w, w.pane!)
    await Promise.resolve()
    await close()
    Object.assign(w.pane!.view['host'], { resumeTask })
    expect(isUnsaved()).toBe(false)
    await open()
    expect(seen()).toEqual({ rows, written: 'more' })
    expect(sent()).not.toContain('more')
  })

  test('a message that was to go on with the chat, and the start comes through after the tab was closed: it is in the copy alone, and is not sent', async () => {
    await start('a past chat of a task')
    await say('sent')
    await say('waits')
    w.manager!.stopRun(live()!.id)
    await w.pass(500)
    await type('more')
    const before = sent()
    const { resumeTask } = w.pane!.view['host'] as unknown as { resumeTask(chat: unknown): Promise<string> }
    let go = () => undefined as void
    const later = new Promise<void>((resolve) => { go = resolve })
    Object.assign(w.pane!.view['host'], { resumeTask: async (chat: unknown) => { await later; return resumeTask(chat) } })
    ACTIONS.send(w, w.pane!)
    await Promise.resolve()
    await close()
    expect(isUnsaved()).toBe(false)
    go()
    await w.pass(60_000)
    expect(live()).toBeUndefined()
    expect(copies()).toHaveLength(1)
    await open()
    expect(seen()).toEqual({ rows, written: 'more' })
    expect(sent()).toEqual(before)
  })
})

describe.each(['a new chat', 'a new chat of a task', 'a past chat of a task', 'a past chat of a project'])('Obsidian ends while %s has a message that waits', (chat) => {
  /** What was said before this window, from the file of its AI. */
  const EARLIER = chat.startsWith('a past chat') ? ['Question of past-b'] : []
  const CONFIRM = 'Delivery unconfirmed. Resending may create a duplicate.'
  const ends: Record<string, () => void> = {
    'it is reloaded': () => undefined,
    'it is closed': () => w.manager!.dispose(),
  }
  const saved = () => JSON.stringify([w['storage'].get('taskchute-plus.ai-run-session-state.v1'), w['storage'].get('taskchute-plus.ai-chat-recovery.v1')])
  /** The chat of the run that was cut off, as it is read again: what each message says, and what is said of it. */
  const said = () => all('.ai-chat__user-text, .ai-chat__items [class*="notice"]').map(({ textContent }) => textContent)
  const openCutOff = () => press(all('[data-run] .ai-chat__row-self')[0], 'the row of the run')
  const count = (text: string) => sent().filter((each) => each === text).length

  test.each(Object.keys(ends))('%s: it is there once, and goes out only when the person sends it', async (end) => {
    await start(chat)
    await say('sent')
    await say('waits')
    const before = sent()
    ends[end]()
    await restart()
    if (chat.startsWith('a new chat')) {
      // Nothing of the AI is known to be there to go on with: all of it is in the copy of the chat.
      expect(copies()).toHaveLength(1)
      await openRow()
      await w.pass(60_000)
      expect(seen()).toEqual({ rows: ['Delivery unconfirmed: sent', 'Not sent: waits'], written: '' })
      expect(sent()).toEqual(before)
      const own = w.processes.find(({ messages }) => messages.includes('sent'))!.session!.id
      await press(button('Resume conversation'), 'Resume conversation')
      await w.pass(1000)
      await openRow()
      expect(sent()).toEqual(before)
      await press(button('Send now', all('.ai-chat__queued').find((row) => row.textContent?.includes('waits'))), 'Send now')
      await answer()
      await w.pass(60_000)
      expect(sent()).toEqual([...before, 'waits'])
      expect(w.processes.filter(({ messages }) => messages.includes('waits')).map(({ session }) => session?.id)).toEqual([own])
      expect(waiting()).toEqual(['Delivery unconfirmed: sent'])
      return
    }
    await openCutOff()
    expect(said()).toEqual([...EARLIER, 'sent', CONFIRM, 'waits', 'Not sent'])
    expect(copies()).toEqual([])
    await w.pass(60_000)
    expect(sent()).toEqual(before)

    await press(button('Continue'), 'Continue')
    expect(sent()).toEqual([...before, 'Continue'])
    expect(w.pane!.input?.value).toBe('waits')
    ACTIONS.reply(w)
    await w.pass(500)
    ACTIONS.send(w, w.pane!)
    await w.pass(500)
    ACTIONS.reply(w)
    await w.pass(60_000)
    expect(sent()).toEqual([...before, 'Continue', 'waits'])
    expect(all('.ai-chat__user-text').filter(({ textContent }) => textContent === 'waits')).toHaveLength(1)
  })

  test.each(Object.keys(ends))('%s: what may have arrived is said to be so, and is not sent again', async (end) => {
    await start(chat)
    await say('sent')
    ends[end]()
    await restart()
    if (chat.startsWith('a new chat')) {
      expect(copies()).toHaveLength(1)
      await openRow()
      expect(seen()).toEqual({ rows: ['Delivery unconfirmed: sent'], written: '' })
      await press(button('Resume conversation'), 'Resume conversation')
      await w.pass(60_000)
      expect(count('sent')).toBe(1)
      expect(w.pane!.input?.value).toBe('')
      return
    }
    await openCutOff()
    expect(said()).toEqual([...EARLIER, 'sent', CONFIRM])
    await press(button('Continue'), 'Continue')
    ACTIONS.reply(w)
    await w.pass(60_000)
    expect(count('sent')).toBe(1)
    expect(w.pane!.input?.value).toBe('')
  })

  test('what was answered is not said to be unsure', async () => {
    await start(chat)
    await say('sent')
    ACTIONS.reply(w)
    await w.pass(500)
    await restart()
    await openCutOff()
    expect(said()).toEqual([...EARLIER, 'sent'])
  })

  test('what the AI took and had nothing to say to is not said to be unsure', async () => {
    await start(chat)
    await say('sent')
    w.processes[w.processes.length - 1].finish()
    await w.pass(500)
    await restart()
    await openCutOff()
    expect(said()).toEqual([...EARLIER, 'sent'])
  })

  test('a stopped reply: what may have arrived is not put in the box to be sent again', async () => {
    await start(chat)
    await ways['the reply was stopped, and one was sent after it'].go()
    const before = sent()
    await restart()
    expect(copies()).toHaveLength(1)
    await openCutOff()
    await w.pass(60_000)
    expect(seen()).toEqual({ rows: ['Delivery unconfirmed: sent', 'Delivery unconfirmed: later'], written: '' })
    await press(button('Resume conversation'), 'Resume conversation')
    await w.pass(60_000)
    expect(live()).toBeDefined()
    expect(sent()).toEqual(before)
    expect(w.pane!.input?.value ?? '').toBe('')
    w.pane!.view.openRun(live()!.id)
    await w.pass(60_000)
    expect(sent()).toEqual(before)
    expect(w.pane!.input?.value).toBe('')
  })

  test('another note with the same name and id came in its place: only the row of the earlier chat has the words, and nothing is sent', async () => {
    await start(chat)
    await say('sent')
    await say('waits')
    const before = sent()
    note = noteAt(TASK)
    notes = [note]
    await restart()
    const cutOff = all('[data-run]')[0]
    const isCopy = copies().includes(cutOff)
    await openCutOff()
    if (isCopy) expect(waiting()).toEqual(['Delivery unconfirmed: sent', 'Not sent: waits'])
    else expect(said()).toContain('waits')

    const run = await w.manager!.startRun(note, { mode: 'chat' })
    await w.pass(500)
    w.pane!.view.openRun(run.id)
    await w.pass(500)
    ACTIONS.reply(w)
    await w.pass(60_000)
    expect(run.id).not.toBe(cutOff.dataset.run)
    expect(said().filter((text) => text === 'sent' || text === 'waits')).toEqual([])
    expect(seen()).toEqual({ rows: [], written: '' })
    await pastRow('past-bot')
    expect(said()).not.toContain('waits')
    expect(sent().filter((text) => text === 'waits')).toEqual([])
    expect(count('sent')).toBe(before.filter((text) => text === 'sent').length)
  })

  test.each(Object.keys(ends))('%s, and that stops between two writes: once the words are kept, they are never kept nowhere', async (end) => {
    await start(chat)
    await say('sent')
    await say('waits')
    const states: string[] = []
    const storage = w['storage']
    const set = storage.set.bind(storage)
    storage.set = (key, value) => {
      const done = set(key, value)
      states.push(saved())
      return done
    }
    ends[end]()
    await restart()
    const first = states.findIndex((state) => state.includes('waits'))
    expect(first).toBeGreaterThanOrEqual(0)
    expect(states.slice(first).filter((state) => !state.includes('waits'))).toEqual([])
  })
})

describe.each(['a new chat', 'a new chat of a task', 'a past chat of a project', 'a past chat of a task'])('Obsidian is closed in the middle of a reply of %s', (chat) => {
  const chatText = () => w.pane!.find('.ai-chat__chat')?.textContent ?? ''
  const count = (text: string) => sent().flatMap((each) => each.split('\n')).filter((each) => each === text).length
  const cutOff = () => all('[data-run]')[0]?.querySelector<HTMLElement>('.ai-chat__row-self')
  /** `zero` is answered, `one` half; what else is said waits. */
  async function half(...more: string[]): Promise<string[]> {
    await start(chat)
    await say('zero')
    await answer()
    for (const text of ['one', ...more]) await say(text)
    w.processes[w.processes.length - 1].say('Half')
    await w.pass(500)
    return sent()
  }
  const ends: Record<string, () => Promise<void>> = {
    'closed': async () => { w.manager!.dispose(); await restart() },
    'reloaded': restart,
    'closed and opened with the pane away': async () => {
      while (w.panes.length) w.closePane()
      w.reload(false)
      share()
      await w.pass(500)
      await openRight()
      if (!chatText().includes('one')) await press(cutOff(), 'the row of the run')
    },
  }

  test.each(Object.keys(ends))('%s: its tab has all that was said, and it goes on with Continue', async (end) => {
    const before = await half('waits')
    await ends[end]()
    for (const text of ['zero', 'Reply 1', 'one', 'Half', 'waits', 'Not sent']) expect(chatText()).toContain(text)
    expect(copies()).toEqual([])
    await w.pass(60_000)
    expect(sent()).toEqual(before)
    await press(button('Continue'), 'Continue')
    expect(seen()).toEqual({ rows: [], written: 'waits' })
    await answer()
    ACTIONS.send(w, w.pane!)
    await w.pass(500)
    await answer()
    await w.pass(60_000)
    expect(sent()).toEqual([...before, 'Continue', 'waits'])
    expect(seen()).toEqual({ rows: [], written: '' })
    await restart()
    expect(JSON.stringify(w['storage'].get('taskchute-plus.ai-chat-recovery.v1') ?? '')).not.toContain('waits')
    expect(count('waits')).toBe(1)
  })

  test('more was being written: Continue puts what waited before it', async () => {
    const before = await half('waits', 'later')
    await type('half')
    await restart()
    expect(w.pane!.input!.value).toBe('half')
    await press(button('Continue'), 'Continue')
    expect(w.pane!.input!.value).toBe('waits\nlater\nhalf')
    await answer()
    ACTIONS.send(w, w.pane!)
    await w.pass(500)
    await answer()
    await restart()
    expect(sent()).toEqual([...before, 'Continue', 'waits\nlater\nhalf'])
    expect(seen()).toEqual({ rows: [], written: '' })
  })

  test('its AI ends and Obsidian is not started again: what waited goes out by itself after Continue, one after the other', async () => {
    const before = await half('waits', 'later')
    w.processes[w.processes.length - 1].die()
    await w.pass(60_000)
    expect(sent()).toEqual(before)
    await press(button('Continue'), 'Continue')
    for (let i = 0; i < 4; i += 1) await answer()
    expect(sent()).toEqual([...before, 'Continue', 'waits', 'later'])
    expect(seen()).toEqual({ rows: ['Delivery unconfirmed: one'], written: '' })
  })

  test('nothing waits: what was said and Continue are there', async () => {
    const before = await half()
    await restart()
    for (const text of ['zero', 'Reply 1', 'one', 'Half']) expect(chatText()).toContain(text)
    await press(button('Continue'), 'Continue')
    await answer()
    expect(sent()).toEqual([...before, 'Continue'])
    expect(seen()).toEqual({ rows: [], written: '' })
  })

  test('■ of the chat was pressed before: nothing goes out until it is chosen', async () => {
    await half('waits')
    w.manager!.getConversation(live()!.id)!.stopReply()
    await w.pass(500)
    const before = sent()
    await restart()
    expect(copies()).toHaveLength(1)
    await openRow()
    await w.pass(60_000)
    expect(seen()).toEqual({ rows: ['Delivery unconfirmed: one', 'Not sent: waits'], written: '' })
    expect(sent()).toEqual(before)
    const own = w.processes.find(({ messages }) => messages.includes('one'))!.session!.id
    await press(button('Resume conversation'), 'Resume conversation')
    await w.pass(1000)
    await openRow()
    expect(sent()).toEqual(before)
    await press(button('Send now', all('.ai-chat__queued').find((row) => row.textContent?.includes('waits'))), 'Send now')
    await answer()
    await w.pass(60_000)
    expect(sent()).toEqual([...before, 'waits'])
    expect(w.processes.filter(({ messages }) => messages.includes('waits')).map(({ session }) => session?.id)).toEqual([own])
    expect(waiting()).toEqual(['Delivery unconfirmed: one'])
  })

  test('two panes: the words can be sent from one of them only', async () => {
    const before = await half('waits')
    await restart()
    w.openPane()
    Object.assign(w.pane!.view['host'], w.panes[0].view['host'])
    await w.pass(500)
    const swap = () => void w.panes.push(w.panes.shift()!)
    if (!button('Continue')) await press(cutOff(), 'the row of the run')
    const second = button('Continue')
    swap()
    button('Continue')?.click()
    second?.click()
    await w.pass(500)
    await answer()
    for (let i = 0; i < 4; i += 1) {
      if (w.pane!.input && !w.pane!.input.readOnly && w.pane!.input.value) {
        ACTIONS.send(w, w.pane!)
        await w.pass(500)
        await answer()
      }
      swap()
    }
    expect(sent().filter((text) => text !== 'Continue')).toEqual([...before, 'waits'])
  })
})

test('a copy that an earlier version made of a new chat when Obsidian was closed is there once, and goes out once', async () => {
  await start('a new chat')
  await say('sent')
  await say('waits')
  const manager = w.manager!
  const run = manager['runs'].get(live()!.id)!
  expect(manager.prepareChatClose(manager['ownerOf'](run), undefined, 'closed')).toBe('saved')
  const before = sent()
  await restart()
  expect(copies()).toHaveLength(1)
  expect(all('.ai-chat__user-text').map(({ textContent }) => textContent)).not.toContain('waits')
  await openRow()
  expect(waiting()).toEqual(['Delivery unconfirmed: sent', 'Not sent: waits'])
  await press(button('Resume conversation'), 'Resume conversation')
  await openRow()
  await press(button('Send now'), 'Send now')
  await answer()
  await restart()
  expect(sent()).toEqual([...before, 'waits'])
  expect(JSON.stringify(w['storage'].get('taskchute-plus.ai-chat-recovery.v1') ?? '')).not.toContain('waits')
})

describe.each(['a new chat', 'a new chat of a task', 'a past chat of a project', 'a past chat of a task'])('■ of %s and then ■ of its task', (chat) => {
  const KEPT = 'taskchute-plus.ai-chat-recovery.v1'
  async function stopped(...texts: string[]): Promise<string[]> {
    await start(chat)
    for (const text of texts) await say(text)
    w.manager!.getConversation(live()!.id)!.stopReply()
    await w.pass(500)
    w.manager!.stopRun(live()!.id)
    await w.pass(500)
    return sent()
  }
  const cases: [string[], string[], string][] = [
    [['sent'], ['Delivery unconfirmed: sent'], ''],
    [['sent', 'waits'], ['Delivery unconfirmed: sent', 'Not sent: waits'], ''],
    [['sent', 'waits'], ['Delivery unconfirmed: sent', 'Not sent: waits'], 'half'],
  ]

  test.each(cases)('× closes it (%j): a row leads back to the words', async (texts, rows, written) => {
    const before = await stopped(...texts)
    if (written) await type(written)
    const { shown } = w.pane!
    await close()
    expect(w.pane!.tabs.map(({ id }) => id)).not.toContain(shown)
    expect(w.pane!.el.textContent).not.toContain('Not saved')
    for (const open of [() => Promise.resolve(), restart]) {
      await open()
      expect(copies()).toHaveLength(1)
      await openRow()
      expect(seen()).toEqual({ rows, written })
    }
    expect(sent()).toEqual(before)
  })

  test('this device cannot be written to: × says so, and Retry saving closes it later', async () => {
    const before = await stopped('sent', 'waits')
    await type('half')
    const storage = w['storage']
    const set = storage.set.bind(storage)
    let isFull = true
    storage.set = (key, value) => {
      if (isFull && key === KEPT) throw new Error('Not now')
      return set(key, value)
    }
    await close()
    expect(w.pane!.find('.ai-chat__bottom')?.textContent).toContain('Not saved')
    expect(waiting()).toEqual(['Delivery unconfirmed: sent', 'Not sent: waits'])
    isFull = false
    await press(button('Retry saving'), 'Retry saving')
    expect(copies()).toHaveLength(1)
    await openRow()
    expect(seen()).toEqual({ rows: ['Delivery unconfirmed: sent', 'Not sent: waits'], written: 'half' })
    expect(sent()).toEqual(before)
  })

  test.each(['Edit', 'Remove'])('%s and then ×: the message is not in the copy, and goes out only when it is sent', async (name) => {
    const before = await stopped('sent', 'waits')
    await pressOn('waits', name)
    await close()
    expect(w.pane!.el.textContent).not.toContain('Not saved')
    expect(copies()).toHaveLength(1)
    await openRow()
    expect(seen()).toEqual({ rows: ['Delivery unconfirmed: sent'], written: name === 'Edit' ? 'waits' : '' })
    await restart()
    expect(sent()).toEqual(before)
    const kept = JSON.stringify(w['storage'].get(KEPT))
    expect(kept.split('waits')).toHaveLength(name === 'Edit' ? 2 : 1)
  })

  test.each([['before', true], ['after', false]])('two panes, the other opened %s it was stopped, × in one: what waits goes out once', async (_when, isBefore) => {
    const other = async () => {
      w.openPane()
      Object.assign(w.pane!.view['host'], w.panes[0].view['host'])
      if (isBefore) w.pane!.view.openRun(live()!.id)
      await w.pass(500)
      swap()
    }
    const swap = () => void w.panes.push(w.panes.shift()!)
    const send = () => button('Send now', all('.ai-chat__queued').find((each) => each.textContent?.includes('waits')))
    await start(chat)
    await say('sent')
    await say('waits')
    if (isBefore) await other()
    w.manager!.getConversation(live()!.id)!.stopReply()
    await w.pass(500)
    w.manager!.stopRun(live()!.id)
    await w.pass(500)
    if (!isBefore) await other()
    const before = sent()
    await close()
    expect(copies()).toHaveLength(1)
    await openRow()
    await press(button('Resume conversation'), 'Resume conversation')
    await openRow()
    await press(send(), 'Send now')
    await answer()
    expect(sent()).toEqual([...before, 'waits'])
    for (let i = 0; i < 2; i += 1) {
      swap()
      expect(waiting()).not.toContain('Not sent: waits')
      send()?.click()
      await w.pass(500)
      await answer()
    }
    expect(sent()).toEqual([...before, 'waits'])
  })
})

describe.each(['a new chat of a task', 'a past chat of a task'])('Obsidian is started again after %s was closed', (chat) => {
  const rows = ['Delivery unconfirmed: sent', 'Not sent: waits', 'Not sent: next']
  const count = (text: string) => sent().filter((each) => each === text).length
  const row = (text: string) => all('.ai-chat__queued').find((each) => each.querySelector('.ai-chat__queued-text')?.textContent === text)
  const open = () => press(copies()[0]?.querySelector<HTMLElement>('.ai-chat__row-self'), 'the row')
  const got = (text: string) => w.processes.filter(({ messages }) => messages.some((each) => each.includes(text))).map(({ session }) => session?.id)
  let own: string | undefined
  async function closed(written = ''): Promise<void> {
    await start(chat)
    await say('sent')
    await say('waits')
    await say('next')
    if (written) await type(written)
    own = w.processes.find(({ messages }) => messages.includes('sent'))!.session!.id
    await close()
  }
  async function resume(): Promise<void> {
    await open()
    await press(button('Resume conversation'), 'Resume conversation')
    await open()
  }
  async function answered(): Promise<void> {
    ACTIONS.reply(w)
    await w.pass(60_000)
  }

  test('its words are in one row, and opening it sends nothing', async () => {
    await closed('half')
    const before = sent()
    await restart()
    expect(copies()).toHaveLength(1)
    await open()
    expect(seen()).toEqual({ rows, written: 'half' })
    await w.pass(60_000)
    expect(sent()).toEqual(before)
    await press(button('Resume conversation'), 'Resume conversation')
    await w.pass(60_000)
    expect(sent()).toEqual(before)
  })

  test('Send now sends the one that was chosen, to that chat, and it does not come back', async () => {
    await closed()
    const before = sent()
    await restart()
    await resume()
    const send = button('Send now', row('waits'))
    await press(send, 'Send now')
    send?.click()
    await answered()
    expect(sent()).toEqual([...before, 'waits'])
    expect(got('waits')).toEqual([own])
    expect(waiting()).toEqual([rows[0], rows[2]])

    await close()
    await restart()
    await open()
    expect(waiting()).toEqual([rows[0], rows[2]])
    await w.pass(60_000)
    expect(sent()).toEqual([...before, 'waits'])
  })

  test('what may have arrived goes out again only when the person agrees, and does not come back', async () => {
    await closed()
    const before = sent()
    await restart()
    await resume()
    await press(button('Resend', row('sent')), 'Resend')
    expect(w.confirm?.textContent).toContain('duplicate')
    expect(sent()).toEqual(before)
    await press(button('Cancel', w.confirm), 'Cancel')
    expect(sent()).toEqual(before)
    await press(button('Resend', row('sent')), 'Resend')
    await press(button('Resend', w.confirm), 'Resend in the question')
    await answered()
    expect(sent()).toEqual([...before, 'sent'])
    expect(got('sent').at(-1)).toBe(own)
    expect(waiting()).toEqual(rows.slice(1))

    await close()
    await restart()
    await open()
    expect(waiting()).toEqual(rows.slice(1))
  })

  test.each([['Send now', 'waits', false], ['Resend', 'sent', true]])('its AI answers with an error to what "%s" sent: %s is unsure only if it may have arrived before', async (press_, text, stays) => {
    await closed()
    await restart()
    await resume()
    await press(button(press_, row(text)), press_)
    if (w.confirm) await press(button(press_, w.confirm), 'the question')
    const agent = w.processes[w.processes.length - 1]
    const before = sent()
    expect(before.at(-1)).toBe(text)
    agent.isWorking = false
    agent.fail(new AcpRequestError(-32603, 'Overloaded'))
    await w.pass(60_000)
    const left = rows.filter((each) => stays || !each.endsWith(`: ${text}`))
    expect(waiting()).toEqual(left)

    await close()
    await restart()
    await open()
    expect(waiting()).toEqual(left)
    await w.pass(60_000)
    expect(sent()).toEqual(before)
  })

  test('one that was sent and not answered is unsure after the next close, not unsent', async () => {
    await closed()
    await restart()
    await resume()
    await press(button('Send now', row('waits')), 'Send now')
    expect(count('waits')).toBe(1)
    await close()
    await restart()
    await open()
    expect(waiting()).not.toContain('Not sent: waits')
    expect(waiting().filter((each) => each.endsWith(': waits'))).toHaveLength(1)
    expect(count('waits')).toBe(1)
  })

  test('Send draft sends what was being written, and nothing else', async () => {
    await closed('half')
    const before = sent()
    await restart()
    await resume()
    await press(button('Send draft'), 'Send draft')
    if (w.confirm) await press(button('Send text only', w.confirm), 'Send text only')
    await answered()
    expect(sent()).toEqual([...before, 'half'])
    expect(got('half')).toEqual([own])
    await close()
    await restart()
    await open()
    expect(seen()).toEqual({ rows, written: '' })
  })

  test('from the row of its history the words are in the box: nothing is sent until the person sends what is in it, once', async () => {
    await closed('half')
    const before = sent()
    await restart()
    await pastRow(own!)
    expect(w.pane!.input?.value).toBe('waits\nnext\nhalf')
    await w.pass(60_000)
    expect(sent()).toEqual(before)
    ACTIONS.send(w, w.pane!)
    await w.pass(500)
    await answered()
    expect(sent()).toEqual([...before, 'waits\nnext\nhalf'])
    expect(got('waits\nnext\nhalf')).toEqual([own])

    await close()
    await restart()
    await open()
    expect(seen()).toEqual({ rows: rows.slice(0, 1), written: '' })
  })

  test('× and Remove take it off this device', async () => {
    await closed()
    const before = sent()
    await restart()
    await open()
    await press(all('button').find((each) => each.getAttribute('aria-label') === 'Remove'), 'Remove')
    expect(waiting()).toEqual(rows.slice(1))
    await press(copies()[0].querySelector<HTMLElement>('.ai-chat__row-self'), 'the row')
    await press(button('Discard local copy'), 'Discard local copy')
    await press(button('Discard', w.confirm), 'Discard')
    expect(copies()).toEqual([])
    await restart()
    expect(copies()).toEqual([])
    expect(sent()).toEqual(before)
  })

  test('in Japanese, what leads back to them, says what they are and asks before they go is in Japanese', async () => {
    await closed('half')
    setObsidianLanguage('ja')
    try {
      await restart()
      const row = all('[data-run]').find((each) => /送信未確認/.test(each.textContent ?? ''))
      await press(row?.querySelector<HTMLElement>('.ai-chat__row-self'), 'the row')
      expect(waiting()).toEqual(['送信未確認: sent', '未送信: waits', '未送信: next'])
      expect(all('.ai-chat__bottom button').map((each) => each.textContent || each.getAttribute('aria-label'))).toEqual([
        '会話を再開する', '続けて', '再送する', '外す', '今すぐ送る', '今すぐ送る', 'この端末に残した文を破棄する',
      ])
      await press(button('この端末に残した文を破棄する'), 'to discard')
      // Without what the person wrote, the AI and the places of the notes.
      const words = (w.confirm?.textContent ?? '').replace(/sent|waits|next|half|claude · \S+\.md · \S+?\.md/g, '')
      expect(words).toContain('この端末に残した文を破棄しますか？')
      expect(words).not.toMatch(/[a-z]{3}/i)
    } finally {
      setObsidianLanguage('en')
    }
  })

  type Stored = { threads: { id: string; sessionId: string; host?: string; project?: string; task?: string; bot?: string }[] }
  const thread = () => (w['storage'].get('taskchute-plus.ai-chat-threads') as Stored).threads.find(({ sessionId }) => sessionId === own)!
  const others: Record<string, () => () => void> = {
    'the note is at another place': () => {
      notes = [noteAt('Tasks/Renamed.md')]
      return () => { notes = [note] }
    },
    'the note has another id': () => {
      const was = meta
      meta = { ...meta, taskId: '00000000-0000-4000-8000-000000000002' }
      return () => { meta = was }
    },
    'the chat was put down as another': () => {
      const { id } = thread()
      thread().id = 'someone-else'
      return () => { thread().id = id }
    },
    'the chat is of another task': () => {
      const { task } = thread()
      thread().task = 'Tasks/Other.md'
      return () => { thread().task = task }
    },
    'a second note in the folder has the id': () => {
      notes.push(noteAt('Tasks/Copy.md'))
      return () => { notes.pop() }
    },
  }
  // The AI and the folder are those that the chat was started with.
  test.each([['another AI', { ai_task_host: 'codex' }], ['another working folder', { ai_task_cwd: '/elsewhere' }]] as const)('the note is for %s now: the words are shown, and not sent by themselves', async (_name, now) => {
    await closed('half')
    const before = sent()
    meta = { ...meta, ...now }
    await restart()
    await open()
    expect(seen()).toEqual({ rows, written: 'half' })
    await w.pass(60_000)
    expect(sent()).toEqual(before)
  })
  test.each(Object.keys(others))('%s: the words are not shown and not sent, and come back once that is over', async (other) => {
    await closed('half')
    const before = sent()
    const undo = others[other]()
    await restart()
    expect(w.manager!.chatRecoveries()).toEqual([])
    expect(copies()).toEqual([])
    for (const { dataset } of all('[data-session]')) {
      await pastRow(dataset.session!)
      expect(JSON.stringify([w.pane!.el.textContent, w.pane!.input?.value])).not.toMatch(/waits|half/)
    }
    await w.pass(60_000)
    expect(sent()).toEqual(before)

    undo()
    await restart()
    await open()
    expect(seen()).toEqual({ rows, written: 'half' })
    expect(sent()).toEqual(before)
  })

  test.each([false, true])('the index is ready only later; then two notes have the id: %s', async (isTwo) => {
    await closed()
    const before = sent()
    const ready = meta
    meta = null
    await restart()
    expect(copies()).toEqual([])
    if (isTwo) notes.push(noteAt('Tasks/Copy.md'))
    meta = ready
    w.closePane()
    await openRight()
    if (isTwo) expect([w.manager!.chatRecoveries(), copies()]).toEqual([[], []])
    else {
      await open()
      expect(waiting()).toEqual(rows)
    }
    expect(sent()).toEqual(before)
  })

  test('Obsidian was not started again: the note itself is still compared', async () => {
    await closed()
    note = noteAt(TASK)
    notes = [note]
    // AI is turned off and on.
    while (w.panes.length) w.closePane()
    w.reload(true)
    while (w.panes.length) w.closePane()
    share()
    await openRight()
    expect(w.manager!.chatRecoveries()).toEqual([])
    expect(copies()).toEqual([])
    expect(sent()).not.toContain('waits')
  })

  test('closed once more with something new: the note itself is compared from there on', async () => {
    await closed()
    await restart()
    await resume()
    await press(button('Send now', row('waits')), 'Send now')
    w.pane!.view.openRun(w.manager!.getRuns().find(({ status }) => status === 'running')!.id)
    await w.pass(500)
    await close()
    expect(w.manager!.getRuns().filter(({ status }) => status === 'running')).toEqual([])
    expect(copies()).toHaveLength(1)
    notes = [noteAt(TASK)]
    expect(w.manager!.chatRecoveries()).toEqual([])
    notes = [note]
    expect(w.manager!.chatRecoveries()).toHaveLength(1)
  })

  test('another note with the same name and id came in its place: only the row of the closed chat has the words, and nothing is sent', async () => {
    await closed()
    const before = sent()
    note = noteAt(TASK)
    notes = [note]
    await restart()
    const run = await w.manager!.startRun(note, { mode: 'chat' })
    await w.pass(500)
    w.pane!.view.openRun(run.id)
    await answered()
    expect(seen()).toEqual({ rows: [], written: '' })
    await open()
    expect(waiting()).toEqual(rows)
    await w.pass(60_000)
    expect(sent().filter((text) => /^(sent|waits|next)$/.test(text))).toEqual(before.filter((text) => /^(sent|waits|next)$/.test(text)))
  })
})

describe.each(['a new chat of a project', 'a new chat of a task'])('what waits in the copy of %s is moved to the box when its history is opened', (chat) => {
  const COPY = 'Delivery unconfirmed: sent'
  const lines = ['waits', 'next', 'half']
  const times = () => lines.map((line) => sent().filter((text) => text.split('\n').includes(line)).length)
  const row = () => all('.ai-chat__queued').find((each) => each.querySelector('.ai-chat__queued-text')?.textContent === 'waits')
  const openCopy = async () => { await press(copies()[0]?.querySelector<HTMLElement>('.ai-chat__row-self'), 'the row of the copy') }
  let own: string | undefined
  const openHistory = () => pastRow(own!)
  async function answered(): Promise<void> {
    await w.pass(500)
    ACTIONS.reply(w)
    await w.pass(60_000)
  }
  /** Each presses what is there to send, and says what the AI got by it. */
  const sendBox = async (): Promise<string[]> => {
    const before = sent().length
    if (!w.pane!.input?.value || w.pane!.input.readOnly) return []
    ACTIONS.send(w, w.pane!)
    await answered()
    return sent().slice(before)
  }
  const sendRow = async (): Promise<string[]> => {
    const before = sent().length
    if (button('Resume conversation')) {
      await press(button('Resume conversation'), 'Resume conversation')
      if (copies().length > 0) await openCopy()
    }
    button('Send now', row())?.click()
    await answered()
    return sent().slice(before)
  }
  /** Each line went out once and is no longer to be sent, or did not and is in just one place. */
  const expectOnePlaceEach = async () => {
    const left = w.panes.flatMap(({ input }) => (input?.readOnly ? [] : input?.value.split('\n') ?? []))
    if (copies().length > 0) {
      await openCopy()
      const { rows, written } = seen()
      left.push(...rows.filter((each) => each !== COPY).map((each) => each.replace('Not sent: ', '')), ...(written ?? '').split('\n'))
    }
    expect(lines.map((line, i) => [line, times()[i] + left.filter((each) => each === line).length])).toEqual(lines.map((line) => [line, 1]))
  }
  beforeEach(async () => {
    await start(chat)
    for (const text of ['sent', 'waits', 'next']) await say(text)
    await type('half')
    own = w.processes.find(({ messages }) => messages.includes('sent'))!.session!.id
    await close()
    await restart()
  })

  test.each([
    ['the box', 'taskchute-plus.ai-chat-drafts.v1'],
    ['the copy', 'taskchute-plus.ai-chat-recovery.v1'],
  ])('%s cannot be written: the words stay in the copy alone, and each goes out once', async (_what, key) => {
    const storage = w['storage']
    const set = storage.set.bind(storage)
    let isFull = true
    storage.set = (...args) => {
      if (isFull && args[0] === key) throw new Error('full')
      return set(...args)
    }
    await openHistory()
    expect(w.pane!.input?.value).toBe('')
    isFull = false
    await openCopy()
    expect(seen()).toEqual({ rows: [COPY, 'Not sent: waits', 'Not sent: next'], written: 'half' })
    expect(await sendRow()).toEqual(['waits'])
    expect(times()).toEqual([1, 0, 0])
    await expectOnePlaceEach()
  })

  const whole = 'waits\nnext\nhalf'
  // The box has all of it once the history is opened first; else all of it stays in the copy.
  // After Obsidian was started again a task's copy offers no Send now while two panes are open.
  const fromRow = chat !== 'a new chat of a task' ? ['waits'] : []
  test.each<[string, string, string[][]]>([
    ['history', 'box', [[whole], []]],
    ['history', 'row', [[], [whole]]],
    ['copy', 'box', [[], fromRow]],
    ['copy', 'row', [fromRow, []]],
  ])('the %s is opened first, the other beside it, and the %s is sent first: nothing goes out twice or is lost', async (first, pressed, got) => {
    await (first === 'history' ? openHistory() : openCopy())
    await openRight()
    if (first === 'copy') await openHistory()
    else if (copies().length > 0) await openCopy()
    const shown = first === 'copy' ? 'box' : 'row'
    const results: string[][] = []
    for (const which of pressed === 'box' ? ['box', 'row'] : ['row', 'box']) {
      if (which !== shown) w.panes.reverse()
      results.push(await (which === 'box' ? sendBox() : sendRow()))
      if (which !== shown) w.panes.reverse()
    }
    expect(results).toEqual(got)
    await expectOnePlaceEach()
    expect(sent().filter((text) => text === 'sent')).toHaveLength(1)
  })
  test('one after the other in one pane: all of it goes out, each once', async () => {
    await openHistory()
    expect(await sendBox()).toEqual([whole])
    expect(times()).toEqual([1, 1, 1])
    await expectOnePlaceEach()
  })
})

/** Obsidian tells of a rename; the plugin tells the chats. */
function rename(from: string, to: string): void {
  const moved = (path: string) => (path === from ? to : path.startsWith(`${from}/`) ? to + path.slice(from.length) : path)
  for (const each of notes) each.path = moved(each.path)
  project = moved(project)
  if (goal) goal = moved(goal)
  w.manager!['followRename'](from, to)
  w.manager!.getChatThreads()!.rename(from, to)
}
/** The plugin is turned off and on, or updated: the AIs go on, with new dependencies and new panes (index.ts). */
async function offAndOn(): Promise<void> {
  while (w.panes.length) w.closePane()
  const deps = { ...w.manager!['deps'] }
  const storage = (deps.sessionState as AiRunSessionStateStore)['storage']
  deps.sessionState = new AiRunSessionStateStore(storage)
  deps.chatThreads = new ChatThreadStore(storage)
  w.manager!.rebindRuntimeDependencies(deps)
  await openRight()
}
const live = () => w.manager!.getRuns().find(({ status }) => status === 'running')
const openRow = () => press(copies()[0]?.querySelector<HTMLElement>('.ai-chat__row-self'), 'the row')
const answer = async () => { ACTIONS.reply(w); await w.pass(500) }

describe('what a chat was started from changes while Obsidian is open', () => {
  const rows = ['Delivery unconfirmed: sent', 'Not sent: waits']
  const changes: Record<string, { of(chat: string): boolean; make(): void | Promise<void> }> = {
    'the note of its task is renamed': { of: (chat) => !!chats[chat].ofTask, make: () => rename(TASK, 'Tasks/Renamed.md') },
    'the note of its task is renamed, and back': { of: (chat) => !!chats[chat].ofTask, make: () => { rename(TASK, 'Tasks/Renamed.md'); rename('Tasks/Renamed.md', TASK) } },
    'the folder of its task is moved': { of: (chat) => !!chats[chat].ofTask, make: () => rename('Tasks', 'TaskChute/Tasks') },
    'its goal is renamed': { of: (chat) => chat.endsWith('only a goal'), make: () => rename('Goals/G.md', 'Goals/Renamed.md') },
    'its project is renamed': { of: (chat) => /project$|of a task$/.test(chat), make: () => rename(COURSE, 'Projects/Renamed.md') },
    'its task goes to another project': { of: (chat) => /of a task$/.test(chat), make: () => { project = 'Projects/Other.md' } },
    'the plugin is turned off and on': { of: () => true, make: offAndOn },
    'the note of its task is renamed, and the plugin is turned off and on': { of: (chat) => !!chats[chat].ofTask, make: async () => { rename(TASK, 'Tasks/Renamed.md'); await offAndOn() } },
  }
  const cases = Object.keys(changes).flatMap((change) => Object.keys(chats)
    .filter((chat) => !chats[chat].ofBot && changes[change].of(chat)).map((chat) => [change, chat]))
  /** All of it is on the screen, once, and not in another chat. */
  async function isThere(): Promise<void> {
    expect(w.pane!.el.textContent).not.toContain('Not saved')
    expect(copies()).toHaveLength(1)
    await openRow()
    expect(seen()).toEqual({ rows, written: 'half' })
    await pastRow('past-bot')
    expect(seen()).toEqual({ rows: [], written: '' })
  }

  test.each(cases)('%s, before %s is closed', async (change, chat) => {
    await start(chat)
    await say('sent')
    await say('waits')
    await type('half')
    await changes[change].make()
    if (!w.pane!.tabs.some(({ id }) => id === w.pane!.shown)) {
      w.pane!.view.openRun(live()!.id)
      await w.pass(500)
    }
    if (w.pane!.input!.value !== 'half') await type('half')
    const before = sent()
    await close()
    await isThere()
    await restart()
    await isThere()
    expect(sent()).toEqual(before)
  })

  test.each(cases)('%s, after %s was closed', async (change, chat) => {
    await start(chat)
    await say('sent')
    await say('waits')
    await type('half')
    const before = sent()
    await close()
    await changes[change].make()
    w.pane!.view['list']?.render()
    await w.pass(500)
    await isThere()
    await restart()
    await isThere()
    expect(sent()).toEqual(before)
  })

  test.each(['the note of its task is renamed', 'its task goes to another project'])('%s: another note that comes to its place, or a copy of it, gets nothing', async (change) => {
    await start('a new chat of a task')
    await say('sent')
    await say('waits')
    await close()
    await changes[change].make()
    const { path } = note
    const other = noteAt(change.includes('renamed') ? TASK : path)
    // One at the place the note had, or had just now, with the same id.
    if (other.path === path) notes = [other]
    else notes.push(Object.assign(other, { path: 'Elsewhere/T.md' }))
    const before = sent()
    if (other.path === path) expect(w.manager!.chatRecoveries()).toEqual([])
    else {
      expect(w.manager!.chatRecoveries().map(({ owner }) => owner.taskPath)).toEqual([path])
      notes = [other]
      expect(w.manager!.chatRecoveries()).toEqual([])
    }
    expect(sent()).toEqual(before)
  })

  test('what comes back after its task went to another project belongs to the project the chat was started in', async () => {
    await start('a new chat of a task')
    await say('sent')
    await say('waits')
    project = 'Projects/Other.md'
    await close()
    expect(w.manager!.chatRecoveries().map(({ owner }) => owner.project)).toEqual([COURSE])
    expect(w.manager!.getChatThreads()!.list().find(({ task }) => task === TASK)?.project).toBe(COURSE)
  })
})

test('the note of a closed chat is made anew at its place once Obsidian was started again: the words are kept, and are there after the next start', async () => {
  await start('a new chat of a task')
  await say('sent')
  await say('waits')
  await close()
  await restart()
  expect(copies()).toHaveLength(1)
  const kept = JSON.stringify(w['storage'].get('taskchute-plus.ai-chat-recovery.v1'))
  notes = [noteAt(TASK)]
  w.pane!.view['list']?.render()
  await w.pass(500)
  expect(copies()).toEqual([])
  expect(JSON.stringify(w['storage'].get('taskchute-plus.ai-chat-recovery.v1'))).toBe(kept)
  await restart()
  expect(copies()).toHaveLength(1)
  await openRow()
  expect(seen()).toEqual({ rows: ['Delivery unconfirmed: sent', 'Not sent: waits'], written: '' })
})

describe.each(['a new chat', 'a new chat of a task', 'a past chat of a project'])('what the AI of %s has read is not kept as unsure', (chat) => {
  const reads: Record<string, () => Promise<void>> = {
    'a message was handed over with Send now in the middle of a reply that was then finished': async () => {
      await say('one')
      await say('two')
      expect(ACTIONS.now(w, w.pane!)).toBeTruthy()
      await w.pass(500)
      await answer()
    },
    ...Object.fromEntries((['max_tokens', 'max_turn_requests', 'refusal'] as const).map((reason) => [`the reply ended with ${reason}`, async () => {
      await say('one')
      const process = w.processes[w.processes.length - 1]
      process.say('In part')
      process.isWorking = false
      process.finish(reason)
      await w.pass(500)
    }])),
  }
  test.each(Object.keys(reads))('%s', async (what) => {
    await start(chat)
    await reads[what]()
    const before = sent()
    expect(waiting()).toEqual([])
    await close()
    expect(copies()).toEqual([])
    await restart()
    expect(copies()).toEqual([])
    expect(sent()).toEqual(before)
  })

  test.each(Object.keys(reads))('%s, and ■ of the task was pressed', async (what) => {
    await start(chat)
    await reads[what]()
    w.manager!.stopRun(live()!.id)
    await w.pass(500)
    expect(copies()).toEqual([])
    expect(waiting()).toEqual([])
  })
})

describe('what is attached to a message that waits', () => {
  const picture = { kind: 'image' as const, name: 'p.png', mimeType: 'image/png', data: 'AAAA' }
  const plan = { kind: 'note' as const, path: 'Notes/Plan.md', name: 'Plan' }
  async function put(text: string, ...attachments: (typeof picture | typeof plan)[]): Promise<void> {
    const before = waiting().length
    w.pane!.view['screen']!.composer.restore({ text, attachments })
    await w.pass(500)
    await press(w.pane!.find('.ai-chat__send'), 'Send')
    expect(waiting()).toHaveLength(before + 1)
  }
  const session = () => w.manager!.getChatThreads()!.list().find(({ id }) => id !== 'old-run' && id !== 'bot-run')?.sessionId ?? 'past-b'
  const some = ['a new chat of a project', 'a new chat of a task', 'a past chat of a project', 'a past chat of a task']

  test.each(some)('%s: a picture without words does not keep it from being closed, and the words are there again', async (chat) => {
    await start(chat)
    await say('sent')
    await say('waits')
    await put('', picture)
    const id = session()
    await close()
    expect(w.pane!.el.textContent).not.toContain('Not saved')
    expect(copies()).toHaveLength(1)
    await restart()
    await pastRow(id)
    expect(w.pane!.input!.value).toBe('waits')
    expect(sent()).not.toContain('waits')
  })

  test.each(some)('%s: a note comes back with its message, and both go out once', async (chat) => {
    await start(chat)
    await say('sent')
    await put('Read this', plan)
    await put('', { ...plan, path: 'Notes/Other.md', name: 'Other' })
    const id = session()
    await close()
    expect(w.pane!.el.textContent).not.toContain('Not saved')
    await openRow()
    expect(w.pane!.el.querySelector('.ai-chat__bottom')?.textContent).toMatch(/Read this\nPlan[^]*Other/)
    rename('Notes/Plan.md', 'Notes/Renamed.md')
    await restart()
    await pastRow(id)
    expect(w.pane!.input!.value).toBe('Read this')
    const before = sent().length
    ACTIONS.send(w, w.pane!)
    await w.pass(1000)
    expect(sent().slice(before)).toEqual(['Read this'])
    const blocks = JSON.stringify(w.processes[w.processes.length - 1].prompts.at(-1))
    expect(blocks).toContain('Notes/Renamed.md')
    expect(blocks).toContain('Notes/Other.md')
    await answer()
    await openRow()
    expect(waiting()).toEqual(['Delivery unconfirmed: sent'])
  })

  const LOST = 'Images were not saved. Attach them again before sending.'
  const told = () => jest.mocked(Notice).mock.calls.filter(([text]) => text === LOST).length
  const boxOf = () => w.pane!.view['screen']!.composer.draft
  test.each(some.flatMap((chat) => [[chat, false], [chat, true]] as const))('%s: of a message with a picture the words and the note are in the box again, and it says that the picture is not (Obsidian again: %s)', async (chat, isAgain) => {
    await start(chat)
    await say('sent')
    await put('Look', picture, plan)
    await put('', picture)
    await say('plain')
    const id = session()
    await close()
    expect(w.pane!.el.textContent).not.toContain('Not saved')
    if (isAgain) await restart()
    jest.mocked(Notice).mockClear()
    await pastRow('past-bot')
    expect(told()).toBe(0)
    await pastRow(id)
    expect(w.pane!.input!.value).toBe('Look\nplain')
    expect(boxOf().attachments.map(({ kind }) => kind)).toEqual(['note'])
    expect(told()).toBe(1)
    const before = sent()
    ACTIONS.send(w, w.pane!)
    await w.pass(1000)
    await answer()
    expect(sent()).toEqual([...before, 'Look\nplain'])
    // The picture alone stays where it was: there are no words to go to the box.
    await openRow()
    expect(waiting()).toEqual(['Delivery unconfirmed: sent', 'Not sent: '])
    await restart()
    expect(JSON.stringify(w['storage'].get('taskchute-plus.ai-chat-recovery.v1'))).not.toContain('Look')
    expect(sent()).toEqual([...before, 'Look\nplain'])
  })

  test.each(some)('%s: Obsidian is closed while a message with a picture waits: the words are there once', async (chat) => {
    await start(chat)
    await say('sent')
    await put('Look', picture)
    const before = sent()
    // Twice: what is known of the picture is written again too.
    await restart()
    await restart()
    jest.mocked(Notice).mockClear()
    if (chat.startsWith('a new chat')) {
      expect(copies()).toHaveLength(1)
      await openRow()
      expect(seen()).toEqual({ rows: ['Delivery unconfirmed: sent', 'Not sent: Look'], written: '' })
      const look = () => all('.ai-chat__queued').find((row) => row.textContent?.includes('Look'))!
      // The copy is for reading. The row of the chat itself puts the words in its box, where the picture can be attached again.
      expect(look().textContent).toContain('Attachments cannot be verified')
      expect(button('Send now', look())).toBeUndefined()
      expect(sent()).toEqual(before)
      const own = w.processes.find(({ messages }) => messages.includes('sent'))!.session!.id
      // Its words are never in two places to be sent from: the tab of the copy is closed first.
      await close()
      await w.pass(1000)
      const itself = all('.ai-chat__row-self').filter((row) => !row.closest('[data-run]')).find((row) => row.textContent?.startsWith(chat === 'a new chat of a project' ? 'sent' : 'T'))
      await press(itself, 'the row of the chat')
      await w.pass(2000)
      expect(w.pane!.input!.value).toBe('Look')
      expect(sent()).toEqual(before)
      ACTIONS.send(w, w.pane!)
      await w.pass(1000)
      await answer()
      await restart()
      await w.pass(60_000)
      expect(sent()).toEqual([...before, 'Look'])
      expect(w.processes.filter(({ messages }) => messages.includes('Look')).map(({ session }) => session?.id)).toEqual([own])
      expect(JSON.stringify(w['storage'].get('taskchute-plus.ai-chat-recovery.v1') ?? '')).not.toContain('Look')
      return
    }
    expect(w.pane!.find('.ai-chat__chat')?.textContent?.split('Look')).toHaveLength(2)
    await press(button('Continue'), 'Continue')
    expect(w.pane!.input!.value).toBe('Look')
    expect(told()).toBe(1)
    await answer()
    ACTIONS.send(w, w.pane!)
    await w.pass(1000)
    await answer()
    await restart()
    expect(sent()).toEqual([...before, 'Continue', 'Look'])
    expect(JSON.stringify(w['storage'].get('taskchute-plus.ai-chat-recovery.v1') ?? '')).not.toContain('Look')
  })

  describe.each(some)('the AI of %s takes no pictures', (chat) => {
    const agent = () => w.processes[w.processes.length - 1]
    const rowOf = (text: string) => all('.ai-chat__queued').find((each) => each.textContent?.includes(text))
    const notices = () => all('.ai-chat__notice').map(({ textContent }) => textContent)
    async function wait(): Promise<void> {
      await start(chat)
      await say('sent')
      agent().promptCapabilities = { image: false, embeddedContext: true }
      await put('Look', picture)
    }
    const expectWentWithout = (blocks: unknown) => {
      expect(blocks).toEqual([{ type: 'text', text: 'Look' }])
      expect(notices().filter((text) => text === 'noImages')).toHaveLength(1)
      expect(rowOf('Look')).toBeUndefined()
    }

    test('Send now after ■: it goes without the picture, once, and the chat says so', async () => {
      await wait()
      w.manager!.getConversation(live()!.id)!.stopReply()
      await w.pass(500)
      await press(button('Send now', rowOf('Look')), 'Send now')
      await answer()
      expectWentWithout(agent().prompts.at(-1))
      expect(sent().filter((text) => text === 'Look')).toHaveLength(1)
    })

    test('Send now while it answers: the same', async () => {
      await wait()
      Object.assign(agent(), { steering: () => Promise.resolve(true) })
      w.manager!.getConversation(live()!.id)!['changed']()
      await w.pass(500)
      await press(button('Send now', rowOf('Look')), 'Send now')
      expectWentWithout(agent().steered.at(-1))
    })

    test('it goes by itself: the same', async () => {
      await wait()
      await answer()
      expectWentWithout(agent().prompts.at(-1))
    })
  })

  test.each(some)('%s is stopped with ■ of the task: Edit takes the note with its message, Remove the picture, and neither is kept', async (chat) => {
    await start(chat)
    await say('sent')
    await put('Read this', plan)
    await put('Look', picture)
    w.manager!.stopRun(live()!.id)
    await w.pass(500)
    await pressOn('Look', 'Remove')
    await pressOn('Read this', 'Edit')
    expect(waiting()).toEqual([])
    const before = sent().length
    ACTIONS.send(w, w.pane!)
    await w.pass(1000)
    expect(sent().slice(before)).toEqual(['Read this'])
    expect(JSON.stringify(w.processes[w.processes.length - 1].prompts.at(-1))).toContain('Notes/Plan.md')
    await answer()
    await close()
    await restart()
    const kept = JSON.stringify(w['storage'].get('taskchute-plus.ai-chat-recovery.v1') ?? '')
    expect(kept).not.toMatch(/Read this|Look|Plan/u)
  })

  test('Send now in the copy sends the note too', async () => {
    await start('a new chat of a task')
    await say('sent')
    await put('Read this', plan)
    await close()
    await restart()
    await openRow()
    await press(button('Resume conversation'), 'Resume conversation')
    await openRow()
    const before = sent().length
    await press(button('Send now', all('.ai-chat__queued').find((row) => row.textContent?.includes('Read this'))), 'Send now')
    expect(sent().slice(before)).toEqual(['Read this'])
    expect(JSON.stringify(w.processes[w.processes.length - 1].prompts.at(-1))).toContain('Notes/Plan.md')
  })

  describe('what is attached to what is still being written', () => {
    const drafts: Record<string, [words: string, ...attached: (typeof picture | typeof plan)[]]> = {
      'a note alone': ['', plan],
      'words and a note': ['half', plan],
      'words and a picture': ['half', picture],
      'words, a picture and a note': ['half', picture, plan],
    }
    const blanks = Object.entries({ 'a space': ' ', 'a line break': '\n' }).flatMap(([blank, words]) =>
      Object.entries({ 'a picture': [picture], 'a note': [plan], 'a picture and a note': [picture, plan], 'nothing attached': [] })
        .map(([what, attached]) => [`${blank} and ${what}`, words, attached] as const))
    const closings = ['while it answers', 'after ■ of the chat', 'after ■ of the chat and of its row', 'while it is started again']
    const KEY = 'taskchute-plus.ai-chat-recovery.v1'
    const THERE = 'It is still there when you open the chat again.'
    const notices = () => jest.mocked(Notice).mock.calls.map(([text]) => (typeof text === 'string' ? text : ''))
    const inBox = (text: string, ...attachments: (typeof picture | typeof plan)[]) => w.pane!.view['screen']!.composer.restore({ text, attachments })
    const lastPrompt = () => JSON.stringify(w.processes[w.processes.length - 1].prompts.at(-1))
    /** × in one of the ways. Returns what lets a start that was still going on come through. */
    async function closeBy(way: string, write: () => void): Promise<() => Promise<void>> {
      let go = () => undefined as void
      if (way.includes('■')) {
        w.manager!.getConversation(live()!.id)!.stopReply()
        await w.pass(500)
      }
      if (way.includes('row') || way.includes('again')) {
        w.manager!.stopRun(live()!.id)
        await w.pass(500)
      }
      const later = new Promise<void>((resolve) => { go = resolve })
      const host = w.pane!.view['host'] as unknown as { resumeTask(chat: unknown): Promise<unknown> }
      const manager = w.manager! as unknown as { resumeAgentSession(...args: unknown[]): Promise<unknown> }
      const [task, resume] = [host.resumeTask, manager.resumeAgentSession.bind(manager)]
      if (way.includes('again')) {
        host.resumeTask = async (...args) => { await later; return task(...args) }
        manager.resumeAgentSession = async (...args) => { await later; return resume(...args) }
      }
      write()
      await w.pass(200)
      if (way.includes('again')) {
        w.pane!.find('.ai-chat__send')!.click()
        await Promise.resolve()
      }
      jest.mocked(Notice).mockClear()
      await close()
      return async () => {
        go()
        await w.pass(60_000)
        Object.assign(host, { resumeTask: task })
        Object.assign(manager, { resumeAgentSession: resume })
      }
    }

    /** After ■ what waits and what is being written are never joined: each is read by itself, and goes out by itself when the person sends it. */
    const isApart = (way: string) => way !== 'while it answers'
    async function sendApart(id: string, before: readonly string[], words: string, attached: readonly (typeof picture | typeof plan)[]) {
      const [hasPicture, hasNote] = [attached.includes(picture), attached.some(({ kind }) => kind === 'note')]
      expect(sent()).toEqual(before)
      expect(boxOf().text).not.toMatch(/waits|half/u)
      await openRow()
      const mine = [words.trim(), hasNote ? 'Plan' : ''].filter(Boolean).join('\n')
      expect(waiting()).toEqual(['Delivery unconfirmed: sent', 'Not sent: waits', `Not sent: ${mine}`])
      await press(button('Resume conversation'), 'Resume conversation')
      await openRow()
      await press(button('Send now', all('.ai-chat__queued').find((row) => row.textContent?.includes('waits'))), 'Send now')
      await w.pass(1000)
      await answer()
      expect(sent()).toEqual([...before, 'waits'])
      expect(lastPrompt()).not.toContain('Notes/Plan.md')
      const row = () => all('.ai-chat__queued').find((each) => each.textContent?.includes(mine))
      if (copies().length) await openRow()
      if (!hasPicture) await press(row() && button('Send now', row()), 'Send now')
      else {
        // A picture is not kept, so what it was attached to is looked at in the box first, once the copy and the chat are closed.
        expect(row() && button('Send now', row())).toBeUndefined()
        await close()
        await close()
        expect(live()).toBeUndefined()
        await pastRow(id)
        expect(boxOf()).toEqual({ text: words.trim(), attachments: attached.filter(({ kind }) => kind === 'note') })
        await press(w.pane!.find('.ai-chat__send'), 'Send')
      }
      await w.pass(1000)
      await answer()
      expect(sent()).toEqual([...before, 'waits', words.trim()])
      expect(lastPrompt().includes('Notes/Plan.md')).toBe(hasNote)
      await restart()
      expect(JSON.stringify(w['storage'].get(KEY))).not.toMatch(/waits|half|Plan/u)
      expect(sent()).toEqual([...before, 'waits', words.trim()])
    }

    describe.each(some)('%s', (chat) => {
      test.each(closings.flatMap((way) => Object.keys(drafts).flatMap((what) => [[way, what, false], [way, what, true]] as const)))(
        'closed %s, with %s: it is there again, and goes out once when the person sends it (Obsidian again: %s)', async (way, what, isAgain) => {
          await start(chat)
          await say('sent')
          await say('waits')
          const id = session()
          const [words, ...attached] = drafts[what]
          const hasPicture = attached.includes(picture)
          const before = sent()
          const goOn = await closeBy(way, () => inBox(words, ...attached))
          expect(w.pane!.el.textContent).not.toContain('Not saved')
          expect(copies()).toHaveLength(1)
          expect(told()).toBe(hasPicture ? 1 : 0)
          expect(notices().filter((text) => text.endsWith(THERE))).toHaveLength(1)
          await goOn()
          expect(live()).toBeUndefined()
          if (isAgain) await restart()
          jest.mocked(Notice).mockClear()
          await pastRow('past-bot')
          await pastRow(id)
          if (isApart(way)) return sendApart(id, before, words, attached)
          const text = ['waits', words].filter(Boolean).join('\n')
          expect(boxOf().text).toBe(text)
          expect(boxOf().attachments).toEqual(attached.filter(({ kind }) => kind === 'note'))
          expect(told()).toBe(hasPicture ? 1 : 0)
          expect(sent()).toEqual(before)
          ACTIONS.send(w, w.pane!)
          await w.pass(1000)
          await answer()
          expect(sent()).toEqual([...before, text])
          expect(lastPrompt().includes('Notes/Plan.md')).toBe(attached.includes(plan))
          await restart()
          expect(JSON.stringify(w['storage'].get(KEY))).not.toMatch(/waits|half|Plan/u)
          expect(sent()).toEqual([...before, text])
        })

      test.each([[closings[0], false], [closings[0], true], [closings[2], false], [closings[2], true]] as const)('closed %s: the copy shows it as one that waits, with its note, and Send now sends just that (Obsidian again: %s)', async (way, isAgain) => {
        await start(chat)
        await say('sent')
        await say('waits')
        await closeBy(way, () => inBox('half', plan))
        rename('Notes/Plan.md', 'Notes/Renamed.md')
        if (isAgain) await restart()
        await openRow()
        expect(waiting()).toEqual(['Delivery unconfirmed: sent', 'Not sent: waits', 'Not sent: half\nPlan'])
        await press(button('Resume conversation'), 'Resume conversation')
        await openRow()
        const before = sent()
        await press(button('Send now', all('.ai-chat__queued').find((row) => row.textContent?.includes('half'))), 'Send now')
        await answer()
        expect(sent()).toEqual([...before, 'half'])
        expect(lastPrompt()).toContain('Notes/Renamed.md')
        await openRow()
        expect(waiting()).toEqual(['Delivery unconfirmed: sent', 'Not sent: waits'])
      })

      test.each(closings.flatMap((way) => ['throws', 'keeps nothing'].map((how) => [way, how])))(
        'closed %s, and the device %s: it stays open as not saved until all of it is kept', async (way, how) => {
          await start(chat)
          await say('sent')
          await say('waits')
          const id = session()
          const storage = w['storage']
          const set = storage.set.bind(storage)
          let isFull = false
          storage.set = (...args) => {
            if (!isFull || args[0] !== KEY) return set(...args)
            if (how === 'throws') throw new Error('full')
            return storage
          }
          const before = sent()
          const goOn = await closeBy(way, () => { inBox('half', plan); isFull = true })
          await goOn()
          expect(w.pane!.el.textContent).toContain('Not saved')
          expect(notices().filter((text) => text.endsWith(THERE))).toEqual([])
          isFull = false
          await press(button('Retry saving'), 'Retry saving')
          expect(w.pane!.el.textContent).not.toContain('Not saved')
          await restart()
          await pastRow(id)
          if (isApart(way)) return sendApart(id, before, 'half', [plan])
          expect(boxOf()).toMatchObject({ text: 'waits\nhalf', attachments: [plan] })
          expect(sent().filter((text) => text !== 'sent')).toEqual([])
        })

      test.each(closings.flatMap((way) => blanks.map(([what, words, attached]) => [way, what, words, attached] as const)))(
        'closed %s, with %s: what waits and the note are there again, and go out once when the person sends them', async (way, _what, words, attached) => {
          await start(chat)
          await say('sent')
          await say('waits')
          const id = session()
          const before = sent()
          const goOn = await closeBy(way, () => inBox(words, ...attached))
          expect(w.pane!.el.textContent).not.toContain('Not saved')
          expect(copies()).toHaveLength(1)
          expect(told()).toBe(attached.some(({ kind }) => kind === 'image') ? 1 : 0)
          await goOn()
          expect(live()).toBeUndefined()
          await restart()
          await pastRow(id)
          // A blank with a note attached is something that is being written. A blank alone is not.
          if (isApart(way) && attached.some(({ kind }) => kind === 'note')) return sendApart(id, before, '', attached)
          expect(boxOf()).toMatchObject({ text: 'waits', attachments: attached.filter(({ kind }) => kind === 'note') })
          expect(sent()).toEqual(before)
          ACTIONS.send(w, w.pane!)
          await w.pass(1000)
          await answer()
          expect(sent()).toEqual([...before, 'waits'])
          expect(lastPrompt().includes('Notes/Plan.md')).toBe(attached.some(({ kind }) => kind === 'note'))
          await restart()
          expect(JSON.stringify(w['storage'].get(KEY))).not.toMatch(/waits|Plan/u)
          expect(sent()).toEqual([...before, 'waits'])
        })

      test.each(blanks.filter(([, , attached]) => attached.some(({ kind }) => kind === 'note')))(
        'closed once it had answered, with %s: the note is in the box again, and what waits at the next × comes back too', async (_what, words, attached) => {
          await start(chat)
          await say('sent')
          await answer()
          const id = session()
          inBox(words, ...attached)
          await close()
          expect(w.pane!.el.textContent).not.toContain('Not saved')
          await pastRow(id)
          expect(boxOf()).toMatchObject({ text: '', attachments: [plan] })
          await say('again')
          await say('waits')
          await close()
          await pastRow(id)
          expect(boxOf().text).toBe('waits')
          expect(sent().filter((text) => text === 'waits')).toEqual([])
        })

      test.each(closings)('closed %s, and kept with Retry saving: Send now sends what was being written once, also before Obsidian is started again', async (way) => {
        await start(chat)
        await say('sent')
        await say('waits')
        const storage = w['storage']
        const set = storage.set.bind(storage)
        let isFull = false
        storage.set = (...args) => (isFull && args[0] === KEY ? storage : set(...args))
        const goOn = await closeBy(way, () => { inBox('half', plan); isFull = true })
        await goOn()
        isFull = false
        await press(button('Retry saving'), 'Retry saving')
        expect(w.pane!.el.textContent).not.toContain('Not saved')
        await openRow()
        await press(button('Resume conversation'), 'Resume conversation')
        await openRow()
        const before = sent()
        expect(before).not.toContain('half')
        await press(button('Send now', all('.ai-chat__queued').find((row) => row.textContent?.includes('half'))), 'Send now')
        await answer()
        expect(sent()).toEqual([...before, 'half'])
        expect(lastPrompt()).toContain('Notes/Plan.md')
        await restart()
        await openRow()
        expect(waiting()).toEqual(['Delivery unconfirmed: sent', 'Not sent: waits'])
        expect(sent()).toEqual([...before, 'half'])
      })

      test.each(closings)('closed %s with nothing but notes attached: no word of pictures', async (way) => {
        await start(chat)
        await say('sent')
        await put('Read this', plan)
        await closeBy(way, () => inBox('more'))
        expect(w.pane!.el.textContent).not.toContain('Not saved')
        expect(told()).toBe(0)
      })

      test.each([false, true])('nothing of the copy goes out by itself when the chat goes on, its AI is lost and it goes on again (Obsidian again: %s)', async (isAgain) => {
        await start(chat)
        await say('sent')
        await say('waits')
        inBox('half', plan)
        const before = sent()
        await close()
        if (isAgain) await restart()
        await openRow()
        await press(button('Resume conversation'), 'Resume conversation')
        await w.pass(60_000)
        expect(sent()).toEqual(before)
        const { id } = live()!
        w.processes[w.processes.length - 1].die()
        await w.pass(60_000)
        w.pane!.view.openRun(id)
        await w.pass(500)
        await press(button('Continue'), 'Continue')
        await w.pass(60_000)
        expect(sent()).toEqual(before)
        await restart()
        await w.pass(60_000)
        expect(sent()).toEqual(before)
        const kept = JSON.stringify(w['storage'].get(KEY))
        expect(kept.split('half')).toHaveLength(2)
        expect(kept.split('waits')).toHaveLength(2)
      })

      test('a note alone is being written, and nothing that waits may have arrived: it is kept with them', async () => {
        await start(chat)
        await say('sent')
        await say('waits')
        const id = session()
        w.manager!.getConversation(live()!.id)!.stopReply()
        await w.pass(500)
        w.manager!.stopRun(live()!.id)
        await w.pass(500)
        await pressOn('sent', 'Remove')
        inBox('', plan)
        await close()
        await restart()
        await pastRow(id)
        expect(boxOf()).toEqual({ text: '', attachments: [] })
        await openRow()
        expect(waiting()).toEqual(['Not sent: waits', 'Not sent: Plan'])
        expect(sent().filter((text) => text !== 'sent')).toEqual([])
      })

      test('a picture alone was on its way when it was closed: it does not say that it is still there', async () => {
        await start(chat)
        await say('sent')
        await closeBy('after ■ of the chat, while it is started again', () => inBox('', picture))
        expect(w.pane!.el.textContent).not.toContain('Not saved')
        expect(told()).toBe(1)
        expect(notices().filter((text) => text.endsWith(THERE))).toEqual([])
      })

      test('only a picture waits: it does not say that it is still there', async () => {
        await start(chat)
        await say('sent')
        await put('', picture)
        jest.mocked(Notice).mockClear()
        await close()
        expect(w.pane!.el.textContent).not.toContain('Not saved')
        expect(told()).toBe(1)
        expect(notices().filter((text) => text.endsWith(THERE))).toEqual([])
      })

      test('what is read back has no note: the chat stays open as not saved', async () => {
        await start(chat)
        await say('sent')
        inBox('half', plan)
        const manager = w.manager!
        const read = manager.chatRecovery.bind(manager)
        jest.spyOn(manager, 'chatRecovery').mockImplementation((id) => {
          const copy = read(id)
          return copy && { ...copy, rows: copy.rows.map((row) => ({ ...row, notes: undefined })) }
        })
        await close()
        expect(w.pane!.el.textContent).toContain('Not saved')
        await press(button('Retry saving'), 'Retry saving')
        expect(w.pane!.el.textContent).toContain('Not saved')
      })

      test('one that was handed over is unconfirmed whichever way it ends, and one that was not is not sent', async () => {
        const said = () => all('.ai-chat__user-text, .ai-chat__items [class*="notice"]').map(({ textContent }) => textContent)
        const looks: unknown[] = []
        for (const isTurnedOff of [false, true]) {
          while (w.panes.length) w.closePane()
          w.manager?.dispose()
          w = new World()
          w.canRead = true
          await start(chat)
          await say('sent')
          await say('waits')
          await say('next')
          Object.assign(w.processes[w.processes.length - 1], { steering: () => new Promise(() => undefined) })
          w.manager!.getConversation(live()!.id)!['changed']()
          await w.pass(500)
          await press(button('Send now', all('.ai-chat__queued').find((row) => row.textContent?.includes('waits'))), 'Send now')
          const before = sent()
          if (isTurnedOff) w.manager!.dispose()
          await restart()
          const isNew = chat.startsWith('a new chat')
          if (isNew) await openRow()
          else if (!button('Continue')) await press(all('[data-run] .ai-chat__row-self')[0], 'the row of the run')
          const ended = isNew ? waiting() : said()
          await press(button(isNew ? 'Resume conversation' : 'Continue'), 'Continue')
          await w.pass(60_000)
          looks.push({ ended, box: w.pane!.input!.value, sent: sent().slice(before.length) })
        }
        const CONFIRM = 'Delivery unconfirmed. Resending may create a duplicate.'
        expect(looks[0]).toEqual(chat.startsWith('a new chat') ? { ended: ['Delivery unconfirmed: sent', 'Delivery unconfirmed: waits', 'Not sent: next'], box: '', sent: [] } :
          { ended: expect.arrayContaining(['sent', 'waits', CONFIRM, 'next', 'Not sent']) as unknown, box: 'next', sent: ['Continue'] })
        expect(looks[1]).toEqual(looks[0])
      })
    })

    const FIRST = `${KEY}.before`
    const stored = (key: string) => JSON.stringify(w['storage'].get(key) ?? null)
    const times = (text: string, all: string) => all.split(JSON.stringify(text)).length - 1
    const fail = (isNow: (key: string) => boolean) => {
      const storage = w['storage']
      const set = storage.set.bind(storage)
      jest.spyOn(storage, 'set').mockImplementation((...args) => {
        if (isNow(args[0])) throw new Error('full')
        return set(...args)
      })
    }
    /** A new chat is closed before it has a number, and then only its first message is sent, from its copy. */
    async function sendFirst(chat = 'a new chat', row = '', draft = ''): Promise<void> {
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
      if (chat !== 'a new chat of a task') await openNew(chat)
      else {
        const run = await w.manager!.startRun(note, { mode: 'chat' })
        await w.pass(500)
        w.pane!.view.openRun(run.id)
        await w.pass(500)
      }
      await say('first')
      if (row) await say(row)
      if (draft) inBox(draft)
      await w.pass(500)
      await close()
      give()
      await w.pass(60_000)
      await openRow()
      await press(button('Send now'), 'Send now')
      await press(button('Send', w.confirm), 'the confirmation')
      await w.pass(1000)
      expect(sent()).toEqual(['first'])
      w.pane!.view.openRun(live()!.id)
      await w.pass(500)
    }
    /** Each that waits is sent by itself, and nothing goes with it. Obsidian is started again after each. */
    async function sendEach(): Promise<string[]> {
      const went: string[] = []
      while (copies().length) {
        await openRow()
        if (button('Resume conversation')) {
          await press(button('Resume conversation'), 'Resume conversation')
          await w.pass(1000)
          await openRow()
        }
        const row = all('.ai-chat__queued').find((each) => button('Send now', each) ?? button('Resend', each))
        if (!row) break
        const name = button('Send now', row) ? 'Send now' : 'Resend'
        const before = sent().length
        await press(button(name, row), name)
        if (name === 'Resend') await press(button(name, w.confirm), 'the confirmation')
        await w.pass(1000)
        await answer()
        await w.pass(60_000)
        expect(sent()).toHaveLength(before + 1)
        went.push(sent()[before] + (lastPrompt().includes(plan.path) ? ' (note)' : ''))
        await restart()
      }
      return went
    }

    describe('the first message was sent from the copy of a chat that was closed before it had a number, and is not answered yet', () => {
      /** The first message is with the AI, and something is written after it. */
      async function open(words: string, attached: readonly (typeof picture | typeof plan)[]): Promise<void> {
        await sendFirst()
        inBox(words, ...attached)
        await w.pass(500)
      }
      async function closeWith(...written: Parameters<typeof open>): Promise<void> {
        await open(...written)
        await close()
        await w.pass(60_000)
        expect(live()).toBeUndefined()
        expect(sent()).toEqual(['first'])
      }
      const rowOf = (words: string) => ['Not sent: ', words, words && '\n', 'Plan'].join('')
      const written = [['a note', '', [plan]], ['a picture and a note', '', [picture, plan]], ['words and a note', 'half', [plan]],
        ...blanks.filter(([, , attached]) => attached.some(({ kind }) => kind === 'note'))] as const
      const nothing = [['nothing', '', []], ...blanks.filter(([, , attached]) => !attached.length)] as const

      test.each(written)('closed with %s: it is saved at once, with the note', async (_what, words, attached) => {
        await closeWith(words, attached)
        expect(button('Retry saving')).toBeUndefined()
        expect(w.pane!.el.textContent).not.toContain('Not saved')
        expect([times('first', stored(KEY)), times(plan.path, stored(KEY)), times('first', stored(FIRST))]).toEqual([1, 1, 0])
        expect(copies()).toHaveLength(1)
        await openRow()
        await w.pass(60_000)
        expect(waiting()).toEqual(['Delivery unconfirmed: first', rowOf(words.trim())])
        expect(sent()).toEqual(['first'])
      })

      test.each([['a note', ''], ['words and a note', 'half']].flatMap(([what, words]) => [false, true].flatMap((isAgain) =>
        [['first', 'Plan'], ['Plan', 'first']].map((order) => [what, words, isAgain, order] as const))))(
        'saved with %s ("%s", Obsidian was started again: %s): each goes out once for each press (%s)', async (_what, words, isAgain, order) => {
          await closeWith(words, [plan])
          expect(button('Retry saving')).toBeUndefined()
          if (isAgain) await restart()
          const gone = ['first']
          for (const which of order) {
            await openRow()
            if (button('Resume conversation')) await press(button('Resume conversation'), 'Resume conversation')
            await w.pass(1000)
            expect(sent()).toEqual(gone)
            const name = which === 'first' ? 'Resend' : 'Send now'
            await press(button(name, all('.ai-chat__queued').find((row) => row.textContent?.includes(which))), `${name} of ${which}`)
            if (which === 'first') await press(button(name, w.confirm), 'the confirmation')
            await w.pass(1000)
            gone.push(which === 'first' ? 'first' : words)
            expect(sent()).toEqual(gone)
            if (which === 'Plan') expect(lastPrompt()).toContain(plan.path)
            await answer()
            await w.pass(60_000)
            expect(sent()).toEqual(gone)
          }
          await restart()
          expect(copies()).toEqual([])
          await w.pass(60_000)
          expect(sent()).toEqual(gone)
        })

      test.each([['the copy', KEY], ['what is left of the old copy', FIRST]])('%s cannot be written when the chat is stopped: the old copy stays, and the note is on the screen', async (_what, key) => {
        await open('', [plan])
        const { id } = live()!
        let isFull = true
        fail((at) => isFull && at === key)
        await close()
        await w.pass(60_000)
        isFull = false
        expect(times('first', stored(FIRST))).toBe(1)
        expect(w.pane!.el.textContent.includes('Not saved')).toBe(key === KEY)
        expect(w.manager!['closedRuns'].has(id)).toBe(key !== KEY)
        if (key === KEY) {
          expect(stored(KEY)).not.toContain('Plan')
          expect(waiting()).toEqual(['Delivery unconfirmed: first'])
          await press(button('Retry saving'), 'Retry saving')
          expect(w.pane!.el.textContent).not.toContain('Not saved')
        }
        expect([times('first', stored(KEY)), times(plan.path, stored(KEY))]).toEqual([1, 1])
        await restart()
        await w.pass(60_000)
        await openRow()
        expect([copies().length, times('first', stored(FIRST))]).toEqual([1, 0])
        expect(waiting()).toEqual(['Delivery unconfirmed: first', 'Not sent: Plan'])
        expect(sent()).toEqual(['first'])
      })

      test('a chat that goes on is not taken for a closed one', async () => {
        await open('', [])
        const { id } = live()!
        expect(w.manager!['closedRuns'].has(id)).toBe(false)
        await answer()
        await w.pass(60_000)
        expect([live()?.id, w.manager!['closedRuns'].has(id), stored(FIRST)]).toEqual([id, false, '[]'])
        await say('more')
        expect(sent()).toEqual(['first', 'more'])
      })

      test.each(nothing)('closed with %s: it closes', async (_what, words, attached) => {
        await closeWith(words, attached)
        expect(w.pane!.el.textContent).not.toContain('Not saved')
        await restart()
        expect(copies()).toHaveLength(1)
        await openRow()
        expect(waiting()).toEqual(['Delivery unconfirmed: first'])
        expect(sent()).toEqual(['first'])
      })

      const UNSURE = 'Attachments cannot be verified. Review before sending.'

      test.each([false, true])('its copy has a draft, and words are written after it (with a picture: %s): both are kept, and what is said of attachments stays', async (hasPicture) => {
        await sendFirst('a new chat', '', 'later')
        inBox('half', ...(hasPicture ? [picture] : []))
        await w.pass(500)
        await close()
        await w.pass(60_000)
        jest.mocked(Notice).mockClear()
        expect(button('Retry saving')).toBeUndefined()
        expect(w.pane!.el.textContent).not.toContain('Not saved')
        const [copy] = w.manager!.chatRecoveries()
        expect(copy.rows.map(({ text, hasImage }) => [text, hasImage])).toEqual([['first', false], ...(hasPicture ? [['half', true]] : [])])
        // It is not known of the older draft whether something was attached.
        expect([copy.draft, copy.draftHadAttachments]).toEqual([hasPicture ? 'later' : 'later\nhalf', undefined])
        await restart()
        await openRow()
        expect(waiting()).toEqual(['Delivery unconfirmed: first', ...(hasPicture ? ['Not sent: half'] : [])])
        expect(all('.ai-chat__queued').map(({ textContent }) => textContent?.includes(UNSURE))).toEqual(hasPicture ? [false, true] : [false])
        await press(button('Resume conversation'), 'Resume conversation')
        await openRow()
        await press(button('Send draft'), 'Send draft')
        expect(w.confirm?.textContent).toContain('Saved drafts cannot restore attachments.')
        expect(sent()).toEqual(['first'])
      })
    })

    /** One more waits behind it, and the one before is told to go now. */
    const steer = async (answered: () => Promise<unknown>) => {
      await say('behind')
      await say('more')
      Object.assign(w.processes[w.processes.length - 1], { steering: answered })
      w.manager!.getConversation(live()!.id)!['changed']()
      await w.pass(500)
      await press(button('Send now', all('.ai-chat__queued').find((row) => row.textContent?.includes('behind'))), 'Send now')
      await w.pass(500)
    }

    describe.each(['a new chat of a project', 'a new chat of a task'])('%s: its first message was sent from its copy and is not answered yet, and it is closed', (chat) => {
      const FULL = `behind ${'and more '.repeat(60)}\nthe last line`
      const sendWith = async (...attached: (typeof picture | typeof plan)[]) => {
        inBox('behind', ...attached)
        await w.pass(500)
        ACTIONS.send(w, w.pane!)
        await w.pass(500)
      }
      const waits: Record<string, { rows: string[]; goes?: string[]; make: () => Promise<void> }> = {
        'one message': { rows: ['Not sent: behind'], make: () => say('behind') },
        'three messages': { rows: ['Not sent: behind', 'Not sent: more', 'Not sent: last'], make: async () => { for (const text of ['behind', 'more', 'last']) await say(text) } },
        'the same words as the first': { rows: ['Not sent: first'], make: () => say('first') },
        'a message with a note': { rows: ['Not sent: behind\nPlan'], goes: ['behind (note)'], make: () => sendWith(plan) },
        'a message with a picture': { rows: ['Not sent: behind'], goes: [], make: () => sendWith(picture) },
        'one that may have arrived, and one more': { rows: ['Delivery unconfirmed: behind', 'Not sent: more'], make: () => steer(() => new Promise(() => undefined)) },
        'one that the AI refused, and one more': { rows: ['Not sent: behind', 'Not sent: more'], make: () => steer(() => Promise.reject(new AcpRequestError(-32603, 'Overloaded'))) },
      }
      const isOver = async () => {
        await close()
        await w.pass(60_000)
        expect(live()).toBeUndefined()
        expect(sent()).toEqual(['first'])
      }

      test.each(Object.keys(waits).flatMap((what) => [false, true].map((isStopped) => [what, isStopped] as const)))(
        '%s waits (■ of the chat was pressed: %s): it is in the copy in its order, and goes out once for each press', async (what, isStopped) => {
          const { rows, goes, make } = waits[what]
          await sendFirst(chat, 'next', 'later')
          await make()
          if (isStopped) {
            w.manager!.getConversation(live()!.id)!.stopReply()
            await w.pass(500)
          }
          await isOver()
          expect(button('Retry saving')).toBeUndefined()
          expect(w.pane!.el.textContent).not.toContain('Not saved')
          await restart()
          await openRow()
          await w.pass(60_000)
          expect(waiting()).toEqual(['Delivery unconfirmed: first', 'Not sent: next', ...rows])
          expect(w.pane!.input?.value).toBe('later')
          expect(sent()).toEqual(['first'])
          expect(await sendEach()).toEqual(['first', 'next', ...(goes ?? rows.map((row) => row.replace(/^.*?: /, '')))])
          expect(sent()).not.toContain('Do the thing')
        })

      test.each([['a note', '', [plan]], ['words and a note', 'half', [plan]], ['words', 'half', []], ['a picture and words', 'half', [picture]]] as const)(
        '%s was written: it is after the rest, and nothing goes out by itself', async (_what, words, attached) => {
          await sendFirst(chat, 'next', 'later')
          await say('behind')
          inBox(words, ...attached)
          await w.pass(500)
          await isOver()
          expect(button('Retry saving')).toBeUndefined()
          expect(w.pane!.el.textContent).not.toContain('Not saved')
          await restart()
          await openRow()
          await w.pass(60_000)
          expect(waiting()).toEqual(['Delivery unconfirmed: first', 'Not sent: next', 'Not sent: behind',
            ...(attached.length ? [`Not sent: ${[words, attached[0] === plan ? 'Plan' : ''].filter(Boolean).join('\n')}`] : [])])
          expect(w.pane!.input?.value).toBe(attached.length ? 'later' : 'later\nhalf')
          expect(sent()).toEqual(['first'])
        })

      test.each(['the plugin is turned off and on', 'only the first is sent again', 'the chat is gone on with from its own row'])(
        'what waited is in one place, and %s: the rest is not sent', async (what) => {
          await sendFirst(chat, 'next', 'later')
          await say('behind')
          const { id } = live()!
          await isOver()
          expect(button('Retry saving')).toBeUndefined()
          expect(w.manager!.getConversation(id)?.queue ?? []).toEqual([])
          expect(times('behind', stored(KEY))).toBe(1)
          if (what.startsWith('the plugin')) await offAndOn()
          else if (what.startsWith('only')) {
            await openRow()
            await press(button('Resume conversation'), 'Resume conversation')
            await w.pass(1000)
            await openRow()
            await press(button('Resend'), 'Resend')
            await press(button('Resend', w.confirm), 'the confirmation')
            await w.pass(1000)
            await answer()
          } else {
            await pastRow(w.manager!.getChatThreads()!.list().find(({ sessionId }) => sessionId.startsWith('new-'))!.sessionId)
            expect(w.pane!.input?.value).toBe('next\nbehind')
          }
          await w.pass(600_000)
          expect(sent()).toEqual(what.startsWith('only') ? ['first', 'first'] : ['first'])
        })

      test.each([['the copy', KEY], ['what is left of the old copy', FIRST]])('%s cannot be written, and Obsidian is started again: the copy of another chat is in the list, and nothing is sent', async (what, key) => {
        await sendFirst(chat, 'next', 'later')
        const first = w['storage'].get(FIRST) as { owner: Record<string, unknown> }[]
        const [{ owner }] = first
        const row = { id: 'other', attempt: 1, evidence: 'notDelivered', intent: 'closed', text: 'of another chat', hasImage: false, ...(owner.taskPath ? { taskPrompt: false } : {}) }
        w['storage'].set(FIRST, [...first, { owner: { ...owner, runId: 'other', tabId: '11111111-1111-4111-8111-111111111111' }, revision: 1, rows: [row], unissued: true }])
        let isFull = true
        fail((at) => isFull && at === key)
        await isOver()
        isFull = false
        const before = [stored(FIRST), stored(KEY)]
        // What is left of the old copy goes once the new one is there, and that of the other chat stays.
        if (what !== 'the copy') before[0] = JSON.stringify((w['storage'].get(FIRST) as { owner: { runId: string } }[]).filter(({ owner: { runId } }) => runId === 'other'))
        expect([times('first', stored(FIRST)), times('first', before[1])]).toEqual([1, what === 'the copy' ? 0 : 1])
        await restart()
        const shown: string[][] = []
        for (const { dataset } of copies()) {
          await press(w.pane!.find(`[data-run="${dataset.run}"] .ai-chat__row-self`), 'the row')
          shown.push(waiting())
        }
        // One that has no other copy is itself in the list.
        expect(shown.sort()).toEqual([['Delivery unconfirmed: first', 'Not sent: next'], ['Not sent: of another chat']])
        await w.pass(600_000)
        if (what === 'the copy') {
          // It goes on with its chat, whole and in one place. That of the other chat stays.
          expect([times('first', stored(FIRST)), times('next', stored(FIRST)), times('of another chat', stored(FIRST))]).toEqual([0, 0, 1])
          expect([times('first', stored(KEY)), times('next', stored(KEY)), times('of another chat', stored(KEY))]).toEqual([1, 1, 0])
        } else expect([stored(FIRST), stored(KEY)]).toEqual(before)
        expect(sent()).toEqual(['first'])
      })

      test.each([['the copy', KEY], ['what is left of the old copy', FIRST]])('%s cannot be written: what waited is on the screen as a whole, and is never in two copies', async (what, key) => {
        await sendFirst(chat, 'next', 'later')
        inBox(FULL)
        ACTIONS.send(w, w.pane!)
        await w.pass(500)
        let isFull = true
        fail((at) => isFull && at === key)
        await isOver()
        isFull = false
        expect(times('first', stored(FIRST))).toBe(1)
        expect(w.pane!.el.textContent.includes('Not saved')).toBe(what === 'the copy')
        expect([times(FULL, stored(KEY)), times(FULL, stored(FIRST))]).toEqual([what === 'the copy' ? 0 : 1, 0])
        if (what === 'the copy') {
          expect(all('.ai-chat__queued-text').map(({ textContent }) => textContent)).toEqual(['first', FULL])
          await press(button('Retry saving'), 'Retry saving')
          expect(w.pane!.el.textContent).not.toContain('Not saved')
        }
        await restart()
        await w.pass(600_000)
        expect(copies()).toHaveLength(1)
        await openRow()
        expect(all('.ai-chat__queued-text').map(({ textContent }) => textContent)).toEqual(['first', 'next', FULL])
        expect(w.pane!.input?.value).toBe('later')
        expect([times(FULL, stored(KEY)), times('first', stored(FIRST))]).toEqual([1, 0])
        expect(sent()).toEqual(['first'])
      })
    })

    describe.each(['a new chat', 'a new chat of a task'])('%s: its first message was sent from its copy and stopped, and the chat goes on before it is closed', (chat) => {
      const conversation = () => w.manager!.getConversation(live()!.id)!
      const stop = async () => {
        conversation().stopReply()
        await w.pass(500)
      }
      const sendAgain = async () => {
        await press(button('Resend', all('.ai-chat__queued').find((row) => row.textContent?.includes('first'))), 'Resend')
        await press(button('Resend', w.confirm), 'the confirmation')
        await w.pass(1000)
      }
      /** It is closed, saved again if it has to be, and Obsidian is started again. What is in its copy then: */
      async function kept(): Promise<string[]> {
        const before = sent()
        await close()
        await w.pass(60_000)
        if (button('Retry saving')) await press(button('Retry saving'), 'Retry saving')
        expect(w.pane!.el.textContent).not.toContain('Not saved')
        await restart()
        expect(copies()).toHaveLength(1)
        await openRow()
        await w.pass(60_000)
        expect(sent()).toEqual(before)
        expect(stored(FIRST)).toBe('[]')
        return waiting()
      }

      test('the next message is answered: it is not in the copy, and does not go out again', async () => {
        await sendFirst(chat, 'next')
        await stop()
        await say('more')
        await answer()
        await w.pass(60_000)
        await say('last')
        await say('behind')
        expect(await kept()).toEqual(['Delivery unconfirmed: first', 'Not sent: next', 'Delivery unconfirmed: last', 'Not sent: behind'])
        expect(['first', 'next', 'more', 'last', 'behind'].map((text) => times(text, stored(KEY)))).toEqual([1, 1, 0, 1, 1])
        expect(await sendEach()).toEqual(['first', 'next', 'last', 'behind'])
        expect(sent()).toEqual(['first', 'more', 'last', 'first', 'next', 'last', 'behind'])
      })

      test.each([1, 2])('the first is sent again in the chat %s time(s), and one waits: what waits is in the copy, and each goes out once for each press', async (again) => {
        const gone = Array.from({ length: again + 1 }, () => 'first')
        await sendFirst(chat, 'next', 'later')
        for (let n = 0; n < again; n++) {
          await stop()
          await sendAgain()
        }
        await say('behind')
        expect(await kept()).toEqual(['Delivery unconfirmed: first', 'Not sent: next', 'Not sent: behind'])
        expect(['first', 'next', 'behind'].map((text) => times(text, stored(KEY)))).toEqual([1, 1, 1])
        expect(w.pane!.input?.value).toBe('later')
        expect(await sendEach()).toEqual(['first', 'next', 'behind'])
        expect(sent()).toEqual([...gone, 'first', 'next', 'behind'])
      })

      test('the first is sent again in the chat and answered: it is in no copy, and what is written then is', async () => {
        await sendFirst(chat, 'next')
        await stop()
        await sendAgain()
        await answer()
        await w.pass(60_000)
        inBox('half', plan)
        await w.pass(500)
        expect(await kept()).toEqual(['Not sent: next', 'Not sent: half\nPlan'])
        expect(['first', 'next', 'half'].map((text) => times(text, stored(KEY)))).toEqual([0, 1, 1])
        expect(await sendEach()).toEqual(['next', 'half (note)'])
        expect(sent()).toEqual(['first', 'first', 'next', 'half'])
      })

      test.each([1, 2])('the first is sent again in the chat %s time(s), and nothing else is there: it closes as one that was sent once', async (again) => {
        await sendFirst(chat)
        for (let n = 0; n < again; n++) {
          await stop()
          await sendAgain()
        }
        await close()
        await w.pass(60_000)
        expect(button('Retry saving')).toBeUndefined()
        expect(w.pane!.el.textContent).not.toContain('Not saved')
        await restart()
        await openRow()
        await w.pass(60_000)
        expect(waiting()).toEqual(['Delivery unconfirmed: first'])
        expect([times('first', stored(KEY)), sent().length]).toEqual([1, again + 1])
      })

      test('the first is sent again in the chat, and what is left of the old copy cannot be written: the new copy has it all', async () => {
        await sendFirst(chat, 'next')
        await stop()
        await sendAgain()
        await say('behind')
        let isFull = true
        fail((at) => isFull && at === FIRST)
        await close()
        await w.pass(60_000)
        isFull = false
        expect(w.pane!.el.textContent).not.toContain('Not saved')
        expect(['first', 'next', 'behind'].map((text) => times(text, stored(KEY)))).toEqual([1, 1, 1])
        await w.pass(600_000)
        expect(sent()).toEqual(['first', 'first'])
        expect(copies()).toHaveLength(1)
        await restart()
        await w.pass(600_000)
        expect([copies().length, times('first', stored(FIRST))]).toEqual([1, 0])
        await openRow()
        expect(waiting()).toEqual(['Delivery unconfirmed: first', 'Not sent: next', 'Not sent: behind'])
        await w.pass(600_000)
        expect(sent()).toEqual(['first', 'first'])
      })

      test.each([false, true])('the AI asked to sign in for the first, and it is sent after that (answered: %s): what is there is in the copy, and each goes out once for each press', async (isAnswered) => {
        await sendFirst(chat, 'next')
        const agent = w.processes[w.processes.length - 1]
        agent.auth = 'unauthenticated'
        agent.fail(new AcpAuthRequiredError('', []))
        await w.pass(1000)
        agent.auth = 'authenticated'
        await press(button('Check again'), 'Check again')
        await w.pass(5000)
        expect(sent()).toEqual(['first'])
        await press(button('Send now', all('.ai-chat__queued').find((row) => row.textContent?.includes('first'))), 'Send now')
        await w.pass(1000)
        expect(sent()).toEqual(['first', 'first'])
        if (isAnswered) {
          await answer()
          await w.pass(60_000)
          await say('more')
        }
        await say('behind')
        const rows = isAnswered ? ['next', 'more', 'behind'] : ['first', 'next', 'behind']
        const before = sent()
        expect((await kept()).map((row) => row.replace(/^.*?: /, ''))).toEqual(rows)
        expect(rows.map((text) => times(text, stored(KEY)))).toEqual([1, 1, 1])
        expect(await sendEach()).toEqual(rows)
        expect(sent()).toEqual([...before, ...rows])
      })
    })

    describe.each(['a new chat of a project', 'a new chat of a task'])('%s: its first message was sent from its copy and is answered, and Obsidian is closed without ×', (chat) => {
      const agent = () => w.processes[w.processes.length - 1]
      const signIn = async () => {
        agent().auth = 'unauthenticated'
        agent().fail(new AcpAuthRequiredError('', []))
        await w.pass(1000)
        agent().auth = 'authenticated'
        await press(button('Check again'), 'Check again')
        await w.pass(5000)
        // After the second time it goes out by itself: its AI had refused it.
        const row = all('.ai-chat__queued').find((each) => each.textContent?.includes('first'))
        if (row) await press(button('Send now', row), 'Send now')
        await w.pass(1000)
      }
      const fall = async () => {
        agent().die()
        await w.pass(5000)
        await press(button('Continue'), 'Continue')
        await w.pass(5000)
      }
      const reply = async () => {
        await answer()
        await w.pass(60_000)
      }

      test.each([
        ['its AI asked to sign in once', 1, 0],
        ['its AI asked to sign in twice', 2, 0],
        ['its AI ended once and was gone on with', 0, 1],
        ['its AI ended twice and was gone on with', 0, 2],
      ])('%s: the rest of the copy is in the list, and goes out once for each press', async (_, signIns, falls) => {
        await sendFirst(chat, 'next', 'later')
        for (let n = 0; n < signIns; n++) await signIn()
        await reply()
        for (let n = 0; n < falls; n++) await fall()
        const before = Array.from({ length: signIns + 1 }, () => 'first')
        expect(sent()).toEqual(before)

        for (let n = 0; n < 2; n++) {
          await restart()
          await w.pass(60_000)
          expect(copies()).toHaveLength(1)
        }
        await openRow()
        await w.pass(60_000)
        expect(seen()).toEqual({ rows: ['Not sent: next'], written: 'later' })
        expect(sent()).toEqual(before)
        expect(await sendEach()).toEqual(['next'])
        expect(sent()).toEqual([...before, 'next'])
        expect(times('next', stored(KEY))).toBe(0)
      })

      // Signing in gave the chat a new number. The row of the number that was refused stays in the list.
      const reached = (text: string) => w.processes.flatMap(({ session, messages }) => messages.filter((each) => each.split('\n').includes(text)).map(() => session?.id))
      const openPast = async (id: string) => {
        await pastRow(id)
        await w.pass(1000)
      }
      const signedIn = async () => {
        await sendFirst(chat, 'next', '')
        await signIn()
        await reply()
        await restart()
        await w.pass(60_000)
        expect(copies()).toHaveLength(1)
      }

      test('the row of the number that was refused is opened first: what waits stays in the copy, and goes once to the chat it was written in', async () => {
        await signedIn()
        await openPast('new-2')
        expect(w.pane!.input?.value).toBe('')
        expect(copies()).toHaveLength(1)
        expect(times('next', stored(KEY))).toBe(1)

        await openRow()
        await w.pass(1000)
        expect(reached('next')).toEqual([])
        expect(await sendEach()).toEqual(['next'])
        expect(reached('next')).toEqual(['new-3'])
      })

      test('the copy is opened, then the row of the number that was refused: what waits stays in the copy, and goes once to the chat it was written in', async () => {
        await signedIn()
        await openRow()
        await w.pass(1000)
        expect(waiting()).toEqual(['Not sent: next'])
        await openPast('new-2')
        expect(w.pane!.input?.value).toBe('')
        expect(times('next', stored(KEY))).toBe(1)

        await openPast('new-3')
        await openRow()
        await w.pass(1000)
        expect(await sendEach()).toEqual(['next'])
        expect(reached('next')).toEqual(['new-3'])
        expect(times('next', stored(KEY))).toBe(0)
      })

      if (chat === 'a new chat of a project') test('the chat with the number that was refused is gone on with and closed: what waits there is not shown in the other, and goes once from its own row', async () => {
        await signedIn()
        await openPast('new-3')
        await say('next')
        await reply()
        await restart()
        await w.pass(60_000)
        await openPast('new-2')
        await say('mine')
        await say('mine2')
        await close()
        await w.pass(60_000)
        await restart()
        await w.pass(60_000)

        await openPast('new-3')
        expect(w.pane!.input?.value).toBe('')
        expect(reached('mine2')).toEqual([])
        for (const at of copies().keys()) {
          await press(copies()[at].querySelector<HTMLElement>('.ai-chat__row-self'), 'a copy')
          await w.pass(1000)
          if (waiting().includes('Not sent: mine2')) break
        }
        const row = () => all('.ai-chat__queued').find((each) => each.textContent?.includes('mine2'))
        const own = copies().find((each) => each.querySelector('.is-active'))
        await press(button('Resume conversation'), 'Resume conversation')
        await w.pass(1000)
        if (!button('Send now', row())) await press(own?.querySelector<HTMLElement>('.ai-chat__row-self'), 'the copy again')
        await press(button('Send now', row()), 'Send now')
        await w.pass(5000)
        expect(reached('mine2')).toEqual(['new-2'])
      })
    })

    test('a chat of a task was closed before the answer to its first message, and ▶ is pressed: the task asks once, and what is in the copy goes out by itself', async () => {
      await sendFirst('a new chat of a task', 'next', 'later')
      await say('behind')
      await close()
      await w.pass(60_000)
      expect(button('Retry saving')).toBeUndefined()
      await w.manager!.startRun(note, { mode: 'chat' })
      await w.pass(1000)
      await answer()
      await w.pass(600_000)
      expect(sent()).toEqual(['first', 'Do the thing'])
      await restart()
      expect(await sendEach()).toEqual(['first', 'next', 'behind'])
      expect(sent()).toEqual(['first', 'Do the thing', 'first', 'next', 'behind'])
    })

    describe.each(['a new chat', 'a new chat of a task'])('%s: its first message was sent from its copy and is answered, and the rest is still in the copy', (chat) => {
      const isTask = chat !== 'a new chat'
      const written = { 'words and a note': ['half', plan], 'a note': ['', plan], 'words': ['half'], 'words and a picture': ['half', picture], 'nothing': [''] } as
        Record<string, [string, ...(typeof picture | typeof plan)[]]>
      const closings: Record<string, { rows: string[]; make(): Promise<void> | void }> = {
        'with nothing on its way': { rows: [], make: () => undefined },
        'while the next is answered': { rows: ['more'], make: () => say('more') },
        'while the next is answered and one waits': { rows: ['more', 'behind'], make: async () => { await say('more'); await say('behind') } },
        'after ■ of the chat': { rows: ['more', 'behind'], make: async () => {
          await say('more')
          await say('behind')
          w.manager!.getConversation(live()!.id)!.stopReply()
          await w.pass(500)
        } },
        'after ■ of its row': { rows: ['more', 'behind'], make: async () => {
          await say('more')
          await say('behind')
          w.manager!.stopRun(live()!.id)
          await w.pass(500)
        } },
      }
      async function open(row = 'next', draft = 'later'): Promise<string> {
        await sendFirst(chat, row, draft)
        await answer()
        await w.pass(60_000)
        return live()!.id
      }
      const texts = (rows: string[]) => ['next', ...rows].map((text) => `${text === 'more' ? 'Delivery unconfirmed' : 'Not sent'}: ${text}`)

      test.each(Object.keys(closings).flatMap((way) => Object.keys(written).map((what) => [way, what])))('closed %s, with %s: all of it is in one copy, and each goes out once', async (way, what) => {
        const [words, ...attached] = written[what]
        const { rows, make } = closings[way]
        const hasNote = attached.includes(plan)
        const hasPicture = attached.includes(picture)
        await open()
        await make()
        inBox(words, ...attached)
        await w.pass(500)
        jest.mocked(Notice).mockClear()
        const before = sent()
        await close()
        await w.pass(60_000)
        expect(w.pane!.el.textContent).not.toContain('Not saved')
        expect(live()).toBeUndefined()
        expect(told()).toBe(hasPicture ? 1 : 0)
        await restart()
        expect(copies()).toHaveLength(1)
        await openRow()
        expect(waiting()).toEqual([...texts(rows), ...(attached.length ? [`Not sent: ${[words, hasNote && 'Plan'].filter(Boolean).join('\n')}`] : [])])
        expect(w.pane!.input?.value).toBe(words && !attached.length ? `later\n${words}` : 'later')
        const [copy] = w.manager!.chatRecoveries()
        expect(copy.draftHadAttachments).toBeUndefined()
        expect(all('.ai-chat__queued').filter(({ textContent }) => textContent?.includes('Attachments cannot be verified'))).toHaveLength(hasPicture ? 1 : 0)
        expect(sent()).toEqual(before)
        expect(await sendEach()).toEqual(['next', ...rows, ...(hasNote ? [`${words} (note)`] : [])])
      })

      test.each([['next', ''], ['', 'later'], ['', '']])('its copy has the row "%s" and the draft "%s": what is written later is beside it', async (row, draft) => {
        await open(row, draft)
        await say('more')
        inBox('half')
        await w.pass(500)
        await close()
        await w.pass(60_000)
        expect(w.pane!.el.textContent).not.toContain('Not saved')
        await restart()
        await openRow()
        expect(waiting()).toEqual([...(row ? ['Not sent: next'] : []), 'Delivery unconfirmed: more'])
        expect(w.pane!.input?.value).toBe([draft, 'half'].filter(Boolean).join('\n'))
        expect(sent()).toEqual(['first', 'more'])
      })

      type Entry = { owner: Record<string, unknown>; revision: number; rows: object[] }
      const entries = () => w['storage'].get(KEY) as Entry[]
      const own = (id: string) => entries().find(({ owner }) => owner.runId === id)!
      const wrongs: [string, Record<string, unknown>][] = [
        ['of another task', { taskPath: 'Tasks/Other.md', taskId: '00000000-0000-4000-8000-000000000002' }],
        ['of another project', { project: 'Projects/Other.md' }],
        ['of another AI', { host: 'codex' }],
        ['of a Bot', { surface: 'bot', bot: 'Coach', taskPath: undefined, taskId: undefined }],
      ]

      /** The rows of a chat without a task do not say whether they are what the task asked for. */
      const ownedBy = (each: Entry, owner: Record<string, unknown>): Entry => {
        const all = { ...each.owner, ...owner }
        return { ...each, owner: all, rows: each.rows.map((row) => ({ ...row, taskPrompt: all.taskPath ? false : undefined })) }
      }

      test('copies of other chats stay as they are', async () => {
        const id = await open()
        const others = wrongs.map(([, owner], i) => ownedBy(own(id), { ...owner, runId: `other-${i}`, tabId: `other-${i}` }))
        w['storage'].set(KEY, [...others, ...entries()])
        await say('more')
        inBox('half', plan)
        await w.pass(500)
        await close()
        await w.pass(60_000)
        expect(w.pane!.el.textContent).not.toContain('Not saved')
        expect(entries().filter(({ owner }) => owner.runId !== id)).toEqual(JSON.parse(JSON.stringify(others)))
        expect(own(id).revision).toBe(2)
        expect(times('more', stored(KEY))).toBe(1)
      })

      test.each(wrongs)('a copy with its number that is %s is neither read nor written over', async (_what, owner) => {
        const id = await open()
        await say('more')
        inBox('half', plan)
        await w.pass(500)
        w['storage'].set(KEY, entries().map((each) => ownedBy(each, owner)))
        expect(w.manager!['deps'].sessionState!.readClosed!()).toHaveLength(1)
        const before = stored(KEY)
        await close()
        await w.pass(60_000)
        expect(w.pane!.el.textContent).toContain('Not saved')
        if (button('Retry saving')) await press(button('Retry saving'), 'Retry saving')
        expect(w.pane!.el.textContent).toContain('Not saved')
        expect(stored(KEY)).toBe(before)
        expect(own(id).revision).toBe(1)
        expect(sent()).toEqual(['first', 'more'])
      })

      if (isTask) {
        test.each([[false, false], [true, false], [true, true]])('the note of its task is renamed before it is closed, or after (%s, and back: %s): all of it is in its copy', async (isBefore, isBack) => {
          await open()
          await say('more')
          inBox('half', plan)
          await w.pass(500)
          const go = () => { rename(TASK, 'Tasks/Renamed.md'); if (isBack) rename('Tasks/Renamed.md', TASK) }
          if (isBefore) go()
          await close()
          await w.pass(60_000)
          if (!isBefore) go()
          expect(w.pane!.el.textContent).not.toContain('Not saved')
          await restart()
          expect(copies()).toHaveLength(1)
          await openRow()
          expect(waiting()).toEqual([...texts(['more']), 'Not sent: half\nPlan'])
          expect(entries().map(({ owner }) => owner.taskPath)).toEqual([isBack ? TASK : 'Tasks/Renamed.md'])
        })

        test('the note of its task is gone when it is closed: the copy stays as it was, and what was written is on the screen until the note is back', async () => {
          await open()
          await say('more')
          inBox('half', plan)
          await w.pass(500)
          const before = stored(KEY)
          notes = []
          await close()
          await w.pass(60_000)
          expect(w.pane!.el.textContent).toContain('Not saved')
          expect(stored(KEY)).toBe(before)

          notes = [note]
          await press(button('Retry saving'), 'Retry saving')
          expect(w.pane!.el.textContent).not.toContain('Not saved')
          await restart()
          await openRow()
          expect(waiting()).toEqual([...texts(['more']), 'Not sent: half\nPlan'])
          expect(w.pane!.input?.value).toBe('later')
          expect(sent()).toEqual(['first', 'more'])
        })
      }

      test.each(['while it asks to stop', 'while it is stopped'])('the reply comes %s: what is answered does not come back, and the rest stays', async (when) => {
        await open()
        await say('more')
        inBox('half', plan)
        await w.pass(500)
        if (when === 'while it asks to stop') {
          await press(w.pane!.tabs.find(({ id }) => id === w.pane!.shown)?.close, '×')
          ACTIONS.reply(w)
          await w.pass(500)
          await press(button('Stop and close', w.confirm), 'the confirmation')
        } else {
          const host = w.pane!.view['host']
          const stop = host.stop.bind(host)
          let kept = 0
          host.stop = async (...args) => {
            kept = times('more', stored(KEY))
            ACTIONS.reply(w)
            await Promise.resolve()
            return stop(...args)
          }
          await close()
          expect(kept).toBe(1)
        }
        await w.pass(60_000)
        expect(w.pane!.el.textContent).not.toContain('Not saved')
        expect(times('more', stored(KEY))).toBe(0)
        await restart()
        await openRow()
        expect(waiting()).toEqual(['Not sent: next', 'Not sent: half\nPlan'])
        expect(w.pane!.input?.value).toBe('later')
        expect(sent()).toEqual(['first', 'more'])
        expect(await sendEach()).toEqual(['next', 'half (note)'])
      })

      test.each(['words and a note', 'words'])('it cannot be saved at first, and × and Retry saving are pressed again and again (%s): each is in the copy once', async (what) => {
        const [words, ...attached] = written[what]
        await open()
        await say('more')
        await say('behind')
        inBox(words, ...attached)
        await w.pass(500)
        let isFull = true
        fail((key) => isFull && key === KEY)
        await close()
        for (let i = 0; i < 3; i++) {
          button('Retry saving')?.click()
          button('Retry saving')?.click()
          await closeAndKeep()
          expect(w.pane!.el.textContent).toContain('Not saved')
        }
        isFull = false
        const retry = button('Retry saving')!
        const x = w.pane!.tabs.find(({ id }) => id === w.pane!.shown)?.close
        for (const each of [retry, retry, x, retry]) each?.click()
        await w.pass(60_000)
        expect(w.pane!.el.textContent).not.toContain('Not saved')
        const rows = attached.length ? ['next', 'more', 'behind', words] : ['next', 'more', 'behind']
        const copy = w.manager!.chatRecoveries().map(({ rows, draft }) => [rows.map(({ text }) => text).filter((text) => text !== 'Do the thing'), draft])
        expect(copy).toEqual([[rows, attached.length ? 'later' : `later\n${words}`]])
        expect(sent()).toEqual(['first', 'more'])
        await restart()
        expect(await sendEach()).toEqual(rows.map((text) => (text === words ? `${text} (note)` : text)))
      })
    })

    describe.each(['a new chat of a project', 'a new chat of a task'])('%s has no number from its AI yet', (chat) => {
      let give: () => void
      /** Two wait for the number, and the third is being written. */
      async function open(text: string, ...attachments: (typeof picture | typeof plan)[]): Promise<void> {
        request = '## Prompt\nDo the thing'
        share()
        await openRight()
        const later = new Promise<void>((resolve) => { give = resolve })
        const { newSession } = FakeAcpClient.prototype
        jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementation(async function (this: FakeAcpClient) {
          await later
          return newSession.call(this)
        })
        if (chat !== 'a new chat of a task') await openNew(chat)
        else {
          const run = await w.manager!.startRun(note, { mode: 'chat' })
          await w.pass(500)
          w.pane!.view.openRun(run.id)
          await w.pass(500)
        }
        await say('first')
        await say('next')
        inBox(text, ...attachments)
        await w.pass(500)
        jest.mocked(Notice).mockClear()
      }

      test.each(Object.keys(drafts).flatMap((what) => [[what, false], [what, true]] as const))(
        'closed with %s: it is there once, in the order it was written, and nothing goes out by itself (the number comes later: %s)', async (what, isLate) => {
          const [words, ...attached] = drafts[what]
          const hasNote = attached.includes(plan)
          await open(words, ...attached)
          await close()
          expect(w.pane!.el.textContent).not.toContain('Not saved')
          expect(told()).toBe(attached.includes(picture) ? 1 : 0)
          expect(notices().filter((text) => text.endsWith(THERE))).toHaveLength(1)
          if (isLate) give()
          await w.pass(60_000)
          expect(live()).toBeUndefined()
          expect(copies()).toHaveLength(1)
          expect(w.pane!.input?.value ?? '').toBe('')
          const look = async () => {
            await openRow()
            await w.pass(60_000)
            expect(waiting()).toEqual(['Not sent: first', 'Not sent: next', ...(hasNote ? [`Not sent: ${[words, 'Plan'].filter(Boolean).join('\n')}`] : [])])
            expect(w.pane!.input?.value ?? '').toBe(hasNote ? '' : words)
          }
          await look()
          rename('Notes/Plan.md', 'Notes/Renamed.md')
          await restart()
          await look()
          expect(sent()).toEqual([])
          expect(JSON.stringify(w['storage'].get(FIRST)).includes('Notes/Renamed.md')).toBe(hasNote)
        })

      test.each(blanks)('closed with %s: what waits and the note are there once, and nothing goes out by itself', async (_what, words, attached) => {
        await open(words, ...attached)
        await close()
        expect(w.pane!.el.textContent).not.toContain('Not saved')
        expect(told()).toBe(attached.some(({ kind }) => kind === 'image') ? 1 : 0)
        give()
        await restart()
        expect(copies()).toHaveLength(1)
        await openRow()
        await w.pass(60_000)
        expect(waiting()).toEqual(['Not sent: first', 'Not sent: next', ...(attached.some(({ kind }) => kind === 'note') ? ['Not sent: Plan'] : [])])
        expect(sent()).toEqual([])
      })

      test.each([[0, 1, 2], [2, 0, 1]])('each goes out once, when the person sends it: %s, %s, %s', async (...order) => {
        await open('half', plan)
        await close()
        give()
        await restart()
        const words = ['first', 'next', 'half']
        const gone: string[] = []
        for (const which of order) {
          await openRow()
          if (button('Resume conversation')) {
            await press(button('Resume conversation'), 'Resume conversation')
            await openRow()
          }
          await press(button('Send now', all('.ai-chat__queued').find((row) => row.textContent?.includes(words[which]))), `Send now of ${words[which]}`)
          if (w.confirm) await press(button('Send', w.confirm), 'the confirmation')
          await w.pass(1000)
          gone.push(words[which])
          expect(sent()).toEqual(gone)
          if (words[which] === 'half') expect(lastPrompt()).toContain('Notes/Plan.md')
          await answer()
          await w.pass(60_000)
          expect(sent()).toEqual(gone)
          await restart()
        }
        expect(copies()).toEqual([])
        expect(JSON.stringify([w['storage'].get(FIRST), w['storage'].get(KEY)])).not.toMatch(/half|Plan/u)
      })

      test.each(['long before', 'just before', 'just after'])('the number comes %s × is confirmed: each is in one place, and only the first can have gone to its AI', async (when) => {
        await open('half', plan)
        const { tabs, shown } = w.pane!
        await press(tabs.find(({ id }) => id === shown)?.close, '×')
        const stop = button('Stop and close', w.confirm)!
        if (when !== 'just after') give()
        if (when === 'long before') await w.pass(500)
        stop.click()
        if (when === 'just after') give()
        await w.pass(60_000)
        // To an AI that had its number before × was confirmed, what came first was handed over.
        const before = when !== 'long before' ? [] : [chat !== 'a new chat of a task' ? 'first' : 'Do the thing']
        expect(sent()).toEqual(before)
        expect(w.pane!.el.textContent).not.toContain('Not saved')
        await restart()
        await w.pass(60_000)
        expect(copies()).toHaveLength(1)
        expect(w['storage'].get('taskchute-plus.ai-chat-drafts.v1') ?? {}).toEqual({})
        await openRow()
        const isFirstThere = before.includes('first')
        expect(waiting()).toEqual([isFirstThere ? 'Delivery unconfirmed: first' : 'Not sent: first', 'Not sent: next', 'Not sent: half\nPlan'])
        expect(w.pane!.input?.value ?? '').toBe('')
        if (before.length > 0) {
          await close()
          await pastRow('new-1')
          expect(boxOf()).toMatchObject({ text: isFirstThere ? 'next\nhalf' : 'first\nnext\nhalf', attachments: [plan] })
        }
        expect(sent()).toEqual(before)
      })

      test('the device keeps nothing: it says so, and all of it is kept once it can be', async () => {
        await open('half', plan)
        const storage = w['storage']
        const set = storage.set.bind(storage)
        let isFull = true
        storage.set = (...args) => (isFull && args[0] === FIRST ? storage : set(...args))
        await close()
        expect(w.pane!.el.textContent).toContain('Not saved')
        expect(told()).toBe(0)
        expect(notices().filter((text) => text.endsWith(THERE))).toEqual([])
        isFull = false
        await press(button('Retry saving'), 'Retry saving')
        expect(w.pane!.el.textContent).not.toContain('Not saved')
        await restart()
        await openRow()
        expect(waiting()).toEqual(['Not sent: first', 'Not sent: next', 'Not sent: half\nPlan'])
        expect(sent()).toEqual([])
      })
    })

    /** Nothing but the row of its copy leads to it: no task and no project has it in a list. */
    describe('a chat of no task and no project, by the row of its copy alone', () => {
      const reached = () => w.processes.flatMap(({ session, messages }) => messages.map(() => session?.id))
      const inCopy = () => [...waiting(), ...(w.pane!.input?.value ? [`Draft: ${w.pane!.input.value}`] : [])]
      /** One by one in that order, with Obsidian started again after each. `rows` is all that the copy shows. */
      async function sendInOrder(rows: readonly string[], order: readonly number[]): Promise<void> {
        const before = sent()
        const waits = [...rows]
        for (const text of order.map((n) => rows[n])) {
          expect(copies()).toHaveLength(1)
          await openRow()
          await w.pass(60_000)
          expect(inCopy()).toEqual(waits)
          if (button('Resume conversation')) {
            await press(button('Resume conversation'), 'Resume conversation')
            await w.pass(1000)
            await openRow()
          }
          const at = waits.indexOf(text)
          const [name, yes] = text.startsWith('Draft') ? ['Send draft', 'Send text only'] : text.startsWith('Not sent') ? ['Send now', 'Send'] : ['Resend', 'Resend']
          await press(button(name, text.startsWith('Draft') ? undefined : all('.ai-chat__queued')[at]), `${name} of ${text}`)
          if (w.confirm) await press(button(yes, w.confirm), 'the confirmation')
          await w.pass(1000)
          const [words, ofNote] = text.replace(/^.*?: /, '').split('\n')
          before.push(words === 'Plan' ? '' : words)
          expect(sent()).toEqual(before)
          expect(lastPrompt().includes(plan.path)).toBe(words === 'Plan' || ofNote === 'Plan')
          await answer()
          await w.pass(60_000)
          waits.splice(at, 1)
          await restart()
          await w.pass(60_000)
          expect(sent()).toEqual(before)
        }
        // All of it went to one chat.
        expect(new Set(reached()).size).toBe(1)
      }

      test.each(Object.keys(drafts).flatMap((what) => [[0, 1, 2], drafts[what].includes(plan) ? [2, 1, 0] : [1, 2, 0]].map((order) => [what, order] as const)))(
        'closed before it has a number, with %s: each goes out once, in the order %j', async (what, order) => {
          const [words, ...attached] = drafts[what]
          request = ''
          share()
          await openRight()
          let give = () => undefined as void
          const later = new Promise<void>((resolve) => { give = resolve })
          const { newSession } = FakeAcpClient.prototype
          jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementationOnce(async function (this: FakeAcpClient) {
            await later
            return newSession.call(this)
          })
          await openNew('a new chat')
          await say('first')
          await say('next')
          inBox(words, ...attached)
          await w.pass(500)
          jest.mocked(Notice).mockClear()
          await close()
          expect(w.pane!.el.textContent).not.toContain('Not saved')
          expect(told()).toBe(attached.includes(picture) ? 1 : 0)
          give()
          await w.pass(60_000)
          await restart()
          await w.pass(60_000)
          expect(sent()).toEqual([])
          const mine = [words, attached.includes(plan) ? 'Plan' : ''].filter(Boolean).join('\n')
          // Words that a picture was with, and no note, are a draft. It can be sent once another has started the chat.
          await sendInOrder(['Not sent: first', 'Not sent: next', `${attached.includes(plan) ? 'Not sent' : 'Draft'}: ${mine}`], order)
          expect(copies()).toEqual([])
          expect(stored(FIRST) + stored(KEY)).not.toMatch(/first|next|half|Plan/u)
        })

      const behind: Record<string, { rows: string[]; make(): Promise<void> }> = {
        'three messages': { rows: ['Not sent: behind', 'Not sent: more', 'Not sent: last'], make: async () => { for (const text of ['behind', 'more', 'last']) await say(text) } },
        'the same words twice': { rows: ['Not sent: behind', 'Not sent: behind'], make: async () => { for (const text of ['behind', 'behind']) await say(text) } },
        'one that may have arrived, and one more': { rows: ['Delivery unconfirmed: behind', 'Not sent: more'], make: () => steer(() => new Promise(() => undefined)) },
        'one that the AI refused, and one more': { rows: ['Not sent: behind', 'Not sent: more'], make: () => steer(() => Promise.reject(new AcpRequestError(-32603, 'Overloaded'))) },
      }
      test.each(Object.keys(behind).flatMap((what) => [false, true].map((isBackwards) => [what, isBackwards] as const)))(
        'closed after its first message was sent from its copy, and %s waits: each goes out once (from the last: %s)', async (what, isBackwards) => {
          const { rows, make } = behind[what]
          await sendFirst('a new chat', 'next')
          await make()
          await close()
          await w.pass(60_000)
          expect(w.pane!.el.textContent).not.toContain('Not saved')
          expect(sent()).toEqual(['first'])
          await restart()
          await w.pass(60_000)
          const all = ['Delivery unconfirmed: first', 'Not sent: next', ...rows]
          const order = all.map((_, n) => n)
          await sendInOrder(all, isBackwards ? order.reverse() : order)
          expect(copies()).toEqual([])
          expect(stored(FIRST) + stored(KEY)).not.toMatch(/first|next|behind|more|last/u)
        })
    })
  })

  test('the note is gone when the message is sent: the AI is told where it was, as for any other message', async () => {
    await start('a new chat of a project')
    await say('sent')
    await put('Read this', plan)
    await close()
    notes = notes.filter(({ path }) => path !== plan.path)
    await restart()
    await pastRow('new-1')
    expect(w.pane!.input!.value).toBe('Read this')
    expect(w.pane!.el.querySelector('.ai-chat__composer, .ai-chat__bottom')?.textContent).toContain('Plan')
    ACTIONS.send(w, w.pane!)
    await w.pass(1000)
    expect(sent().at(-1)).toBe('Read this')
    expect(JSON.stringify(w.processes[w.processes.length - 1].prompts.at(-1))).toContain('Notes/Plan.md')
  })

  test('a copy of a version that kept no notes is read as before, also when a note is renamed', async () => {
    await start('a new chat of a project')
    await say('sent')
    await say('waits')
    await close()
    const key = 'taskchute-plus.ai-chat-recovery.v1'
    const before = JSON.stringify(w['storage'].get(key))
    expect(before).not.toContain('notes')
    const writes = jest.spyOn(w['storage'], 'set')
    rename('Notes/Plan.md', 'Notes/Renamed.md')
    expect(writes.mock.calls.filter(([name]) => name.startsWith(key))).toEqual([])
    await restart()
    await pastRow('new-1')
    expect(w.pane!.input!.value).toBe('waits')
  })
})

describe('a chat that was closed before its AI had started', () => {
  const REQUEST = 'Do the thing'
  let heal: () => void
  const redraw = async () => { w.pane!.view['list']?.render(); await w.pass(500) }
  const rowOf = (text: string) => copies().find((row) => row.textContent?.includes(text))
  /** Its tab goes, and a row leads back to the words. */
  async function plain(): Promise<void> {
    ACTIONS.new(w, w.pane!)
    await w.pass(500)
    await say('Plain')
    await close()
  }
  async function task(...written: string[]): Promise<void> {
    const run = await w.manager!.startRun(note, { mode: 'chat' })
    await w.pass(500)
    w.pane!.view.openRun(run.id)
    await w.pass(500)
    for (const text of written) await say(text)
    await close()
  }
  /** What each row leads to. */
  async function words(): Promise<string[]> {
    const found: string[] = []
    const count = copies().length
    for (let i = 0; i < count; i += 1) {
      await press(copies()[i].querySelector<HTMLElement>('.ai-chat__row-self'), 'the row')
      found.push(...waiting())
      await redraw()
    }
    return found.sort()
  }
  beforeEach(async () => {
    request = `## Prompt\n${REQUEST}`
    share()
    await openRight()
    const starting = jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementation(() => new Promise(() => undefined))
    heal = () => starting.mockRestore()
  })

  const whens: Record<string, () => void | Promise<void>> = {
    'at once': () => undefined,
    'once Obsidian was started again': restart,
    'once the task was renamed': () => rename(TASK, 'Tasks/Renamed.md'),
    'once the task was renamed and Obsidian was started again': async () => { rename(TASK, 'Tasks/Renamed.md'); await restart() },
    'once the task went to another project and Obsidian was started again': async () => { project = 'Projects/Other.md'; await restart() },
  }
  test.each(Object.keys(whens))('a task and a chat of none: the words of both are there, %s', async (when) => {
    await task('Keep')
    await plain()
    await whens[when]()
    Object.assign(w.pane!.view['host'], { projects: () => [COURSE, 'Projects/Other.md'].map((path) => ({ path, name: path })), projectName: (path: string) => path })
    await redraw()
    expect(await words()).toEqual(['Not sent: Keep', 'Not sent: Plain'])
    expect(sent()).toEqual([])
  })

  const others: Record<string, () => () => void> = {
    'the note at its place has another id': () => { const was = meta; meta = { ...meta, taskId: '00000000-0000-4000-8000-000000000002' }; return () => { meta = was } },
    'the note with its id is at another place': () => { note.path = 'Tasks/Other.md'; return () => { note.path = TASK } },
    'the note is gone': () => { notes = []; return () => { notes = [note] } },
    'two notes have its id': () => { notes.push(noteAt('Tasks/Copy.md')); return () => { notes = [note] } },
  }
  test.each(Object.keys(others))('%s when Obsidian is started again: its words are not shown and not lost, and those of other chats are there', async (other) => {
    await task('Keep')
    await plain()
    const undo = others[other]()
    await restart()
    expect(await words()).toEqual(['Not sent: Plain'])
    undo()
    await restart()
    expect(await words()).toEqual(['Not sent: Keep', 'Not sent: Plain'])
    expect(sent()).toEqual([])
  })

  test('its note is made anew at its place once Obsidian was started again: the words are kept, and are there after the next start', async () => {
    await task('Keep')
    await plain()
    await restart()
    expect(await words()).toEqual(['Not sent: Keep', 'Not sent: Plain'])
    notes = [noteAt(TASK)]
    await redraw()
    expect(await words()).toEqual(['Not sent: Plain'])
    await restart()
    expect(await words()).toEqual(['Not sent: Keep', 'Not sent: Plain'])
    expect(sent()).toEqual([])
  })

  test('nothing was written in the task: the other chat is there all the same, also after its note was deleted', async () => {
    await task()
    await plain()
    notes = []
    await redraw()
    expect(await words()).toEqual(['Not sent: Plain'])
    await restart()
    expect(await words()).toEqual(['Not sent: Plain'])
  })

  test('its message goes out once when it is sent after Obsidian was started again, without the request of the task', async () => {
    await task('Keep')
    await restart()
    heal()
    await press(rowOf('Not sent')?.querySelector<HTMLElement>('.ai-chat__row-self'), 'the row')
    await press(button('Send now'), 'Send now')
    await press(button('Send', w.confirm), 'the confirmation')
    await w.pass(1000)
    expect(sent()).toEqual(['Keep'])
    await answer()
    expect(copies()).toEqual([])
    await restart()
    expect(copies()).toEqual([])
    expect(sent()).toEqual(['Keep'])
  })
})

describe.each(Object.keys(chats).filter((chat) => !chats[chat].ofBot && !chat.endsWith('only a goal')))('%s is stopped with ■ of the task while something waits', (chat) => {
  async function stopped(): Promise<string[]> {
    await start(chat)
    await say('sent')
    await say('waits')
    w.manager!.stopRun(live()!.id)
    await w.pass(500)
    return sent()
  }

  test('Obsidian is started again: the words are there, and nothing was sent', async () => {
    const before = await stopped()
    await restart()
    // Its tab is there again.
    expect(seen()).toEqual({ rows: [], written: 'waits' })
    expect(copies()).toHaveLength(1)
    await openRow()
    expect(waiting()).toEqual(['Delivery unconfirmed: sent'])
    expect(sent()).toEqual(before)
  })

  test('it is gone on with in its tab: what waited goes out once, and nothing of it comes back', async () => {
    const before = await stopped()
    await say('more')
    await answer()
    await press(button('Send now', all('.ai-chat__queued').find((row) => row.textContent?.includes('waits'))), 'Send now')
    await answer()
    expect(sent()).toEqual([...before, 'more', 'waits'])
    await restart()
    expect(seen()).toEqual({ rows: [], written: '' })
    await close()
    await restart()
    expect(seen()).toEqual({ rows: [], written: '' })
    expect(sent()).toEqual([...before, 'more', 'waits'])
  })

  test('Obsidian is started again while another message is being answered: what waited is there once', async () => {
    const before = await stopped()
    await say('more')
    await restart()
    // In the chat itself, or in its copy.
    const there = w.pane!.el.querySelector('.ai-chat__chat')!.textContent + JSON.stringify(w['storage'].get('taskchute-plus.ai-chat-recovery.v1'))
    expect(there.split('waits')).toHaveLength(2)
    expect(sent()).toEqual([...before, 'more'])
  })

  test('its tab is closed, and Obsidian is started again: the words are in its box, and go out once', async () => {
    const before = await stopped()
    const id = w.manager!.getChatThreads()!.list().find(({ sessionId }) => sessionId.startsWith('new'))?.sessionId
    // Of a chat that has no project, the row of the copy is what leads to it.
    const isCopyOnly = chat === 'a new chat' || chat.endsWith('in a terminal')
    await close()
    if (chat === 'a new chat') await openRow()
    else await pastRow(id ?? (isCopyOnly ? 'past-a' : 'past-b'))
    expect(seen()).toEqual({ rows: chat === 'a new chat' ? ['Delivery unconfirmed: sent', 'Not sent: waits'] : ['Not sent: waits'], written: '' })
    await close()
    await restart()
    if (isCopyOnly) {
      await openRow()
      expect(seen()).toEqual({ rows: ['Delivery unconfirmed: sent', 'Not sent: waits'], written: '' })
      await press(button('Resume conversation'), 'Resume conversation')
      await openRow()
      await press(button('Send now', all('.ai-chat__queued').find((row) => row.textContent?.includes('waits'))), 'Send now')
    } else {
      await pastRow(id ?? 'past-b')
      expect(seen()).toEqual({ rows: [], written: 'waits' })
      ACTIONS.send(w, w.pane!)
    }
    await w.pass(1000)
    await answer()
    expect(sent()).toEqual([...before, 'waits'])
    await restart()
    expect(seen()).toEqual({ rows: [], written: '' })
  })

  const kept = () => JSON.stringify(w['storage'].get('taskchute-plus.ai-chat-recovery.v1') ?? '')
  test.each([['Edit', false], ['Remove', false], ['Edit', true], ['Remove', true]])('%s, also after a next message (%s): it is not offered again', async (name, isGoneOnWith) => {
    const before = await stopped()
    if (isGoneOnWith) {
      await say('more')
      await answer()
      before.push('more')
    }
    await pressOn('waits', name)
    expect(seen()).toEqual({ rows: [], written: name === 'Edit' ? 'waits' : '' })
    expect(kept()).not.toContain('waits')
    if (name === 'Edit') {
      await say('waits, edited')
      await answer()
      before.push('waits, edited')
    }
    await close()
    await restart()
    expect(kept()).not.toContain('waits')
    expect(all('.ai-chat__queued').map(({ textContent }) => textContent).join()).not.toContain('waits')
    expect(sent()).toEqual(before)
  })

  test('Edit, and Obsidian is closed at once: the message is in the box', async () => {
    const before = await stopped()
    await pressOn('waits', 'Edit')
    await restart()
    expect(seen()).toEqual({ rows: [], written: 'waits' })
    expect(sent()).toEqual(before)
  })

  // Of a past chat nothing is on the device yet: that is written when Obsidian is closed.
  if (!chat.startsWith('a past')) test.each(['Edit', 'Remove'])('%s, while this device cannot be written to: it says so, and the message stays where it is', async (name) => {
    const before = await stopped()
    const storage = w['storage']
    const set = storage.set.bind(storage)
    storage.set = (key, value) => {
      if (key === 'taskchute-plus.ai-chat-recovery.v1') throw new Error('Full')
      return set(key, value)
    }
    jest.mocked(Notice).mockClear()
    await pressOn('waits', name)
    expect(seen()).toEqual({ rows: ['Not sent: waits'], written: '' })
    expect(jest.mocked(Notice).mock.calls).toHaveLength(1)
    storage.set = set
    await pressOn('waits', name)
    expect(seen()).toEqual({ rows: [], written: name === 'Edit' ? 'waits' : '' })
    expect(sent()).toEqual(before)
  })
})

describe.each(['handled', 'quit', 'killed'] as const)('after %s', leave => {
  test.each(['no task', 'task', 'task without id'])('a stopped chat with only a draft (%s) keeps it separate', async kind => {
    if (kind === 'task without id') delete meta!.taskId
    share()
    await openRight()
    await pastRow('past-a')
    await type('other text')
    const run = kind === 'no task'
      ? await w.manager!.startAgentSession({ host: 'claude', cwd: '/vault', name: '', prompt: '' })
      : await w.manager!.startRun(note, { mode: 'chat' })
    await w.pass(500)
    w.pane!.view.openRun(run.id)
    await w.pass(500)
    await type('only a draft')
    w.manager!.stopRun(run.id)
    await w.settle()
    const prior = World.leave
    World.leave = leave
    try { await restart() } finally { World.leave = prior }
    expect(w.pane!.input?.value).toBe('only a draft')
    await pastRow('past-a')
    expect(w.pane!.input?.value).toBe('other text')
    expect(sent()).toEqual([])
  })
})

test('a draft written in a stopped Codex chat still goes to Codex when the default is Claude', async () => {
  share()
  await openRight()
  const run = await w.manager!.startAgentSession({ host: 'codex', cwd: '/vault', name: '', prompt: '' })
  await w.pass(500)
  w.pane!.view.openRun(run.id)
  await w.pass(500)
  await type('for Codex')
  w.manager!.stopRun(run.id)
  await w.settle()
  await restart()
  expect(w.pane!.input?.value).toBe('for Codex')
  expect(sent()).toEqual([])
  ACTIONS.send(w, w.pane!)
  await w.pass(500)
  expect(live()?.host).toBe('codex')
  expect(sent()).toEqual(['for Codex'])
})

test.each([false, true])('× keeps messages stopped before startup separate (visit another tab: %s)', async visit => {
  jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementationOnce(() => new Promise(() => undefined))
  await start('a new chat')
  await say('first')
  await say('next')
  const id = w.pane!.shown
  w.manager!.stopRun(live()!.id)
  await w.pass(2000)
  if (visit) {
    await pastRow('past-a')
    expect(w.pane!.input?.value).toBe('')
    await press(w.pane!.tabs.find(tab => tab.id === id)?.button, 'original tab')
  }
  expect(seen()).toEqual({ rows: ['Not sent: first', 'Not sent: next'], written: '' })
  await close()
  expect(sent()).toEqual([])
  await restart()
  expect(copies()).toHaveLength(1)
  await openRow()
  expect(waiting()).toEqual(['Not sent: first', 'Not sent: next'])
  expect(sent()).toEqual([])
})

describe('words returned to the box before startup', () => {
  const notices = () => jest.mocked(Notice).mock.calls.map(([text]) => typeof text === 'string' ? text : '')
  type Host = 'claude' | 'codex'
  const plan = { kind: 'note' as const, path: 'Notes/Plan.md', name: 'Plan' }
  const image = { kind: 'image' as const, name: 'p.png', mimeType: 'image/png', data: 'AAAA' }

  async function stop(host: Host, automatic: boolean, how: 'visit' | 'stay' | 'away' | 'attach' = 'visit'): Promise<void> {
    jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementationOnce(() => new Promise(() => undefined))
    share()
    await openRight()
    if (automatic) {
      const run = await w.manager!.startAgentSession({ host, cwd: '/vault', name: 'Goal', prompt: 'automatic request' })
      await w.pass(500)
      w.pane!.view.openRun(run.id)
    } else w.pane!.view.openNew({ host, project })
    await w.pass(500)
    await say('first')
    if (how === 'attach') w.pane!.view['screen']!.composer.restore({ text: '', attachments: [image, plan] })
    await say('next')
    const id = w.pane!.shown
    const run = live()!
    if (how === 'away') await pastRow('past-a')
    w.manager!.stopRun(run.id)
    await w.pass(2000)
    if (how !== 'stay') {
      if (how !== 'away') await pastRow('past-a')
      expect(w.pane!.input?.value).toBe('')
      await press(w.pane!.tabs.find(tab => tab.id === id)?.button, 'original tab')
      expect(w.pane!.input?.value).toBe('first\nnext')
    }
    expect(sent()).toEqual([])
    jest.mocked(Notice).mockClear()
  }

  describe.each(['claude', 'codex'] as const)('%s', host => {
    test.each([false, true])('× keeps only my words in the original chat (automatic: %s)', async automatic => {
      await stop(host, automatic)
      await close()
      expect(copies()).toHaveLength(1)
      expect(notices().filter(text => text.includes('was not sent'))).toHaveLength(1)
      await openRow()
      expect(waiting()).toEqual(['Not sent: first\nnext'])
      expect(sent()).toEqual([])
      w.pane!.view.openNew({ host, project: automatic ? undefined : project })
      await w.pass(500)
      expect(seen()).toEqual({ rows: [], written: '' })
      await restart()
      await pastRow('past-b')
      expect(seen()).toEqual({ rows: [], written: '' })
      w.pane!.view.openNew({ host, project: 'Projects/Other.md' })
      await w.pass(500)
      expect(seen()).toEqual({ rows: [], written: '' })
      w.pane!.view.openNew({ host: host === 'claude' ? 'codex' : 'claude', project })
      await w.pass(500)
      expect(seen()).toEqual({ rows: [], written: '' })
      while (w.panes.length) w.closePane()
      w.reload(true)
      share()
      await openRight()
      expect(copies()).toHaveLength(1)
      await openRow()
      expect(waiting()).toEqual(['Not sent: first\nnext'])
      expect(sent()).toEqual([])
      await press(button('Send now'), 'Send now')
      await press(button('Send', w.confirm), 'Send')
      await w.pass(1000)
      expect(sent()).toEqual(['first\nnext'])
      expect(live()?.host).toBe(host)
      expect(live()?.origin?.project).toBe(automatic ? undefined : project)
    })
  })

  test.each([false, true])('× without a visit still keeps one copy (automatic: %s)', async automatic => {
    await stop('claude', automatic, 'stay')
    await close()
    await restart()
    expect(copies()).toHaveLength(1)
    await openRow()
    expect(waiting()).toEqual(['Not sent: first', 'Not sent: next'])
    expect(sent()).toEqual([])
  })

  test.each(['visit', 'away'] as const)('× keeps the edited words once (%s)', async how => {
    await stop('claude', false, how)
    await type('edited')
    await close()
    expect(copies()).toHaveLength(1)
    w.pane!.view.openNew({ host: 'claude', project })
    await w.pass(500)
    expect(seen()).toEqual({ rows: [], written: '' })
    await restart()
    expect(copies()).toHaveLength(1)
    await openRow()
    expect(waiting()).toEqual(['Not sent: edited'])
    expect(sent()).toEqual([])
  })

  test('× keeps no copy after I clear the input', async () => {
    await stop('claude', true)
    await type('')
    await close()
    await restart()
    expect(copies()).toHaveLength(0)
    expect(sent()).toEqual([])
  })

  test('× after sending again leaves only the new attempt', async () => {
    await stop('claude', false)
    ACTIONS.send(w, w.pane!)
    await w.pass(1000)
    await close()
    await restart()
    expect(copies()).toHaveLength(1)
    await openRow()
    expect(waiting()).toEqual(['Delivery unconfirmed: first\nnext'])
    expect(sent()).toEqual(['first\nnext'])
  })

  test('× on a draft that was never sent makes no copy', async () => {
    await start('a new chat of a project')
    await type('only written')
    await close()
    await restart()
    expect(copies()).toHaveLength(0)
    expect(sent()).toEqual([])
  })

  test('a failed save lets me cancel and try × again', async () => {
    await stop('codex', false)
    const storage = w['storage']
    const set = storage.set.bind(storage)
    const fail = jest.spyOn(storage, 'set').mockImplementation((...args) => {
      if (args[0].endsWith('.before')) throw new Error('full')
      return set(...args)
    })
    const { tabs, shown } = w.pane!
    await press(tabs.find(tab => tab.id === shown)?.close, '×')
    await press(button('Cancel', w.confirm), 'Cancel')
    expect(w.pane!.input?.value).toBe('first\nnext')
    fail.mockRestore()
    await close()
    await restart()
    expect(copies()).toHaveLength(1)
    await openRow()
    expect(waiting()).toEqual(['Not sent: first\nnext'])
    expect(sent()).toEqual([])
  })

  test('× keeps the note and warns about the lost image', async () => {
    await stop('claude', false, 'attach')
    await close()
    expect(notices()).toContain('Images were not saved. Attach them again before sending.')
    await restart()
    await openRow()
    expect(waiting()).toEqual(['Not sent: first\nnext\nPlan'])
    expect(w.pane!.el.textContent).toContain('Attach the image again before sending.')
    expect(sent()).toEqual([])
  })
})

describe('closing a returned message after changing its contents or destination', () => {
  const image = { kind: 'image' as const, name: 'p.png', mimeType: 'image/png', data: 'AAAA' }

  async function returned(what: 'image' | 'text' | 'another folder') {
    jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementationOnce(() => new Promise(() => undefined))
    share()
    await openRight()
    if (what === 'another folder') {
      const run = await w.manager!.startAgentSession({ host: 'claude', project, cwd: '/elsewhere', name: '', prompt: '' })
      await w.pass(500)
      w.pane!.view.openRun(run.id)
    } else w.pane!.view.openNew({ host: 'claude', project })
    await w.pass(500)
    if (what === 'image') {
      w.pane!.view['screen']!.composer.restore({ text: '', attachments: [image] })
      await press(w.pane!.find('.ai-chat__send'), 'Send')
    } else await say('first')
    const id = w.pane!.shown
    const run = live()!
    w.manager!.stopRun(run.id)
    await w.pass(2000)
    await pastRow('past-a')
    await press(w.pane!.tabs.find(tab => tab.id === id)?.button, 'original tab')
    expect(w.pane!.input?.value).toBe(what === 'image' ? '' : 'first')
    jest.mocked(Notice).mockClear()
    return run
  }

  test('an image alone comes back in the next new chat of the project', async () => {
    await returned('image')
    expect(w.pane!.view['screen']!.composer.draft.attachments).toEqual([image])
    await close()
    expect(copies()).toHaveLength(0)
    w.pane!.view.openNew({ host: 'claude', project })
    await w.pass(500)
    expect(w.pane!.view['screen']!.composer.draft.attachments).toEqual([image])
    expect(Notice).not.toHaveBeenCalledWith(expect.stringContaining('Images were not saved'))
    expect(sent()).toEqual([])
  })

  test.each(['AI', 'project'])('the copy belongs only to the new %s, even after two clicks on ×', async change => {
    const source = await returned('another folder')
    expect(source.cwd).toBe('/elsewhere')
    const host = change === 'AI' ? 'codex' : 'claude'
    const destination = change === 'AI' ? project : 'Projects/Other.md'
    const pick = change === 'AI' ? { settings: {}, newTab: false } : undefined
    w.pane!.view.openNew({ host, project: destination, pick })
    await w.pass(500)
    expect(w.pane!.input?.value).toBe('first')
    const { tabs, shown } = w.pane!
    const x = tabs.find(tab => tab.id === shown)!.close!
    x.click()
    x.click()
    await w.pass(500)
    expect(copies()).toHaveLength(1)
    await restart()
    const saved = w.manager!['deps'].sessionState!.readBeforeFirst!()!
    expect(saved).toHaveLength(1)
    expect(saved[0].owner).toMatchObject({ host, project: destination })
    expect(saved[0].owner.runId).not.toBe(source.id)
    expect(saved[0].owner.sessionId).toBeUndefined()
    expect(saved[0].cwd).toBeUndefined()
    await openRow()
    expect(waiting()).toEqual(['Not sent: first'])
    for (const other of [project, 'Projects/Third.md']) {
      w.pane!.view.openNew({ host: 'claude', project: other })
      await w.pass(500)
      expect(seen()).toEqual({ rows: [], written: '' })
    }
    expect(sent()).toEqual([])
  })

  test.each([false, true])('clearing the box releases the next draft (reopen: %s)', async reopen => {
    await returned('text')
    await type('')
    if (reopen) {
      w.pane!.view.openNew({ host: 'claude', project })
      await w.pass(500)
    }
    await type('unrelated')
    await close()
    expect(copies()).toHaveLength(0)
    expect(Notice).not.toHaveBeenCalledWith(expect.stringContaining('was not sent'))
    expect(sent()).toEqual([])
  })

  test('a partial edit keeps the working folder of the same chat', async () => {
    await returned('another folder')
    await type('fir')
    await close()
    await restart()
    expect(w.manager!['deps'].sessionState!.readBeforeFirst!()?.[0].cwd).toBe('/elsewhere')
    await openRow()
    expect(waiting()).toEqual(['Not sent: fir'])
    expect(sent()).toEqual([])
  })

  test('clearing only the text still keeps the attached note', async () => {
    await returned('text')
    w.pane!.view['screen']!.composer.restore({ text: '', attachments: [{ kind: 'note', path: 'Notes/Plan.md', name: 'Plan' }] })
    await type('')
    await close()
    await restart()
    await openRow()
    expect(waiting()).toEqual(['Not sent: Plan'])
    expect(sent()).toEqual([])
  })
})

test.each(['project', 'automatic', 'task'])('× after checking retains returned text once (%s)', async source => {
  if (source === 'automatic') {
    share()
    await openRight()
    const run = await w.manager!.startAgentSession({ host: 'claude', cwd: '/vault', name: 'Goal', prompt: 'automatic request' })
    await w.pass(500)
    w.pane!.view.openRun(run.id)
    await answer()
  } else await start(source === 'project' ? 'a past chat of a project' : 'a past chat of a task')
  if (source === 'task') {
    await type('/')
    await press(button('Connect to check'), 'check')
    jest.spyOn(w.pane!.view['host'], 'resumeTask').mockResolvedValueOnce(null)
    await say('Return this')
  } else {
    await say('Working')
    await say('Return this')
    w.reload()
    share()
    await w.pass(1500)
    await type('/')
    await press(button('Connect to check'), 'check')
  }
  const before = sent()
  expect(w.pane!.input!.value).toContain('Return this')
  expect(before).not.toContain('Return this')
  await close()
  await restart()
  expect(copies()).toHaveLength(1)
  await openRow()
  expect(w.pane!.input!.value.split('Return this')).toHaveLength(2)
  expect(waiting().join()).not.toContain('Return this')
  expect(sent()).toEqual(before)
})

test.each(['a new chat', 'a new chat of a task'])('the other pane closes %s during preparation', async kind => {
  await start(kind)
  if (kind === 'a new chat') {
    await say('Initial')
    ACTIONS.reply(w)
    await w.pass(500)
  }
  const first = w.pane!
  const run = live()!
  const chat = first.view['conversation']!
  chat['owesInstructions'] = true
  chat['deps'].instructions = jest.fn(() => new Promise<undefined>(() => {}))
  await openRight()
  w.pane!.view.openRun(run.id)
  await w.pass(500)
  expect(w.pane!.view['conversation']).toBe(chat)
  w.panes.reverse()
  await say('PENDING')
  expect(chat['deps'].instructions).toHaveBeenCalled()
  w.panes.reverse()
  await close()
  expect(w.manager!.getRun(run.id)).toBeUndefined()
  const original = World.leave
  try {
    World.leave = 'killed'
    await restart()
    if (copies().length) await openRow()
    const kept = [w.pane!.input?.value, ...waiting(), ...all('.ai-chat__user-text').map(el => el.textContent)]
    expect(kept.join('\n').split('PENDING')).toHaveLength(2)
    expect(sent()).not.toContain('PENDING')
  } finally {
    World.leave = original
  }
})

describe('what was closed before its AI was there is sent from the list', () => {
  const closedEarly = async (kind: 'a new chat' | 'a task', real: string | undefined, again: boolean) => {
    request = '## Prompt\nDo the thing'
    share()
    await openRight()
    const starting = jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementation(() => new Promise(() => undefined))
    if (kind === 'a new chat') ACTIONS.new(w, w.pane!)
    else {
      const run = await w.manager!.startRun(note, { mode: 'chat' })
      await w.pass(500)
      w.pane!.view.openRun(run.id)
    }
    await w.pass(500)
    await say('Keep')
    await close()
    if (again) await restart()
    starting.mockRestore()
    const open = FakeAcpClient.prototype.newSession
    jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementation(function (this: FakeAcpClient) {
      this.startingMode = real
      return open.call(this)
    })
    await openUnsent()
    await press(button('Send now'), 'Send now')
    await press(button('Send', w.confirm), 'the confirmation')
    await w.pass(1000)
  }
  const openUnsent = () => press(copies().find((row) => row.textContent?.includes('Not sent'))?.querySelector<HTMLElement>('.ai-chat__row-self'), 'the row')
  const notice = () => all('.ai-chat__notice').map((each) => each.textContent).filter(Boolean)
  const sendFromList = async () => {
    await press(button('Send now'), 'Send now')
    await press(button('Send', w.confirm), 'the confirmation')
    await w.pass(1000)
  }

  test.each((['a new chat', 'a task'] as const).flatMap((kind) => ['default', 'bypassPermissions'].flatMap((real) => [false, true].map((again) => [kind, real, again] as const))))(
    '%s that starts in %s, not in Auto, keeps it for the person (Obsidian started again=%s)', async (kind, real, again) => {
      await closedEarly(kind, real, again)
      expect({ sent: sent(), rows: waiting(), copies: copies().length, notice: notice() }).toEqual({
        sent: [], rows: ['Not sent: Keep'], copies: 1, notice: [`Not sent yet: permissions started as ${real}, not Auto. To go on like this, press "Send now".`] })
      await sendFromList()
      expect({ sent: sent(), rows: waiting() }).toEqual({ sent: ['Keep'], rows: [] })
      ACTIONS.reply(w)
      await w.pass(1000)
      expect({ sent: sent(), copies: copies().length }).toEqual({ sent: ['Keep'], copies: 0 })
    })

  test.each(['it is closed', 'Obsidian is started again'] as const)('kept so, it can still be sent once %s', async (then) => {
    await closedEarly('a new chat', 'default', false)
    if (then === 'it is closed') await close()
    else await restart()
    expect({ sent: sent(), copies: copies().length }).toEqual({ sent: [], copies: 1 })
    await openUnsent()
    expect(waiting()).toEqual(['Not sent: Keep'])
    await sendFromList()
    if (!sent().length) await sendFromList()
    expect(sent()).toEqual(['Keep'])
  })

  test.each(['a new chat', 'a task'] as const)('%s that starts in Auto gets it once', async (kind) => {
    await closedEarly(kind, 'auto', false)
    expect({ sent: sent(), notice: notice() }).toEqual({ sent: ['Keep'], notice: [] })
    ACTIONS.reply(w)
    await w.pass(1000)
    expect({ sent: sent(), copies: copies().length }).toEqual({ sent: ['Keep'], copies: 0 })
  })
})

describe('words kept of a chat in which a permission was chosen are sent in that one', () => {
  const KINDS = ['a past chat of a project', 'a past chat of a task', 'a new chat of a task']
  /** What the AI got since the chat was closed, each with the permission it was in. */
  let got: string[] = []
  const closed = async (kind: string, what: 'message' | 'draft', again: boolean, refuses: boolean, chosen = 'default') => {
    got = []
    w.prepare = (process) => {
      process.startingMode ??= 'auto'
      const tell = process.sayMode.bind(process)
      process.sayMode = () => tell(true)
    }
    await start(kind)
    await say('sent')
    if (what === 'message') await say('Keep')
    else {
      await answer()
      await type('Keep')
    }
    const chat = w.manager!.getConversation(live()!.id)!
    await chat.setOption('mode', chosen)
    await w.pass(500)
    await close()
    if (again) await restart()
    w.prepare = (process) => {
      process.startingMode = refuses ? 'bypassPermissions' : 'auto'
      if (refuses) process.setConfigOption = () => Promise.reject(new AcpRequestError(-32603, 'refused'))
      const prompt = process.prompt.bind(process)
      process.prompt = (blocks, done) => {
        const [first] = blocks
        got.push(`${first.type === 'text' ? first.text : ''} in ${String(process.configOptions.find(({ category }) => category === 'mode')?.currentValue)}`)
        return prompt(blocks, done)
      }
    }
    await openRow()
  }
  const goOn = async (name: 'Resume conversation' | 'Continue') => {
    await press(button(name), name)
    await w.pass(1000)
    if (!button('Send draft') && !waiting().length) await openRow()
  }
  /** Presses what sends it, and gives what the screen says of it. */
  const send = async () => {
    jest.mocked(Notice).mockClear()
    const row = all('.ai-chat__queued').find((each) => each.textContent?.includes('Keep'))
    if (!row && !button('Send draft')) await openRow()
    await press(row ? button('Send now', row) : button('Send draft'), 'what sends it')
    if (w.confirm) await press(button('Send text only', w.confirm), 'the confirmation')
    await w.pass(1000)
    return [...all('.ai-chat__notice').map((each) => each.textContent), ...jest.mocked(Notice).mock.calls.map(([text]) => (typeof text === 'string' ? text : ''))]
      .filter((text) => text?.startsWith('Not sent yet'))
  }
  const why = (what: 'message' | 'draft') => [expect.stringMatching(
    new RegExp(`^Not sent yet: permissions started as bypassPermissions, not (Manual|default)\\. To go on like this, press "${what === 'draft' ? 'Send draft' : 'Send now'}"\\.$`))]

  test.each(KINDS.flatMap((kind) => (['message', 'draft'] as const).flatMap((what) => [false, true].map((again) => [kind, what, again] as const))))(
    '%s, a %s (Obsidian started again=%s): in Manual, at once', async (kind, what, again) => {
      await closed(kind, what, again, false)
      await goOn('Resume conversation')
      expect(got).toEqual([])
      expect(await send()).toEqual([])
      expect(got).toEqual(['Keep in default'])
      await answer()
      expect({ got, copy: waiting().filter((row) => row.includes('Keep')) }).toEqual({ got: ['Keep in default'], copy: [] })
    })

  test.each(KINDS.flatMap((kind) => (['message', 'draft'] as const).flatMap((what) => [false, true].map((again) => [kind, what, again] as const))))(
    '%s, a %s (Obsidian started again=%s): the AI refuses Manual, so only once the person was told', async (kind, what, again) => {
      await closed(kind, what, again, true)
      await goOn('Resume conversation')
      expect({ said: await send(), got }).toEqual({ said: why(what), got: [] })
      expect({ said: await send(), got }).toEqual({ said: [], got: ['Keep in bypassPermissions'] })
      await answer()
      expect(got).toEqual(['Keep in bypassPermissions'])
    })

  test.each(['a new chat', ...KINDS].flatMap((kind) => (['message', 'draft'] as const).map((what) => [kind, what] as const)))(
    '%s, a %s: after Continue was held inside the chat, the copy says why before it sends', async (kind, what) => {
      await closed(kind, what, false, true)
      await goOn('Continue')
      expect(got).toEqual([])
      expect({ said: await send(), got }).toEqual({ said: why(what), got: [] })
      expect({ said: await send(), got }).toEqual({ said: [], got: ['Keep in bypassPermissions'] })
      await answer()
      expect(got).toEqual(['Keep in bypassPermissions'])
    })

  test.each(KINDS)('%s: a draft that was held is sent once by the same button, however often that is pressed', async (kind) => {
    await closed(kind, 'draft', false, true)
    await goOn('Resume conversation')
    const same = button('Send draft')!
    expect({ said: await send(), got }).toEqual({ said: why('draft'), got: [] })
    expect(button('Send draft')).toBe(same)
    same.click()
    same.click()
    await w.pass(1000)
    same.click()
    await answer()
    expect(got).toEqual(['Keep in bypassPermissions'])
  })

  test.each(['a new chat', ...KINDS].flatMap((kind) => (['message', 'draft'] as const).map((what) => [kind, what] as const)))(
    '%s, a %s: a change that the AI refused on the screen of the chat is said once on that of the copy', async (kind, what) => {
      await closed(kind, what, false, false, 'auto')
      await goOn('Resume conversation')
      const { id } = live()!
      w.pane!.view.openRun(id)
      await w.pass(500)
      w.processes.at(-1)!.setConfigOption = () => Promise.reject(new AcpRequestError(-32603, 'refused'))
      await w.manager!.getConversation(id)!.setOption('mode', 'default')
      await w.pass(500)
      await openRow()
      const still = [expect.stringMatching(/^Not sent yet: permissions are still auto, not (Manual|default)\./i)]
      expect({ said: await send(), got }).toEqual({ said: still, got: [] })
      expect({ said: await send(), got }).toEqual({ said: [], got: ['Keep in auto'] })
      await answer()
      expect(got).toEqual(['Keep in auto'])
    })

  test.each(['a new chat', ...KINDS])('%s: Continue goes out in Manual, and what was kept after it', async (kind) => {
    await closed(kind, 'message', false, false)
    await goOn('Continue')
    expect(got).toEqual(['Continue in default'])
    await answer()
    expect(await send()).toEqual([])
    expect(got).toEqual(['Continue in default', 'Keep in default'])
  })
})

describe('what is written in a stopped chat of a task goes out in the permission chosen in it', () => {
  const CHOICES = { Manual: 'default', Auto: 'auto', 'Bypass permissions': 'bypassPermissions', nothing: undefined } as const
  const label = () => all('.ai-chat-mode__trigger').filter(isShown).map((each) => each.textContent)
  /** What the AI is asked to be in, and what it gets, since the chat was stopped. */
  let asked: string[] = []
  let got: string[] = []
  const modeOf = (process: FakeAcpClient) => String(process.configOptions.find(({ category }) => category === 'mode')?.currentValue)
  const stopped = async (kind: string, chosen: string | undefined, how: 'stopped' | 'started again' | 'closed', real: string, refuses: boolean, refused?: string, waits?: string) => {
    asked = []
    got = []
    // The other one than the chosen, as the note of the task may ask for either.
    const before = chosen === 'auto' ? 'default' : 'auto'
    w.prepare = (process) => {
      process.startingMode = before
      const tell = process.sayMode.bind(process)
      process.sayMode = () => tell(true)
    }
    await start(kind)
    await say('sent')
    await answer()
    const { id } = live()!
    const chat = w.manager!.getConversation(id)!
    if (chosen) await chat.setOption('mode', chosen)
    await w.pass(500)
    if (refused) {
      w.processes.at(-1)!.setConfigOption = () => Promise.reject(new AcpRequestError(-32603, 'refused'))
      await chat.setOption('mode', refused)
      await w.pass(500)
    }
    if (waits) {
      await say('Is being answered')
      await say(waits)
    }
    // Something was said in it since.
    if (chosen === 'bypassPermissions' && !refused) for (const session of w['sessions'].values()) session.mode = chosen
    if (how === 'closed') {
      await type('Next')
      await close()
    } else if (how === 'started again') await restart()
    else {
      w.manager!.stopRun(id)
      await w.pass(500)
    }
    w.prepare = (process) => {
      process.startingMode = real
      const tell = process.sayMode.bind(process)
      process.sayMode = () => tell(true)
      const set = process.setConfigOption.bind(process)
      process.setConfigOption = (option, value) => {
        asked.push(String(value))
        return refuses ? Promise.reject(new AcpRequestError(-32603, 'refused')) : set(option, value)
      }
      const prompt = process.prompt.bind(process)
      process.prompt = (blocks, done) => {
        const [first] = blocks
        got.push(`${first.type === 'text' ? first.text : ''} in ${modeOf(process)}`)
        return prompt(blocks, done)
      }
    }
    if (!w.pane!.input) await openRow()
  }
  const notice = () => all('.ai-chat__notice').map((each) => each.textContent).filter((text) => text?.startsWith('Not sent yet'))
  const TASKS = ['a new chat of a task', 'a past chat of a task']
  const HOW = ['stopped', 'started again'] as const
  const each = (choices: (keyof typeof CHOICES)[]) => TASKS.flatMap((kind) => HOW.flatMap((how) => choices.map((choice) => [kind, how, choice] as const)))

  test.each(each(['Manual', 'Auto']))('%s that was %s: %s is on screen, is asked for, and is what it goes out in once', async (kind, how, choice) => {
    const mode = CHOICES[choice]
    await stopped(kind, mode, how, mode === 'auto' ? 'default' : 'auto', false)
    expect(label()).toEqual([choice])
    await say('Next')
    await w.pass(1000)
    expect({ asked, got, notice: notice(), label: label() }).toEqual({ asked: [mode], got: [`Next in ${mode}`], notice: [], label: [mode] })
    await answer()
    expect(got).toHaveLength(1)
  })

  test.each(each(['Manual', 'Auto']))('%s that was %s: an AI that starts in a wider one than %s and stays there gets it once the person was told', async (kind, how, choice) => {
    await stopped(kind, CHOICES[choice], how, 'bypassPermissions', true)
    expect(label()).toEqual([choice])
    await say('Next')
    await w.pass(1000)
    expect({ got, notice: notice() }).toEqual({ got: [], notice: [expect.stringContaining('permissions started as bypassPermissions, not ')] })
    await press(button('Send now'), 'Send now')
    await w.pass(1000)
    await answer()
    expect(got).toEqual(['Next in bypassPermissions'])
  })

  test.each([...TASKS, 'a past chat of a project'].flatMap((kind) => HOW.flatMap((how) => ([['Auto', 'default'], ['Auto', 'plan'], ['Manual', 'plan']] as const).map(([choice, real]) => [kind, how, choice, real] as const))))(
    '%s that was %s: with %s on screen, an AI that stays in %s gets it once the person was told', async (kind, how, choice, real) => {
      await stopped(kind, CHOICES[choice], how, real, true)
      expect(label().map((name) => name?.toLowerCase())).toEqual([expect.stringMatching(new RegExp(`^(${choice}|${CHOICES[choice]})$`, 'i'))])
      await say('Next')
      await w.pass(1000)
      expect({ got, notice: notice() }).toEqual({ got: [], notice: [expect.stringContaining(`permissions started as ${real}, not `)] })
      await press(button('Send now'), 'Send now')
      await w.pass(1000)
      await answer()
      expect(got).toEqual([`Next in ${real}`])
    })

  test.each(each(['nothing', 'Bypass permissions']).filter(([kind]) => kind === 'a new chat of a task'))('%s that was %s after %s was chosen: the task has its own settings, as before', async (kind, how, choice) => {
    await stopped(kind, CHOICES[choice], how, 'bypassPermissions', false)
    expect(label()).toEqual(['Permissions: Not connected'])
    await say('Next')
    await w.pass(1000)
    await answer()
    expect({ asked, got }).toEqual({ asked: ['auto'], got: ['Next in auto'] })
  })

  test.each(TASKS.flatMap((kind) => HOW.map((how) => [kind, how] as const)))('%s that was %s after full access and then a refused Manual: goes out in Manual', async (kind, how) => {
    await stopped(kind, 'bypassPermissions', how, 'bypassPermissions', false, 'default')
    expect(label()).toEqual(['Manual'])
    await say('Next')
    await w.pass(1000)
    await answer()
    expect({ asked, got }).toEqual({ asked: ['default'], got: ['Next in default'] })
  })

  test.each(HOW.flatMap((how) => [false, true].map((refuses) => [how, refuses] as const)))('a past chat of a task that was %s after full access does not go on in that (the AI refuses another: %s)', async (how, refuses) => {
    await stopped('a past chat of a task', 'bypassPermissions', how, 'bypassPermissions', refuses)
    expect(label()).toEqual(['Permissions: Not connected'])
    await say('Next')
    await w.pass(1000)
    expect({ asked: new Set(asked), got, notice: notice() }).toEqual(refuses
      ? { asked: new Set(['default']), got: [], notice: [expect.stringContaining('permissions started as bypassPermissions, not Manual')] }
      : { asked: new Set(['default']), got: ['Next in default'], notice: [] })
    if (refuses) await press(button('Send now'), 'Send now')
    await w.pass(1000)
    await answer()
    expect(got).toEqual([`Next in ${refuses ? 'bypassPermissions' : 'default'}`])
  })

  test.each(['a past chat of a task', 'a new chat of a task'])('%s: a draft that was kept after full access does not go out in that', async (kind) => {
    await stopped(kind, 'bypassPermissions', 'closed', 'bypassPermissions', false)
    await openRow()
    await press(button('Resume conversation'), 'Resume conversation')
    await w.pass(1000)
    if (!button('Send draft')) await openRow()
    await press(button('Send draft'), 'Send draft')
    if (w.confirm) await press(button('Send text only', w.confirm), 'the confirmation')
    await w.pass(1000)
    // The task starts again, with its own settings.
    expect(got).toEqual(['Next in auto'])
  })

  /** As the person does it: in the window of the permission under the input. */
  const connect = async () => {
    await press(all('.ai-chat-mode__trigger').find(isShown), 'the permission')
    button('Connect to check', document.body)!.click()
  }
  const modeNamed = (name: string) => (name in CHOICES ? CHOICES[name as keyof typeof CHOICES] : name)
  const WHEN = ['before it is connected', 'while it is being connected', 'once it is connected'] as const
  const REAL = ['plan', 'default', 'auto', 'bypassPermissions']
  test.each([...TASKS, 'a past chat of a project'].flatMap((kind) => WHEN.flatMap((when) => (['Manual', 'Auto'] as const).flatMap((choice) => REAL.flatMap((real) => [false, true].map((refuses) => [kind, choice, when, real, refuses] as const))))))(
    '%s, with %s on screen: what is sent %s goes out in that, or waits once (the AI starts in %s, refuses another: %s)', async (kind, choice, when, real, refuses) => {
      const mode = CHOICES[choice]
      await stopped(kind, mode, 'stopped', real, refuses)
      if (when !== WHEN[0]) await connect()
      if (when === WHEN[2]) await w.pass(1000)
      const input = w.pane!.input!
      input.value = 'Next'
      input.dispatchEvent(new Event('input'))
      const named = label()
      ACTIONS.send(w, w.pane!)
      await w.pass(1500)
      const shown = named[0]?.startsWith('Permissions: ') ? choice : named[0]
      const first = { got: [...got], why: notice() }
      if (first.got.length) expect(first).toEqual({ got: [`Next in ${modeNamed(shown)}`], why: [] })
      else expect(first).toEqual({ got: [], why: [expect.stringMatching(/^Not sent yet: permissions started as .*, not .* press "Send now"/u)] })
      // The chat of a project is asked for the one on screen, and that of a task, once checked, for one that is not wider.
      if (!refuses && (when === WHEN[0] || !kind.endsWith('a task'))) expect(first.got).toEqual([`Next in ${mode}`])
      if (!first.got.length) await press(button('Send now'), 'Send now')
      await w.pass(1000)
      await answer()
      expect(got).toHaveLength(1)
      expect(waiting()).toEqual([])
    })

  test.each(['plan', 'default'])('a message that waited since the stop is not sent unsaid after a picked %s was refused in the checked chat of a task', async (pick) => {
    await stopped('a past chat of a task', 'auto', 'stopped', 'auto', true, undefined, 'Waits')
    await connect()
    await w.pass(1000)
    expect(waiting()).toEqual(['Not sent: Waits'])
    const row = button('Send now')
    void w.manager!.getConversation(live()!.id)!.setOption('mode', pick)
    row!.click()
    await w.pass(1500)
    expect(notice()).toEqual([expect.stringMatching(/^Not sent yet: permissions started as auto, not .* press "Send now"/u)])
    expect(got).toEqual([])
    expect(waiting()).toEqual(['Not sent: Waits'])
    await press(button('Send now'), 'Send now')
    await w.pass(1000)
    await answer()
    expect(got).toEqual(['Waits in auto'])
  })

  test.each([...TASKS, 'a past chat of a project'].flatMap((kind) => (['while it is being connected', 'once it is connected'] as const).flatMap((when) => ['plan', 'default', 'auto'].flatMap((pick) => [false, true].map((refuses) => [kind, when, pick, refuses] as const)))))(
    '%s: another permission is picked after %s (%s, refused: %s), and what is sent is meant for that one', async (kind, when, pick, refuses) => {
      const real = pick === 'auto' ? 'default' : 'auto'
      await stopped(kind, real, 'stopped', real, refuses)
      await connect()
      const write = () => {
        const input = w.pane!.input!
        input.value = 'Next'
        input.dispatchEvent(new Event('input'))
        ACTIONS.send(w, w.pane!)
      }
      if (when === 'once it is connected') await w.pass(1000)
      else write()
      const open = () => live() && w.manager!.getConversation(live()!.id)
      // The choices are there before the message goes out.
      for (let n = 0; n < 500 && !open()?.options.some(({ category }) => category === 'mode'); n += 1) await Promise.resolve()
      expect(got).toEqual([])
      void open()!.setOption('mode', pick)
      if (when === 'once it is connected') write()
      jest.mocked(Notice).mockClear()
      await w.pass(1500)
      const said = jest.mocked(Notice).mock.calls.map(([text]) => text)
      const isOpen = when === 'once it is connected'
      if (refuses) {
        expect(got).toEqual([])
        // It waits in the chat, or is in the box again with the reason.
        if (isOpen) expect(waiting()).toEqual(['Not sent: Next'])
        else if (kind.endsWith('a task')) expect([w.pane!.input!.value, said.length]).toEqual(['Next', 1])
        if (!isOpen) return
        await press(button('Send now'), 'Send now')
        await w.pass(1000)
        await answer()
        expect(got).toEqual([`Next in ${real}`])
      } else if (!isOpen && kind.endsWith('a task') && pick === 'auto') {
        // A wider one that was picked before it was open is to be picked again.
        expect({ got, box: w.pane!.input!.value, said }).toEqual({ got: [], box: 'Next', said: ['Permissions: Unconfirmed — select again'] })
      } else expect(got).toEqual([`Next in ${pick}`])
    })

  const STARTS = ['connects', 'sends'] as const
  const SHOWN = ['names it', 'is connecting'] as const
  test.each([...TASKS, 'a past chat of a project', 'a past chat with a Bot'].flatMap((kind) => [...REAL.map((other) => ['default', other] as const), ['auto', 'default'] as const, ['auto', 'plan'] as const].flatMap(([mine, other]) => STARTS.flatMap((start) => SHOWN.flatMap((first) => [false, true].map((refuses) => [kind, other, start, first, mine, refuses] as const))))))(
    '%s in two panes: the other, in %s, %s, and the first, which still %s, sends under %s before it is connected (the AI refuses another: %s)', async (kind, other, start, first, mine, refuses) => {
      await stopped(kind, mine, 'stopped', mine === 'auto' ? 'default' : 'auto', refuses)
      const one = w.pane!
      const { sessionId } = one.view['conversation']!
      const show = (pane: typeof one) => { while (w.pane !== pane) w.panes.push(w.panes.shift()!) }
      const isTask = kind.endsWith('a task')
      // The chat of a task has no choices until it is connected: it was chosen there before, and the first pane was not drawn again.
      if (isTask) w.manager!['chosenModes'].choose('claude', sessionId!, other)
      await openRight()
      await pastRow(sessionId!)
      const two = w.pane!
      if (!isTask && other !== mine) two.view['conversation']!.pickMode({ value: other, name: other })
      await w.pass(500)
      const names = [label()]
      const write = (text: string) => {
        const input = w.pane!.input!
        input.value = text
        input.dispatchEvent(new Event('input'))
        ACTIONS.send(w, w.pane!)
      }
      if (start === 'connects') await connect()
      else write('Two')
      show(one)
      names.push(label())
      if (first === 'is connecting') {
        all('.ai-chat-mode__trigger').find(isShown)!.click()
        button('Connect to check', document.body)!.click()
        expect(label()).toEqual(['Permissions: Connecting…'])
      }
      write('One')
      await w.pass(2000)
      await answer()
      await w.pass(1000)
      const before = [...got]
      const itsOwn = `Two in ${other}`
      // Nothing goes out in another permission than the one its own pane named. That of a pane which named none is as the task has it.
      const isNamed = names[0][0] !== 'Permissions: Not connected'
      for (const each of before) if (each.startsWith('One') || isNamed) expect([`One in ${mine}`, itsOwn]).toContain(each)
      const reasons = () => notice().length
      show(one)
      if (!before.some((each) => each.startsWith('One'))) {
        // It waits with why, or is in the box again.
        expect([waiting().includes('Not sent: One') && reasons() > 0, first === 'is connecting' && one.input!.value === 'One']).toContain(true)
        if (one.input!.value === 'One') ACTIONS.send(w, one)
        await w.pass(1000)
      }
      for (const pane of [one, two]) {
        show(pane)
        for (let n = 0; n < 4; n += 1) {
          await answer()
          if (!button('Send now')) break
          expect(reasons()).toBeGreaterThan(0)
          await press(button('Send now'), 'Send now')
          await w.pass(1000)
        }
      }
      expect(got.map((each) => each.split(' in ')[0]).sort()).toEqual(start === 'connects' ? ['One'] : ['One', 'Two'])
    })

  const PICKS = [['Manual', 'auto'], ['Manual', 'bypassPermissions'], ['Auto', 'default'], ['Manual', 'plan']] as const
  test.each(TASKS.flatMap((kind) => PICKS.flatMap(([choice, then]) => (['connected', 'stopped', 'stopped, and the AI refuses another'] as const)
    .filter((other) => kind === 'a past chat of a task' || !other.endsWith('another')).map((other) => [kind, choice, then, other] as const))))(
    '%s in two panes, one still names %s: after %s was chosen in the other, which is %s, its message does not go out in that unsaid', async (kind, choice, then, other) => {
      const mode = CHOICES[choice]
      await stopped(kind, mode, 'stopped', then, false)
      const first = w.pane!
      const { sessionId } = first.view['conversation']!
      await openRight()
      await pastRow(sessionId!)
      expect(w.pane!.view['conversation']?.sessionId).toBe(sessionId)
      await say('other')
      await w.pass(1000)
      await answer()
      expect(got).toEqual([`other in ${mode}`])
      const { id } = live()!
      await w.manager!.getConversation(id)!.setOption('mode', then)
      for (const session of w['sessions'].values()) session.mode = then
      if (other !== 'connected') w.manager!.stopRun(id)
      const { prepare } = w
      if (other.endsWith('another')) w.prepare = (process) => {
        prepare?.(process)
        process.setConfigOption = () => Promise.reject(new AcpRequestError(-32603, 'refused'))
      }
      got = []
      while (w.pane !== first) w.panes.push(w.panes.shift()!)
      // Sent while the old name is still there.
      const input = first.input!
      input.value = 'Next'
      input.dispatchEvent(new Event('input'))
      expect(label()).toEqual([choice])
      ACTIONS.send(w, first)
      await w.pass(1000)
      if (kind === 'a past chat of a task' && other === 'stopped') {
        // It goes on without its task, and is asked for what is on screen.
        await answer()
        expect({ got, notice: notice() }).toEqual({ got: [`Next in ${mode}`], notice: [] })
        return
      }
      // Full access is not taken over: a task that starts again has its own settings.
      const real = other === 'stopped' && then === 'bypassPermissions' ? 'auto' : then
      expect({ got, notice: notice() }).toEqual({ got: [], notice: [expect.stringContaining(`permissions started as ${real}, not ${choice}`)] })
      await press(button('Send now'), 'Send now')
      await w.pass(1000)
      await answer()
      expect(got).toEqual([`Next in ${real}`])
    })

  test.each(HOW)('the task is started anew after Manual was chosen in its chat that was %s: it has its own settings', async (how) => {
    await stopped('a new chat of a task', 'default', how, 'default', false)
    const options = { host: 'claude', modelId: '', effort: 'automatic', mode: 'brainstorm', session: { prompt: 'Once more', cwd: '/vault' } }
    await w.manager!.startPreparedRun(await w.manager!.prepareSessionRun(note, options as never))
    await w.pass(1000)
    expect({ asked, got }).toEqual({ asked: ['auto'], got: ['Once more in auto'] })
  })

  const write = (pane: NonNullable<World['pane']>, text: string) => {
    pane.input!.value = text
    pane.input!.dispatchEvent(new Event('input'))
    ACTIONS.send(w, pane)
  }
  const turnTo = (pane: World['pane']) => { while (w.pane !== pane) w.panes.push(w.panes.shift()!) }
  /** Its AI ends by itself, and the chat is connected again. */
  const cutOff = async () => {
    w.processes.at(-1)!.die()
    await w.pass(500)
  }
  const again = async () => {
    await press(all('.ai-chat-mode__trigger').find(isShown), 'the permission')
    await press(button('Try again', document.body) ?? button('Connect to check', document.body), 'connecting')
  }
  /** Takes long enough to write in the middle of it. */
  const slowly = () => {
    const { prepare } = w
    w.prepare = (process) => {
      prepare?.(process)
      const resume = process.resumeSession.bind(process)
      process.resumeSession = async (id) => {
        await new Promise((resolve) => window.setTimeout(resolve, 1000))
        return resume(id)
      }
    }
  }

  const HELD_AS = ['the first message', 'one whose turn has come', 'one that is pressed in the middle of a reply', 'one that is written while it is connected again'] as const
  const SINCE = ['nothing else happens', 'the reply ends', 'the other pane sends another', 'it is cut off and connected again'] as const
  test.each([...TASKS, 'a past chat of a project', 'a past chat with a Bot'].flatMap((kind) => HELD_AS.flatMap((how) => SINCE.map((since) => [kind, how, since] as const))))(
    '%s: a message that was said to wait (%s) waits until it is pressed, also when %s', async (kind, how, since) => {
      const isInTwo = how === 'one whose turn has come' || how === 'one that is pressed in the middle of a reply'
      const isAgain = how === 'one that is written while it is connected again'
      await stopped(kind, isAgain ? 'auto' : 'default', 'stopped', 'auto', !isInTwo)
      const begin = (startingMode?: string) => {
        const { prepare } = w
        w.prepare = (process) => {
          prepare?.(process)
          if (startingMode) process.startingMode = startingMode
          Object.assign(process, { steering: () => Promise.resolve(true) })
          const steer = process.steer.bind(process)
          process.steer = (blocks, taken) => {
            const [first] = blocks
            got.push(`${first.type === 'text' ? first.text : ''} in ${modeOf(process)}`)
            return steer(blocks, taken)
          }
        }
      }
      begin()
      const one = w.pane!
      const { sessionId } = one.view['conversation']!
      const isTask = kind.endsWith('a task')
      if (isInTwo && isTask) w.manager!['chosenModes'].choose('claude', sessionId!, 'auto')
      await openRight()
      await pastRow(sessionId!)
      const two = w.pane!
      if (isInTwo) {
        if (!isTask) two.view['conversation']!.pickMode({ value: 'auto', name: 'auto' })
        await w.pass(100)
        write(two, 'Other')
        // The chat of a task names the new one in both panes soon.
        if (!isTask) await w.pass(500)
      }
      turnTo(one)
      if (isAgain) {
        write(one, 'Other')
        await w.pass(1000)
        await answer()
        await cutOff()
        begin('default')
        slowly()
        await again()
      }
      write(one, 'Kept')
      await w.pass(2000)
      if (how === 'one that is pressed in the middle of a reply') await press(button('Send now'), 'Send now')
      if (how === 'one whose turn has come') await answer()
      await w.pass(500)
      const kept = () => ({ went: got.filter((each) => each.startsWith('Kept')), waits: waiting().filter((each) => each.endsWith('Kept')), said: notice().length })
      const held = { went: [], waits: ['Not sent: Kept'], said: 1 }
      expect(kept()).toEqual(held)

      if (since === 'the reply ends') await answer()
      if (since === 'the other pane sends another') {
        turnTo(two)
        write(two, 'Another')
        await w.pass(1000)
        await answer()
        turnTo(one)
      }
      if (since === 'it is cut off and connected again') {
        await cutOff()
        await again()
        await w.pass(2000)
      }
      await w.pass(60_000)
      expect(kept()).toEqual({ ...held, said: expect.any(Number) })

      for (let n = 0; n < 4 && !kept().went.length; n += 1) {
        const row = all('.ai-chat__queued').find((each) => each.textContent?.includes('Kept'))!
        await press(button('Send now', row) ?? button('Send now'), 'Send now')
        await w.pass(1000)
        await answer()
      }
      await answer()
      expect(kept()).toMatchObject({ went: [expect.any(String)], waits: [] })
    })

  test.each(['a past chat of a project', 'a past chat with a Bot'])('%s: all that waits under the name of the one that was pressed waits with it, and what was written under the real one goes out', async (kind) => {
    await stopped(kind, 'default', 'stopped', 'auto', false)
    const { prepare } = w
    w.prepare = (process) => {
      prepare?.(process)
      Object.assign(process, { steering: () => Promise.resolve(true) })
    }
    const one = w.pane!
    await openRight()
    await pastRow(one.view['conversation']!.sessionId!)
    const two = w.pane!
    two.view['conversation']!.pickMode({ value: 'auto', name: 'auto' })
    write(two, 'Other')
    await w.pass(100)
    turnTo(one)
    write(one, 'First')
    await w.pass(100)
    turnTo(two)
    write(two, 'Its own')
    await w.pass(1000)
    turnTo(one)
    w.manager!.getConversation(live()!.id)!.send({ text: 'Second', attachments: [] }, 'user', { value: 'default', name: 'default' })
    await w.pass(500)
    await press(button('Send now'), 'Send now')
    expect(waiting()).toEqual(['Not sent: First', 'Send later: Its own', 'Not sent: Second'])
    await answer()
    await answer()
    await w.pass(60_000)
    expect({ got, rows: waiting() }).toEqual({ got: ['Other in auto', 'Its own in auto'], rows: ['Not sent: First', 'Not sent: Second'] })
  })

  test.each(TASKS.flatMap((kind) => ['plan', 'default'].map((real) => [kind, real] as const)))('%s in which Auto was picked is cut off, and the AI refuses it and stays in %s: what is written meanwhile waits once', async (kind, real) => {
    w.prepare = (process) => {
      process.startingMode = 'default'
      const tell = process.sayMode.bind(process)
      process.sayMode = () => tell(true)
    }
    await start(kind)
    await say('sent')
    await answer()
    await w.manager!.getConversation(live()!.id)!.setOption('mode', 'auto')
    await w.pass(500)
    expect(label()).toEqual(['auto'])
    await cutOff()
    got = []
    w.prepare = (process) => {
      process.startingMode = real
      const tell = process.sayMode.bind(process)
      process.sayMode = () => tell(true)
      process.setConfigOption = () => Promise.reject(new AcpRequestError(-32603, 'refused'))
      const prompt = process.prompt.bind(process)
      process.prompt = (blocks, done) => {
        const [first] = blocks
        got.push(`${first.type === 'text' ? first.text : ''} in ${modeOf(process)}`)
        return prompt(blocks, done)
      }
    }
    slowly()
    await again()
    write(w.pane!, 'Kept')
    await w.pass(3000)
    expect({ got, said: notice() }).toEqual({ got: [], said: [expect.stringContaining(`permissions started as ${real}, not auto`)] })
    await press(button('Send now'), 'Send now')
    await w.pass(1000)
    await answer()
    expect(got).toEqual([`Kept in ${real}`])
  })

  const NAMES = ['plan', 'default', 'acceptEdits', 'auto', 'bypassPermissions']
  const CUT = ['a new chat of a task', 'a new chat of a task whose note asks for one', 'a past chat of a task', 'a past chat of a project', 'a past chat with a Bot']
  const ASIDE = ['before it is connected again', 'while it is being connected again', 'once it is connected again'] as const
  test.each(CUT.flatMap((kind) => NAMES.flatMap((named) => NAMES.flatMap((real) => ASIDE.map((when) => [kind, named, real, when] as const)))))(
    '%s that is cut off in %s and comes back in %s: what is written %s does not go out in another one than was named unsaid', async (kind, named, real, when) => {
      const asks = kind.endsWith('asks for one')
      if (asks) meta = { ...meta, ai_task_args: ['--permission-mode', 'auto'] }
      got = []
      const begin = (startingMode: string, refuses: boolean) => {
        w.prepare = (process) => {
          process.startingMode = startingMode
          const tell = process.sayMode.bind(process)
          process.sayMode = () => tell(true)
          if (refuses) process.setConfigOption = (_, value) => { asked.push(String(value)); return Promise.reject(new AcpRequestError(-32603, 'refused')) }
          const prompt = process.prompt.bind(process)
          process.prompt = (blocks, done) => {
            const [first] = blocks
            got.push(`${first.type === 'text' ? first.text : ''} in ${modeOf(process)}`)
            return prompt(blocks, done)
          }
        }
      }
      begin('auto', false)
      await start(asks ? 'a new chat of a task' : kind)
      await say('sent')
      // The AI turns to another one by itself, as when it plans.
      const agent = w.processes.at(-1)!
      agent.configOptions = agent.configOptions.map((option) => option.category === 'mode' ? { ...option, currentValue: named } as never : option)
      agent.events.onConfig?.(agent.configOptions)
      await w.pass(500)
      await answer()
      const before = label()
      await cutOff()
      asked = []
      got = []
      begin(real, true)
      slowly()
      const pane = w.pane!
      if (when === ASIDE[0]) write(pane, 'Kept')
      await w.pass(200)
      if (when !== ASIDE[0] || label()[0]?.startsWith('Permissions: ')) await again().catch(() => undefined)
      if (when === ASIDE[2]) await w.pass(3000)
      if (when !== ASIDE[0]) write(pane, 'Kept')
      await w.pass(3000)
      // It was on screen before it was cut off. Once it is connected the real one is, and only one that is not within it is told of.
      const isWider = NAMES.indexOf(real) > NAMES.indexOf(named) || (named === 'auto' && real === 'acceptEdits')
      const isHeld = when === ASIDE[1] ? real !== named : when === ASIDE[2] && isWider
      expect(before.map((name) => name && modeNamed(name))).toEqual([named])
      if (when === ASIDE[0]) expect({ got, rows: waiting() }).toEqual({ got: [], rows: ['Not sent: Kept'] })
      else if (isHeld) expect({ got, rows: waiting(), said: notice() }).toEqual({ got: [], rows: ['Not sent: Kept'], said: [expect.stringMatching(/^Not sent yet: permissions started as .*, not .* press "Send now"/u)] })
      else expect({ got, said: notice() }).toEqual({ got: [`Kept in ${real}`], said: [] })
      for (let n = 0; n < 2 && !got.length; n += 1) {
        await press(button('Send now'), 'Send now')
        await w.pass(1000)
      }
      await answer()
      expect({ got, rows: waiting() }).toEqual({ got: [`Kept in ${real}`], rows: [] })
    })
})

describe('what was kept of the chat of a task in which no other permission was taken is not sent in a wider one than that on screen', () => {
  const FULL = 'bypassPermissions'
  const RANK = ['plan', 'default', 'auto', FULL]
  const modeOf = (process: FakeAcpClient) => String(process.configOptions.find(({ category }) => category === 'mode')?.currentValue)
  /** How the chat was before it was closed: what its note asks for, and what came of a wish for full access. */
  const BEFORE = { 'begun in plan': 'plan', 'begun in Manual': 'default', 'begun in Auto': 'auto', 'full access was refused': 'auto', 'full access was not answered': 'auto' }
  const CASES = ['a past chat of a task', 'a new chat of a task'].flatMap((kind) => (Object.keys(BEFORE) as (keyof typeof BEFORE)[]).flatMap((before) =>
    [false, true].flatMap((again) => ['default', 'auto', FULL].flatMap((real) => [false, true].map((refuses) => [kind, before, again, real, refuses] as const)))))

  test.each(CASES)('%s, %s (Obsidian started again=%s), and the AI comes back in %s (refuses another: %s)', async (kind, before, again, real, refuses) => {
    const mode = BEFORE[before]
    const got: string[] = []
    const begin = (startingMode: string, answer: 'takes' | 'refuses' | 'says nothing') => {
      w.prepare = (process) => {
        process.startingMode = startingMode
        const tell = process.sayMode.bind(process)
        process.sayMode = () => tell(true)
        const prompt = process.prompt.bind(process)
        process.prompt = (blocks, done) => {
          const [first] = blocks
          got.push(`${first.type === 'text' ? first.text : ''} in ${modeOf(process)}`)
          return prompt(blocks, done)
        }
        if (answer === 'refuses') process.setConfigOption = () => Promise.reject(new AcpRequestError(-32603, 'refused'))
        if (answer === 'says nothing') process.setConfigOption = () => new Promise(() => undefined)
      }
    }
    meta = { ...meta, ai_task_args: ['--permission-mode', mode] }
    for (const session of w['sessions'].values()) session.mode = mode
    begin(mode, before.endsWith('refused') ? 'refuses' : before.endsWith('answered') ? 'says nothing' : 'takes')
    await start(kind)
    await say('sent')
    await answer()
    expect(got).toEqual([`sent in ${mode}`])
    if (before.startsWith('full')) void w.manager!.getConversation(live()!.id)!.setOption('mode', FULL)
    await w.pass(500)
    await type('Keep')
    await close()
    if (again) await restart()
    for (const session of w['sessions'].values()) session.mode = mode
    got.length = 0
    begin(real, refuses ? 'refuses' : 'takes')
    const send = async () => {
      jest.mocked(Notice).mockClear()
      if (!button('Send draft')) await openRow()
      await press(button('Send draft'), 'Send draft')
      if (w.confirm) await press(button('Send text only', w.confirm), 'the confirmation')
      await w.pass(1000)
      return jest.mocked(Notice).mock.calls.flatMap(([text]) => (typeof text === 'string' && text.startsWith('Not sent yet') ? [text] : []))
    }
    await openRow()
    await press(button('Resume conversation'), 'Resume conversation')
    await w.pass(1000)
    const said = await send()
    if (refuses && RANK.indexOf(real) > RANK.indexOf(mode)) {
      expect({ said, got }).toEqual({ said: [expect.stringContaining(`permissions started as ${real}, not `)], got: [] })
      expect(await send()).toEqual([])
    }
    await answer()
    expect(got).toEqual([`Keep in ${refuses ? real : mode}`])
  })
})
