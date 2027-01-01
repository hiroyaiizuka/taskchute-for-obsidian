import { setImmediate } from 'node:timers/promises'
import { TFile, type App } from 'obsidian'
import type { ConversationRecord } from '@/features/ai-task/chat/ConversationRecord'
import { ChatThreadStore, moveOrigin, threadKey, type ChatThread } from '@/features/ai-task/chat/ChatThreadStore'
import type { ChatItem } from '@/features/ai-task/chat/ChatTranscript'
import { projectConversation } from '@/features/coordinator/projectConversation'
import { links, moveConversation } from '@/features/coordinator/projectLinks'

const names = ['A', 'B'] as const
type Name = typeof names[number]
type Host = 'claude' | 'codex'
type Words = { host: Host; sent: string[]; draft: string }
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

function check(label: string, actual: unknown, wanted: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
    throw new Error(`${label}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(wanted)}`)
  }
}

// Only the vault and AI are simulated. A resumed agent sees its own transcript.
function device(s: State) {
  const files = new Map<string, TFile>()
  for (const name of names) if (s.projects[name].exists) {
    const p = path(s, name)
    files.set(p, Object.assign(new TFile(), { path: p, basename: name }))
  }
  const writes: string[] = []
  const deliveries: string[][] = []
  let failIndex = false
  const indexError = new Error('index write failed')
  const app = {
    vault: { getFileByPath: (p: string) => files.get(p) },
    metadataCache: { getFileCache: () => null },
    loadLocalStorage: (key: string): unknown => JSON.parse(s.storage[key] ?? 'null'),
    saveLocalStorage(key: string, value: unknown) {
      if (failIndex && key === index) {
        failIndex = false
        writes.push('failed index')
        throw indexError
      }
      writes.push(key)
      s.storage[key] = JSON.stringify(value)
    },
  } as unknown as App
  const threads = new ChatThreadStore(app)
  function agent({ id, host, project, sessionId }: ChatThread) {
    const key = threadKey(host, sessionId)
    const items = s.history[key] ?? []
    return {
      host, sessionId, items, phase: { kind: 'idle' },
      run: { host, sessionId, origin: { role: 'coordinator' as const, project } },
      onChange: () => () => {},
      stopReply: () => {},
      end() {
        active.delete(id)
        s.running = s.running.filter(run => run !== id)
      },
      sendCoordinator({ text }: { text: string }, receive: () => void) {
        deliveries.push([project!, host, text])
        threads.keep({ id, project, host, sessionId, role: 'coordinator', name: project! })
        items.push({ kind: 'user', id: items.length, text, attachments: [] })
        s.history[key] = items
        receive()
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
    settings: { aiTaskEnabled: true, aiTaskEnabledHosts: [s.host] },
    pathManager: { getAiLogsPath: () => 'AI', getAiLogsMonthPath: () => 'AI/month' },
  } as unknown as Parameters<typeof projectConversation>[0]

  async function open(name: Name) {
    const p = path(s, name)
    const { containerEl: root, dispose } = await projectConversation(plugin,
      { file: files.get(p)!, path: p, signal: new AbortController().signal }, () => {})
    const input = root.querySelector('textarea')!
    const send = root.querySelector<HTMLButtonElement>('.mod-cta')!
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
        draft: input.value, sent: texts(root, '.ai-chat__messages .ai-chat__user-text'),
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
    failIndex = fault
    try {
      moveConversation(app, from, to, plugin.aiTaskManager)
    } catch (error) {
      // The vault already changed. Handle only the injected error at the event boundary.
      if (error !== indexError) throw error
    } finally { failIndex = false }
  }
  function create(name: Name) {
    const p = path(s, name)
    files.set(p, Object.assign(new TFile(), { path: p, basename: name }))
  }
  return { app, threads, open, deliveries, writes, manager: plugin.aiTaskManager, notify, create }
}

const perFile = ['create', 'delete', 'rename', 'write', 'send', 'clear', 'continue', 'new', 'indexFault'] as const
type Action = `${typeof perFile[number]}${Name}` | 'renameFolder' | 'deleteFolder' | 'restart' | 'disable' | 'restore'
const actions: Action[] = [
  ...names.flatMap(n => perFile.map(op => `${op}${n}` as const)),
  'renameFolder', 'deleteFolder', 'restart', 'disable', 'restore',
]

function remove(p: Project) {
  if (p.current) p.previous.unshift(p.current)
  delete p.current
  p.exists = false
}

async function step(s: State, action: Action) {
  if (action === 'restart') { s.running = []; return }
  if (action === 'disable' || action === 'restore') {
    s.host = action === 'disable' ? 'codex' : 'claude'
    return
  }
  const d = device(s)
  if (!s.folderExists && (action === 'renameFolder' || action === 'deleteFolder')) return
  if (action === 'deleteFolder') {
    s.folderExists = false
    moveConversation(d.app, s.folder, undefined, d.manager)
    for (const n of names) remove(s.projects[n])
    return
  }
  if (action === 'renameFolder') {
    const to = s.folder === 'Projects' ? 'Moved' : 'Projects'
    d.threads.rename(s.folder, to)
    moveConversation(d.app, s.folder, to)
    s.folder = to
    return
  }
  const name = action.slice(-1) as Name
  const op = action.slice(0, -1)
  const p = s.projects[name]
  const from = path(s, name)
  if (op === 'create') { s.folderExists = true; p.exists = true; return }
  if (!p.exists) return
  if (op === 'delete') {
    moveConversation(d.app, from, undefined, d.manager)
    remove(p)
    return
  }
  if (op === 'rename') {
    const other = name === 'A' ? 'B' : 'A'
    const target = s.projects[other]
    if (target.exists) return
    const to = path(s, other)
    d.threads.rename(from, to)
    moveConversation(d.app, from, to)
    p.previous.push(...target.previous)
    s.projects[other] = p
    s.projects[name] = absent()
    return
  }
  const choice = !p.current && p.previous.length > 0
  const saved = p.current ?? p.previous[0]
  const disabled = saved && saved.host !== s.host
  if (op === 'new' && !choice && !disabled) return
  if (op === 'continue' && (!choice || disabled)) return
  if (op !== 'continue' && op !== 'new' && (choice || disabled)) return
  if ((op === 'send' || op === 'clear') && !p.current?.draft) return
  if (op === 'indexFault' && (p.current?.draft || p.current?.sent.length)) return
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
      if (op === 'send') {
        expected.push([from, s.host, words.draft])
        ui.send.click()
        words.sent.push(words.draft)
        words.draft = ''
      } else {
        words.draft = op === 'clear' ? '' : words.draft + name + ++s.serial
        ui.write(words.draft, op === 'indexFault')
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
  expect({ ...await ui.read(), blocked: ui.input.readOnly || ui.send.disabled, live: live.length, sentToAI: d.deliveries })
    .toEqual({ draft: a === 'draft' ? 'A1' : '', sent: a === 'sent' ? ['A1'] : [],
      previous: [['B2']], blocked: false, live: 1, sentToAI: [] })
  ui.dispose()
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
    draft: a.input.value, blocked: a.input.readOnly || a.send.disabled, choice: !!a.button(fresh),
    moved: b && await b.read(), blockedB: b && (b.input.readOnly || b.send.disabled), sentToAI: d.deliveries,
  }).toEqual({
    draft: '', blocked: !rename, choice: !rename,
    moved: rename ? { draft: delivered ? '' : 'A1', sent: delivered ? ['A1'] : [], previous: [] } : undefined,
    blockedB: rename ? false : undefined, sentToAI: [],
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
  expect({ offered: !!offered, readOnly: ui.input.readOnly, blocked: ui.send.disabled, escape: !!ui.button(fresh) })
    .toEqual({ offered: false, readOnly: false, blocked: false, escape: false })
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
  return words.map(w => [...w.sent, w.draft].filter(Boolean).sort()).filter(group => group.length).sort()
}

async function inspect(s: State) {
  const d = device(s)
  for (const name of names) {
    const p = s.projects[name]
    if (!p.exists) continue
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
        // Exercise the escape on a snapshot, leaving the actual choice pending.
        const probe = device(copy(s))
        const next = await probe.open(name)
        next.button(fresh)!.click()
        await setImmediate()
        check(name + ' new editor', [next.input.readOnly, next.send.disabled], [false, false])
        check(name + ' after new', await next.read(), {
          draft: '', sent: [], previous: archive(p.current ? [p.current, ...p.previous] : p.previous),
        })
        check('automatic send on new', probe.deliveries, [])
        next.dispose()
      } else {
        check(name + ' editor', [ui.input.readOnly, ui.send.disabled], [false, false])
        check(name + ' transcript', await ui.read(), {
          draft: p.current?.draft ?? '', sent: p.current?.sent ?? [], previous: archive(p.previous),
        })
      }
    } finally { ui.dispose() }
  }
  check('automatic send on open', d.deliveries, [])
  const all = links(d.app)
  const live = all.filter(l => !l.deleted).map(l => l.path)
  check('unique live paths', new Set(live).size, live.length)
  const history = d.threads.list().map(t => {
    const linked = all.filter(l => l.id === t.id)
    check('thread including deleted', linked.map(l => [l.path, l.host, l.sessionId]), [[t.project, t.host, t.sessionId]])
    const items = s.history[threadKey(t.host, t.sessionId)]
    return [t.project, !!linked[0].deleted, t.host, items.filter(item => item.kind === 'user').map(item => item.text)]
  })
  const expectedHistory = names.flatMap(n => {
    const p = s.projects[n]
    return [p.current, ...p.previous].flatMap(w => w?.sent.length ? [[path(s, n), w !== p.current, w.host, w.sent]] : [])
  })
  check('saved history', history.sort(), expectedHistory.sort())
  for (const link of all) {
    if (link.sessionId) check('indexed thread', d.threads.find(link.host, link.sessionId)?.id, link.id)
    if (!link.deleted) check('live project', names.some(n => s.projects[n].exists && path(s, n) === link.path), true)
  }
  // Deleted drafts have no thread and may have no screen until the name is reused.
  const local: Record<string, ConversationRecord> = JSON.parse(s.storage[records] ?? 'null') ?? {}
  const drafts = Object.values(local).map(record => {
    const link = all.find(l => l.id === record.target.chatId && l.subjectId === record.target.subjectId)
    check('receipt removed row', record.rows, [])
    return [link?.path, !!link?.deleted, link?.host, record.draft?.text]
  })
  const expected = names.flatMap(n => {
    const p = s.projects[n]
    return [p.current, ...p.previous].flatMap(w => w?.draft ? [[path(s, n), w !== p.current, w.host, w.draft]] : [])
  })
  check('saved drafts', drafts.sort(), expected.sort())
}

type Branch = { state: State; trace: Action[]; count: number }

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
    const key = JSON.stringify(state)
    if (!checked.has(key)) {
      checked.add(key)
      try { await inspect(copy(state)) } catch (error) { record(trace, error) }
    }
    return { state, trace, count: branch.count }
  }
  function finish(count: number) {
    if (failed) throw new Error([
      `${count} sequences, ${checked.size} distinct snapshots, ${failed} failed checks`,
      ...failures.values(),
    ].join('\n'))
  }
  return { advance, finish }
}

const seeds: Action[][] = [[], [...sent, 'createB', 'writeB'], switched]

test.each(seeds.map(seed => ({ seed })))('all length-four sequences after $seed', async ({ seed }) => {
  const { advance, finish } = experiment()
  let branches: Branch[] = [{ state: await run(...seed), trace: seed, count: 1 }]
  for (let depth = 1; depth <= 4; depth++) {
    // Unavailable actions leave the state unchanged. Merge only complete, identical snapshots.
    const next = new Map<string, Branch>()
    for (const branch of branches) for (const action of actions) {
      const result = await advance(branch, action)
      const key = JSON.stringify(result.state)
      const known = next.get(key)
      if (known) known.count += result.count
      else next.set(key, result)
    }
    branches = [...next.values()]
    expect(branches.reduce((sum, b) => sum + b.count, 0)).toBe(actions.length ** depth)
  }
  finish(branches.reduce((sum, b) => sum + b.count, 0))
}, 60000)

test('128 eight-action sequences, seed 310', async () => {
  const { advance, finish } = experiment()
  let random = 310
  for (let i = 0; i < 128; i++) {
    const seed = seeds[i % seeds.length]
    let branch: Branch = { state: await run(...seed), trace: seed, count: 1 }
    for (let j = 0; j < 8; j++) {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0
      branch = await advance(branch, actions[Math.floor(random / 2 ** 32 * actions.length)])
    }
  }
  finish(128)
}, 60000)
