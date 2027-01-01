/**
 * What is written in a chat and not sent: where it is after the person goes to
 * another tab and back, closes the tab, or opens Obsidian again. The real pane
 * and the real manager; everything is pressed on screen.
 */
import { selectChatKindFor } from '../chatTabs/selectChatKind'
import { TFile } from 'obsidian'
import type { AiTaskManagerDeps } from '@/features/ai-task/services/AiTaskManager'
import { showAiChatRun } from '@/features/ai-task/ui/chat/showAiChat'
import { ACTIONS, type ActionName } from '../chatTabs/chatTabsActions'
import { AgentProcess, World, type Pane } from '../chatTabs/chatTabsWorld'

let mockPrepare: ((deps: AiTaskManagerDeps) => void) | undefined
jest.mock('@/features/ai-task/services/AiTaskManager', () => {
  const actual = jest.requireActual<typeof import('@/features/ai-task/services/AiTaskManager')>('@/features/ai-task/services/AiTaskManager')
  return { ...actual, AiTaskManager: new Proxy(actual.AiTaskManager, {
    construct(Target, args: [AiTaskManagerDeps]) {
      mockPrepare?.(args[0])
      return new Target(...args)
    },
  }) }
})
jest.mock('obsidian', () => jest.requireActual('../chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')))
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual('../chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual('../chatTabs/fakeShells').FakeFitAddon }))

const TASK = 'Tasks/T.md'
const TASK_ID = '00000000-0000-4000-8000-000000000001'
const file = Object.assign(new TFile(), { path: TASK, basename: 'T', stat: { mtime: 10, size: 20, ctime: 1 } })
const TEXT = 'not sent yet'
let w: World
const wait = (): Promise<void> => w.pass(500)
const pane = (): Pane => w.pane!

/** The task's note is there for the manager, also when it restores its runs. */
function withTask(deps: AiTaskManagerDeps): void {
  const app = w['app']
  Object.assign(app.vault, deps.app.vault, {
    getAbstractFileByPath: (path: string) => (path === TASK ? file : null),
    getFileByPath: (path: string) => (path === TASK ? file : null),
    cachedRead: () => Promise.resolve('## Prompt\nDo it'),
  })
  Object.assign(app.metadataCache, {
    getFileCache: (each: TFile) => (each === file ? { frontmatter: { taskId: TASK_ID, ai_task: true, ai_task_host: 'claude' } } : null),
  })
  Object.assign(deps, { app })
  deps.listTaskNotes = () => [file]
  deps.chatOriginProvider!.getOrigin = () => ({ project: 'Projects/Course.md' })
}

beforeEach(() => {
  jest.useFakeTimers()
  // As AcpClient does: it tells which session it has open, and that a turn has ended.
  const ids = new WeakMap<AgentProcess, string>()
  const { newSession, resumeSession, prompt } = AgentProcess.prototype
  jest.spyOn(AgentProcess.prototype, 'newSession').mockImplementation(async function (this: AgentProcess) {
    const id = await newSession.call(this)
    ids.set(this, id)
    return id
  })
  jest.spyOn(AgentProcess.prototype, 'resumeSession').mockImplementation(async function (this: AgentProcess, id: string) {
    const done = await resumeSession.call(this, id)
    ids.set(this, id)
    return done
  })
  jest.spyOn(AgentProcess.prototype, 'prompt').mockImplementation(async function (this: AgentProcess, blocks: Parameters<typeof prompt>[0], received?: () => void) {
    const reason = await prompt.call(this, blocks)
    if (reason === 'end_turn') received?.()
    return reason
  })
  Object.defineProperty(AgentProcess.prototype, 'currentSessionId', { configurable: true, get(this: AgentProcess) { return ids.get(this) ?? null } })
  mockPrepare = undefined
  w = new World()
  mockPrepare = withTask
  withTask(w.manager!['deps'])
  w.canRead = true
})
afterEach(() => {
  while (w.pane) w.closePane()
  w.manager?.dispose()
  mockPrepare = undefined
  Reflect.deleteProperty(AgentProcess.prototype, 'currentSessionId')
  jest.restoreAllMocks()
  jest.useRealTimers()
})

async function act(name: ActionName): Promise<void> {
  const press = ACTIONS[name] as (world: World, on: Pane) => unknown
  if (!press(w, pane())) throw new Error(`Nothing to press for ${name}`)
  await wait()
}
async function say(text: string): Promise<void> {
  const input = pane().input!
  input.value = text
  input.dispatchEvent(new Event('input'))
  await act('send')
  await act('reply')
}
function write(text: string): void {
  const input = pane().input!
  input.focus()
  input.value = text
  input.dispatchEvent(new Event('input'))
}
async function click(el: HTMLElement | null | undefined, what: string): Promise<void> {
  if (!el) throw new Error(`No ${what}`)
  selectChatKindFor(el)
  el.click()
  await wait()
}
const rowOf = (key: Row): HTMLElement | null =>
  pane().el.querySelector<HTMLElement>(`[data-${key.kind}="${key.id}"]:not(.is-hidden) .ai-chat__row-self`)
const tabOf = (id: string): HTMLElement | undefined => pane().tabs.find((tab) => tab.id === id)?.button
const images = (): number => pane().el.querySelectorAll('.ai-chat__composer img').length
const saved = (): boolean => JSON.stringify([...(w['storage']).entries()]).includes(TEXT)

interface Row { kind: 'run' | 'session'; id: string }
interface Chat { of: { id: string }; tab: string; row: Row; session?: string }
const here = (): { id: string } => pane().view['chatTab'] as unknown as { id: string }
const idOf = (chat: Chat): string => (pane().isMiddle ? chat.tab : pane().view['paneTabs'].includes(chat.of as never) ? chat.of.id : chat.tab)
const chatHere = (): string | undefined => {
  const tab = pane().view['chatTab'] as { sessionId?: string; conversation?: { sessionId?: string } } | null
  return tab?.conversation?.sessionId ?? tab?.sessionId
}

const live = async (start: ActionName): Promise<Chat> => {
  await act(start)
  await say('First')
  return { of: here(), tab: pane().shown, row: { kind: 'run', id: pane().shown }, session: chatHere() }
}
const past = async (id: string): Promise<Chat> => {
  await click(rowOf({ kind: 'session', id }), id)
  return { of: here(), tab: pane().shown, row: { kind: 'session', id }, session: id }
}
const blank = async (start: ActionName): Promise<Chat> => {
  await act(start)
  return { of: here(), tab: pane().shown, row: { kind: 'run', id: pane().shown } }
}
const KINDS: Record<string, () => Promise<Chat>> = {
  'no project': () => live('new'),
  project: () => live('new:course'),
  Bot: () => live('bot'),
  task: async () => {
    const m = w.manager!
    const run = await m.startPreparedRun(await m.prepareRun(file, { mode: 'chat' }), { instanceId: 'today' })
    void showAiChatRun(w['app'], run.id)
    await wait()
    await act('reply')
    return { of: here(), tab: pane().shown, row: { kind: 'run', id: run.id }, session: chatHere() }
  },
  'past chat': () => past('past-a'),
  'past chat of a project': () => past('past-b'),
  'past chat with a Bot': () => past('past-bot'),
  'past chat gone on with': async () => {
    await past('past-a')
    await say('Go on')
    return { of: here(), tab: pane().shown, row: { kind: 'run', id: w.manager!.getRuns().find(({ sessionId }) => sessionId === 'past-a')!.id }, session: 'past-a' }
  },
  'project, still answering': async () => {
    await act('new:course')
    const input = pane().input!
    input.value = 'First'
    input.dispatchEvent(new Event('input'))
    await act('send')
    return { of: here(), tab: pane().shown, row: { kind: 'run', id: pane().shown }, session: chatHere() }
  },
  'Bot in the middle': () => live('new'),
  'blank, Bot in the middle': () => blank('new'),
  'past chat with a Bot in the middle': async () => {
    await act('past')
    await act('past:first')
    return { of: here(), tab: pane().shown, row: { kind: 'session', id: 'past-bot' }, session: 'past-bot' }
  },
  // Nothing was sent in it.
  'blank, no project': () => blank('new'),
  'blank, project': () => blank('new:course'),
  'blank, Bot': () => blank('bot'),
}

const MIDDLE: ReadonlySet<string> = new Set(['Bot in the middle', 'blank, Bot in the middle', 'past chat with a Bot in the middle'])

/** Every place of the pane that a person can press, until the text is found. */
async function find(chat: Chat): Promise<string> {
  const seen = (how: string): string | undefined => {
    const inInput = pane().input?.value.includes(TEXT)
    if (!inInput && !pane().find('.ai-chat__body')?.textContent?.includes(TEXT)) return undefined
    const here = chatHere()
    const other = inInput && chat.session !== undefined && here !== undefined && here !== chat.session ? ` IN ANOTHER CHAT (${here})` : ''
    return `${how}${inInput ? '' : ' (read only)'}${other}`
  }
  let found = seen('at once')
  if (found) return found
  for (const { id } of pane().tabs) {
    tabOf(id)?.click()
    await wait()
    found = seen(id === idOf(chat) ? 'its tab' : 'another tab')
    if (found) return found
  }
  const rows = (): HTMLElement[] => Array.from(pane().el.querySelectorAll<HTMLElement>('[data-run]:not(.is-hidden), [data-session]:not(.is-hidden)'))
  for (const [at, { dataset }] of rows().entries()) {
    const row = rows()[at]?.querySelector<HTMLElement>('.ai-chat__row-self')
    selectChatKindFor(row)
    row?.click()
    await wait()
    found = seen(`its row (${dataset['run'] ? 'run' : 'past'})`)
    if (found) return found
  }
  if (pane().isMiddle) {
    ACTIONS.past(w, pane())
    await wait()
    ACTIONS['past:first'](w, pane())
    await wait()
    found = seen('the past chats')
    if (found) return found
  }
  const made = ACTIONS.new(w, pane())
  await wait()
  return (made && seen('a new chat')) || `LOST${saved() ? ', kept on the device' : ''}; rows: ${rows().map(({ dataset }) => (dataset['run'] ? 'run' : dataset['session'])).join()}`
}

type Away = 'stays' | 'another chat' | 'terminal' | 'list' | 'list, narrow'
type Back = 'tab' | 'row'
type Then = 'looks' | 'closes' | 'reopens' | 'reopens from there'
type Start = 'as opened' | 'row'

async function measure(kind: string, start: Start, away: Away, back: Back, then: Then, image = false): Promise<object> {
  w.openPane(MIDDLE.has(kind))
  await wait()
  // Another chat and a terminal are there to go to.
  const isPastBot = kind === 'past chat with a Bot in the middle'
  const first = isPastBot ? await KINDS[kind]() : undefined
  const other = away === 'another chat' ? await live(MIDDLE.has(kind) ? 'new' : 'new:codex') : undefined
  if (first && other) await click(tabOf(first.tab), 'its tab')
  if (away === 'terminal') await act('term')
  const terminal = away === 'terminal' ? pane().shown : ''
  const chat = first ?? (await KINDS[kind]())
  if (start === 'row') {
    const row = rowOf(chat.row)
    if (!row) return { skip: 'no row' }
    row.click()
    await wait()
  }
  write(TEXT)
  if (image) {
    const picture = { name: 'a.png', type: 'image/png', size: 4, arrayBuffer: () => Promise.resolve(new ArrayBuffer(4)) }
    pane().input!.dispatchEvent(Object.assign(new Event('paste'), { clipboardData: { files: [picture] } }))
  }
  await wait()
  const pictures = images()
  const wasSaved = saved()
  let leak = ''
  if (away !== 'stays') {
    if (away === 'another chat') await click(tabOf(other!.tab), 'the other tab')
    else if (away === 'terminal') await click(tabOf(terminal), 'the terminal')
    else if (away === 'list') {
      // Beside the chat, the list is only looked at.
      const lists = pane().el.querySelectorAll<HTMLElement>('.ai-chat__kinds button:not(.is-hidden)')
      await click(lists[0], 'the list')
      await click(lists[1], 'the list')
    } else {
      await act('narrow')
      await act('list')
    }
    if (pane().input?.value.includes(TEXT) && away !== 'list') leak = 'LEAK '
    if (then !== 'reopens from there') {
      const to = back === 'tab' ? tabOf(idOf(chat)) : rowOf(chat.row)
      if (!to) return { skip: `no ${back}` }
      await click(to, back)
    }
  }
  const input = pane().input?.value ?? '(no box)'
  const state = { saved: wasSaved, input: leak + (input === TEXT ? 'there' : input === '' ? 'EMPTY' : input), ...(image ? { images: `${pictures}>${images()}` } : {}) }
  if (then === 'looks') return { ...state, found: input === TEXT ? 'at once' : await find(chat) }
  if (then === 'closes') {
    const tab = pane().tabs.find(({ id }) => id === idOf(chat))
    if (!tab) return { skip: 'no tab' }
    await click(tab.close, 'its ×')
    ACTIONS.yes(w, pane())
    await wait()
    return { ...state, found: (w.confirm ? 'asks; ' : '') + (await find(chat)) }
  }
  w.reload()
  await wait()
  return { ...state, found: await find(chat) }
}


const RESUMED = ['no project', 'project', 'task', 'past chat gone on with', 'project, still answering']
const from = (kinds: string[], aways: readonly Away[]) => kinds.flatMap((kind) => aways.map((away) => ({ kind, away })))
const GONE = ['another chat', 'terminal', 'list', 'list, narrow'] as const

test.each(from(RESUMED, GONE))('opened by its row: the text is there after $away and its tab ($kind)', async ({ kind, away }) => {
  expect(await measure(kind, 'row', away, 'tab', 'looks')).toMatchObject({ input: 'there' })
})
test.each(from(RESUMED, GONE))('opened by its row, $away, its tab, ×: the text can be had back ($kind)', async ({ kind, away }) => {
  expect(await measure(kind, 'row', away, 'tab', 'closes')).toMatchObject({ found: expect.not.stringContaining('LOST') as unknown })
})
test.each(Object.keys(KINDS).filter((kind) => !MIDDLE.has(kind)))('written, Obsidian again: the text can be had back (%s)', async (kind) => {
  expect(await measure(kind, 'as opened', 'stays', 'tab', 'reopens')).toMatchObject({ found: expect.not.stringContaining('LOST') as unknown })
})
