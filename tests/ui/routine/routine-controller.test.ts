import type { App } from 'obsidian'
import { Notice, TFile } from 'obsidian'
import RoutineController, {
  RoutineControllerHost,
} from '@/features/routine/controllers/RoutineController'
import type { RoutineTaskShape } from '@/types/routine'
import type { TaskChutePluginLike } from '@/types'
import { t } from '@/i18n'
import { setObsidianLanguage } from '@tests/utils/locale'

const setActiveDocument = (doc: Document): void => {
  ;(globalThis as typeof globalThis & { activeDocument: Document }).activeDocument = doc
}

describe('RoutineController', () => {
  const baseWeekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const noticeMock = Notice as unknown as jest.Mock

  const sample = Object.assign(new TFile(), { path: 'TASKS/sample.md' })
  const createHost = (overrides?: Partial<RoutineControllerHost>) => {
    const frontmatterStore = new Map<string, Record<string, unknown>>()
    const createFile = (path: string): TFile => {
      const file = new TFile()
      const proto = (TFile as unknown as { prototype?: unknown }).prototype ?? Object.getPrototypeOf(file)
      if (Object.getPrototypeOf(file) !== proto && proto) {
        Object.setPrototypeOf(file, proto)
      }
      if (typeof (file as { constructor?: unknown }).constructor !== 'function') {
        ;(file as { constructor?: unknown }).constructor = TFile
      }
      file.path = path
      file.basename = path.split('/').pop() ?? path
      file.extension = 'md'
      return file
    }
    const fileManager = {
      processFrontMatter: jest.fn(async (file: TFile, updater: (fm: Record<string, unknown>) => Record<string, unknown>) => {
        const existing = frontmatterStore.get(file.path) ?? {}
        const mutated = updater(existing)
        frontmatterStore.set(file.path, mutated)
      }),
    }
    const vault = {
      getMarkdownFiles: jest.fn(() => [] as TFile[]),
      getAbstractFileByPath: jest.fn((path: string) => {
        if (!frontmatterStore.has(path)) {
          frontmatterStore.set(path, {})
        }
        return path === sample.path ? sample : createFile(path)
      }),
    }
    const metadataCache = {
      getFileCache: jest.fn(() => undefined),
    }
    const plugin = {
      pathManager: {
        getTaskFolderPath: () => 'TASKS',
      },
    } as unknown as TaskChutePluginLike
    const app = {
      vault,
      metadataCache,
      fileManager,
    } as unknown as App
    const host: RoutineControllerHost = {
      app,
      plugin,
      // Mirror TaskChuteView.tv so locale-dependent labels resolve through the
      // real dictionary instead of always falling back to the English default.
      tv: (key, fallback, vars) => t(`taskChuteView.${key}`, fallback, vars),
      getWeekdayNames: () => [...baseWeekdays],
      reloadTasksAndRestore: jest.fn(async () => {}),
      getCurrentDate: () => new Date('2025-10-09T00:00:00Z'),
      ...overrides,
    }
    return { host, frontmatterStore, vault, fileManager }
  }

  const createButton = () => {
    const button = document.createElement('button')
    button.classList.add('routine-button')
    return button
  }

  const createTask = (overrides?: Partial<RoutineTaskShape>): RoutineTaskShape => ({
    file: sample,
    name: 'Sample Task',
    title: 'Sample Task',
    path: 'TASKS/sample.md',
    isRoutine: false,
    scheduledTime: '09:00',
    routine_interval: 1,
    routine_enabled: true,
    routine_type: 'daily',
    ...overrides,
  })

  beforeEach(() => {
    setObsidianLanguage('en')
    noticeMock.mockClear()
    document.body.innerHTML = ''
  })

  it('detaches routine when toggleRoutine is called for an active routine', async () => {
    const { host, frontmatterStore, fileManager } = createHost()
    const controller = new RoutineController(host)
    const task = createTask({ isRoutine: true, scheduledTime: '08:00' })
    const button = createButton()
    button.classList.add('active')
    await controller.toggleRoutine(task, button)
    expect(fileManager.processFrontMatter).toHaveBeenCalled()
    const fm = frontmatterStore.get(task.path)
    expect(fm?.isRoutine).toBe(false)
    expect(task.isRoutine).toBe(false)
    expect(button.classList.contains('active')).toBe(false)
    expect(host.reloadTasksAndRestore).toHaveBeenCalledWith({ runBoundaryCheck: true })
    expect(noticeMock).toHaveBeenCalled()
  })

  it('opens routine modal when toggling a non-routine task', async () => {
    const { host } = createHost()
    const controller = new RoutineController(host)
    const task = createTask({ isRoutine: false })
    const button = createButton()
    const spy = jest.spyOn(controller, 'showRoutineEditModal')
    await controller.toggleRoutine(task, button)
    expect(spy).toHaveBeenCalledWith(task, button, undefined)
  })

  it('sets routine details via setRoutineTaskWithDetails', async () => {
    const { host, frontmatterStore } = createHost()
    const controller = new RoutineController(host)
    const task = createTask({ isRoutine: false })
    const button = createButton()
    await controller.setRoutineTaskWithDetails(task, button, '07:30', 'weekly', {
      weekdays: [1],
      interval: 2,
      enabled: true,
    })
    const fm = frontmatterStore.get(task.path)
    expect(fm?.isRoutine).toBe(true)
    expect(fm?.routine_type).toBe('weekly')
    expect(task.isRoutine).toBe(true)
    expect(task.weekday).toBe(1)
    expect(button.classList.contains('active')).toBe(true)
    expect(host.reloadTasksAndRestore).toHaveBeenCalledWith({ runBoundaryCheck: true })
  })

  it('persists routine start and end dates when provided', async () => {
    const { host, frontmatterStore } = createHost()
    const controller = new RoutineController(host)
    const task = createTask({ isRoutine: false })
    const button = createButton()

    await controller.setRoutineTaskWithDetails(task, button, '07:30', 'daily', {
      interval: 1,
      enabled: true,
      start: '2025-08-01',
      end: '2025-08-03',
    })

    const fm = frontmatterStore.get(task.path)
    expect(fm?.routine_start).toBe('2025-08-01')
    expect(fm?.routine_end).toBe('2025-08-03')
    expect(task.routine_start).toBe('2025-08-01')
    expect(task.routine_end).toBe('2025-08-03')
  })

  it('persists multiple weekdays when weekly routine has more than one selection', async () => {
    const { host, frontmatterStore } = createHost()
    const controller = new RoutineController(host)
    const task = createTask({ isRoutine: false })
    const button = createButton()

    await controller.setRoutineTaskWithDetails(task, button, '07:30', 'weekly', {
      weekdays: [1, 3, 5],
      interval: 1,
      enabled: true,
    })

    const fm = frontmatterStore.get(task.path)
    expect(Array.isArray(fm?.weekdays)).toBe(true)
    expect(fm?.weekdays).toEqual([1, 3, 5])
    expect(fm?.routine_weekday).toBe(1)
    expect(task.weekdays).toEqual([1, 3, 5])
  })

  it('persists multiple weeks and weekdays for monthly routines', async () => {
    const { host, frontmatterStore } = createHost()
    const controller = new RoutineController(host)
    const task = createTask({ isRoutine: false })
    const button = createButton()

    await controller.setRoutineTaskWithDetails(task, button, '08:15', 'monthly', {
      monthly_weeks: [1, 3, 'last'],
      monthly_weekdays: [1, 4],
      interval: 2,
      enabled: true,
    })

    const fm = frontmatterStore.get(task.path)
    expect(fm?.routine_weeks).toEqual([1, 3, 'last'])
    expect(fm?.routine_weekdays).toEqual([1, 4])
    expect(task.routine_week).toBeUndefined()
    expect(task.routine_weekday).toBeUndefined()
    expect(task.monthly_week).toBeUndefined()
    expect(task.monthly_weekday).toBeUndefined()
    expect(task.routine_weeks).toEqual([1, 3, 'last'])
    expect(task.routine_weekdays).toEqual([1, 4])
  })

  it('persists and clears Obsidian linkage for an AI routine', async () => {
    const { host, frontmatterStore } = createHost()
    const controller = new RoutineController(host)
    const task = createTask({
      isRoutine: true,
      frontmatter: { ai_task: true },
    })
    const button = createButton()

    await controller.setRoutineTaskWithDetails(
      task,
      button,
      '07:30',
      'daily',
      {
        interval: 1,
        enabled: true,
        obsidianSync: {
          enabled: true,
          taskTitle: 'CEO review',
          matchType: 'contains',
        },
      },
    )

    expect(frontmatterStore.get(task.path)?.obsidian_sync).toEqual({
      enabled: true,
      taskTitle: 'CEO review',
      matchType: 'contains',
    })

    await controller.setRoutineTaskWithDetails(
      task,
      button,
      '07:30',
      'daily',
      { interval: 1, enabled: true, obsidianSync: null },
    )
    expect(frontmatterStore.get(task.path)?.obsidian_sync).toBeUndefined()
  })

  it('shows Obsidian linkage fields only for AI tasks', () => {
    const { host } = createHost()
    const controller = new RoutineController(host)
    const aiTask = createTask({
      isRoutine: true,
      frontmatter: { ai_task: true },
    })

    controller.showRoutineEditModal(aiTask)
    expect(document.body.querySelector('.obsidian-task-link-fields')).not.toBeNull()

    document.body.innerHTML = ''
    controller.showRoutineEditModal(createTask({ frontmatter: {} }))
    expect(document.body.querySelector('.obsidian-task-link-fields')).toBeNull()
  })

  describe('when the note changed elsewhere while the dialog was open', () => {
    const open = (elsewhere: Record<string, unknown>) => {
      const { host, frontmatterStore } = createHost()
      const frontmatter = { isRoutine: true, routine_type: 'daily', routine_interval: 1, routine_enabled: true, scheduled_time: '09:00' }
      frontmatterStore.set('TASKS/sample.md', { ...frontmatter, ...elsewhere })
      new RoutineController(host).showRoutineEditModal(createTask({ isRoutine: true, frontmatter }))
      const time = document.body.querySelector<HTMLInputElement>('input[type="time"]')!
      time.value = '10:00'
      return {
        now: () => frontmatterStore.get('TASKS/sample.md'),
        isOpen: () => document.body.querySelector('.modal-container') !== null,
        save: async () => {
          document.body.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
          await new Promise((resolve) => setTimeout(resolve, 0))
        },
      }
    }

    it('keeps what was not edited in it', async () => {
      const dialog = open({ routine_end: '2026-12-31' })
      await dialog.save()
      expect(dialog.now()).toMatchObject({ scheduled_time: '10:00', routine_end: '2026-12-31' })
      expect(dialog.isOpen()).toBe(false)
    })

    it('saves nothing and stays open when that was edited in it', async () => {
      const dialog = open({ scheduled_time: '11:00' })
      const before = { ...dialog.now() }
      await dialog.save()
      expect(dialog.now()).toEqual(before)
      expect(dialog.isOpen()).toBe(true)
      expect(noticeMock).toHaveBeenCalledWith(expect.stringContaining('This was changed elsewhere, so nothing was saved.'))
    })
  })

  it('prefills routine start date using the task target date', () => {
    const { host } = createHost()
    const controller = new RoutineController(host)
    const task = createTask({
      isRoutine: false,
      frontmatter: { target_date: '2025-08-01' },
    })

    controller.showRoutineEditModal(task)

    const overlay = document.body.querySelector('.modal-container')
    const dateInputs = overlay?.querySelectorAll<HTMLInputElement>('input[type="date"]')
    expect(dateInputs?.length).toBe(2)
    expect(dateInputs?.[0]?.value).toBe('2025-08-01')
    expect(dateInputs?.[1]?.value).toBe('')
  })

  it('does not prefill routine end date for non-routine tasks', () => {
    const { host } = createHost()
    const controller = new RoutineController(host)
    const task = createTask({
      isRoutine: false,
      frontmatter: { routine_end: '2025-08-03' },
    })

    controller.showRoutineEditModal(task)

    const overlay = document.body.querySelector('.modal-container')
    const dateInputs = overlay?.querySelectorAll<HTMLInputElement>('input[type="date"]')
    expect(dateInputs?.length).toBe(2)
    expect(dateInputs?.[1]?.value).toBe('')
  })

  it('prefills routine start date with the current date when no frontmatter date is present', () => {
    const { host } = createHost({
      getCurrentDate: () => new Date(2025, 9, 9),
    })
    const controller = new RoutineController(host)
    const task = createTask({ isRoutine: false })

    controller.showRoutineEditModal(task)

    const overlay = document.body.querySelector('.modal-container')
    const dateInputs = overlay?.querySelectorAll<HTMLInputElement>('input[type="date"]')
    expect(dateInputs?.length).toBe(2)
    expect(dateInputs?.[0]?.value).toBe('2025-10-09')
    expect(dateInputs?.[1]?.value).toBe('')
  })

  it('uses en-US locale for native date inputs when locale is English', () => {
    setObsidianLanguage('en')
    const { host } = createHost()
    const controller = new RoutineController(host)
    const task = createTask({ isRoutine: false })

    controller.showRoutineEditModal(task)

    const overlay = document.body.querySelector('.modal-container')
    const dateInputs = overlay?.querySelectorAll<HTMLInputElement>('input[type="date"]')
    expect(dateInputs?.length).toBe(2)
    expect(dateInputs?.[0]?.getAttribute('lang')).toBe('en-US')
    expect(dateInputs?.[1]?.getAttribute('lang')).toBe('en-US')
  })

  it('uses ja-JP locale for native date inputs when locale is Japanese', () => {
    setObsidianLanguage('ja')
    const { host } = createHost()
    const controller = new RoutineController(host)
    const task = createTask({ isRoutine: false })

    controller.showRoutineEditModal(task)

    const overlay = document.body.querySelector('.modal-container')
    const dateInputs = overlay?.querySelectorAll<HTMLInputElement>('input[type="date"]')
    expect(dateInputs?.length).toBe(2)
    expect(dateInputs?.[0]?.getAttribute('lang')).toBe('ja-JP')
    expect(dateInputs?.[1]?.getAttribute('lang')).toBe('ja-JP')
  })

  it('shows English end-date placeholder when locale is English', () => {
    setObsidianLanguage('en')
    const { host } = createHost()
    const controller = new RoutineController(host)
    const task = createTask({ isRoutine: false })

    controller.showRoutineEditModal(task)

    const overlay = document.body.querySelector('.modal-container')
    const displayInputs = overlay?.querySelectorAll('.form-input-icon-wrapper input.form-input--bare')
    expect(displayInputs?.length).toBe(2)
    expect(displayInputs?.[1]?.getAttribute('placeholder')).toBe('YYYY-MM-DD')
  })

  it('shows Japanese end-date placeholder when locale is Japanese', () => {
    setObsidianLanguage('ja')
    const { host } = createHost()
    const controller = new RoutineController(host)
    const task = createTask({ isRoutine: false })

    controller.showRoutineEditModal(task)

    const overlay = document.body.querySelector('.modal-container')
    const displayInputs = overlay?.querySelectorAll('.form-input-icon-wrapper input.form-input--bare')
    expect(displayInputs?.length).toBe(2)
    expect(displayInputs?.[1]?.getAttribute('placeholder')).toBe('年/月/日')
  })

  it('prevents Enter key presses inside routine modal inputs from closing the modal', () => {
    const { host } = createHost()
    const controller = new RoutineController(host)
    const task = createTask({ isRoutine: false })

    controller.showRoutineEditModal(task)

    const overlay = document.body.querySelector('.modal-container')
    expect(overlay).not.toBeNull()

    const targets: HTMLElement[] = []
    const timeInput = overlay?.querySelector('input[type="time"]') as HTMLElement | null
    const intervalInput = overlay?.querySelector('input[type="number"]') as HTMLElement | null
    const typeSelect = overlay?.querySelector('select') as HTMLElement | null
    ;[timeInput, intervalInput, typeSelect].forEach((element) => {
      if (element) targets.push(element)
    })

    expect(targets.length).toBeGreaterThan(0)

    targets.forEach((element) => {
      const enterEvent = new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      })
      element.dispatchEvent(enterEvent)
      expect(enterEvent.defaultPrevented).toBe(true)
    })

    expect(document.body.contains(overlay)).toBe(true)
  })

  it('removes monthday outside listener from the document that registered it', () => {
    const originalActiveDocument = activeDocument
    const sourceDoc = document.implementation.createHTMLDocument('source')
    const focusedDoc = document.implementation.createHTMLDocument('focused')
    const sourceAdd = jest.spyOn(sourceDoc, 'addEventListener')
    const sourceRemove = jest.spyOn(sourceDoc, 'removeEventListener')
    const focusedRemove = jest.spyOn(focusedDoc, 'removeEventListener')
    const { host } = createHost()
    const controller = new RoutineController(host)
    const task = createTask({
      isRoutine: true,
      routine_type: 'monthly_date',
      routine_monthdays: [1],
    })

    try {
      setActiveDocument(sourceDoc)
      controller.showRoutineEditModal(task)

      expect(sourceAdd).toHaveBeenCalledWith('click', expect.any(Function))

      setActiveDocument(focusedDoc)
      const cancelButton = sourceDoc.querySelector<HTMLButtonElement>('.form-button.cancel')
      expect(cancelButton).not.toBeNull()
      cancelButton?.click()

      expect(sourceRemove).toHaveBeenCalledWith('click', expect.any(Function))
      expect(focusedRemove).not.toHaveBeenCalledWith('click', expect.any(Function))
    } finally {
      sourceDoc.querySelector<HTMLElement>('.modal-container')?.remove()
      focusedDoc.querySelector<HTMLElement>('.modal-container')?.remove()
      setActiveDocument(originalActiveDocument)
      sourceAdd.mockRestore()
      sourceRemove.mockRestore()
      focusedRemove.mockRestore()
    }
  })

  it('sets target_date when setting routine with enabled=false', async () => {
    const { host, frontmatterStore } = createHost()
    const controller = new RoutineController(host)
    const task = createTask({ isRoutine: false })
    const button = createButton()

    await controller.setRoutineTaskWithDetails(task, button, '09:00', 'daily', {
      interval: 1,
      enabled: false,
    })

    const fm = frontmatterStore.get(task.path)
    expect(fm?.routine_enabled).toBe(false)
    expect(fm?.target_date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('uses current view date as target_date when disabling routine', async () => {
    const { host, frontmatterStore } = createHost({
      getCurrentDate: () => new Date('2025-11-30T00:00:00Z'),
    })
    const controller = new RoutineController(host)
    const task = createTask({ isRoutine: false })
    const button = createButton()

    await controller.setRoutineTaskWithDetails(task, button, '09:00', 'daily', {
      interval: 1,
      enabled: false,
    })

    const fm = frontmatterStore.get(task.path)
    expect(fm?.routine_enabled).toBe(false)
    expect(fm?.target_date).toBe('2025-11-30')
  })

  it('sets target_date when disabling a weekly routine due on current view date', async () => {
    const { host, frontmatterStore } = createHost({
      getCurrentDate: () => new Date('2025-10-09T00:00:00Z'), // Thu (4)
    })
    const controller = new RoutineController(host)
    const task = createTask({ isRoutine: false })
    const button = createButton()

    await controller.setRoutineTaskWithDetails(task, button, '09:00', 'weekly', {
      weekdays: [4],
      interval: 1,
      enabled: false,
    })

    const fm = frontmatterStore.get(task.path)
    expect(fm?.routine_enabled).toBe(false)
    expect(fm?.routine_weekday).toBe(4)
    expect(fm?.target_date).toBe('2025-10-09')
  })

  it('does not set target_date when setting routine with enabled=true', async () => {
    const { host, frontmatterStore } = createHost()
    const controller = new RoutineController(host)
    const task = createTask({ isRoutine: false })
    const button = createButton()

    await controller.setRoutineTaskWithDetails(task, button, '09:00', 'daily', {
      interval: 1,
      enabled: true,
    })

    const fm = frontmatterStore.get(task.path)
    expect(fm?.routine_enabled).toBe(true)
    expect(fm?.target_date).toBeUndefined()
  })

  it('preserves existing target_date when saving already-disabled routine', async () => {
    const { host, frontmatterStore } = createHost({
      getCurrentDate: () => new Date('2025-11-30T00:00:00Z'),
    })
    const controller = new RoutineController(host)
    const task = createTask({
      isRoutine: true,
      routine_enabled: false,
      routine_type: 'daily',
      routine_interval: 1,
      frontmatter: {
        isRoutine: true,
        routine_enabled: false,
        routine_type: 'daily',
        routine_interval: 1,
        target_date: '2026-01-15',
      },
    })
    const button = createButton()
    frontmatterStore.set(task.path, {
      isRoutine: true,
      routine_enabled: false,
      routine_type: 'daily',
      routine_interval: 1,
      target_date: '2026-01-15',
    })

    await controller.setRoutineTaskWithDetails(task, button, '09:00', 'daily', {
      interval: 1,
      enabled: false,
    })

    const fm = frontmatterStore.get(task.path)
    expect(fm?.routine_enabled).toBe(false)
    expect(fm?.target_date).toBe('2026-01-15')
  })
})
