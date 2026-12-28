import { TFile, TFolder } from 'obsidian'
import { ensureRequiredFolders } from '@/app/serviceFactory'
import { PathService } from '@/services/PathService'
import NavigationReviewController from '@/ui/navigation/NavigationReviewController'
import type { TaskChutePluginLike, TaskChuteSettings } from '@/types'
import type { Plugin, WorkspaceLeaf } from 'obsidian'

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
  const createFolder = jest.fn((path: string) => {
    vault[path] ??= 0
    return Promise.resolve()
  })
  const create = jest.fn((path: string) =>
    Promise.resolve(Object.assign(Object.create(TFile.prototype) as TFile, { path })),
  )
  const plugin = {
    settings: settings as TaskChuteSettings,
    saveSettings,
    registerDomEvent(target: Window, type: string, handler: EventListener, capture = false) {
      const listener: EventListener = (event) => {
        if ((event as Event & { __trusted?: boolean }).__trusted) {
          handler(
            new Proxy(event, {
              get: (raw, prop) => (prop === 'isTrusted' ? true : Reflect.get(raw, prop, raw)),
            }),
          )
          return
        }
        handler(event)
      }
      target.addEventListener(type, listener, capture)
      listeners.push(() => target.removeEventListener(type, listener, capture))
    },
    app: {
      vault: {
        getAbstractFileByPath: (path: string) => (path in vault ? folder(vault[path]) : null),
        createFolder,
        create,
        getMarkdownFiles: () => [],
      },
      workspace: {
        layoutReady: true,
        getLeaf: () => ({
          openFile: jest.fn(() => Promise.resolve()),
        }),
        revealLeaf: jest.fn(() => Promise.resolve()),
      },
    },
  } as unknown as Plugin & { settings: TaskChuteSettings; saveSettings?: () => Promise<void>; pathManager?: PathService }
  const pm = new PathService(plugin)
  plugin.pathManager = pm
  return { pm, plugin, settings: settings as TaskChuteSettings, saveSettings, createFolder, create }
}

function trustedInput(type: 'keydown' | 'pointerdown'): Event {
  return Object.assign(new Event(type, { bubbles: true }), { __trusted: true })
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

    test('trusted keydown or pointerdown after beforeunload never restarts a folder save', async () => {
      for (const inputType of ['keydown', 'pointerdown'] as const) {
        const scheduled = makePathService({}, { 'TaskChute/Review': 1 })
        scheduled.pm.getReviewDataPath()
        window.dispatchEvent(new Event('beforeunload'))
        window.dispatchEvent(trustedInput(inputType))
        await jest.runOnlyPendingTimersAsync()
        expect(scheduled.saveSettings).not.toHaveBeenCalled()
        scheduled.pm.dispose()

        const direct = makePathService({}, { 'TaskChute/Review': 1 })
        direct.pm.getReviewDataPath()
        window.dispatchEvent(new Event('beforeunload'))
        window.dispatchEvent(trustedInput(inputType))
        await direct.pm.flushRememberedFolderNames()
        expect(direct.saveSettings).not.toHaveBeenCalled()
        direct.pm.dispose()
      }
    })

    test('a manual settings save after beforeunload keeps 37 minutes and does not save twice on pageshow', async () => {
      const { pm, plugin, settings, saveSettings } = makePathService(
        { defaultReminderMinutes: 5 },
        { 'TaskChute/Review': 1 },
      )
      pm.getReviewDataPath()
      window.dispatchEvent(new Event('beforeunload'))
      await jest.runOnlyPendingTimersAsync()
      expect(saveSettings).not.toHaveBeenCalled()

      settings.defaultReminderMinutes = 37
      await plugin.saveSettings!()
      expect(settings.defaultReminderMinutes).toBe(37)
      expect(settings.folderNames).toEqual({ review: 'Review' })
      expect(saveSettings).toHaveBeenCalledTimes(1)

      window.dispatchEvent(new Event('pageshow'))
      await jest.runOnlyPendingTimersAsync()
      await pm.flushRememberedFolderNames()
      expect(settings.defaultReminderMinutes).toBe(37)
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

  describe('holding when both singular and plural folders hold files', () => {
    afterEach(() => {
      document.body.innerHTML = ''
    })

    test('when both Review and Reviews hold notes and none is saved, holds writes and settings until chosen', async () => {
      const { pm, plugin, settings, saveSettings, create } = makePathService(
        {},
        {
          'TaskChute/Tasks': 1,
          'TaskChute/Logs': 1,
          'TaskChute/Review': 1,
          'TaskChute/Reviews': 1,
        },
      )

      const controller = new NavigationReviewController({
        app: plugin.app,
        plugin: plugin as unknown as TaskChutePluginLike,
        leaf: {} as WorkspaceLeaf,
        navigationState: { selectedSection: null, isOpen: true },
        getCurrentDateString: () => '2026-12-28',
      })

      await ensureRequiredFolders(pm)
      saveSettings.mockClear()

      // First attempt: user dismisses the choice modal with Cancel -> zero writes, zero saves, still held.
      const firstOpen = controller.showReviewSection()
      await Promise.resolve()
      await Promise.resolve()
      const firstModal = document.querySelector('.modal-container')
      expect(create).not.toHaveBeenCalled()
      expect(settings.folderNames?.review).toBeUndefined()
      expect(firstModal).not.toBeNull()
      expect(saveSettings).not.toHaveBeenCalled()
      ;(firstModal!.querySelector('button.mod-cancel') as HTMLButtonElement).click()
      await firstOpen
      expect(create).not.toHaveBeenCalled()
      expect(saveSettings).not.toHaveBeenCalled()
      expect(settings.folderNames?.review).toBeUndefined()

      // Second attempt: user chooses TaskChute/Review -> saved once and written only to TaskChute/Review.
      const secondOpen = controller.showReviewSection()
      await Promise.resolve()
      const secondModal = document.querySelector('.modal-container')
      expect(secondModal).not.toBeNull()
      const chooseSingular = secondModal!.querySelector('button[data-folder-choice="Review"]') as HTMLButtonElement
      expect(chooseSingular?.textContent).toBe('TaskChute/Review')
      chooseSingular.click()
      await secondOpen

      expect(settings.folderNames?.review).toBe('Review')
      expect(saveSettings).toHaveBeenCalledTimes(1)
      expect(create).toHaveBeenCalledTimes(1)
      expect(create).toHaveBeenCalledWith('TaskChute/Review/Review - 2026-12-28.md', '')
      expect(pm.getReviewDataPath()).toBe('TaskChute/Review')
    })
  })
})
