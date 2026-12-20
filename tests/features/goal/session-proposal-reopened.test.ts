import { TFile } from 'obsidian'
import { watchSessionProposals } from '@/features/goal/goalSession'

const made: string[] = []
jest.mock('@/features/core/services/TaskCreationService', () => ({
  TaskCreationService: class {
    async createTaskFile(name: string) {
      made.push(name)
      return Object.assign(new TFile(), { path: `Tasks/${name}.md`, basename: name })
    }
  },
}))

/**
 * LEV-607: a goal or project session reopened from the history watches the
 * same proposal file as the run before it. What the earlier run already
 * wrote is not written again when the AI hands back its revised proposal.
 */
test('a revised proposal of a reopened session writes only what the earlier run did not', async () => {
  jest.useFakeTimers()
  try {
    made.length = 0
    const files = new Map<string, string>()
    const app = {
      vault: {
        adapter: {
          exists: async (path: string) => files.has(path),
          read: async (path: string) => files.get(path) ?? '',
          remove: async (path: string) => void files.delete(path),
          write: async (path: string, data: string) => void files.set(path, data),
        },
        process: jest.fn(async () => ''),
      },
      fileManager: { processFrontMatter: jest.fn(async () => undefined) },
      metadataCache: {},
      workspace: { getLeavesOfType: () => [] },
    }
    const runs = new Map<string, string>([['run-1', 'running'], ['run-2', 'running']])
    const manager = { getRun: (id: string) => ({ status: runs.get(id) }) }
    const plugin = { app, settings: {}, pathManager: {}, register: jest.fn(), aiTaskManager: manager }
    const project = Object.assign(new TFile(), { path: 'Projects/P.md', basename: 'P' })
    const path = '.taskchute/inbox/proposal-tc-task-1.json'
    const proposal = (names: string[]) =>
      JSON.stringify({ version: 1, target: { kind: 'project', name: 'P' }, tasks: names.map((name) => ({ name, date: '2026-12-19' })) })
    const settle = async () => {
      for (let i = 0; i < 10; i += 1) await jest.advanceTimersByTimeAsync(1_000)
    }

    watchSessionProposals(plugin as never, manager as never, 'run-1', path, project, 'project', 'goal-tree')
    files.set(path, proposal(['A', 'B']))
    await settle()
    // The first run's CLI ends, and its watch with it.
    runs.set('run-1', 'succeeded')
    await settle()

    // Reopened from the history: a new run watches the same file.
    watchSessionProposals(plugin as never, manager as never, 'run-2', path, project, 'project', 'goal-tree')
    files.set(path, proposal(['A', 'B', 'C']))
    await settle()

    expect(made).toEqual(['A', 'B', 'C'])
  } finally {
    jest.useRealTimers()
  }
})

/**
 * LEV-607: reopened after Obsidian restarts, nothing of the earlier run is in
 * memory; what it wrote is read back from the record beside the proposal file.
 */
test('a reopened session after a restart writes only what the earlier run did not', async () => {
  jest.useFakeTimers()
  try {
    made.length = 0
    const files = new Map<string, string>()
    const makeApp = () => ({
      vault: {
        adapter: {
          exists: async (path: string) => files.has(path),
          read: async (path: string) => files.get(path) ?? '',
          remove: async (path: string) => void files.delete(path),
          write: async (path: string, data: string) => void files.set(path, data),
        },
        process: jest.fn(async () => ''),
      },
      fileManager: { processFrontMatter: jest.fn(async () => undefined) },
      metadataCache: {},
      workspace: { getLeavesOfType: () => [] },
    })
    const runs = new Map<string, string>([['run-1', 'running'], ['run-2', 'running']])
    const manager = { getRun: (id: string) => ({ status: runs.get(id) }) }
    const project = Object.assign(new TFile(), { path: 'Projects/P.md', basename: 'P' })
    const path = '.taskchute/inbox/proposal-tc-task-2.json'
    const proposal = (names: string[]) =>
      JSON.stringify({ version: 1, target: { kind: 'project', name: 'P' }, tasks: names.map((name) => ({ name, date: '2026-12-19' })) })
    const settle = async () => {
      for (let i = 0; i < 10; i += 1) await jest.advanceTimersByTimeAsync(1_000)
    }

    const before = { app: makeApp(), aiTaskManager: manager, settings: {}, pathManager: {}, register: jest.fn() }
    watchSessionProposals(before as never, manager as never, 'run-1', path, project, 'project', 'goal-tree')
    files.set(path, proposal(['A', 'B']))
    await settle()
    runs.set('run-1', 'succeeded')
    await settle()

    // Obsidian restarted: a new app, with only the vault's files left.
    const after = { app: makeApp(), aiTaskManager: manager, settings: {}, pathManager: {}, register: jest.fn() }
    watchSessionProposals(after as never, manager as never, 'run-2', path, project, 'project', 'goal-tree')
    files.set(path, proposal(['A', 'B', 'C']))
    await settle()

    expect(made).toEqual(['A', 'B', 'C'])
  } finally {
    jest.useRealTimers()
  }
})
