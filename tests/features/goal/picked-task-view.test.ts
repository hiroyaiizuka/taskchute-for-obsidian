import { Notice, TFile } from 'obsidian'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import type { TaskInstance } from '@/types'
import { resolveSkipPermissionsForRun } from '@/features/ai-task/services/AiSkipPermissionsConsent'

jest.mock('@/features/ai-task/services/AiSkipPermissionsConsent', () => ({
  ...jest.requireActual('@/features/ai-task/services/AiSkipPermissionsConsent'),
  resolveSkipPermissionsForRun: jest.fn(async () => true),
}))

const pick = { host: 'antigravity', modelId: 'gemini-4-neon', effort: 'medium', mode: 'advance' } as const
function setup(preparePickedRun?: jest.Mock) {
  const file = Object.assign(new TFile(), { path: 'Tasks/Draft.md' })
  const inst = { state: 'idle', instanceId: 'draft', task: {
    file, path: file.path, taskId: 'tc-draft', frontmatter: { taskId: 'tc-draft', ai_task: true, ai_task_host: 'claude', ai_task_args: ['--dangerously-skip-permissions'] },
  } } as unknown as TaskInstance
  const manager = {
    getActiveRunForTask: jest.fn(), startRun: jest.fn(), prepareRun: jest.fn(),
    startPreparedRun: jest.fn(async () => ({ id: 'new' })), preparePickedRun,
  }
  const timer = jest.fn(async () => { inst.state = 'running'; return true })
  const settings = Object.freeze({ aiTaskEnabled: true, aiTaskRunMode: 'headless', aiTaskDefaultHost: 'claude' })
  const view = Object.assign(Object.create(TaskChuteView.prototype) as object, {
    plugin: {
      aiTaskManager: manager, settings, licenseManager: { isActive: () => true },
      pathManager: { getAiLogsPath: () => 'AI', getAiLogsMonthPath: () => 'AI/month' },
    }, app: {
      workspace: {}, saveLocalStorage: jest.fn(), vault: { getAbstractFileByPath: () => file },
      metadataCache: { getFileCache: () => ({ frontmatter: inst.task.frontmatter }) },
    },
    aiStartGenerations: new WeakMap(), taskReloadCoordinator: { settled: async () => undefined }, taskExecutionService: { startInstance: timer },
    taskInstances: [inst], linkedAiTaskCandidates: [], renderTaskList: jest.fn(),
    notifyAiRunArgs: jest.fn(), notifyAiRunError: jest.fn(),
  }) as unknown as {
    startLinkedAiTask(target: TaskInstance, selection: typeof pick): Promise<TaskInstance | null>
    prepareAiRunForInstance(target: TaskInstance, runtime: unknown, trigger: string, selection: typeof pick): Promise<unknown>
    app: { saveLocalStorage: jest.Mock }
  }
  return { inst, manager, view, timer }
}

test.each(['old', 'mismatch', 'missing'])('a %s preparation cannot start a timer or fall back', async kind => {
  const { view, inst, manager, timer } = setup(kind === 'old' ? undefined :
    jest.fn(async () => kind === 'missing' ? undefined : { host: 'claude' }))
  await expect(view.startLinkedAiTask(inst, pick)).resolves.toBeNull()
  expect(timer).not.toHaveBeenCalled()
  expect(manager.startPreparedRun).not.toHaveBeenCalled()
  expect(manager.prepareRun).not.toHaveBeenCalled()
  expect(manager.startRun).not.toHaveBeenCalled()
  expect(view.app.saveLocalStorage).not.toHaveBeenCalled()
  expect(Notice).toHaveBeenCalled()
})

test.each(['before', 'prepare', 'dispatch', 'unchanged'])('a picked task keeps its referenced notes through %s', async stage => {
  let current = stage !== 'before'
  const selection = { ...pick, referencesCurrent: () => current }
  const prepare = jest.fn(async () => {
    if (stage === 'prepare') current = false
    return { host: pick.host, cwdIsVault: true }
  })
  const { view, inst, manager, timer } = setup(prepare)
  Object.assign(view, { rollbackAiTimerStart: jest.fn() })
  timer.mockImplementation(async () => {
    if (stage === 'dispatch') current = false
    inst.state = 'running'
    return true
  })
  await view.startLinkedAiTask(inst, selection)
  expect(prepare).toHaveBeenCalledTimes(stage === 'before' ? 0 : 1)
  expect(timer).toHaveBeenCalledTimes(stage === 'dispatch' || stage === 'unchanged' ? 1 : 0)
  expect(manager.startPreparedRun).toHaveBeenCalledTimes(stage === 'unchanged' ? 1 : 0)
  expect(manager.startRun).not.toHaveBeenCalled()
})

test('the linked start passes the selected preparation through once', async () => {
  const prepared = { host: pick.host, cwdIsVault: true }
  const prepare = jest.fn(async () => prepared)
  const { view, inst, manager, timer } = setup(prepare)
  await view.startLinkedAiTask(inst, pick)
  expect(prepare).toHaveBeenCalledWith(inst.task.file, pick, expect.anything())
  expect(timer).toHaveBeenCalledTimes(1)
  expect(manager.startPreparedRun).toHaveBeenCalledTimes(1)
  expect(manager.startPreparedRun).toHaveBeenCalledWith(prepared, expect.anything(), undefined)
  expect(manager.startRun).not.toHaveBeenCalled()
})

test.each(['prepare', 'dispatch'])('a picked effort withdrawn during %s never reaches the task dispatcher', async stage => {
  let levels = ['low', 'medium']
  const prepare = jest.fn(async () => {
    if (stage === 'prepare') levels = ['low']
    return { host: pick.host, cwdIsVault: true }
  })
  const { view, inst, manager, timer } = setup(prepare)
  Object.assign(manager, { getModelCatalog: () => ({ find: () => ({ reasoningLevels: levels }) }) })
  Object.assign(view, { rollbackAiTimerStart: jest.fn() })
  timer.mockImplementation(async () => {
    levels = ['low']
    inst.state = 'running'
    return true
  })
  await expect(view.startLinkedAiTask(inst, pick)).resolves.toBeNull()
  expect(timer).toHaveBeenCalledTimes(stage === 'prepare' ? 0 : 1)
  expect(manager.startPreparedRun).not.toHaveBeenCalled()
  expect(manager.startRun).not.toHaveBeenCalled()
  expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/effort/i))
})

test('a second preparation after permission confirmation retains the pick and checks its host again', async () => {
  const prepare = jest.fn()
    .mockResolvedValueOnce({ host: pick.host, skipPermissionsDowngraded: true })
    .mockResolvedValueOnce({ host: 'claude' })
  const { view, inst, manager } = setup(prepare)
  const result = await view.prepareAiRunForInstance(inst, manager, 'manual', pick)
  expect(resolveSkipPermissionsForRun).toHaveBeenCalled()
  expect(prepare).toHaveBeenNthCalledWith(2, inst.task.file, pick, { mode: 'chat', allowSkipPermissions: true })
  expect(manager.prepareRun).not.toHaveBeenCalled()
  expect(result).toEqual({ kind: 'failed' })
})

describe('a goal or project session started as this task (LEV-607)', () => {
  const session = { ...pick, session: { prompt: 'Brainstorm the TaskChute project "LP"', cwd: '/elsewhere' } }

  test('prepares with the session’s own prompt and folder, and starts the timer and the run once', async () => {
    const prepared = { host: pick.host, cwd: '/elsewhere', cwdIsVault: false, session: true }
    const prepareSessionRun = jest.fn(async () => prepared)
    const { view, inst, manager, timer } = setup(jest.fn())
    Object.assign(manager, { prepareSessionRun })
    await view.startLinkedAiTask(inst, session)
    expect(prepareSessionRun).toHaveBeenCalledWith(inst.task.file, session, expect.objectContaining({ current: expect.any(Function) }))
    expect(manager.preparePickedRun).not.toHaveBeenCalled()
    // The plugin chose the folder, not a note: no working-folder consent is asked or recorded.
    expect(view.app.saveLocalStorage).not.toHaveBeenCalled()
    expect(timer).toHaveBeenCalledTimes(1)
    expect(manager.startPreparedRun).toHaveBeenCalledWith(prepared, expect.anything(), undefined)
  })

  test('a runtime without prepareSessionRun starts nothing, not even the note’s own prompt', async () => {
    const { view, inst, manager, timer } = setup(jest.fn(async () => ({ host: pick.host, cwdIsVault: true })))
    await expect(view.startLinkedAiTask(inst, session)).resolves.toBeNull()
    expect(manager.preparePickedRun).not.toHaveBeenCalled()
    expect(timer).not.toHaveBeenCalled()
    expect(manager.startPreparedRun).not.toHaveBeenCalled()
  })
})
