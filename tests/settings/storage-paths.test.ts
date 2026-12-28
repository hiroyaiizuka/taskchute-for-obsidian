import { TFolder } from 'obsidian'
import { PathService } from '@/services/PathService'
import type { TaskChuteSettings } from '@/types'
import type { Plugin } from 'obsidian'

/** Folders in the fake vault: path → number of things inside. */
type Vault = Record<string, number>

function folder(children: number): TFolder {
  return Object.assign(Object.create(TFolder.prototype) as TFolder, {
    children: Array.from({ length: children }, () => ({})),
  })
}

const listeners: (() => void)[] = []
afterEach(() => {
  for (const remove of listeners.splice(0)) remove()
})

function makePathService(settings: Partial<TaskChuteSettings>, vault: Vault = {}) {
  const saveSettings = jest.fn(() => Promise.resolve())
  const plugin = {
    settings: settings as TaskChuteSettings,
    saveSettings,
    registerDomEvent(target: Window, type: string, handler: EventListener, capture = false) {
      target.addEventListener(type, handler, capture)
      listeners.push(() => target.removeEventListener(type, handler, capture))
    },
    app: {
      vault: {
        getAbstractFileByPath: (path: string) => (path in vault ? folder(vault[path]) : null),
      },
    },
  } as unknown as Plugin & { settings: TaskChuteSettings }
  return { pm: new PathService(plugin), settings: settings as TaskChuteSettings, saveSettings }
}

describe('PathService: where TaskChute keeps its folders', () => {
  test('a new vault gets plural folders under TaskChute', () => {
    const { pm } = makePathService({ locationMode: 'vaultRoot' })
    expect(pm.getTaskFolderPath()).toBe('TaskChute/Tasks')
    expect(pm.getLogDataPath()).toBe('TaskChute/Logs')
    expect(pm.getReviewDataPath()).toBe('TaskChute/Reviews')
    expect(pm.getProjectFolderPath()).toBe('TaskChute/Projects')
    expect(pm.getGroupFolderPath('goal')).toBe('TaskChute/Goals')
  })

  test('a vault that already has singular folders keeps using them', () => {
    const { pm } = makePathService(
      { locationMode: 'vaultRoot' },
      { 'TaskChute/Task': 3, 'TaskChute/Log': 1, 'TaskChute/Review': 0, 'TaskChute/Project': 2 },
    )
    expect(pm.getTaskFolderPath()).toBe('TaskChute/Task')
    expect(pm.getLogDataPath()).toBe('TaskChute/Log')
    expect(pm.getReviewDataPath()).toBe('TaskChute/Review')
    expect(pm.getProjectFolderPath()).toBe('TaskChute/Project')
  })

  test('the folders follow the specified base folder', () => {
    const { pm } = makePathService(
      { locationMode: 'specifiedFolder', specifiedFolder: '02_Config' },
      { '02_Config/TaskChute/Task': 1 },
    )
    expect(pm.getTaskFolderPath()).toBe('02_Config/TaskChute/Task')
    expect(pm.getLogDataPath()).toBe('02_Config/TaskChute/Logs')
  })

  describe('saving the remembered spelling', () => {
    beforeEach(() => jest.useFakeTimers())
    afterEach(() => jest.useRealTimers())

    test('is kept in the settings at once and saved a moment later, once for several names', async () => {
      const { pm, settings, saveSettings } = makePathService({}, { 'TaskChute/Task': 1, 'TaskChute/Log': 1 })
      pm.getTaskFolderPath()
      pm.getLogDataPath()
      expect(settings.folderNames).toEqual({ task: 'Task', log: 'Log' })
      expect(saveSettings).not.toHaveBeenCalled()
      await jest.advanceTimersByTimeAsync(1000)
      expect(saveSettings).toHaveBeenCalledTimes(1)
      // Nothing new, nothing saved.
      await pm.flushRememberedFolderNames()
      expect(saveSettings).toHaveBeenCalledTimes(1)
    })

    test('waits while the window is about to reload, and goes out with the next flush', async () => {
      const { pm, saveSettings } = makePathService({}, { 'TaskChute/Task': 1 })
      let reloading = true
      pm.canSaveSettingsNow = () => !reloading
      pm.getTaskFolderPath()
      await jest.advanceTimersByTimeAsync(1000)
      expect(saveSettings).not.toHaveBeenCalled()
      reloading = false
      await pm.flushRememberedFolderNames()
      expect(saveSettings).toHaveBeenCalledTimes(1)
    })

    test('a folder check resuming after beforeunload does not start a save', async () => {
      const vault = { 'TaskChute/Review': 1 }
      const old = makePathService({}, vault)
      old.pm.getReviewDataPath()
      expect(old.settings.folderNames).toEqual({ review: 'Review' })
      const pending = Promise.resolve().then(() => old.pm.flushRememberedFolderNames())
      window.dispatchEvent(new Event('beforeunload'))
      await pending
      expect(old.saveSettings).not.toHaveBeenCalled()
      expect(old.pm.canSaveSettingsNow()).toBe(true)
      old.pm.dispose()

      const next = makePathService({}, vault)
      next.pm.getReviewDataPath()
      await next.pm.flushRememberedFolderNames()
      expect(next.settings.folderNames).toEqual({ review: 'Review' })
      expect(next.saveSettings).toHaveBeenCalledTimes(1)
    })

    test('a timer deferred during exit saves once when the page returns', async () => {
      const { pm, saveSettings } = makePathService({}, { 'TaskChute/Task': 1 })
      pm.getTaskFolderPath()
      window.dispatchEvent(new Event('beforeunload'))
      await jest.runOnlyPendingTimersAsync()
      expect(saveSettings).not.toHaveBeenCalled()
      window.dispatchEvent(new Event('pageshow'))
      window.dispatchEvent(new Event('pageshow'))
      await jest.runOnlyPendingTimersAsync()
      expect(saveSettings).toHaveBeenCalledTimes(1)
    })

    test('a save already started finishes across beforeunload', async () => {
      const { pm, saveSettings } = makePathService({}, { 'TaskChute/Task': 1 })
      let finish!: () => void
      saveSettings.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
      pm.getTaskFolderPath()
      const pending = pm.flushRememberedFolderNames()
      expect(saveSettings).toHaveBeenCalledTimes(1)
      window.dispatchEvent(new Event('beforeunload'))
      finish()
      await pending
      await jest.runOnlyPendingTimersAsync()
      expect(saveSettings).toHaveBeenCalledTimes(1)
    })

    test('another window unloading does not block a main-window save', async () => {
      const { pm, saveSettings } = makePathService({}, { 'TaskChute/Task': 1 })
      pm.getTaskFolderPath()
      const frame = document.createElement('iframe')
      document.body.append(frame)
      frame.contentWindow!.dispatchEvent(new Event('beforeunload'))
      frame.remove()
      await pm.flushRememberedFolderNames()
      expect(saveSettings).toHaveBeenCalledTimes(1)
    })

    test('a pending save is dropped on dispose', async () => {
      const { pm, saveSettings } = makePathService({}, { 'TaskChute/Task': 1 })
      pm.getTaskFolderPath()
      pm.dispose()
      await jest.advanceTimersByTimeAsync(1000)
      expect(saveSettings).not.toHaveBeenCalled()
    })

    test('after dispose, a flush called directly (the folder check still running) writes nothing', async () => {
      const { pm, saveSettings } = makePathService({}, { 'TaskChute/Task': 1 })
      pm.getTaskFolderPath()
      pm.dispose()
      await pm.flushRememberedFolderNames()
      expect(saveSettings).not.toHaveBeenCalled()
    })
  })

  test('a spelling not yet made in the vault is not remembered', () => {
    const { pm, settings, saveSettings } = makePathService({})
    pm.getTaskFolderPath()
    expect(settings.folderNames).toBeUndefined()
    expect(saveSettings).not.toHaveBeenCalled()
  })

  test('a remembered spelling wins over a folder that appears later', () => {
    const { pm } = makePathService(
      { folderNames: { task: 'Task' } },
      { 'TaskChute/Task': 2, 'TaskChute/Tasks': 1 },
    )
    expect(pm.getTaskFolderPath()).toBe('TaskChute/Task')
  })

  test('a chosen project folder is used as is; the default is only a fallback', () => {
    const { pm } = makePathService({ projectsFolder: '06_Projects' })
    expect(pm.getProjectFolderPath()).toBe('06_Projects')
    expect(pm.getChosenProjectFolderPath()).toBe('06_Projects')
  })

  test('with no project folder chosen, nothing is reported as chosen', () => {
    const { pm } = makePathService({ projectsFolder: null })
    expect(pm.getChosenProjectFolderPath()).toBeNull()
  })
})
