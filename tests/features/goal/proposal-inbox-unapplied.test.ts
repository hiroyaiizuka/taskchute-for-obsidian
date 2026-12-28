import { TFile, type App, type PluginManifest, type Stat } from 'obsidian'
import TaskChutePlusPlugin from '@/main'
import { watchUnappliedProposals } from '@/features/goal/proposal/UnappliedProposalWatcher'
import { PROPOSAL_INBOX_FOLDER as inbox, watchProposal } from '@/features/goal/proposal/ProposalInbox'

// Supply Obsidian's component cleanup and layout boundary to the actual plugin hooks.
jest.mock('obsidian', () => ({
  ...jest.requireActual<object>('obsidian'),
  Plugin: class {
    constructor(readonly app: unknown) {}
    private cleanups: (() => void)[] = []
    registerEvent() {}
    register(cleanup: () => void) { this.cleanups.push(cleanup) }
    onunload() {}
    unload() {
      this.onunload()
      this.cleanups.forEach(cleanup => cleanup())
    }
  },
}))
jest.mock('@/app/bootstrap', () => ({
  prepareSettings: async () => ({ goalsFolder: 'Goals' }),
  bootstrapPlugin: async () => ({ viewController: {} }),
}))
jest.mock('@/features/ai-task/AiTaskAmbientRuntime', () => ({
  createAiTaskAmbientScheduler: () => ({ start: async () => undefined, dispose: () => undefined }),
}))

const path = `${inbox}/proposal-123-abcde.json`
const sessionPath = `${inbox}/proposal-tc-task-X9-2-123-012af.json`
const target = { kind: 'goal', name: 'Launch' }
const proposal = { version: 1, target, tasks: [{ name: 'Plan' }] }
const text = JSON.stringify(proposal)
const tick = (ms = 30_000) => jest.advanceTimersByTimeAsync(ms)

function fixture() {
  const files = new Map<string, string>()
  const now = Date.now()
  const notes = [Object.assign(new TFile(), { basename: 'Launch', path: 'Goals/Team/Launch.md', stat: { mtime: now - 1 } })]
  const mutate = jest.fn()
  const adapter = {
    exists: jest.fn(async (file: string) => file === inbox || files.has(file)),
    list: jest.fn(async () => ({ files: [...files.keys()], folders: [inbox + '/nested'] })),
    read: jest.fn(async (file: string) => files.get(file) ?? ''),
    stat: jest.fn(async (): Promise<Stat | null> => ({ type: 'file', mtime: now, ctime: now, size: 1 })),
    remove: jest.fn(async (file: string) => void files.delete(file)),
    mkdir: mutate, write: mutate, rename: mutate,
  }
  const plugin = {
    app: {
      vault: {
        adapter,
        getAbstractFileByPath: jest.fn((folder: string) => notes.find(note => note.path === folder) ?? ({
          path: folder, children: notes.filter(note => note.path.startsWith(folder + '/')),
        })),
        read: jest.fn(async (file: { path: string }) => files.get(file.path) ?? '# Launch\n'),
        create: mutate, modify: mutate, delete: mutate,
      },
    },
    settings: { goalsFolder: 'Goals' },
    pathManager: { getProjectFolderPath: () => 'Projects', getTaskFolderPath: () => 'Tasks' },
    _notify: jest.fn(),
  }
  const onProposal = jest.fn()
  const watch = () => watchProposal({
    adapter, path, isAlive: () => true,
    onProposal: (data, consume) => { onProposal(data); void consume() },
  })
  return { files, adapter, plugin: plugin as typeof plugin & Parameters<typeof watchUnappliedProposals>[0], notes, now, mutate, watch, onProposal }
}

beforeEach(() => { jest.useFakeTimers() })
afterEach(() => { jest.useRealTimers() })

test('unloading the session watcher leaves late proposals in the inbox', async () => {
  const { watch, files, onProposal, adapter } = fixture()
  const unload = watch()
  unload()
  await tick(180_000)
  files.set(path, text)
  await tick()
  expect(onProposal).not.toHaveBeenCalled()
  expect(adapter.remove).not.toHaveBeenCalled()
  expect(files.get(path)).toBe(text)
})

test('reload takes over an unread proposal without applying it', async () => {
  const { watch, files, plugin, onProposal, adapter, mutate } = fixture()
  const ready: (() => void)[] = []
  const workspace = {
    on: jest.fn(), getLeavesOfType: () => [],
    onLayoutReady: (callback: () => void) => ready.push(callback),
  }
  const app = { ...plugin.app, workspace } as unknown as App
  const previous = new TaskChutePlusPlugin(app, {} as PluginManifest)
  const current = new TaskChutePlusPlugin(app, {} as PluginManifest)
  await previous.onload()
  previous.register(watch())
  files.set(path, text)
  previous.unload()
  await current.onload()
  current.pathManager = plugin.pathManager
  current._notify = plugin._notify
  ready[0]()
  await tick(0)
  expect(adapter.exists).not.toHaveBeenCalled()
  ready[1]()
  await tick(0)
  expect(plugin._notify).toHaveBeenCalledWith(expect.objectContaining({ textContent: expect.stringContaining('1 left to add to your notes') }), 15_000)
  expect(plugin._notify.mock.calls[0][0].textContent).not.toContain('.taskchute')
  current.unload()
  await tick(60_000)
  expect(adapter.list).toHaveBeenCalledTimes(1)
  expect(onProposal).not.toHaveBeenCalled()
  expect(adapter.remove).not.toHaveBeenCalled()
  expect(mutate).not.toHaveBeenCalled()
  expect([...files]).toEqual([[path, text]])
})

test('restart finds a project proposal written while stopped', async () => {
  const { plugin, files, notes } = fixture()
  notes[0].path = 'Projects/Launch.md'
  notes.push({ ...notes[0], path: 'Projects/Launch.txt', extension: 'txt' })
  files.set(sessionPath, JSON.stringify({ version: 1, target: { ...target, kind: 'project' }, update: { content: 'Body' } }))
  watchUnappliedProposals(plugin)
  await tick(0)
  expect(plugin.app.vault.getAbstractFileByPath).toHaveBeenCalledWith('Projects')
  expect(plugin._notify).toHaveBeenCalledWith(expect.objectContaining({ textContent: expect.stringContaining('1 left to add to your notes') }), 15_000)
  expect(plugin._notify.mock.calls[0][0].textContent).not.toContain('.taskchute')
})

test('a proposal can arrive minutes after reload, even if the folder did not exist', async () => {
  const { plugin, files, adapter, watch } = fixture()
  const old = watch()
  old()
  adapter.exists.mockResolvedValueOnce(false)
  watchUnappliedProposals(plugin)
  await tick(180_000)
  expect(plugin._notify).not.toHaveBeenCalled()
  files.set(path, text)
  await tick()
  expect(plugin._notify).toHaveBeenCalledTimes(1)
  expect(adapter.mkdir).not.toHaveBeenCalled()
})

test('unload during a read prevents further operations, even on the next candidate', async () => {
  const { plugin, files, adapter } = fixture()
  files.set(path, text)
  files.set(sessionPath, text)
  let finish!: (value: string) => void
  adapter.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const stop = watchUnappliedProposals(plugin)
  await tick()
  expect(adapter.read).toHaveBeenCalledTimes(1)
  const before = [adapter.list, adapter.exists, adapter.stat].map(fn => fn.mock.calls.length)
  stop()
  finish(text)
  await tick(120_000)
  expect(plugin._notify).not.toHaveBeenCalled()
  expect(adapter.read).toHaveBeenCalledTimes(1)
  expect([adapter.list, adapter.exists, adapter.stat].map(fn => fn.mock.calls.length)).toEqual(before)
})

test('only strict direct children are read', async () => {
  const { files, adapter, plugin } = fixture()
  for (const name of ['notes.txt', 'other.json', 'proposal-1-abcde.json.tmp', 'proposal-1-abcde.result.json',
    'proposal-1-abcde.written.json', 'proposal-1-ABCDF.json', 'proposal-tc-task-_-1-12345.json',
    'proposal-123-abcd.json', 'nested/proposal-1-abcde.json', '../proposal-1-abcde.json']) {
    files.set(`${inbox}/${name}`, text)
  }
  files.set(path, text)
  watchUnappliedProposals(plugin)
  await tick(0)
  expect(adapter.read.mock.calls).toEqual([[path]])
  expect(plugin._notify).toHaveBeenCalledTimes(1)
})

test('a path stays reserved until its last watch stops and only on its adapter', async () => {
  const { watch, plugin, adapter, files, onProposal } = fixture()
  const other = fixture()
  const first = watch()
  const second = watch()
  first()
  first()
  files.set(path, text)
  other.files.set(path, text)
  watchUnappliedProposals(plugin)
  watchUnappliedProposals(other.plugin)
  await tick(0)
  expect(adapter.read).not.toHaveBeenCalled()
  expect(other.plugin._notify).toHaveBeenCalledTimes(1)
  await tick(1500)
  expect(adapter.remove).toHaveBeenCalledWith(path)
  expect(onProposal).toHaveBeenCalledWith(text)
  expect(plugin._notify).not.toHaveBeenCalled()
  second()
  files.set(path, text)
  await tick()
  expect(plugin._notify).toHaveBeenCalledTimes(1)
})

test('retries incomplete JSON and ignores persistent errors, invalid and empty proposals', async () => {
  const { files, plugin, mutate, adapter } = fixture()
  files.set(path, '{"version":')
  files.set(sessionPath, '{')
  files.set(inbox + '/proposal-2-abcde.json', JSON.stringify({ ...proposal, version: 2 }))
  files.set(inbox + '/proposal-3-abcde.json', JSON.stringify({ version: 1, target, update: {} }))
  watchUnappliedProposals(plugin)
  await tick()
  expect(plugin._notify).not.toHaveBeenCalled()
  files.set(path, text)
  await tick()
  expect(plugin._notify).toHaveBeenCalledTimes(1)
  expect(mutate).not.toHaveBeenCalled()
  expect(adapter.remove).not.toHaveBeenCalled()
})

test('deduplicates by path and content, forgetting files once absent', async () => {
  const { files, plugin } = fixture()
  files.set(path, text)
  files.set(sessionPath, text)
  watchUnappliedProposals(plugin)
  await tick(90_000)
  expect(plugin._notify).toHaveBeenCalledTimes(2)
  files.set(path, text.replace('Plan', 'Ship'))
  await tick()
  expect(plugin._notify).toHaveBeenCalledTimes(3)
  files.clear()
  await tick()
  files.set(path, text.replace('Plan', 'Ship'))
  await tick()
  expect(plugin._notify).toHaveBeenCalledTimes(4)
})

const record = ['task:plan', 'goal:sub', 'log:- 2026-12-19 One two']
test.each([
  ['complete', JSON.stringify(record), false, 0, ''],
  ['partial', JSON.stringify(record.slice(0, 2)), false, 1, '1 left to add to your notes'],
  ['update', JSON.stringify(record), true, 1, '1 left to add to your notes'],
  ['broken', '{', false, 1, 'Could not determine'],
  ['wrong shape', '{}', false, 1, 'Could not determine'],
] as const)('written record %s', async (_, written, update, count, expectedText) => {
  const { plugin, adapter, files, mutate } = fixture()
  files.set(sessionPath, JSON.stringify({
    ...proposal, goals: [{ name: 'Sub', successLine: 'Done' }],
    log: [{ date: '2026-12-19', text: 'One\ntwo' }],
    update: update ? { purpose: 'New' } : undefined,
  }))
  files.set(sessionPath.replace('.json', '.written.json'), written)
  watchUnappliedProposals(plugin)
  await tick()
  expect(plugin._notify).toHaveBeenCalledTimes(count)
  if (count) {
    expect(plugin._notify).toHaveBeenCalledWith(expect.objectContaining({ textContent: expect.stringContaining(expectedText) }), 15_000)
    expect(plugin._notify.mock.calls[0][0].textContent).not.toContain('.taskchute')
  }
  expect(mutate).not.toHaveBeenCalled()
  expect(adapter.remove).not.toHaveBeenCalled()
})

test.each(['old', 'future', 'newer note', 'stat failure', 'missing stat'])(
  'counts remaining unapplied items from note content even when %s', async reason => {
    const { files, plugin, adapter, notes, now } = fixture()
    files.set(path, text)
    if (reason === 'old') {
      notes[0].stat.mtime = now - 90_000_000
      adapter.stat.mockResolvedValue({ type: 'file', mtime: now - 86_400_001, ctime: now, size: 1 })
    }
    if (reason === 'future') {
      adapter.stat.mockResolvedValue({ type: 'file', mtime: now + 60_000, ctime: now, size: 1 })
    }
    if (reason === 'newer note') notes[0].stat.mtime = now + 1
    if (reason === 'stat failure') adapter.stat.mockRejectedValue(new Error('offline'))
    if (reason === 'missing stat') adapter.stat.mockResolvedValue(null)
    watchUnappliedProposals(plugin)
    await tick()
    expect(plugin._notify).toHaveBeenCalledWith(expect.objectContaining({ textContent: expect.stringContaining('1 left to add to your notes') }), 15_000)
    expect(plugin._notify.mock.calls[0][0].textContent).not.toContain('.taskchute')
  },
)

test.each(['unconfigured', 'wrong folder', 'duplicate', 'read failure'])(
  'uncertain when %s', async reason => {
    const { files, plugin, notes } = fixture()
    files.set(path, text)
    if (reason === 'unconfigured') plugin.settings.goalsFolder = ''
    if (reason === 'wrong folder') notes[0].path = 'Goals2/Launch.md'
    if (reason === 'duplicate') notes.push({ ...notes[0], path: 'Goals/Launch.md' })
    if (reason === 'read failure') (plugin.app.vault.read as jest.Mock).mockRejectedValueOnce(new Error('offline'))
    watchUnappliedProposals(plugin)
    await tick()
    expect(plugin._notify).toHaveBeenCalledWith(expect.objectContaining({ textContent: expect.stringContaining('Could not determine') }), 15_000)
    expect(plugin._notify.mock.calls[0][0].textContent).not.toContain('.taskchute')
  },
)
