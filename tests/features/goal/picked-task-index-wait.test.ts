/**
 * Starting a task from the goal tree with a picked AI may first write its
 * note: a human task becomes an AI task, a task without an ID gets one, and
 * Obsidian indexes each write a moment later. Whatever else changes the note
 * around those writes, the picked AI gets the note as it was picked, or nothing.
 */
import { Notice, TFile, WorkspaceLeaf, getFrontMatterInfo } from 'obsidian'
import { parse, stringify } from 'yaml'
import { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { TaskActionAiTaskStarter } from '@/features/task-actions/TaskActionAiTaskStarter'
import { GoalTreeView } from '@/features/goal/ui/GoalTreeView'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import type { AiRunCallbacks, AiRunRequest } from '@/features/ai-task/services/dispatchers/Dispatcher'
import type { AiLaunchChoice } from '@/features/ai-task/config/aiLaunchChoice'
import type { TaskInstance } from '@/types'

type Fields = Record<string, unknown>

const KINDS: Record<string, Fields> = {
  'a human task': { taskId: 'tc-task', kind: 'study' },
  'an AI task without an ID': { kind: 'study', ai_task: true, ai_task_host: 'claude' },
  'a human task without an ID': { kind: 'study' },
}
const ID_MOMENTS = ['right before its ID is written', 'while its ID is indexed']
const AI_MOMENTS = ['right before it is made an AI task', 'while its AI settings are indexed']
const MODES = ['advance', 'brainstorm'] as const

const managers: AiTaskManager[] = []

afterEach(() => {
  for (const manager of managers.splice(0)) manager.dispose()
  jest.clearAllMocks()
})

function processHandle() {
  return { pid: 1, stop: jest.fn(), forceKill: jest.fn() }
}

/** One task note in a vault whose index follows each write a moment later. `change`: when someone else rewrites its prompt. */
function setup(kind: string, change?: string) {
  const file = Object.assign(new TFile(), {
    path: 'Tasks/Task.md', basename: 'Task', extension: 'md', stat: { mtime: 1, ctime: 1, size: 0 },
  })
  let text = '---\n' + stringify(KINDS[kind]) + '---\n\n## Prompt\n\nPUBLIC\n'
  const fields = () => parse(getFrontMatterInfo(text).frontmatter) as Fields
  let indexed = fields()
  const listeners = new Set<(changed: TFile) => void>()
  let pending = change
  const elsewhere = (moment: string) => {
    if (moment !== pending) return
    pending = undefined
    text = text.replace('PUBLIC', 'PRIVATE')
    file.stat.mtime += 1
  }
  const write = (next: string, indexing: string) => {
    text = next
    file.stat.mtime += 1
    window.setTimeout(() => {
      elsewhere(indexing)
      indexed = fields()
      for (const listener of [...listeners]) listener(file)
    }, 5)
  }
  const view = Object.create(TaskChuteView.prototype) as {
    startLinkedAiTask(target: TaskInstance, pick?: AiLaunchChoice): Promise<TaskInstance | null>
  }
  const app = {
    workspace: { getLeavesOfType: () => [Object.assign(new WorkspaceLeaf(), { view })] },
    vault: {
      getAbstractFileByPath: (path: string) => path === file.path ? file : null,
      cachedRead: async () => text,
      // Only the change to an AI task reads the note right before it writes.
      read: async () => {
        const seen = text
        elsewhere('right before it is made an AI task')
        return seen
      },
      modify: async (_file: TFile, next: string) => write(next, 'while its AI settings are indexed'),
      adapter: { getBasePath: () => '/vault' },
    },
    fileManager: {
      processFrontMatter: async (_file: TFile, edit: (frontmatter: Fields) => void) => {
        elsewhere('right before its ID is written')
        const next = fields()
        edit(next)
        const written = '---\n' + stringify(next) + '---\n' + text.slice(getFrontMatterInfo(text).contentStart)
        if (written !== text) write(written, 'while its ID is indexed')
      },
    },
    metadataCache: {
      getFileCache: () => ({ frontmatter: indexed }),
      on: (_name: string, listener: (changed: TFile) => void) => {
        listeners.add(listener)
        return listener
      },
      offref: (listener: (changed: TFile) => void) => {
        listeners.delete(listener)
      },
    },
  }
  const agy = jest.fn<ReturnType<typeof processHandle>, [AiRunRequest, AiRunCallbacks]>(processHandle)
  const other = jest.fn<ReturnType<typeof processHandle>, [AiRunRequest, AiRunCallbacks]>(processHandle)
  const manager = new AiTaskManager({
    app, binaryLocator: { resolve: async () => '/fake/agy' },
    dispatchers: { antigravity: { start: agy }, claude: { start: other }, codex: { start: other }, cursor: { start: other } },
    logWriter: { writeRunLog: async () => 'log.md', pruneOldLogs: async () => undefined },
  })
  managers.push(manager)
  const plugin = {
    app, aiTaskManager: manager, settings: { aiTaskEnabled: true, aiTaskRunMode: 'headless' },
    pathManager: { getAiLogsPath: () => 'AI', getAiLogsMonthPath: () => 'AI/month' },
    licenseManager: { isActive: () => true },
  }
  const row = (): TaskInstance => ({
    instanceId: 'one', state: 'idle', slotKey: 'none',
    task: { name: 'Task', file, path: file.path, taskId: indexed.taskId as string | undefined, frontmatter: indexed },
  })
  const rows = [row()]
  const timer = jest.fn(async (task: TaskInstance) => {
    task.state = 'running'
    return true
  })
  const starter = new TaskActionAiTaskStarter({
    getVisibleInstances: () => rows, getCandidateInstances: () => [],
    findTaskFileByTaskId: () => file, isAiRunActive: path => manager.hasTaskRunLifecycle(path),
    loadCandidate: async () => null, hasExecutionHistory: async () => false,
    moveCandidateToDay: async () => undefined, dropCandidate: () => undefined,
    startAiTask: (target, pick) => view.startLinkedAiTask(target, pick),
  })
  Object.assign(view, {
    app, plugin, aiTaskStarter: starter, taskInstances: rows, linkedAiTaskCandidates: [],
    aiStartGenerations: new WeakMap(), taskReloadCoordinator: { settled: async () => undefined }, taskExecutionService: { startInstance: timer },
    rollbackAiTimerStart: jest.fn(), renderTaskList: jest.fn(), notifyAiRunArgs: jest.fn(), notifyAiRunError: jest.fn(),
    // The list is read again from what Obsidian has indexed.
    reloadTasksAndRestore: async () => {
      rows[0] = row()
    },
  })
  const tree = Object.assign(Object.create(GoalTreeView.prototype) as object, {
    app, plugin, runningTaskPaths: async () => new Set<string>(),
  }) as unknown as {
    startTaskSession(task: TaskInstance['task'] & { isAi: boolean }, pick: AiLaunchChoice, file: TFile): Promise<void>
  }
  /** The goal tree's "AI ▾" on the task, with Antigravity picked. */
  const launch = async (mode: AiLaunchChoice['mode']) => {
    await tree.startTaskSession(
      { ...rows[0].task, isAi: indexed.ai_task === true },
      { host: 'antigravity', modelId: 'gemini-4-neon', effort: 'high', mode },
      file,
    )
    // Long enough for a late index event or start to show.
    await new Promise(resolve => window.setTimeout(resolve, 20))
  }
  return { file, manager, agy, other, timer, launch, fields, text: () => text }
}

const changes = [
  ...AI_MOMENTS.map(moment => ['a human task', moment]),
  ...ID_MOMENTS.map(moment => ['an AI task without an ID', moment]),
  ...[...ID_MOMENTS, ...AI_MOMENTS].map(moment => ['a human task without an ID', moment]),
]

test.each(changes.flatMap(([kind, moment]) => MODES.map(mode => [kind, moment, mode] as const)))(
  '%s whose prompt changed elsewhere %s is not sent (%s)', async (kind, moment, mode) => {
    const h = setup(kind, moment)
    await h.launch(mode)
    expect(h.text()).toContain('PRIVATE')
    expect(h.agy).not.toHaveBeenCalled()
    expect(h.other).not.toHaveBeenCalled()
    expect(h.timer).not.toHaveBeenCalled()
    expect(h.manager.getRuns()).toHaveLength(0)
    expect(h.manager.hasTaskRunLifecycle(h.file.path)).toBe(false)
    expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/selected note or AI changed/i))
  },
)

test.each(Object.keys(KINDS).flatMap(kind => MODES.map(mode => [kind, mode] as const)))(
  '%s left alone is sent to the picked AI as it was picked (%s)', async (kind, mode) => {
    const h = setup(kind)
    await h.launch(mode)
    expect(h.agy).toHaveBeenCalledTimes(1)
    expect(h.agy.mock.calls[0][0].prompt).toContain('PUBLIC')
    expect(h.other).not.toHaveBeenCalled()
    expect(h.timer).toHaveBeenCalledTimes(1)
    expect(h.manager.getRuns()).toMatchObject([{ host: 'antigravity', taskPath: 'Tasks/Task.md' }])
    expect(h.fields()).toMatchObject({ taskId: expect.stringMatching(/^tc-/), ai_task: true, kind: 'study' })
    expect(Notice).not.toHaveBeenCalled()
  },
)
