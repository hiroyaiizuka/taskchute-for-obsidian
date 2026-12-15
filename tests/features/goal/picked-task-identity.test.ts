import { TFile } from 'obsidian'
import { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { TaskActionAiTaskStarter } from '@/features/task-actions/TaskActionAiTaskStarter'
import { GoalTreeView } from '@/features/goal/ui/GoalTreeView'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import type { TaskInstance } from '@/types'

const choice = { host: 'antigravity', modelId: 'gemini-4-neon', effort: 'high', mode: 'advance' } as const

function row(name: string): TaskInstance {
  const file = Object.assign(new TFile(), { path: 'Tasks/' + name + '.md', basename: name })
  return {
    instanceId: name, state: 'idle', slotKey: 'none',
    task: {
      name, file, path: file.path, taskId: 'tc-shared',
      frontmatter: { taskId: 'tc-shared', ai_task: true, ai_task_host: 'claude' },
    },
  }
}

function setup() {
  const a = row('A')
  const b = row('B')
  const rows = [a, b]
  let current = b.task.file
  const replace = () => { current = row('B').task.file }
  const remove = () => { current = null }
  const view = Object.create(TaskChuteView.prototype) as {
    startLinkedAiTask(target: TaskInstance, pick?: typeof choice): Promise<TaskInstance | null>
  }
  const app = {
    workspace: { getLeavesOfType: () => [{ view }] },
    vault: {
      getAbstractFileByPath: (path: string) => path === b.task.path ? current : a.task.file,
      cachedRead: jest.fn(async (file: TFile) => '## Prompt\n\nBody of ' + file.basename + '\n'),
      adapter: { getBasePath: () => '/vault' },
    },
    metadataCache: { getFileCache: (file: TFile) => ({ frontmatter: file === b.task.file ? b.task.frontmatter : a.task.frontmatter }) },
  }
  const start = jest.fn(() => ({ pid: 1, stop: jest.fn(), forceKill: jest.fn() }))
  const resolve = jest.fn(async () => '/fake/agy')
  const manager = new AiTaskManager({
    app, binaryLocator: { resolve },
    dispatchers: { antigravity: { start }, claude: { start }, codex: { start }, cursor: { start } },
    logWriter: { writeRunLog: async () => 'log.md', pruneOldLogs: async () => undefined },
  })
  const plugin = {
    app, aiTaskManager: manager, settings: { aiTaskEnabled: true, aiTaskRunMode: 'headless' },
    pathManager: { getAiLogsPath: () => 'AI', getAiLogsMonthPath: () => 'AI/month' },
    licenseManager: { isActive: () => true },
  }
  const timer = jest.fn(async (task: TaskInstance) => { task.state = 'running'; return true })
  const rollback = jest.fn(async (task: TaskInstance) => { task.state = 'idle' })
  const move = jest.fn(async () => undefined)
  const history = jest.fn(async () => false)
  const load = jest.fn(async (file: TFile) => file === b.task.file ? b : a)
  const drop = jest.fn()
  const starter = new TaskActionAiTaskStarter({
    getVisibleInstances: () => rows, getCandidateInstances: () => [],
    findTaskFileByTaskId: () => a.task.file!, isAiRunActive: path => manager.hasTaskRunLifecycle(path),
    loadCandidate: load, hasExecutionHistory: history, moveCandidateToDay: move, dropCandidate: drop,
    startAiTask: (target, pick) => view.startLinkedAiTask(target, pick as typeof choice),
  })
  Object.assign(view, {
    app, plugin, aiTaskStarter: starter, taskInstances: rows, linkedAiTaskCandidates: [],
    aiStartGenerations: new WeakMap(), taskExecutionService: { startInstance: timer },
    rollbackAiTimerStart: rollback, renderTaskList: jest.fn(), notifyAiRunArgs: jest.fn(), notifyAiRunError: jest.fn(),
  })
  const tree = Object.assign(Object.create(GoalTreeView.prototype) as object, { app, plugin }) as unknown as {
    startTaskSession(task: TaskInstance['task'] & { isAi: boolean }, pick: typeof choice, file: TFile): Promise<void>
  }
  const launch = () => tree.startTaskSession({ ...b.task, isAi: true }, choice, b.task.file!)
  return { a, b, rows, manager, timer, rollback, launch, resolve, start, replace, remove, history, move, load, drop, plugin, view }
}

test.each(['visible', 'hidden', 'other running', 'same file twice'])('only the picked file can use a shared ID (%s)', async kind => {
  const h = setup()
  try {
    if (kind === 'hidden') h.rows.pop()
    if (kind === 'other running') h.a.state = 'running'
    if (kind === 'same file twice') h.rows.unshift({ ...h.b, state: 'done', instanceId: 'earlier' })
    await h.launch()
    expect(h.timer).toHaveBeenCalledTimes(1)
    expect(h.timer.mock.calls[0][0]).toBe(h.b)
    expect(h.start).toHaveBeenCalledTimes(1)
    expect(h.start).toHaveBeenCalledWith(expect.objectContaining({
      prompt: expect.stringContaining('Body of B'), binaryPath: '/fake/agy',
      extraArgs: ['--mode', 'auto', '--model=gemini-4-neon', '--effort', 'high'],
    }), expect.anything())
    if (kind === 'hidden') {
      expect(h.load).toHaveBeenCalledWith(h.b.task.file)
      expect(h.move).toHaveBeenCalledWith(h.b, expect.any(Function))
    }
  } finally {
    h.manager.dispose()
  }
})

test.each(['deleted', 'replaced', 'edited', 'new ID', 'disabled', 'starting', 'dispatch'])('a stale pick stops before send (%s)', async stage => {
  const h = setup()
  h.rows.shift()
  try {
    h.resolve.mockImplementation(async () => {
      if (stage === 'edited') Object.assign(h.b.task.file!, { stat: { mtime: 2 } })
      if (stage === 'deleted') h.remove()
      if (stage === 'replaced') h.replace()
      if (stage === 'new ID') h.b.task.frontmatter.taskId = 'tc-other'
      if (stage === 'disabled') Object.assign(h.plugin.settings, { aiTaskEnabledHosts: ['claude'] })
      return '/fake/agy'
    })
    if (stage === 'starting') h.timer.mockImplementation(async task => {
      task.state = 'running'
      h.replace()
      return true
    })
    if (stage === 'dispatch') {
      const run = h.manager.startPreparedRun.bind(h.manager)
      jest.spyOn(h.manager, 'startPreparedRun').mockImplementation((...args) => {
        const pending = run(...args)
        h.replace()
        return pending
      })
    }
    await h.launch()
    expect(h.resolve).toHaveBeenCalledTimes(1)
    expect(h.start).not.toHaveBeenCalled()
    expect(h.manager.getRuns()).toHaveLength(0)
    expect(h.manager.hasTaskRunLifecycle(h.b.task.path)).toBe(false)
    const started = stage === 'starting' || stage === 'dispatch'
    expect(h.timer).toHaveBeenCalledTimes(started ? 1 : 0)
    expect(h.rollback).toHaveBeenCalledTimes(started ? 1 : 0)
    expect(h.b.state).toBe('idle')
  } finally {
    h.manager.dispose()
  }
})

test.each(['replaced', 'edited'])('the task date stays put if the selected candidate was %s while checking its history', async change => {
  const h = setup()
  h.rows.length = 0
  h.history.mockImplementation(async () => {
    if (change === 'replaced') h.replace()
    else Object.assign(h.b.task.file!, { stat: { mtime: 2 } })
    return false
  })
  try {
    await h.launch()
    expect(h.load.mock.calls[0][0]).toBe(h.b.task.file)
    expect(h.history).toHaveBeenCalledTimes(1)
    expect(h.move).not.toHaveBeenCalled()
    expect(h.timer).not.toHaveBeenCalled()
    expect(h.start).not.toHaveBeenCalled()
    expect(h.drop).toHaveBeenCalledWith(h.b)
  } finally {
    h.manager.dispose()
  }
})
