/**
 * A text that was sent is not in the box again, however Obsidian ended. The
 * real pane and the real manager; everything is pressed on screen.
 */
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
    getMarkdownFiles: () => [file],
    getAbstractFileByPath: (path: string) => (path === TASK ? file : null),
    getFileByPath: (path: string) => (path === TASK ? file : null),
    cachedRead: () => Promise.resolve('## Prompt\nDo it'),
  })
  Object.assign(app.metadataCache, {
    getFileCache: (each: TFile) => (each === file ? { frontmatter: { taskId: TASK_ID, ai_task: true, ai_task_host: 'claude' } } : null),
  })
  Object.assign(deps, { app })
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
  el.click()
  await wait()
}
const rowOf = (key: Row): HTMLElement | null =>
  pane().el.querySelector<HTMLElement>(`[data-${key.kind}="${key.id}"]:not(.is-hidden) .ai-chat__row-self`)

interface Row { kind: 'run' | 'session'; id: string }
interface Chat { of: { id: string }; tab: string; row: Row; session?: string }
const here = (): { id: string } => pane().view['chatTab'] as unknown as { id: string }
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

const disk = (): Map<string, unknown> => w['storage']
const copyOf = (from: Map<string, unknown>): [string, unknown][] => Array.from(from, ([key, value]) => [key, JSON.parse(JSON.stringify(value ?? null)) as unknown])
/** What the disk had at the moment Obsidian went away is all that the next window finds. */
function restart(end: () => void): void {
  const { reload } = w
  const newManager = w['newManager'].bind(w)
  let kept: [string, unknown][] | undefined
  const manager = w.manager!
  const prepare = manager.prepareForRendererReload.bind(manager)
  if (end === crash) kept = copyOf(disk())
  manager.prepareForRendererReload = () => {
    if (end === closesViewsFirst) for (const each of w.panes) void each.view.onClose()
    prepare()
    if (end === quitWithoutClosing) kept = copyOf(disk())
  }
  Object.assign(w, { newManager: () => {
    if (kept) {
      disk().clear()
      for (const [key, value] of kept) disk().set(key, value)
    }
    return newManager()
  } })
  reload.call(w)
  Object.assign(w, { newManager })
}
const crash = (): void => undefined
const quitWithoutClosing = (): void => undefined
const quit = (): void => undefined
/** Obsidian closes its views, and then the plugin. */
const closesViewsFirst = (): void => undefined
const ENDS = { 'gone at once': crash, 'quits, the pane is not closed': quitWithoutClosing, 'quits, the pane is closed': quit, 'quits, the pane is closed first': closesViewsFirst }

const KEPT = ['no project', 'project', 'task', 'past chat gone on with']
test.each(KEPT.flatMap((kind) => (['right after sending', 'in the middle of the reply', 'after the reply'] as const).flatMap((when) => (Object.keys(ENDS) as (keyof typeof ENDS)[]).map((end) => ({ kind, when, end })))))(
  'a text that was sent is not in the box again: $when, $end ($kind)', async ({ kind, when, end }) => {
    w.openPane()
    await wait()
    const chat = await KINDS[kind]()
    await click(rowOf(chat.row), 'its row')
    write(TEXT)
    await wait()
    ACTIONS.send(w, pane())
    if (when === 'right after sending') await w.settle()
    else await wait()
    if (when === 'after the reply') await act('reply')
    restart(ENDS[end])
    await wait()
    await click(pane().el.querySelector<HTMLElement>('[data-run]:not(.is-hidden) .ai-chat__row-self'), 'its row')
    expect(pane().input?.value ?? '').toBe('')
  })
