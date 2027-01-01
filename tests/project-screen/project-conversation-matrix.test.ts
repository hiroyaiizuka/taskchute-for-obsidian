import { setImmediate } from 'node:timers/promises'
import { TFile, type App } from 'obsidian'
import type { ConversationRecord } from '@/features/ai-task/chat/ConversationRecord'
import { ChatThreadStore, moveOrigin, threadKey, type ChatThread } from '@/features/ai-task/chat/ChatThreadStore'
import type { ChatItem } from '@/features/ai-task/chat/ChatTranscript'
import { projectConversation } from '@/features/coordinator/projectConversation'
import { links, moveConversation } from '@/features/coordinator/projectLinks'

jest.mock('obsidian', () => ({
  ...jest.requireActual('obsidian'),
  // A call log for each icon would retain every detached composer in the matrix.
  setIcon: (element: HTMLElement, id: string) => element.setAttribute('data-icon', id),
  MarkdownRenderer: { render: async (_app: App, text: string, el: HTMLElement) => { el.textContent = text } },
}))

const names = ['A', 'B'] as const
type Name = typeof names[number]
type Host = 'claude' | 'codex'
type Words = { host: Host; sent: string[]; draft: string; waiting?: string; replies?: string[] }
type Project = { exists: boolean; current?: Words; previous: Words[] }
type State = {
  folder: string
  folderExists: boolean
  host: Host
  projects: Record<Name, Project>
  serial: number
  storage: Record<string, string>
  history: Record<string, ChatItem[]>
  running: string[]
  indexDown?: boolean
  pendingMoves?: [string, string | null][]
}

const absent = (): Project => ({ exists: false, previous: [] })
const initial = (): State => ({
  folder: 'Projects', folderExists: true, host: 'claude', projects: { A: absent(), B: absent() },
  serial: 0, storage: {}, history: {}, running: [],
})
const copy = (s: State): State => JSON.parse(JSON.stringify(s))
const path = (s: State, name: Name) => `${s.folder}/${name}.md`
const records = 'taskchute-plus.conversations.v1'
const index = 'taskchute-plus.project-chat-ids'
const fresh = 'Start a new conversation'
const resume = 'Continue the previous conversation'

beforeAll(() => {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})

function check(label: string, actual: unknown, wanted: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
    throw new Error(`${label}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(wanted)}`)
  }
}

// Only the vault and AI are simulated. A resumed agent sees its own transcript.
function device(s: State) {
  const files = new Map<string, TFile>()
  for (const name of names) if (s.projects[name].exists) create(name)
  const writes: string[] = []
  const deliveries: string[][] = []
  let failIndex = false
  let notifying = false
  const indexError = new Error('index write failed')
  const app = {
    vault: { getFileByPath: (p: string) => files.get(p) },
    metadataCache: { getFileCache: () => null },
    loadLocalStorage: (key: string): unknown => JSON.parse(s.storage[key] ?? 'null'),
    saveLocalStorage(key: string, value: unknown) {
      if ((failIndex || (s.indexDown && (notifying || s.pendingMoves))) && key === index) {
        failIndex = false
        writes.push('failed index')
        throw indexError
      }
      writes.push(key)
      s.storage[key] = JSON.stringify(value)
      if (key === index) delete s.pendingMoves
    },
  } as unknown as App
  const threads = new ChatThreadStore(app)
  let defer = false
  let receipt: (() => void) | undefined
  function agent({ id, host, project, sessionId }: ChatThread) {
    const key = threadKey(host, sessionId)
    const items = [...s.history[key] ?? []]
    const listeners = new Set<() => void>()
    return {
      host, sessionId, items, phase: { kind: 'idle' },
      options: [], commandList: () => ({ source: 'live', commands: [] }),
      coordinatorSettings: () => 'ready',
      resumeCoordinatorSettings: () => {},
      run: { host, sessionId, origin: { role: 'coordinator' as const, project } },
      onChange(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn) },
      stopReply: () => {},
      end() {
        active.delete(id)
        s.running = s.running.filter(run => run !== id)
      },
      sendCoordinator({ text }: { text: string }, receive: () => void) {
        deliveries.push([project!, host, text])
        threads.keep({ id, project, host, sessionId, role: 'coordinator', name: project! })
        items.push({ kind: 'user', id: items.length, text, attachments: [] })
        if (defer) {
          this.phase.kind = 'working'
          listeners.forEach(fn => fn())
          receipt = () => {
            if (active.get(id) === this) {
              items.push({ kind: 'reply', id: items.length, text: 'reply to ' + text })
              s.history[key] = items
            }
            receive()
            this.phase.kind = 'idle'
            listeners.forEach(fn => fn())
          }
        } else {
          s.history[key] = items
          receive()
        }
        return true
      },
    }
  }
  const active = new Map<string, ReturnType<typeof agent>>()
  for (const thread of threads.list()) if (s.running.includes(thread.id)) active.set(thread.id, agent(thread))
  const manager = {
    getRun: (id: string) => active.get(id)?.run,
    stopRun: (id: string) => active.get(id)?.end(),
    getChatThreads: () => threads,
    getConversation: (id: string) => active.get(id),
    openCoordinator(request: { id: string; host: Host; project: string; sessionId?: string }) {
      const chat = agent({ ...request, name: request.project, sessionId: request.sessionId ?? 'session-' + request.id })
      active.set(request.id, chat)
      if (!s.running.includes(request.id)) s.running.push(request.id)
      return chat
    },
    getSessionHistory: () => ({ history: {
      refresh: () => {},
      page: ({ only }: { only: Set<string> }) => ({
        items: threads.list().filter(t => only.has(threadKey(t.host, t.sessionId)))
          .map(t => ({ host: t.host, id: t.sessionId })),
      }),
    } }),
    readPastChat: ({ host, id }: { host: Host; id: string }) => ({ items: s.history[threadKey(host, id)] }),
  }
  const plugin = {
    app, aiTaskManager: manager, licenseManager: { isActive: () => true },
    settings: { aiTaskEnabled: true, get aiTaskEnabledHosts() { return [s.host] } },
    pathManager: { getAiLogsPath: () => 'AI', getAiLogsMonthPath: () => 'AI/month' },
  } as unknown as Parameters<typeof projectConversation>[0]

  async function open(name: Name) {
    const p = path(s, name)
    const { containerEl: root, dispose } = await projectConversation(plugin,
      { file: files.get(p)!, path: p, signal: new AbortController().signal }, () => {})
    const input = root.querySelector('textarea')!
    const send = root.querySelector<HTMLButtonElement>('.ai-chat__send')!
    const button = (text: string) => Array.from(root.querySelectorAll('button')).find(b => b.textContent === text && !b.disabled)
    function write(text: string, fault = false) {
      failIndex = fault
      input.value = text
      input.dispatchEvent(new Event('input'))
      failIndex = false
    }
    async function read() {
      const details = Array.from(root.querySelectorAll('details'))
      for (const el of details) el.dispatchEvent(new Event('toggle'))
      // Drain the history reader and its toggle callback before sampling the DOM.
      if (details.length) await setImmediate()
      const texts = (el: Element, css: string) => Array.from(el.querySelectorAll(css), node => node.textContent)
      return {
        draft: input.value, sent: texts(root, '.ai-chat__messages .ai-chat__user-text, .ai-chat__queued-text'),
        previous: details.map(el => texts(el, 'pre').sort()).filter(group => group.length).sort(),
      }
    }
    return { input, send, button, write, read, dispose, root }
  }
  function notify(from: string, to?: string, fault = false) {
    for (const [old, file] of [...files]) if (old === from || old.startsWith(from + '/')) {
      files.delete(old)
      if (to) {
        file.path = to + old.slice(from.length)
        files.set(file.path, file)
      }
    }
    if (to) {
      threads.rename(from, to)
      for (const chat of active.values()) moveOrigin(chat.run.origin, from, to)
    }
    const before = writes.length
    updateIndex(from, to, fault || !!s.indexDown)
    if (s.indexDown && writes.slice(before).includes('failed index')) (s.pendingMoves ??= []).push([from, to ?? null])
  }
  function updateIndex(from: string, to?: string, fault = false) {
    failIndex = fault
    notifying = true
    try {
      moveConversation(app, from, to, plugin.aiTaskManager)
    } catch (error) {
      // The vault already changed. Handle only the injected error at the event boundary.
      if (error !== indexError) throw error
    } finally { failIndex = notifying = false }
  }
  function create(name: Name) {
    const p = path(s, name)
    files.set(p, Object.assign(new TFile(), { path: p, basename: name }))
  }
  // Rebuild only the memory-only index changes, never the thread rename or a new delivery.
  for (const [from, to] of s.pendingMoves ?? []) updateIndex(from, to ?? undefined, true)
  function finishReply() {
    if (!receipt) throw new Error('No pending delivery')
    receipt()
    receipt = undefined
  }
  return { app, threads, open, deliveries, writes, notify, create, finishReply, delay: () => { defer = true } }
}

const perFile = ['create', 'delete', 'rename', 'write', 'send', 'clear', 'continue', 'new', 'indexFault',
  'offlineDelete', 'offlineRename', 'offlineReplace', 'replyRename', 'replyDelete', 'replySwitch', 'replyNew', 'twoWindows'] as const
const folderRenames = ['renameFolder', 'folderThenNotes', 'notesThenFolder'] as const
type FolderRename = typeof folderRenames[number]
type Action = `${typeof perFile[number]}${Name}` | FolderRename | 'deleteFolder' | 'restart' | 'disable' | 'restore'
  | 'breakIndex' | 'recoverIndex'
const actions: Action[] = [
  ...names.flatMap(n => perFile.map(op => `${op}${n}` as const)),
  ...folderRenames, 'deleteFolder', 'restart', 'disable', 'restore', 'breakIndex', 'recoverIndex',
]

function remove(p: Project) {
  if (p.current) p.previous.unshift(p.current)
  delete p.current
  p.exists = false
}

function rename(s: State, d: ReturnType<typeof device>, name: Name, other: Name) {
  d.notify(path(s, name), path(s, other))
  const source = s.projects[name]
  const target = s.projects[other]
  // An unobserved deletion left the old destination attached to its name.
  if (target.current) source.previous.push(target.current)
  source.previous.push(...target.previous)
  s.projects[other] = source
  s.projects[name] = absent()
}

function renameFolder(s: State, d: ReturnType<typeof device>, order: FolderRename | 'notesOnly') {
  const to = s.folder === 'Projects' ? 'Moved' : 'Projects'
  // Both notifications describe one move, so each carries the original path.
  function notes() {
    for (const name of names) if (s.projects[name].exists) d.notify(path(s, name), `${to}/${name}.md`)
  }
  if (order === 'notesThenFolder' || order === 'notesOnly') notes()
  if (order !== 'notesOnly') d.notify(s.folder, to)
  if (order === 'folderThenNotes') notes()
  s.folder = to
}

async function step(s: State, action: Action) {
  if (action === 'breakIndex') { s.indexDown = true; return }
  if (action === 'recoverIndex') { delete s.indexDown; return }
  // Closing with an unsaved memory-only move is a known limitation.
  if (s.pendingMoves && (action === 'restart' || action.startsWith('offline'))) return
  if (action === 'restart') { s.running = []; return }
  if (action === 'disable' || action === 'restore') {
    s.host = action === 'disable' ? 'codex' : 'claude'
    return
  }
  if (action === 'deleteFolder') {
    if (!s.folderExists) return
    const d = device(s)
    s.folderExists = false
    d.notify(s.folder)
    for (const n of names) remove(s.projects[n])
    return
  }
  const order = folderRenames.find(op => op === action)
  if (order) {
    if (s.folderExists) renameFolder(s, device(s), order)
    return
  }
  const name = action.slice(-1) as Name
  const op = action.slice(0, -1)
  const p = s.projects[name]
  const from = path(s, name)
  const other = name === 'A' ? 'B' : 'A'
  if (op === 'create') { s.folderExists = true; p.exists = true; return }
  if (!p.exists) return
  if (op.startsWith('offline')) {
    if (op === 'offlineRename' && s.projects[other].exists) return
    s.running = []
    if (op === 'offlineRename') s.projects[other].exists = true
    p.exists = op === 'offlineReplace'
    return
  }
  if (op === 'delete') {
    device(s).notify(from)
    remove(p)
    return
  }
  if (op === 'rename') {
    if (!s.projects[other].exists) rename(s, device(s), name, other)
    return
  }
  if (s.indexDown && s.pendingMoves) return
  const choice = !p.current && p.previous.length > 0
  const saved = p.current ?? p.previous[0]
  const disabled = saved && saved.host !== s.host
  if (op === 'new' && !choice && !disabled) return
  if (op === 'continue' && (!choice || disabled)) return
  if (op !== 'continue' && op !== 'new' && (choice || disabled)) return
  const during = op.startsWith('reply')
  if (during && (s.indexDown || (op === 'replyRename' && s.projects[other].exists))) return
  if ((op === 'send' || during) && p.current?.waiting) return
  if ((op === 'send' || op === 'clear' || during) && !p.current?.draft) return
  if (op === 'indexFault' && (p.current?.draft || p.current?.sent.length)) return
  const d = device(s)
  const ui = await d.open(name)
  const expected: string[][] = []
  try {
    if (op === 'continue' || op === 'new') {
      const button = ui.button(op === 'new' ? fresh : resume)
      if (!button) throw new Error(action + ' is missing')
      button.click()
      if (p.current) p.previous.unshift(p.current)
      p.current = op === 'new' ? { host: s.host, draft: '', sent: [] } : p.previous.shift()
    } else {
      const words = p.current ??= { host: s.host, draft: '', sent: [] }
      if (during) {
        expected.push([from, s.host, words.draft])
        d.delay()
        ui.send.click()
        check(action + ' pending delivery', d.deliveries, expected)
        const id = links(d.app).find(l => !l.deleted && l.path === from)!.id
        if (op === 'replyRename') rename(s, d, name, other)
        else if (op === 'replyDelete') {
          d.notify(from)
          remove(p)
        } else {
          s.host = s.host === 'claude' ? 'codex' : 'claude'
          ui.dispose()
          const second = await d.open(name)
          const start = second.button(fresh)
          if (!start) throw new Error('missing choice during reply')
          if (op === 'replyNew') {
            start.click()
            p.previous.unshift(words)
            p.current = { draft: '', sent: [], host: s.host }
          }
          second.dispose()
        }
        d.finishReply()
        if (op === 'replyDelete' || op === 'replyNew') words.waiting = words.draft
        if (s.running.includes(id)) {
          words.sent.push(words.draft)
          words.replies = [...words.replies ?? [], 'reply to ' + words.draft]
        }
        words.draft = ''
        if (op === 'replyDelete') check('deleted run stopped', s.running.includes(id), false)
      } else if (op === 'send') {
        expected.push([from, s.host, words.draft])
        ui.send.click()
        words.sent.push(words.draft)
        words.draft = ''
      } else {
        const observer = op === 'twoWindows' ? await d.open(name) : undefined
        try {
          words.draft = op === 'clear' ? '' : words.draft + name + ++s.serial
          ui.write(words.draft, op === 'indexFault')
          if (observer) check('second window', [observer.input.value, observer.send.disabled], [words.draft, true])
        } finally { observer?.dispose() }
      }
    }
  } finally { ui.dispose() }
  check(action + ' deliveries', d.deliveries, expected)
}

async function run(...steps: Action[]) {
  const s = initial()
  for (const action of steps) await step(s, action)
  return s
}

const sent: Action[] = ['createA', 'writeA', 'sendA']
const recreated: Action[] = [...sent, 'deleteA', 'createA']
const switched: Action[] = [...recreated, 'newA']

test.each([
  ['draft', 'sent'], ['draft', 'draft'], ['sent', 'sent'], ['sent', 'draft'],
])('review 1: A %s replaces offline-deleted B %s', async (a, b) => {
  const s = await run('createA', 'writeA')
  if (a === 'sent') await step(s, 'sendA')
  await step(s, 'createB')
  await step(s, 'writeB')
  if (b === 'sent') await step(s, 'sendB')
  s.projects.B.exists = false
  await step(s, 'restart')
  const d = device(s)
  d.notify(path(s, 'A'), path(s, 'B'))
  const ui = await d.open('B')
  const live = links(d.app).filter(l => !l.deleted && l.path === path(s, 'B'))
  expect({ ...await ui.read(), readOnly: ui.input.readOnly, sendDisabled: ui.send.disabled, live: live.length, sentToAI: d.deliveries })
    .toEqual({ draft: a === 'draft' ? 'A1' : '', sent: a === 'sent' ? ['A1'] : [],
      previous: [['B2']], readOnly: false, sendDisabled: a === 'sent', live: 1, sentToAI: [] })
  ui.dispose()
})

test.each([...folderRenames, 'notesOnly' as const].flatMap(order =>
  ['sent', 'draft', 'working'].map(state => ({ order, state })),
))('folder move $order keeps the $state link and archives the former destination', async ({ order, state }) => {
  // Projects/B disappeared offline. Move Moved/B onto its still-indexed path.
  const s = await run('createB', 'writeB', 'sendB', 'offlineDeleteB')
  s.folder = 'Moved'
  s.projects.B = { exists: true, previous: [] }
  const d = device(s)
  const ui = await d.open('B')
  ui.write('source')
  if (state === 'working') d.delay()
  if (state !== 'draft') ui.send.click()
  const id = links(d.app).find(l => l.path === 'Moved/B.md')!.id
  if (state === 'working') expect(s.storage[records]).toContain('source')
  renameFolder(s, d, order)
  if (state === 'working') d.finishReply()
  ui.dispose()
  const all = links(d.app)
  expect(all.filter(l => !l.deleted).map(l => [l.path, l.id])).toEqual([['Projects/B.md', id]])
  expect(all.filter(l => l.deleted).map(l => l.path)).toEqual(['Projects/B.md'])
  if (state === 'working') {
    const thread = d.threads.list().find(t => t.id === id)!
    expect(all.find(l => l.id === id)?.sessionId).toBe(thread.sessionId)
    expect(Object.keys(JSON.parse(s.storage[records] ?? 'null') ?? {})).toEqual([])
  }
  expect(d.deliveries).toEqual(state === 'draft' ? [] : [['Moved/B.md', 'claude', 'source']])
  await step(s, 'restart')
  const reopened = device(s)
  const next = await reopened.open('B')
  expect(next.input.readOnly).toBe(false)
  expect(next.send.disabled).toBe(state !== 'draft')
  expect(await next.read()).toEqual({
    draft: state === 'draft' ? 'source' : '', sent: state === 'draft' ? [] : ['source'], previous: [['B1']],
  })
  if (state === 'working') expect(next.root.querySelector('[data-kind=reply]')?.textContent).toBe('reply to source')
  expect(reopened.deliveries).toEqual([])
  next.dispose()
})

test.each(['rename draft', 'rename sent', 'delete draft'])('review 2: index unavailable on %s', async scenario => {
  const s = await run('createA', 'writeA')
  const delivered = scenario === 'rename sent'
  if (delivered) await step(s, 'sendA')
  const rename = scenario !== 'delete draft'
  const d = device(s)
  d.notify(path(s, 'A'), rename ? path(s, 'B') : undefined, true)
  expect(d.writes).toContain('failed index')
  d.create('A')
  const a = await d.open('A')
  const b = rename ? await d.open('B') : undefined
  expect({
    draft: a.input.value, readOnly: a.input.readOnly, sendDisabled: a.send.disabled, choice: !!a.button(fresh),
    moved: b && await b.read(), readOnlyB: b?.input.readOnly, sendDisabledB: b?.send.disabled, sentToAI: d.deliveries,
  }).toEqual({
    draft: '', readOnly: !rename, sendDisabled: true, choice: !rename,
    moved: rename ? { draft: delivered ? '' : 'A1', sent: delivered ? ['A1'] : [], previous: [] } : undefined,
    readOnlyB: rename ? false : undefined, sendDisabledB: rename ? delivered : undefined, sentToAI: [],
  })
  a.dispose()
  b?.dispose()
})

test('1A: renaming a project keeps its previous transcript readable', async () => {
  const d = device(await run(...switched, 'renameA'))
  const ui = await d.open('B')
  expect((await ui.read()).previous).toEqual([['A1']])
  ui.dispose()
})

test('1B: reusing the vacated name cannot offer another project’s session or lock the editor', async () => {
  const d = device(await run(...switched, 'renameA', 'createA'))
  const ui = await d.open('A')
  const offered = ui.button(resume)
  offered?.click()
  expect({ offered: !!offered, readOnly: ui.input.readOnly, sendDisabled: ui.send.disabled, escape: !!ui.button(fresh) })
    .toEqual({ offered: false, readOnly: false, sendDisabled: true, escape: false })
  ui.dispose()
})

test('1C: renaming before choosing keeps the choice and the old transcript', async () => {
  const d = device(await run(...recreated, 'renameA'))
  const ui = await d.open('B')
  expect([!!ui.button(resume), !!ui.button(fresh)]).toEqual([true, true])
  ui.button(resume)!.click()
  await setImmediate()
  expect((await ui.read()).sent).toEqual(['A1'])
  ui.dispose()
})

test('2: a draft survives loss of only the index write after choosing a new conversation', async () => {
  const s = await run(...switched)
  const d = device(s)
  const ui = await d.open('A')
  ui.write('字', true)
  ui.dispose()
  expect(s.storage[records]).toContain('字')
  if (d.writes.includes('failed index')) expect(d.writes.slice(0, 2)).toEqual([records, 'failed index'])
  const next = await d.open('A')
  const draft = next.input.value
  next.write(draft + '続')
  expect({ draft, readOnly: next.input.readOnly, blocked: next.send.disabled })
    .toEqual({ draft: '字', readOnly: false, blocked: false })
  next.dispose()
  expect(d.deliveries).toEqual([])
})

test('a first draft follows a rename before the failed index can recover on reopen', async () => {
  const s = await run('createA', 'indexFaultA', 'renameA', 'createA')
  const d = device(s)
  const moved = await d.open('B')
  const reused = await d.open('A')
  expect({ moved: moved.input.value, reused: reused.input.value, sent: d.deliveries })
    .toEqual({ moved: 'A1', reused: '', sent: [] })
  moved.dispose()
  reused.dispose()
})

test('a delete before index recovery still requires a choice when the name is reused', async () => {
  const s = await run('createA', 'indexFaultA', 'deleteA', 'createA')
  const d = device(s)
  const ui = await d.open('A')
  expect({ draft: ui.input.value, blocked: ui.send.disabled, choose: !!ui.button(fresh), sent: d.deliveries })
    .toEqual({ draft: '', blocked: true, choose: true, sent: [] })
  ui.dispose()
})

test('control: new conversation preserves previous text and delivers only the new draft', async () => {
  const s = await run(...switched, 'writeA', 'sendA', 'restart')
  const d = device(s)
  const ui = await d.open('A')
  expect(await ui.read()).toEqual({ draft: '', sent: ['A2'], previous: [['A1']] })
  ui.dispose()
  expect(d.deliveries).toEqual([])
})

function archive(words: Words[]) {
  return words.map(w => [...w.sent, ...w.replies ?? [], w.waiting ?? '', w.draft].filter(Boolean).sort())
    .filter(group => group.length).sort()
}

async function inspect(s: State) {
  const d = device(s)
  const failedRepairs = new Set<string>()
  for (const name of names) {
    const p = s.projects[name]
    if (!p.exists) continue
    const before = d.writes.length
    const original = s.storage[records]
    const ui = await d.open(name)
    try {
      const choice = !p.current && p.previous.length > 0
      const saved = p.current ?? p.previous[0]
      const disabled = saved && saved.host !== s.host
      if (choice || disabled) {
        check(name + ' blocked until choice', [ui.input.readOnly, ui.send.disabled], [true, true])
        if (!disabled) check(name + ' can continue', !!ui.button(resume), true)
        if (disabled && !choice) check(name + ' reason', !!ui.root.querySelector('[role=alert]')?.textContent, true)
        const start = ui.button(fresh)
        if (!start) throw new Error(name + ' no new conversation with ' + s.host)
        if (s.indexDown && s.pendingMoves) {
          check(name + ' previous while offline', (await ui.read()).previous, archive(p.previous))
          continue
        }
        // Exercise the escape on a snapshot, leaving the actual choice pending.
        const probe = device(copy(s))
        const next = await probe.open(name)
        next.button(fresh)!.click()
        await setImmediate()
        check(name + ' new editor', [next.input.readOnly, next.send.disabled], [false, true])
        check(name + ' after new', await next.read(), {
          draft: '', sent: [], previous: archive(p.current ? [p.current, ...p.previous] : p.previous),
        })
        check('automatic send on new', probe.deliveries, [])
        next.dispose()
      } else {
        // Only a still-failing first index repair can temporarily block a saved draft.
        const retryFailed = s.indexDown && s.pendingMoves && p.current?.draft && !p.current.sent.length &&
          !links(d.app).some(link => link.path === path(s, name)) && d.writes.slice(before).includes('failed index')
        if (retryFailed && (ui.input.readOnly || ui.send.disabled)) {
          failedRepairs.add(path(s, name))
          check(name + ' original during failed repair', s.storage[records], original)
          check(name + ' failed repair reason', !!ui.root.querySelector('[role=alert]')?.textContent, true)
          const recovered = copy(s)
          await step(recovered, 'recoverIndex')
          await inspect(recovered)
        } else check(name + ' editor', [ui.input.readOnly, ui.send.disabled], [false, !p.current?.draft])
        check(name + ' transcript', await ui.read(), {
          draft: p.current?.draft ?? '', sent: [...p.current?.sent ?? [], ...p.current?.waiting ? [p.current.waiting] : []],
          previous: archive(p.previous),
        })
        check(name + ' replies', Array.from(ui.root.querySelectorAll('[data-kind=reply]'), node => node.textContent),
          p.current?.replies ?? [])
      }
    } finally { ui.dispose() }
  }
  check('automatic send on open', d.deliveries, [])
  const all = links(d.app)
  const live = all.filter(l => !l.deleted).map(l => l.path)
  check('unique live paths', new Set(live).size, live.length)
  const history = d.threads.list().map(t => {
    const linked = all.filter(l => l.id === t.id)
    const items = s.history[threadKey(t.host, t.sessionId)] ?? []
    check('thread including deleted', linked.map(l => [l.path, l.host]), [[t.project, t.host]])
    if (items.length && !linked[0].sessionId) {
      const local: Record<string, ConversationRecord> = JSON.parse(s.storage[records] ?? 'null') ?? {}
      const row = Object.values(local).find(r => r.target.chatId === t.id && !r.target.sessionId)?.rows[0]
      check('session without receipt', row?.state, 'unconfirmed')
    }
    return [t.project, !!linked[0].deleted, t.host, items.filter(item => item.kind === 'user').map(item => item.text)]
  })
  const expectedHistory = names.flatMap(n => {
    const p = s.projects[n]
    return [p.current, ...p.previous].flatMap(w => w && (w.sent.length || w.waiting)
      ? [[path(s, n), w !== p.current, w.host, w.sent]] : [])
  })
  check('saved history', history.sort(), expectedHistory.sort())
  for (const link of all) {
    if (link.sessionId) check('indexed thread', d.threads.find(link.host, link.sessionId)?.id, link.id)
    if (!link.deleted) check('live project', names.some(n => s.projects[n].current && path(s, n) === link.path), true)
  }
  // Deleted drafts have no thread and may have no screen until the name is reused.
  const local: Record<string, ConversationRecord> = JSON.parse(s.storage[records] ?? 'null') ?? {}
  const drafts = Object.values(local).map(record => {
    const link = all.find(l => l.id === record.target.chatId && l.subjectId === record.target.subjectId)
    // A first write may still be unindexed when an offline change leaves no file to reopen.
    if (!link && !failedRepairs.has(record.target.path)) check('unindexed draft without file', names.some(n =>
      path(s, n) === record.target.path && !s.projects[n].exists), true)
    return [link?.path ?? record.target.path, !!link?.deleted, link?.host ?? record.target.host,
      record.draft?.text, record.rows.map(r => [r.text, r.state])]
  })
  const expected = names.flatMap(n => {
    const p = s.projects[n]
    return [p.current, ...p.previous].flatMap(w => w && (w.draft || w.waiting)
      ? [[path(s, n), w !== p.current, w.host, w.draft || undefined, w.waiting ? [[w.waiting, 'unconfirmed']] : []]] : [])
  })
  check('saved drafts', drafts.sort(), expected.sort())
}

type Branch = { state: State; trace: Action[]; count: number }

// Alpha-rename opaque ids consistently across storage, run references and history.
// Keep all text, path, ordering, revision equality and cross-record identities.
function snapshot(s: State) {
  const identifiers = new Map<string, string>()
  return JSON.stringify(s).replace(/ai-run-\d+-\d+-[a-f\d]{8}|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}/g, id => {
    if (!identifiers.has(id)) identifiers.set(id, (id.startsWith('ai-run') ? 'run' : 'uuid') + identifiers.size)
    return identifiers.get(id)!
  })
}

function experiment() {
  const failures = new Map<string, string>()
  const checked = new Set<string>()
  let failed = 0
  function record(trace: Action[], error: unknown) {
    if (!(error instanceof Error)) throw error
    const label = error.message.split(':')[0]
    if (!failures.has(label)) failures.set(label, trace.join(' → ') + ' / ' + error.message)
    failed++
  }
  async function advance(branch: Branch, action: Action) {
    const state = copy(branch.state)
    const trace = [...branch.trace, action]
    try { await step(state, action) } catch (error) { record(trace, error) }
    const key = snapshot(state)
    if (!checked.has(key)) {
      checked.add(key)
      try { await inspect(copy(state)) } catch (error) { record(trace, error) }
    }
    return { state, trace, count: branch.count, key }
  }
  function finish(count: number, complete = true) {
    if (complete) console.debug(`Project conversations: ${count} sequences, ${checked.size} distinct snapshots`)
    if (failed) throw new Error([
      `${count} sequences, ${checked.size} distinct snapshots, ${failed} failed checks`,
      ...failures.values(),
    ].join('\n'))
  }
  return { advance, finish }
}

const seeds: Action[][] = [[], [...sent, 'createB', 'writeB'], switched]

test('snapshot sharing preserves the history and the identity of each linked session', async () => {
  const s = await run(...sent, 'createB', 'writeB', 'sendB')
  const key = snapshot(s)
  const duplicate = await run(...sent, 'createB', 'writeB', 'sendB')
  expect(snapshot(duplicate)).toBe(key)
  const changed = copy(s)
  const [a, b] = Object.keys(changed.history)
  changed.history[a] = changed.history[b]
  expect(snapshot(changed)).not.toBe(key)
  const swapped = links(device(s).app)
  const [first, second] = swapped
  first.sessionId = second.sessionId
  s.storage[index] = JSON.stringify(swapped)
  expect(snapshot(s)).not.toBe(key)
})

test('a new A without a conversation must not silently adopt an offline-deleted B', async () => {
  const s = await run('createB', 'writeB', 'offlineDeleteB', 'createA', 'renameA')
  const d = device(s)
  const ui = await d.open('B')
  expect({ draft: ui.input.value, choose: !!ui.button(fresh), blocked: ui.send.disabled, sent: d.deliveries })
    .toEqual({ draft: '', choose: true, blocked: true, sent: [] })
  ui.dispose()
})

test('an unindexed B stays readable during a failed A deletion and sends only after recovery', async () => {
  const s = await run(...switched, 'createB')
  const d = device(s)
  const first = await d.open('B')
  first.write('B draft', true)
  first.dispose()
  const original = s.storage[records]
  expect(original).toContain('B draft')
  s.indexDown = true
  d.notify(path(s, 'A'))
  remove(s.projects.A)
  const blocked = await d.open('B')
  expect(await blocked.read()).toEqual({ draft: 'B draft', sent: [], previous: [] })
  if (blocked.input.readOnly) expect(links(d.app).filter(l => l.path === path(s, 'B'))).toEqual([])
  expect(s.storage[records]).toBe(original)
  expect(d.writes.filter(w => w === 'failed index').length).toBeGreaterThanOrEqual(2)
  expect(d.deliveries).toEqual([])
  blocked.dispose()
  delete s.indexDown
  const recovered = await d.open('B')
  expect(recovered.input.readOnly || recovered.send.disabled).toBe(false)
  expect(links(d.app).filter(l => !l.deleted && l.path === path(s, 'B'))).toHaveLength(1)
  expect(recovered.input.value).toBe('B draft')
  recovered.write('B edited')
  expect(d.deliveries).toEqual([])
  recovered.send.click()
  expect(d.deliveries).toEqual([[path(s, 'B'), 'claude', 'B edited']])
  recovered.dispose()
  await step(s, 'restart')
  const again = await device(s).open('B')
  expect(await again.read()).toEqual({ draft: '', sent: ['B edited'], previous: [] })
  again.dispose()
})

test('a delayed reply uses the Markdown renderer after a rename and restart', async () => {
  const s = await run('createA', 'writeA', 'replyRenameA', 'restart')
  const ui = await device(s).open('B')
  await setImmediate()
  expect(ui.root.querySelector('[data-kind=reply] .markdown-rendered')?.textContent).toBe('reply to A1')
  ui.dispose()
})

test.each([
  ['offlineReplaceA'], ['offlineRenameA'], ['twoWindowsA', 'sendA'],
  ['replyRenameA', 'restart'], ['replyDeleteA', 'createA'], ['replySwitchA', 'restore'],
  ['replyNewA', 'restart'], ['breakIndex', 'renameFolder', 'recoverIndex', 'renameA', 'restart'],
  ['breakIndex', 'deleteFolder', 'recoverIndex', 'createA', 'newA', 'restart'],
].map(steps => ({ steps })))('draft through $steps', async ({ steps }) => {
  await inspect(await run('createA', 'writeA', ...steps as Action[]))
})

async function splitBranches(seed: Action[], advance: ReturnType<typeof experiment>['advance'], parts: number) {
  let branches: Branch[] = [{ state: await run(...seed), trace: seed, count: 1 }]
  for (let depth = 1; depth <= 3; depth++) {
    // Unavailable actions leave the state unchanged. Merge only complete, identical snapshots.
    const next = new Map<string, Branch>()
    for (const branch of branches) for (const action of actions) {
      const result = await advance(branch, action)
      const key = result.key
      const known = next.get(key)
      if (known) known.count += result.count
      else next.set(key, result)
    }
    branches = [...next.values()]
    expect(branches.reduce((sum, b) => sum + b.count, 0)).toBe(actions.length ** depth)
  }
  const boundary = (i: number) => Math.floor(branches.length * i / parts)
  const groups = Array.from({ length: parts }, (_, i) => branches.slice(boundary(i), boundary(i + 1)))
  expect(groups.flat()).toEqual(branches)
  return groups
}

describe.each(seeds.map(seed => ({ seed })))('all length-four sequences after $seed', ({ seed }) => {
  const { advance, finish } = experiment()
  const parts = Array.from({ length: 10 }, (_, i) => i + 1)
  let groups: Branch[][] | undefined
  let count = 0
  let completed = 0

  test.each(parts)('part %i', async part => {
    // Any part can run first, including when selected alone with -t.
    groups ??= await splitBranches(seed, advance, parts.length)
    for (const branch of groups[part - 1]) for (const action of actions) {
      const result = await advance(branch, action)
      count += result.count
    }
    const complete = ++completed === parts.length
    if (complete) expect(count).toBe(actions.length ** 4)
    finish(count, complete)
  }, 60000)
})

test('2048 eight-action sequences, seed 310', async () => {
  const { advance, finish } = experiment()
  let random = 310
  const starts: State[] = []
  for (const seed of seeds) starts.push(await run(...seed))
  for (let i = 0; i < 2048; i++) {
    const seed = seeds[i % seeds.length]
    let branch: Branch = { state: starts[i % seeds.length], trace: seed, count: 1 }
    for (let j = 0; j < 8; j++) {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0
      branch = await advance(branch, actions[Math.floor(random / 2 ** 32 * actions.length)])
    }
  }
  finish(2048)
}, 60000)
