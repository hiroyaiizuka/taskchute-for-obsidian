import { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import { AiModelCatalog } from '@/features/ai-task/models/AiModelCatalog'
import { Notice, TFile } from 'obsidian'
import { startGoalCreateSession, startGoalSession, startProjectSession } from '@/features/goal/goalSession'

jest.mock('obsidian', () => ({
  ...jest.requireActual('obsidian'),
  FileSystemAdapter: class {},
}))

/**
 * Iizuka's report on 3.0.9-beta.9 (Mac, AI tasks on): "Create goal ▾ → Brainstorm
 * it with AI" made the goal, then said "Turn on AI tasks in the settings" and
 * opened no terminal. The plugin had been updated in place, so it was still
 * using the AI runtime the previous release built, which has no
 * startAgentSession. AI tasks were on; the runtime was just older.
 */
describe('startGoalSession', () => {
  const NoticeMock = Notice as unknown as jest.Mock

  function plugin(aiTaskManager: unknown) {
    return {
      app: { workspace: {}, vault: { adapter: {} } },
      settings: { aiTaskEnabled: true },
      manifest: { id: 'taskchute-plus' },
      pathManager: { getAiLogsPath: () => 'AI/Logs', getAiLogsMonthPath: () => 'AI/Logs/2026-12' },
      licenseManager: { isActive: () => true },
      aiTaskManager,
    } as unknown as Parameters<typeof startGoalSession>[0]
  }

  const goal = Object.assign(new TFile(), { path: 'Goals/講座を出す.md', basename: '講座を出す' })

  beforeEach(() => NoticeMock.mockClear())

  test('with AI tasks on but a runtime from before the update, it says to reload, not to turn AI tasks on', async () => {
    const olderRuntime = { isDisposed: () => false } // no startAgentSession

    await expect(startGoalSession(plugin(olderRuntime), goal)).resolves.toBeNull()

    expect(NoticeMock).toHaveBeenCalledTimes(1)
    const message = String(NoticeMock.mock.calls[0][0])
    expect(message).not.toMatch(/Turn on AI tasks/)
    expect(message).toMatch(/Reload|restart/i)
  })

  test.each([
    ['goal', 'advance', 'Advance goal - Draft'], ['goal', 'brainstorm', 'Brainstorm goal - Draft'],
    ['project', 'advance', 'Advance project - Draft'], ['project', 'brainstorm', 'Brainstorm project - Draft'],
  ] as const)('the %s %s prompt goes to the selected agent once, named "%s"', async (target, mode, name) => {
    const startAgentSession = jest.fn(async () => ({ id: 'picked' }))
    const host = plugin({ startAgentSession, preparePickedRun: jest.fn(), startPickedAgentSession: startAgentSession })
    const showAgentRun = jest.fn()
    const getLeavesOfType = jest.fn(() => [{ view: { showAgentRun } }])
    Object.assign(host.app.workspace, { getLeavesOfType })
    Object.assign(host.app, { metadataCache: { getFileCache: () => ({ frontmatter: {} }) } })
    Object.assign(host.app.vault, { cachedRead: async () => '' })
    Object.assign(host.app.vault.adapter, {
      exists: async (path: string) => path.endsWith('inbox'),
      list: async () => ({ files: [], folders: [] }),
    })
    host.register = dispose => dispose()
    const choice = { mode, host: 'antigravity', modelId: 'gemini-4-neon', effort: 'low' } as const
    const note = Object.assign(new TFile(), { path: 'Notes/Draft.md', basename: 'Draft' })
    Object.assign(host.app.vault, { getAbstractFileByPath: () => note })
    const result = target === 'goal'
      ? await startGoalSession(host, note, mode, { choice, hostView: 'goal-screen' })
      : await startProjectSession(host, note, {
        choice, mode, goal: null, existingTasks: ['Outline'],
        instructionsNote: Object.assign(new TFile(), { path: 'Room/AGENTS.md' }),
      })
    expect(result).toBe('picked')
    expect(showAgentRun).toHaveBeenCalledWith('picked')
    expect(startAgentSession).toHaveBeenCalledTimes(1)
    const intro = mode === 'brainstorm' ? 'Brainstorm' : 'Move'
    expect(startAgentSession).toHaveBeenCalledWith(expect.objectContaining({
      host: 'antigravity', extraArgs: ['--mode', 'auto', '--model=gemini-4-neon', '--effort', 'low'], name,
      prompt: expect.stringContaining(`${intro} the TaskChute ${target} "Draft"`),
    }))
    if (target === 'goal') expect(getLeavesOfType).toHaveBeenCalledWith('goal-screen')
    else expect(startAgentSession).toHaveBeenCalledWith(expect.objectContaining({
      prompt: expect.stringContaining('Room/AGENTS.md'),
    }))
  })

  test('a goal made with AI starts its session under the brainstorm name', async () => {
    const startAgentSession = jest.fn(async () => ({ id: 'created' }))
    const host = plugin({ startAgentSession })
    Object.assign(host.app.workspace, { getLeavesOfType: () => [{ view: {} }] })
    Object.assign(host.app, { metadataCache: { getFileCache: () => ({ frontmatter: {} }) } })
    Object.assign(host.app.vault, { cachedRead: async () => '', getAbstractFileByPath: () => goal })
    Object.assign(host.app.vault.adapter, { exists: async (path: string) => path.endsWith('inbox') })
    host.register = dispose => dispose()

    await expect(startGoalCreateSession(host, goal)).resolves.toBe('created')

    expect(startAgentSession).toHaveBeenCalledTimes(1)
    expect(startAgentSession).toHaveBeenCalledWith(expect.objectContaining({ name: 'Brainstorm goal - 講座を出す' }))
  })

  test.each(['catalog', 'target'])('a %s change during view activation cancels a stale launch', async change => {
    const startAgentSession = jest.fn(async () => ({ id: 'stale' }))
    let levels = ['low', 'high']
    let current = goal
    const getModelCatalog = () => ({ find: () => ({ reasoningLevels: levels }) })
    const host = plugin({ startAgentSession, startPickedAgentSession: startAgentSession, preparePickedRun: jest.fn(), getModelCatalog })
    Object.assign(host.app.workspace, { getLeavesOfType: () => {
      if (change === 'catalog') levels = ['low']
      else current = Object.assign(new TFile(), { path: goal.path, basename: goal.basename })
      return [{ view: {} }]
    } })
    Object.assign(host.app, { metadataCache: { getFileCache: () => ({ frontmatter: {} }) } })
    Object.assign(host.app.vault, { cachedRead: async () => '' })
    Object.assign(host.app.vault.adapter, {
      exists: async (path: string) => path.endsWith('inbox'),
      list: async () => ({ files: [], folders: [] }),
    })
    host.register = dispose => dispose()
    const choice = { mode: 'advance', host: 'antigravity', modelId: 'gemini-4-neon', effort: 'high' } as const
    Object.assign(host.app.vault, { getAbstractFileByPath: () => current })
    const result = await startGoalSession(host, goal, 'advance', { choice })
    if (change === 'catalog') expect(levels).toEqual(['low'])
    else expect(current).not.toBe(goal)
    expect(startAgentSession).not.toHaveBeenCalled()
    expect(result).toBeNull()
    if (change === 'catalog') expect(NoticeMock).toHaveBeenCalledWith(expect.stringMatching(/effort/i))
  })

  test.each([
    ['goal', 'catalog'], ['goal', 'target'], ['goal', 'edited'], ['project', 'catalog'], ['project', 'target'],
    ['project', 'edited'], ['project', 'disabled'], ['project', 'failure'], ['project', 'valid'],
  ] as const)('the last %s check after binary lookup handles %s before recording or sending', async (kind, change) => {
    const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const choice = { mode: 'advance', host: 'antigravity', modelId: 'gemini-4-neon', effort: 'high' } as const
    const catalog = new AiModelCatalog({}, async () => [{ id: choice.modelId, label: 'Neon', reasoningLevels: ['low'] }])
    const note = Object.assign(new TFile(), { path: 'Notes/Draft.md', basename: 'Draft' })
    let current = note
    const host = plugin(undefined)
    Object.assign(host.app.workspace, { getLeavesOfType: () => [{ view: {} }] })
    Object.assign(host.app, { metadataCache: { getFileCache: () => ({ frontmatter: {} }) } })
    Object.assign(host.app.vault, { getAbstractFileByPath: () => current, cachedRead: async () => '' })
    Object.assign(host.app.vault.adapter, {
      exists: async (path: string) => path.endsWith('inbox'),
      list: async () => ({ files: [], folders: [] }),
    })
    host.register = dispose => dispose()
    const start = jest.fn(() => ({ pid: 1, sessionId: 'fake', write: jest.fn(), stop: jest.fn(), forceKill: jest.fn() }))
    const makeTempFilePath = jest.fn(() => '/fake/log')
    const resolve = jest.fn(async () => {
      if (change === 'failure') throw new Error('lookup failed')
      if (change === 'edited') Object.assign(note, { stat: { mtime: 2 } })
      if (change === 'catalog') await catalog.refresh(choice.host)
      else if (change === 'target') current = Object.assign(new TFile(), { path: note.path })
      else if (change === 'disabled') Object.assign(host.settings, { aiTaskEnabledHosts: ['claude'] })
      return '/fake/agy'
    })
    const manager = new AiTaskManager({
      app: host.app, modelCatalog: catalog, dispatchers: {} as never,
      terminal: { isSupported: () => true, makeTempFilePath, dispatcher: { start }, readAndDeleteFile: async () => '' },
      logWriter: { writeRunLog: async () => '', pruneOldLogs: async () => undefined }, binaryLocator: { resolve },
    })
    host.aiTaskManager = manager
    const changed = jest.fn()
    manager.onChange(changed)
    try {
      const result = kind === 'goal'
        ? await startGoalSession(host, note, 'advance', { choice })
        : await startProjectSession(host, note, { choice, mode: 'advance', goal: null, existingTasks: [], instructionsNote: note })
      expect(resolve).toHaveBeenCalledTimes(1)
      if (change === 'valid') {
        expect(result).toBeTruthy()
        expect(start).toHaveBeenCalledTimes(1)
        expect(start).toHaveBeenCalledWith(expect.objectContaining({
          host: choice.host, extraArgs: ['--mode', 'auto', '--model=gemini-4-neon', '--effort', 'high'],
        }), expect.anything())
        return
      }
      expect(start).not.toHaveBeenCalled()
      expect(makeTempFilePath).not.toHaveBeenCalled()
      expect(changed).not.toHaveBeenCalled()
      expect(manager.getRuns()).toEqual([])
      expect(manager.hasTaskRunLifecycle(note.path)).toBe(false)
      expect(result).toBeNull()
      expect(logged).toHaveBeenCalledTimes(change === 'failure' ? 1 : 0)
      if (change === 'failure') expect(logged).toHaveBeenCalledWith(
        '[Goals] Could not start the goal session', expect.objectContaining({ message: 'lookup failed' }),
      )
      expect(NoticeMock).toHaveBeenCalledTimes(1)
      if (change === 'catalog') expect(NoticeMock).toHaveBeenCalledWith(expect.stringMatching(/effort/i))
      if (change === 'edited' || change === 'target') expect(NoticeMock).toHaveBeenCalledWith(expect.stringMatching(/choose again/i))
    } finally {
      logged.mockRestore()
      manager.dispose()
    }
  })

  test('a picked terminal session stores no one-off model or effort, while an ordinary one keeps its arguments', async () => {
    let value: unknown
    const store = new AiRunSessionStateStore({ loadLocalStorage: () => value, saveLocalStorage: (_key, next) => { value = next } })
    const start = jest.fn(() => ({ pid: 1, sessionId: 'fake', write: jest.fn(), stop: jest.fn(), forceKill: jest.fn() }))
    const manager = new AiTaskManager({
      app: plugin(undefined).app, sessionState: store, dispatchers: {} as never,
      terminal: { isSupported: () => true, makeTempFilePath: () => '/fake/log', dispatcher: { start }, readAndDeleteFile: async () => '' },
      logWriter: { writeRunLog: async () => '', pruneOldLogs: async () => undefined }, binaryLocator: { resolve: async () => '/fake/agy' },
    })
    const extraArgs = ['--mode', 'auto', '--model=gemini-4-neon', '--effort', 'high']
    const options = { host: 'antigravity', cwd: '/fake', name: 'Draft', prompt: 'Draft', extraArgs } as const
    try {
      const picked = await manager.startPickedAgentSession({ ...options, current: () => true })
      const ordinary = await manager.startAgentSession(options)
      expect(start).toHaveBeenCalledTimes(2)
      expect(start).toHaveBeenNthCalledWith(1, expect.objectContaining({ extraArgs }), expect.anything())
      const saved = store.load()
      expect(saved.find(item => item.record.id === ordinary.id)?.extraArgs).toEqual(extraArgs)
      expect(saved.find(item => item.record.id === picked.id)?.extraArgs).toEqual(['--mode', 'auto'])
    } finally {
      manager.dispose()
    }
  })

  test('an older session API cannot drop the choice before launch', async () => {
    const startAgentSession = jest.fn()
    const host = plugin({ startAgentSession })
    const choice = { host: 'codex', mode: 'advance', modelId: '', effort: 'automatic' } as const
    await expect(startGoalSession(host, goal, 'advance', { choice })).resolves.toBeNull()
    expect(startAgentSession).not.toHaveBeenCalled()
    expect(NoticeMock).toHaveBeenCalledWith(expect.stringMatching(/reload/i))
  })

  test('with AI tasks off it still says to turn them on', async () => {
    const off = plugin({ startAgentSession: jest.fn() })
    off.settings.aiTaskEnabled = false

    await expect(startGoalSession(off, goal)).resolves.toBeNull()

    expect(String(NoticeMock.mock.calls[0][0])).toMatch(/Turn on AI tasks/)
  })
})
