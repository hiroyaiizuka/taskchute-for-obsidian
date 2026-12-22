import { TFile } from 'obsidian'
import { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { TaskActionAiTaskStarter } from '@/features/task-actions/TaskActionAiTaskStarter'
import { GoalTreeView } from '@/features/goal/ui/GoalTreeView'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import { AiModelCatalog } from '@/features/ai-task/models/AiModelCatalog'
import { TaskExecutionService } from '@/features/core/services/TaskExecutionService'
import type { AiRunCallbacks, AiRunRequest } from '@/features/ai-task/services/dispatchers/Dispatcher'
import type { AiLaunchChoice } from '@/features/ai-task/config/aiLaunchChoice'
import type { TaskInstance } from '@/types'

const choice = { host: 'antigravity', modelId: 'gemini-4-neon', effort: 'high', mode: 'advance' } as const

function processHandle() {
  return { pid: 1, stop: jest.fn(), forceKill: jest.fn() }
}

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

function setup(sessionState?: AiRunSessionStateStore) {
  const a = row('A')
  const b = row('B')
  const rows = [a, b]
  let current = b.task.file
  const replace = () => { current = row('B').task.file }
  const remove = () => { current = null }
  const view = Object.create(TaskChuteView.prototype) as {
    startLinkedAiTask(target: TaskInstance, pick?: AiLaunchChoice): Promise<TaskInstance | null>
    invalidateAiStartAttempt(target: TaskInstance): void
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
  const start = jest.fn<ReturnType<typeof processHandle>, [AiRunRequest, AiRunCallbacks]>(processHandle)
  const resolve = jest.fn(async () => '/fake/agy')
  const manager = new AiTaskManager({
    app, sessionState, binaryLocator: { resolve },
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
  const move = jest.fn(async (): Promise<number | undefined> => undefined)
  const history = jest.fn(async () => false)
  const load = jest.fn(async (file: TFile) => file === b.task.file ? b : a)
  const drop = jest.fn()
  const starter = new TaskActionAiTaskStarter({
    getVisibleInstances: () => rows, getCandidateInstances: () => [],
    findTaskFileByTaskId: () => a.task.file!, isAiRunActive: path => manager.hasTaskRunLifecycle(path),
    loadCandidate: load, hasExecutionHistory: history, moveCandidateToDay: move, dropCandidate: drop,
    startAiTask: (target, pick) => view.startLinkedAiTask(target, pick),
  })
  Object.assign(view, {
    app, plugin, aiTaskStarter: starter, taskInstances: rows, linkedAiTaskCandidates: [],
    aiStartGenerations: new WeakMap(), taskExecutionService: { startInstance: timer },
    rollbackAiTimerStart: rollback, renderTaskList: jest.fn(), notifyAiRunArgs: jest.fn(), notifyAiRunError: jest.fn(),
  })
  const tree = Object.assign(Object.create(GoalTreeView.prototype) as object, { app, plugin }) as unknown as {
    startTaskSession(task: TaskInstance['task'] & { isAi: boolean }, pick: AiLaunchChoice, file: TFile): Promise<void>
  }
  const launch = (pick: AiLaunchChoice = choice) => tree.startTaskSession({ ...b.task, isAi: true }, pick, b.task.file!)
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

test.each([
  'saved host', 'other host', 'missing CLI', 'write failed', 'cancelled', 'before write', 'after write', 'edited', 'replaced',
  'replaced while the month is read again',
])(
  'starting a past-day row accepts only its own date write (%s)', async route => {
    const h = setup()
    const { view, b, plugin } = h
    const file = Object.assign(b.task.file!, { stat: { mtime: 1 } })
    const fm = b.task.frontmatter
    fm.target_date = b.date = '2001-01-01'
    const write = jest.fn(async (target: TFile, edit: (data: Record<string, unknown>) => void) => {
      if (route === 'write failed') throw new Error('locked')
      if (route === 'cancelled') view.invalidateAiStartAttempt(b)
      if (route === 'before write') target.stat.mtime++
      edit(fm)
      target.stat.mtime++
      // Between the write's direct continuation and the cross-day reload.
      if (route === 'after write') void Promise.resolve().then(() => queueMicrotask(() => { target.stat.mtime++ }))
    })
    if (route === 'replaced while the month is read again') Object.assign(view, { readyToChange: async () => h.replace() })
    if (route === 'missing CLI') h.resolve.mockRejectedValueOnce(new Error('missing'))
    Object.assign(plugin.app, { fileManager: { processFrontMatter: write } })
    Object.assign(view, {
      taskExecutionService: new TaskExecutionService(view as never), leaving: new Set<string>(),
      tv: (_key: string, fallback: string) => fallback, currentDate: new Date(2001, 0, 1),
      isDuplicateInstance: () => false, startGlobalTimer: jest.fn(), restartTimerService: jest.fn(),
      moveDuplicateEntryToDate: async () => false, clearTaskDeletionForDate: jest.fn(), persistCrossDayRunningTasks: jest.fn(),
      reloadTasksAndRestore: async () => {
        h.rows[1] = { ...b, task: { ...b.task } }
        if (route === 'edited') file.stat.mtime++
        if (route === 'replaced') h.replace()
      },
      taskHeaderController: { refreshDateLabel: jest.fn() },
    })
    const pick = route === 'saved host'
      ? { ...choice, host: 'claude', modelId: '', effort: 'automatic' } as const : choice
    try {
      await h.launch(pick)
      const moved = !['missing CLI', 'write failed', 'cancelled', 'before write', 'replaced while the month is read again'].includes(route)
      const started = route === 'saved host' || route === 'other host'
      expect(write).toHaveBeenCalledTimes(route === 'missing CLI' ? 0 : 1)
      if (moved) expect(fm.target_date).not.toBe('2001-01-01')
      else expect(fm.target_date).toBe('2001-01-01')
      expect(h.start).toHaveBeenCalledTimes(started ? 1 : 0)
      expect(h.manager.getRuns()).toHaveLength(started ? 1 : 0)
      if (started) expect(h.manager.getRuns()[0].host).toBe(pick.host)
      expect(h.manager.hasTaskRunLifecycle(file.path)).toBe(started)
      expect(h.rows[1].state).toBe(started ? 'running' : 'idle')
      expect(h.rollback).toHaveBeenCalledTimes(moved && !started ? 1 : 0)
    } finally {
      h.manager.dispose()
    }
  },
)

const settle = async () => {
  for (let i = 0; i < 24; i++) await Promise.resolve()
}

test.each(['valid', 'replacement', 'withdrawn effort', 'async failure'])(
  'the first picked request is checked again after a forced lookup (%s)', async route => {
    const h = setup()
    const catalog = new AiModelCatalog({}, async () => [{ id: choice.modelId, label: 'Neon', reasoningLevels: ['low'] }])
    jest.spyOn(h.manager, 'getModelCatalog').mockReturnValue(catalog)
    h.start.mockImplementationOnce((_request, callbacks) => {
      if (route !== 'async failure') throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      void Promise.resolve().then(() => callbacks.onExit({
        status: 'failed', exitCode: null, signal: null, launchError: { code: 'ENOENT', message: 'missing' },
      }))
      return processHandle()
    })
    h.resolve.mockResolvedValueOnce('/fake/former').mockImplementationOnce(async () => {
      if (route === 'replacement' || route === 'async failure') h.replace()
      if (route === 'withdrawn effort') await catalog.refresh(choice.host)
      return '/fake/updated'
    })
    try {
      await h.launch()
      await settle()
      expect(h.resolve).toHaveBeenLastCalledWith(choice.host, { forceRefresh: true })
      expect(h.start).toHaveBeenCalledTimes(route === 'valid' ? 2 : 1)
      const runs = h.manager.getRuns()
      expect(runs).toHaveLength(1)
      if (route === 'valid') {
        expect(h.start.mock.calls[1][0]).toMatchObject({ binaryPath: '/fake/updated', extraArgs: h.start.mock.calls[0][0].extraArgs })
        expect(runs[0].status).toBe('running')
      } else {
        expect(runs[0].status).toBe('failed')
        expect(h.manager.hasTaskRunLifecycle(h.b.task.path)).toBe(false)
      }
    } finally {
      h.manager.dispose()
    }
  },
)

test.each(['different host', 'same values', 'different values', 'live follow-up'])(
  'only the note-compatible arguments survive a picked start (%s)', async route => {
    const values = new Map<string, unknown>()
    const store = new AiRunSessionStateStore({
      loadLocalStorage: key => values.get(key),
      saveLocalStorage: (key, value) => { values.set(key, JSON.parse(JSON.stringify(value))) },
    })
    const h = setup(store)
    const normal = ['--mode', 'auto']
    const picked = [...normal, '--model=' + choice.modelId, '--effort', 'high']
    const sameHost = route === 'same values' || route === 'different values'
    const expected = sameHost ? [...normal, '--model=' + choice.modelId, '--effort', route === 'same values' ? 'high' : 'low'] : normal
    if (sameHost) Object.assign(h.b.task.frontmatter, { ai_task_host: choice.host, ai_task_args: [...expected] })
    let resumed = h
    try {
      await h.launch()
      expect(h.start.mock.calls[0][0].extraArgs).toEqual(picked)
      const stored = store.load()
      expect(stored).toHaveLength(1)
      const callbacks = h.start.mock.calls[0][1]
      callbacks.onEvent({ kind: 'init', sessionId: 'session-1' })
      callbacks.onExit({ status: 'succeeded', signal: null, exitCode: 0 })
      await settle()
      if (route !== 'live follow-up') {
        h.manager.dispose()
        resumed = setup(store)
      }
      const run = resumed.manager.getRuns()[0]
      expect(run).toMatchObject({ host: choice.host, status: 'succeeded', sessionId: 'session-1' })
      await resumed.manager.followUp(run.id, 'continue')
      expect(resumed.start).toHaveBeenLastCalledWith(expect.objectContaining({
        resumeSessionId: 'session-1', prompt: 'continue', extraArgs: expected,
      }), expect.anything())
      expect(stored[0].extraArgs).toEqual(expected)
      expect(store.load()[0].extraArgs).toEqual(expected)
    } finally {
      resumed.manager.dispose()
    }
  },
)

test.each([false, true])('a hidden pick moved to today launches only the note it dated (edited after the date: %s)', async edited => {
  const h = setup()
  h.rows.pop()
  Object.assign(h.b.task.file!, { stat: { mtime: 1 } })
  h.move.mockImplementation(async () => {
    // Our own date write, then possibly a prompt edit before the launch resumes.
    Object.assign(h.b.task.file!, { stat: { mtime: 2 } })
    const written = 2
    if (edited) Object.assign(h.b.task.file!, { stat: { mtime: 3 } })
    return written
  })
  try {
    await h.launch()
    expect(h.move).toHaveBeenCalledWith(h.b, expect.any(Function))
    expect(h.timer).toHaveBeenCalledTimes(edited ? 0 : 1)
    expect(h.start).toHaveBeenCalledTimes(edited ? 0 : 1)
  } finally {
    h.manager.dispose()
  }
})
