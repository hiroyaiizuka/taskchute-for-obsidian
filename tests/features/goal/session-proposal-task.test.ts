import { TFile } from 'obsidian'
import { watchSessionProposals } from '@/features/goal/goalSession'

const path = '.taskchute/inbox/proposal-tc-task-1-123-abcde.json'
const record = path.replace('.json', '.written.json')
const poll = () => jest.advanceTimersByTimeAsync(1600)

beforeEach(() => { jest.useFakeTimers() })
afterEach(() => { jest.useRealTimers() })

test.each([
  ['project', 'link'], ['goal', 'link'], ['project', 'memo'], ['goal', 'memo'], ['project', 'create'],
] as const)('a repeated %s task after a %s failure leaves one complete file', async (kind, failure) => {
  const note = Object.assign(new TFile(), { path: 'Notes/Site.md', basename: 'Site' })
  const text = JSON.stringify({ version: 1, target: { kind, name: 'Site' }, tasks: [{ name: 'Visit', memo: 'Bring notes' }] })
  const files = new Map([[path, text]])
  const adapter = {
    exists: async (p: string) => files.has(p),
    read: async (p: string) => files.get(p),
    write: async (p: string, data: string) => void files.set(p, data),
    remove: async (p: string) => void files.delete(p),
  }
  let first = true
  const fail = (step: string) => {
    if (first && failure === step) throw new Error('offline')
  }
  const create = jest.fn(async (p: string, raw: string) => {
    fail('create')
    files.set(p, raw)
    return Object.assign(new TFile(), { path: p, basename: p.slice(6, -3) })
  })
  const app = {
    vault: {
      adapter, create,
      getAbstractFileByPath: (p: string) => files.has(p) ? { path: p } : null,
      process: async (file: TFile, change: (text: string) => string) => {
        fail('memo')
        files.set(file.path, change(files.get(file.path)!))
      },
    },
    metadataCache: { fileToLinktext: () => 'Notes/Site' },
    fileManager: {
      processFrontMatter: async (file: TFile, change: (fm: Record<string, string>) => void) => {
        fail('link')
        const fm: Record<string, string> = {}
        change(fm)
        files.set(file.path, files.get(file.path)!.replace('---\n', '---\n' + kind + ': "' + fm[kind] + '"\n'))
      },
    },
    workspace: { getLeavesOfType: () => [] },
  }
  const manager = { getRun: () => ({ status: 'running' }) }
  const plugin = { app, aiTaskManager: manager, settings: {}, pathManager: { getTaskFolderPath: () => 'Tasks' } }
  watchSessionProposals(plugin as never, manager, 'run', path, note, kind, 'tree')
  await poll()
  const tasks = () => [...files.keys()].filter(p => p.startsWith('Tasks/'))
  if (failure === 'create') {
    expect(tasks()).toEqual([])
    expect(files.get(path)).toBe(text)
    expect(JSON.parse(files.get(record)!)).toEqual([])
  }
  first = false
  files.set(path, JSON.stringify(JSON.parse(text), null, 2))
  await poll()
  expect(tasks()).toEqual(['Tasks/Visit.md'])
  expect(create).toHaveBeenCalledTimes(failure === 'create' ? 2 : 1)
  const raw = files.get('Tasks/Visit.md')!
  expect(raw).toContain(kind === 'project' ? 'project: "[[Site]]"' : 'goal: "[[Notes/Site]]"')
  expect(raw.endsWith('# Visit\n\nBring notes\n')).toBe(true)
  expect(raw).not.toContain('ai_task:')
  expect(JSON.parse(files.get(record)!)).toEqual(['task:visit'])
  expect(files.has(path)).toBe(false)
})
