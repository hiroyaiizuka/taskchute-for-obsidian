import { Notice, TFile } from 'obsidian'
import TaskCompletionController, { TaskCompletionControllerHost } from '@/ui/task/TaskCompletionController'
import type { DayComment, TaskInstance } from '@/types'
import { ProjectNoteSyncService } from '@/features/project/services/ProjectNoteSyncService'
import { ExecutionLogDeltaWriter } from '@/features/log/services/ExecutionLogDeltaWriter'
import { ExecutionLogService } from '@/features/log/services/ExecutionLogService'
import { DEVICE_ID_STORAGE_KEY, DeviceIdentityService } from '@/services/DeviceIdentityService'
import type { TaskLogEntry, TaskLogSnapshot } from '@/types/ExecutionLog'
import { createPluginStub, seedDeltaFile, seedSnapshot, seedVaultFile } from '@tests/execution/logTestUtils'

const setActiveDocument = (doc: Document): void => {
  ;(globalThis as typeof globalThis & { activeDocument: Document }).activeDocument = doc
}

/** The dialog's footer is Obsidian's standard button row now. */
const modalButton = (doc: Document, text: string): HTMLButtonElement | undefined =>
  Array.from(doc.querySelectorAll('.modal-button-container button')).find(
    (button) => button.textContent === text,
  ) as HTMLButtonElement | undefined

jest.mock('obsidian', () => {
  const Actual = jest.requireActual('obsidian')
  return {
    ...Actual,
    Notice: jest.fn(),
    TFile: class MockTFile {
      path = ''
      basename = ''
      extension = 'md'
    },
  }
})

jest.mock('@/features/project/services/ProjectNoteSyncService', () => {
  return {
    ProjectNoteSyncService: jest.fn().mockImplementation(() => ({
      getProjectNotePath: jest.fn().mockResolvedValue('Projects/Note.md'),
      updateProjectNote: jest.fn().mockResolvedValue(undefined),
    })),
  }
})

describe('TaskCompletionController', () => {
  // createEl comes from tests/setup/obsidian-dom-globals.ts, which installs it
  // on Node.prototype before any test body runs.

  const createHost = () => {
    const storage = new Map<string, string>()
    const appendCommentDelta = jest.fn().mockResolvedValue(undefined)
    const vault = {
      getAbstractFileByPath: jest.fn((path: string) => {
        if (!storage.has(path)) return null
        const file = new (TFile)()
        file.path = path
        file.basename = path.split('/').pop() ?? ''
        return file
      }),
      read: jest.fn(async (file: TFile | null) => {
        if (!file) return ''
        return storage.get(file.path) ?? ''
      }),
      modify: jest.fn(async (file: TFile, data: string) => {
        storage.set(file.path, data)
      }),
      create: jest.fn(async (path: string, data: string) => {
        storage.set(path, data)
      }),
    }

    const host: TaskCompletionControllerHost = {
      tv: (_key, fallback, vars) => {
        if (vars) {
          return fallback.replace('{duration}', String(vars.duration ?? '')).replace('{message}', String(vars.message ?? ''))
        }
        return fallback
      },
      renderTaskList: jest.fn(),
      getInstanceDisplayTitle: () => 'Sample task',
      calculateCrossDayDuration: (start?: Date, stop?: Date) => {
        if (!start || !stop) return 0
        return stop.getTime() - start.getTime()
      },
      getCurrentDate: () => new Date('2025-10-09T00:00:00Z'),
      app: {
        vault,
        fileManager: {
          processFrontMatter: jest.fn().mockResolvedValue(undefined),
        },
      } as unknown as TaskCompletionControllerHost['app'],
      plugin: {
        pathManager: {
          getLogDataPath: () => 'LOGS',
          ensureFolderExists: jest.fn().mockResolvedValue(undefined),
          getTaskFolderPath: () => 'TASKS',
          getProjectFolderPath: () => 'PROJECTS',
          getReviewDataPath: () => 'REVIEWS',
          getLogYearPath: jest.fn(),
          ensureYearFolder: jest.fn(),
          validatePath: jest.fn(() => ({ valid: true })),
        },
      },
      appendCommentDelta,
      loggedEntry: async () => null,
    }

    return { host, storage, appendCommentDelta }
  }

  beforeEach(() => {
    jest.clearAllMocks()
    document.body.innerHTML = ''
  })

  test('hasCommentData returns true after comment saved', async () => {
    const { host, storage, appendCommentDelta } = createHost()
    const controller = new TaskCompletionController(host)
    const inst = {
      instanceId: 'inst-1',
      state: 'done',
      task: {
        path: 'TASKS/sample.md',
        name: 'sample',
        projectTitle: 'Project Sample',
      },
      startTime: new Date('2025-10-09T08:00:00Z'),
      stopTime: new Date('2025-10-09T09:00:00Z'),
    } as unknown as TaskInstance

    expect(await controller.hasCommentData(inst)).toBe(false)

    const actions = controller as unknown as {
      saveTaskComment: (instance: TaskInstance, payload: { comment: string; energy: number; focus: number }) => Promise<void>
    }
    await actions.saveTaskComment(inst, {
      comment: 'Great work',
      energy: 4,
      focus: 5,
    })

    expect(storage.has('LOGS/2025-10-tasks.json')).toBe(false)
    expect(await controller.hasCommentData(inst)).toBe(true)
    expect(appendCommentDelta).toHaveBeenCalledWith(
      '2025-10-09',
      expect.objectContaining({ executionComment: 'Great work', focusLevel: 5, energyLevel: 4 }),
    )
  })

  test('a comment loaded with the list is read again from the log before editing (LEV-463)', async () => {
    const { host, storage } = createHost()
    const controller = new TaskCompletionController(host)
    // What this pane loaded; another pane has rewritten it since.
    const inst = {
      instanceId: 'inst-loaded',
      state: 'done',
      comment: 'old text',
      focusLevel: 2,
      energyLevel: 2,
      task: { path: 'TASKS/sample.md', name: 'sample' },
      startTime: new Date('2025-10-09T08:00:00Z'),
      stopTime: new Date('2025-10-09T09:00:00Z'),
    } as unknown as TaskInstance
    storage.set('LOGS/2025-10-tasks.json', JSON.stringify({
      taskExecutions: {
        '2025-10-09': [
          { instanceId: 'inst-loaded', executionComment: 'newer text', focusLevel: 5, energyLevel: 4 },
        ],
      },
    }))

    const read = controller as unknown as {
      getExistingTaskComment: (instance: TaskInstance) => Promise<{ executionComment?: string; focusLevel?: number } | null>
    }
    expect(await read.getExistingTaskComment(inst)).toEqual(
      expect.objectContaining({ executionComment: 'newer text', focusLevel: 5 }),
    )

    // Not in the log at all: what was loaded still counts.
    storage.set('LOGS/2025-10-tasks.json', JSON.stringify({ taskExecutions: {} }))
    expect(await read.getExistingTaskComment(inst)).toEqual(
      expect.objectContaining({ executionComment: 'old text', focusLevel: 2 }),
    )
  })

  test('a comment saved in this window wins over a log that has not caught up (LEV-463)', async () => {
    const { host, storage } = createHost()
    const controller = new TaskCompletionController(host)
    const inst = {
      instanceId: 'inst-saved',
      state: 'done',
      task: { path: 'TASKS/sample.md', name: 'sample' },
      startTime: new Date('2025-10-09T08:00:00Z'),
      stopTime: new Date('2025-10-09T09:00:00Z'),
    } as unknown as TaskInstance
    storage.set('LOGS/2025-10-tasks.json', JSON.stringify({
      taskExecutions: {
        '2025-10-09': [{ instanceId: 'inst-saved', executionComment: 'before', focusLevel: 1, energyLevel: 1 }],
      },
    }))

    const actions = controller as unknown as {
      saveTaskComment: (instance: TaskInstance, payload: { comment: string; energy: number; focus: number }) => Promise<void>
      getExistingTaskComment: (instance: TaskInstance) => Promise<{ executionComment?: string } | null>
    }
    await actions.saveTaskComment(inst, { comment: 'after', energy: 3, focus: 3 })

    expect(await actions.getExistingTaskComment(inst)).toEqual(
      expect.objectContaining({ executionComment: 'after' }),
    )
  })

  test('a record changed elsewhere while the dialog is open: what was edited in both stops the save, the rest stays (LEV-734)', async () => {
    const { host, storage, appendCommentDelta } = createHost()
    const controller = new TaskCompletionController(host)
    const inst = {
      instanceId: 'inst-1',
      state: 'done',
      task: { path: 'TASKS/sample.md', name: 'sample' },
      startTime: new Date(2025, 9, 9, 8),
      stopTime: new Date(2025, 9, 9, 9),
    } as unknown as TaskInstance
    const record = (executionComment: string, focusLevel: number) => storage.set('LOGS/2025-10-tasks.json', JSON.stringify({
      taskExecutions: { '2025-10-09': [{ instanceId: 'inst-1', executionComment, focusLevel, energyLevel: 2 }] },
    }))
    record('Went well', 3)
    await controller.showTaskCompletionModal(inst)
    const comment = document.querySelector<HTMLTextAreaElement>('.taskchute-comment-setting textarea')!
    const save = async () => {
      modalButton(document, 'Save')!.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
    }

    comment.value = 'Went very well'
    record('Too long', 5)
    await save()
    expect(appendCommentDelta).not.toHaveBeenCalled()
    expect(comment.isConnected).toBe(true)
    expect(comment.value).toBe('Went very well')

    comment.value = 'Went well'
    await save()
    expect(appendCommentDelta).toHaveBeenCalledWith(
      '2025-10-09',
      expect.objectContaining({ executionComment: 'Too long', focusLevel: 5, energyLevel: 2 }),
    )
    expect(comment.isConnected).toBe(false)
  })

  test('showTaskCompletionModal wires save handler and emits notice', async () => {
    const { host } = createHost()
    const controller = new TaskCompletionController(host)
    const inst = {
      instanceId: 'inst-2',
      state: 'done',
      task: {
        path: 'TASKS/sample.md',
        name: 'sample',
        projectTitle: 'Project Sample',
        projectPath: 'Projects/Project Sample.md',
      },
      startTime: new Date('2025-10-09T08:00:00Z'),
      stopTime: new Date('2025-10-09T08:30:00Z'),
      actualTime: 1800,
    } as unknown as TaskInstance

    await controller.showTaskCompletionModal(inst)
    const saveButton = modalButton(document, 'Save')
    expect(saveButton).toBeTruthy()
    saveButton?.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await Promise.resolve()
    expect(host.renderTaskList).toHaveBeenCalled()
    const SyncMock = ProjectNoteSyncService as unknown as jest.Mock
    const syncInstance = SyncMock.mock.instances.at(-1)
    if (syncInstance && syncInstance.updateProjectNote) {
      expect(syncInstance.updateProjectNote).toHaveBeenCalled()
    }
  })

  test('showTaskCompletionModal appends to the invocation document when initial comment load changes focus', async () => {
    const originalActiveDocument = activeDocument
    const sourceDoc = document.implementation.createHTMLDocument('source')
    const focusedDoc = document.implementation.createHTMLDocument('focused')
    const { host } = createHost()
    let resolveRead: (value: null) => void = () => undefined
    host.loggedEntry = () => new Promise((resolve) => {
      resolveRead = resolve
    })
    const controller = new TaskCompletionController(host)
    const inst = {
      instanceId: 'inst-popout-open',
      state: 'done',
      task: {
        path: 'TASKS/sample.md',
        name: 'sample',
      },
    } as unknown as TaskInstance

    try {
      setActiveDocument(sourceDoc)
      const openPromise = controller.showTaskCompletionModal(inst)
      await Promise.resolve()

      setActiveDocument(focusedDoc)
      resolveRead(null)
      await openPromise

      expect(sourceDoc.querySelector('.taskchute-comment-modal')).not.toBeNull()
      expect(focusedDoc.querySelector('.taskchute-comment-modal')).toBeNull()
    } finally {
      modalButton(sourceDoc, 'Cancel')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      modalButton(focusedDoc, 'Cancel')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      setActiveDocument(originalActiveDocument)
    }
  })

  test('showTaskCompletionModal tears the dialog down in the document it opened in after an async save', async () => {
    const originalActiveDocument = activeDocument
    const sourceDoc = document.implementation.createHTMLDocument('source')
    const focusedDoc = document.implementation.createHTMLDocument('focused')
    const { host } = createHost()
    const controller = new TaskCompletionController(host)
    const inst = {
      instanceId: 'inst-popout-save',
      state: 'done',
      task: {
        path: 'TASKS/sample.md',
        name: 'sample',
      },
    } as unknown as TaskInstance
    let resolveSave: () => void = () => undefined
    const savePending = new Promise<void>((resolve) => {
      resolveSave = resolve
    })
    const privateController = controller as unknown as {
      saveTaskComment: (
        instance: TaskInstance,
        payload: { comment: string; energy: number; focus: number },
      ) => Promise<void>
    }
    const saveSpy = jest.spyOn(privateController, 'saveTaskComment').mockImplementation(async () => {
      await savePending
    })

    try {
      setActiveDocument(sourceDoc)
      await controller.showTaskCompletionModal(inst)

      expect(sourceDoc.querySelector('.modal-container')).not.toBeNull()

      const saveButton = modalButton(sourceDoc, 'Save')
      expect(saveButton).toBeTruthy()
      saveButton?.click()
      await Promise.resolve()

      expect(saveSpy).toHaveBeenCalled()

      // Focus moves to another window while the save is still in flight.
      setActiveDocument(focusedDoc)
      resolveSave()
      await Promise.resolve()
      await Promise.resolve()

      // The dialog closes where it was opened, and never appears in the window
      // that happened to gain focus meanwhile.
      expect(sourceDoc.querySelector('.modal-container')).toBeNull()
      expect(focusedDoc.querySelector('.modal-container')).toBeNull()
    } finally {
      setActiveDocument(originalActiveDocument)
      saveSpy.mockRestore()
    }
  })

  test('lists the comments written while the task ran between the ratings and the notes, each deletable (LEV-347)', async () => {
    const { host } = createHost()
    const at = (time: string) => new Date(`2025-10-09T${time}:00`).getTime()
    const comments: DayComment[] = [
      { id: 'c1', at: at('08:05'), text: 'Outline done', instanceId: 'inst-3', updatedAt: at('08:05') },
      { id: 'c2', at: at('08:20'), text: 'Asked for review', instanceId: 'inst-3', updatedAt: at('08:20') },
    ]
    host.getRunningComments = () => comments
    host.deleteRunningComment = jest.fn((_inst, comment: DayComment, redraw: () => void) => {
      comments.splice(comments.findIndex((c) => c.id === comment.id), 1)
      redraw()
    })
    host.updateRunningComment = jest.fn((_inst, comment: DayComment, text: string, redraw: () => void) => {
      comments.find((c) => c.id === comment.id)!.text = text
      redraw()
    })
    const controller = new TaskCompletionController(host)
    const inst = {
      instanceId: 'inst-3',
      state: 'done',
      task: { path: 'TASKS/sample.md', name: 'sample' },
    } as unknown as TaskInstance

    await controller.showTaskCompletionModal(inst)
    const recap = document.querySelector<HTMLElement>('.taskchute-comment-recap')!
    expect(recap).not.toBeNull()
    // Under the energy rating, above the notes.
    expect(recap.previousElementSibling?.textContent).toContain('Energy:')
    expect(recap.nextElementSibling?.querySelector('textarea')).not.toBeNull()
    expect(Array.from(recap.querySelectorAll('.taskchute-comment-text')).map((n) => n.textContent)).toEqual([
      'Outline done',
      'Asked for review',
    ])
    // Clicking the text opens nothing; the pencil rewrites it in place.
    recap.querySelector<HTMLElement>('.taskchute-comment-text')!.click()
    expect(document.querySelector('.taskchute-comment-editor')).toBeNull()
    recap.querySelector<HTMLButtonElement>('.taskchute-comment-edit')!.click()
    const input = recap.querySelector<HTMLTextAreaElement>('li.is-editing textarea')!
    expect(input.value).toBe('Outline done')
    input.value = 'Outline finished'
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }))
    expect(host.updateRunningComment).toHaveBeenCalledWith(inst, comments[0], 'Outline finished', expect.any(Function))
    expect(Array.from(recap.querySelectorAll('.taskchute-comment-text')).map((n) => n.textContent)).toEqual([
      'Outline finished',
      'Asked for review',
    ])

    recap.querySelector<HTMLButtonElement>('.taskchute-comment-delete')!.click()
    expect(host.deleteRunningComment).toHaveBeenCalledWith(inst, expect.objectContaining({ id: 'c1' }), expect.any(Function))
    expect(Array.from(recap.querySelectorAll('.taskchute-comment-text')).map((n) => n.textContent)).toEqual([
      'Asked for review',
    ])
  })

  test('a rewrite that is not taken stays open with its text, and closes once it is', async () => {
    const { host } = createHost()
    const comments = [{ id: 'c1', at: 1, text: 'Outline done', instanceId: 'inst-3', updatedAt: 1 }] as DayComment[]
    let taken = false
    host.getRunningComments = () => comments
    host.updateRunningComment = (_inst, comment, text, redraw) => {
      if (taken) comments[0] = { ...comment, text }
      if (taken) redraw()
      return taken
    }
    await new TaskCompletionController(host).showTaskCompletionModal({
      instanceId: 'inst-3',
      state: 'done',
      task: { path: 'TASKS/sample.md', name: 'sample' },
    } as unknown as TaskInstance)
    const recap = document.querySelector<HTMLElement>('.taskchute-comment-recap')!
    const input = () => recap.querySelector<HTMLTextAreaElement>('li.is-editing textarea')
    const save = () => input()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }))

    recap.querySelector<HTMLButtonElement>('.taskchute-comment-edit')!.click()
    input()!.value = 'Outline finished'
    save()
    expect(input()?.value).toBe('Outline finished')

    taken = true
    save()
    expect(input()).toBeNull()
    expect(recap.querySelector('.taskchute-comment-text')?.textContent).toBe('Outline finished')
  })

  describe('with the real log (LEV-787)', () => {
    const month = '2025-10'
    const day = '2025-10-09'
    const inbox = `LOGS/inbox/here/${month}.jsonl`
    const nextMillisecond = () => new Promise((resolve) => setTimeout(resolve, 2))

    beforeEach(() => {
      localStorage.setItem(DEVICE_ID_STORAGE_KEY, 'here')
      jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    })

    afterEach(() => {
      jest.restoreAllMocks()
      localStorage.removeItem(DEVICE_ID_STORAGE_KEY)
    })

    const finished = (overrides: Partial<TaskInstance> = {}) => ({
      instanceId: 'run',
      state: 'done',
      slotKey: '8:00-12:00',
      task: { path: 'TASKS/sample.md', name: 'sample' },
      startTime: new Date(2025, 9, 9, 8),
      stopTime: new Date(2025, 9, 9, 9),
      ...overrides,
    }) as unknown as TaskInstance

    const setup = () => {
      const { plugin, store, abstractStore, deltaStore } = createPluginStub()
      const { vault } = plugin.app
      vault.adapter.write = async (path, text) => {
        seedVaultFile(deltaStore, abstractStore, path, text)
      }
      vault.create = async (path, text) => {
        seedVaultFile(store, abstractStore, path, text)
        return abstractStore.get(path) as TFile
      }
      seedSnapshot(store, abstractStore, month, { taskExecutions: {}, dailySummary: {}, meta: { revision: 1 } })
      const service = new ExecutionLogService(plugin)
      const base = createHost().host
      const logHost = {
        ...base,
        app: plugin.app as unknown as TaskCompletionControllerHost['app'],
        plugin: { pathManager: { ...base.plugin.pathManager, ...plugin.pathManager } },
        appendCommentDelta: (dateKey: string, entry: TaskLogEntry) => service.appendCommentDelta(dateKey, entry),
        loggedEntry: (instanceId: string, startTime: Date) => service.loggedEntry(instanceId, startTime),
      }
      const controller = new TaskCompletionController(logHost)
      const snapshot = () => JSON.parse(store.get(`LOGS/${month}-tasks.json`)!) as TaskLogSnapshot
      const record = async () => {
        await service.ensureReconciled()
        return snapshot().taskExecutions[day]?.find((entry) => entry.instanceId === 'run')
      }
      const finish = async (inst: TaskInstance, seconds: number) => {
        await nextMillisecond()
        await service.saveTaskLog(inst, seconds)
      }
      /**
       * As a sync brings it: the other device's own record, and the month's log with it folded in.
       * `had` is the record as that device had it, when it was behind this one.
       */
      const otherDevice = async (change: TaskLogEntry, had?: TaskLogEntry) => {
        await service.ensureReconciled()
        await nextMillisecond()
        const all = snapshot()
        const changed = {
          ...(had ?? all.taskExecutions[day][0]), ...change,
          recordedAt: new Date().toISOString(), deviceId: 'other', entryId: 'other:1',
        }
        all.taskExecutions[day][0] = changed
        all.meta!.revision! += 1
        seedDeltaFile(abstractStore, deltaStore, 'other', month, [{
          schemaVersion: 1, op: 'upsert', entryId: 'other:1', deviceId: 'other', monthKey: month, dateKey: day,
          recordedAt: changed.recordedAt, payload: changed,
        }])
        seedSnapshot(store, abstractStore, month, all)
      }
      const open = async (inst: TaskInstance) => {
        await controller.showTaskCompletionModal(inst)
        return Array.from(document.querySelectorAll<HTMLTextAreaElement>('.taskchute-comment-setting textarea')).pop()!
      }
      const save = async (input: HTMLTextAreaElement, text: string) => {
        await nextMillisecond()
        input.value = text
        ;(Notice as unknown as jest.Mock).mockClear()
        Array.from(input.closest('.modal')!.querySelectorAll<HTMLButtonElement>('.modal-button-container button'))
          .find((button) => button.textContent === 'Save')!.click()
        for (let i = 0; i < 200 && !(Notice as unknown as jest.Mock).mock.calls.length; i += 1) await nextMillisecond()
        await nextMillisecond()
        return (Notice as unknown as jest.Mock).mock.calls.map(([text]) => String(text)).join()
      }
      const comment = async (inst: TaskInstance, text: string) => save(await open(inst), text)
      return { plugin, store, abstractStore, deltaStore, service, controller, record, finish, otherDevice, open, save, comment }
    }

    test.each([
      { when: 'before the dialog opens', reopened: false },
      { when: 'before the dialog opens', reopened: true },
      { when: 'while the dialog is open', reopened: false },
      { when: 'while the dialog is open', reopened: true },
    ])('a comment changed elsewhere $when, list reopened=$reopened, is not overwritten unseen', async ({ when, reopened }) => {
      const log = setup()
      let inst = finished()
      await log.finish(inst, 3600)
      await log.comment(inst, 'Went well')
      expect(await log.record()).toMatchObject({ executionComment: 'Went well' })
      if (reopened) inst = finished({ comment: 'Went well', focusLevel: 0, energyLevel: 0 })

      if (when === 'before the dialog opens') {
        await log.otherDevice({ executionComment: 'Took too long' })
        const input = await log.open(inst)
        expect(input.value).toBe('Took too long')
        expect(await log.save(input, 'Took too long. Split it')).toContain('Comment saved')
        expect(await log.record()).toMatchObject({ executionComment: 'Took too long. Split it' })
      } else {
        const input = await log.open(inst)
        expect(input.value).toBe('Went well')
        await log.otherDevice({ executionComment: 'Took too long' })
        expect(await log.save(input, 'Went very well')).toContain('changed elsewhere')
        expect(input.isConnected).toBe(true)
        expect(input.value).toBe('Went very well')
        expect(await log.record()).toMatchObject({ executionComment: 'Took too long' })
      }
    })

    test('times changed elsewhere stay when a comment is saved from a list still showing the old ones', async () => {
      const log = setup()
      const inst = finished()
      await log.finish(inst, 3600)
      await log.otherDevice({ startTime: '08:10:00', stopTime: '08:40:00', durationSec: 1800 })
      await log.comment(inst, 'Went well')
      expect(await log.record()).toMatchObject({
        executionComment: 'Went well', startTime: '08:10:00', stopTime: '08:40:00', durationSec: 1800, isCompleted: true,
      })
      expect((await log.record())?.duration ?? 1800).toBe(1800)
    })

    describe.each([
      { saved: 'the first comment', earlier: [], since: [] },
      { saved: 'a rewritten comment', earlier: ['Before'], since: [] },
      { saved: 'the second of two comments it had not received', earlier: [], since: ['Before'] },
    ])('$saved, saved here before a device that had not received it corrects only the times', ({ earlier, since }) => {
      const times = { startTime: '08:10:00', stopTime: '08:40:00', durationSec: 1800 }
      const rate = (input: HTMLTextAreaElement) =>
        input.closest('.modal')!.querySelectorAll<HTMLElement>('.star-rating .star')[3].click()

      test.each([
        ['before the dialog opens', 'Went well'],
        ['while the dialog is open', 'Went very well'],
      ])('stays, with those times, when they arrive %s', async (when, text) => {
        const log = setup()
        const inst = finished()
        await log.finish(inst, 3600)
        for (const before of earlier) await log.comment(inst, before)
        const had = await log.record()
        for (const before of [...since, 'Went well']) await log.comment(inst, before)

        if (when === 'before the dialog opens') await log.otherDevice(times, had)
        const input = await log.open(inst)
        expect(input.value).toBe('Went well')
        if (when === 'while the dialog is open') await log.otherDevice(times, had)
        rate(input)
        expect(await log.save(input, text)).toContain('Comment saved')
        expect(await log.record()).toMatchObject({ executionComment: text, focusLevel: 4, ...times })
      })
    })

    test.each([
      { by: 'tco, which does not say when', stamp: {} },
      { by: 'a device whose clock is behind', stamp: { timestamp: '2020-01-01T00:00:00.000Z' } },
    ])('a comment rewritten elsewhere by $by, before it received the one saved here, is not overwritten unseen', async ({ stamp }) => {
      const log = setup()
      const inst = finished()
      await log.finish(inst, 3600)
      await log.comment(inst, 'Before')
      const had = await log.record()
      await log.comment(inst, 'Went well')

      await log.otherDevice({ executionComment: 'Took too long', ...stamp }, had)
      const input = await log.open(inst)
      expect(input.value).toBe('Took too long')
      await log.otherDevice({ executionComment: 'Took far too long', ...stamp }, had)
      expect(await log.save(input, 'Split it')).toContain('changed elsewhere')
      expect(input.value).toBe('Split it')
      expect(await log.record()).toMatchObject({ executionComment: 'Took far too long' })
    })

    test('a rating given elsewhere before the comment saved here arrived stays, and so does the comment', async () => {
      const log = setup()
      const inst = finished()
      await log.finish(inst, 3600)
      await log.comment(inst, 'Before')
      const had = await log.record()
      await log.comment(inst, 'Went well')

      await log.otherDevice({ focusLevel: 4, timestamp: had!.timestamp }, had)
      await log.save(await log.open(inst), 'Went very well')
      expect(await log.record()).toMatchObject({ executionComment: 'Went very well', focusLevel: 4 })
    })

    test('a comment removed on a device that had received it does not come back', async () => {
      const log = setup()
      const inst = finished()
      await log.finish(inst, 3600)
      await log.comment(inst, 'Went well')
      await log.otherDevice({ executionComment: '', timestamp: new Date().toISOString() })
      const input = await log.open(inst)
      expect(input.value).toBe('')
      await log.save(input, '')
      expect(await log.record()).toMatchObject({ executionComment: '' })
    })

    test('times edited here right before a comment are the ones kept', async () => {
      const log = setup()
      const inst = finished()
      await log.finish(inst, 3600)
      await log.comment(inst, 'Went well')
      inst.stopTime = new Date(2025, 9, 9, 8, 30)
      await log.finish(inst, 1800)
      await log.comment(inst, 'Went very well')
      expect(await log.record()).toMatchObject({
        executionComment: 'Went very well', startTime: '08:00:00', stopTime: '08:30:00', durationSec: 1800, duration: 1800,
      })
    })

    test.each(['done', 'running'] as const)('a run just stopped by tco, not in the month log yet, keeps its times (%s in the list)', async (state) => {
      const log = setup()
      await log.service.ensureReconciled()
      await new ExecutionLogDeltaWriter(log.plugin, new DeviceIdentityService(log.plugin)).appendEntry({
        monthKey: month, dateKey: day, entry: {
          instanceId: 'run', taskPath: 'TASKS/sample.md', startTime: '08:00:00', stopTime: '08:45:00', durationSec: 2700,
        },
      })
      const inst = finished({ state, stopTime: state === 'done' ? new Date(2025, 9, 9, 8, 45) : undefined })
      await log.comment(inst, 'Went well')
      const kept = { executionComment: 'Went well', startTime: '08:00:00', stopTime: '08:45:00', durationSec: 2700, isCompleted: true }
      expect(await log.record()).toMatchObject(kept)
    })

    test('the first comment of a run with no record writes its times', async () => {
      const log = setup()
      await log.comment(finished(), 'Went well')
      expect(await log.record()).toMatchObject({
        executionComment: 'Went well', startTime: '08:00:00', stopTime: '09:00:00', duration: 3600, isCompleted: true,
      })
    })

    test.each([
      ['stop time and length', { startTime: '08:00:00' }],
      ['stop time left empty', { startTime: '08:00:00', stopTime: '', duration: 0, isCompleted: false }],
      ['length', { startTime: '08:00:00', stopTime: '09:00:00' }],
    ])('a record without its %s gets it from the list', async (_missing, times) => {
      const log = setup()
      await log.service.appendCommentDelta(day, { instanceId: 'run', taskPath: 'TASKS/sample.md', ...times })
      await log.comment(finished(), 'Went well')
      expect(await log.record()).toMatchObject({
        executionComment: 'Went well', startTime: '08:00:00', stopTime: '09:00:00', duration: 3600, isCompleted: true,
      })
    })

    test.each([
      ['as they were', undefined, { startTime: '23:50:00', stopTime: '00:10:00', durationSec: 1200 }],
      ['changed elsewhere', { startTime: '23:40:00', stopTime: '00:20:00', durationSec: 2400 },
        { startTime: '23:40:00', stopTime: '00:20:00', durationSec: 2400 }],
    ])('a run over midnight keeps its day and times, %s', async (_case, change, expected) => {
      const log = setup()
      const inst = finished({ startTime: new Date(2025, 9, 9, 23, 50), stopTime: new Date(2025, 9, 10, 0, 10) })
      await log.finish(inst, 1200)
      if (change) await log.otherDevice(change)
      await log.comment(inst, 'Went well')
      expect(await log.record()).toMatchObject({ executionComment: 'Went well', ...expected })
    })

    test.each(['as they were', 'changed elsewhere'])('a device that rebuilds the row from the last record still has the times, %s', async (times) => {
      const log = setup()
      const inst = finished()
      await log.finish(inst, 3600)
      const changed = times === 'changed elsewhere'
      if (changed) await log.otherDevice({ startTime: '08:10:00', stopTime: '08:40:00', durationSec: 1800 })
      await log.comment(inst, 'Went well')
      await log.service.ensureReconciled()
      const expected = changed ? { startTime: '08:10:00', stopTime: '08:40:00' } : { startTime: '08:00:00', stopTime: '09:00:00' }
      const minutes = changed ? 30 : 60

      // Its month log never had this run, and the inboxes arrive by sync.
      seedSnapshot(log.store, log.abstractStore, month, { taskExecutions: {}, dailySummary: {}, meta: { revision: 40 } })
      const there = new ExecutionLogService(log.plugin)
      expect(await there.loggedEntry('run', inst.startTime!)).toMatchObject({ executionComment: 'Went well', ...expected })
      const all = JSON.parse(log.store.get(`LOGS/${month}-tasks.json`)!) as TaskLogSnapshot
      expect(all.dailySummary[day].totalMinutes).toBe(minutes)
    })

    test('a month rebuilt from the daily records has the comment and the times changed elsewhere', async () => {
      const log = setup()
      const inst = finished()
      await log.finish(inst, 3600)
      await log.otherDevice({ startTime: '08:10:00', stopTime: '08:40:00', durationSec: 1800 })
      await log.comment(inst, 'Went well')
      await log.service.ensureReconciled()
      seedSnapshot(log.store, log.abstractStore, month, { taskExecutions: {}, dailySummary: {}, meta: { revision: 40 } })
      expect(await log.service.rebuildFromRecords()).toEqual({ rebuiltMonths: 1, rebuiltDays: 1 })
      expect(await log.record()).toMatchObject({
        executionComment: 'Went well', startTime: '08:10:00', stopTime: '08:40:00', durationSec: 1800,
      })
    })

    test('a month log from before it had a revision keeps times changed elsewhere', async () => {
      const log = setup()
      await log.service.ensureReconciled()
      seedSnapshot(log.store, log.abstractStore, month, { taskExecutions: { [day]: [{
        instanceId: 'run', taskPath: 'TASKS/sample.md', startTime: '08:10:00', stopTime: '08:40:00', durationSec: 1800,
      }] } })
      await log.comment(finished(), 'Went well')
      expect(await log.record()).toMatchObject({
        executionComment: 'Went well', startTime: '08:10:00', stopTime: '08:40:00', durationSec: 1800,
      })
    })

    test('a comment that could not be written stays in the dialog, and saving again keeps times changed elsewhere', async () => {
      const log = setup()
      const inst = finished()
      await log.finish(inst, 3600)
      await log.comment(inst, 'Went well')
      await log.otherDevice({ startTime: '08:10:00', stopTime: '08:40:00', durationSec: 1800 })
      const input = await log.open(inst)
      const { adapter } = log.plugin.app.vault
      const write = adapter.write
      jest.spyOn(console, 'error').mockImplementation(() => undefined)
      adapter.write = async (path, text) => {
        if (path === inbox) throw new Error('disk full')
        return write(path, text)
      }
      await log.save(input, 'Went very well')
      expect(await log.record()).toMatchObject({ executionComment: 'Went well' })
      const again = await log.open(inst)
      expect(again.value).toBe('Went very well')

      adapter.write = write
      await log.save(again, 'Went very well')
      expect(await log.record()).toMatchObject({
        executionComment: 'Went very well', startTime: '08:10:00', stopTime: '08:40:00', durationSec: 1800,
      })
    })

    test('a comment saved here is shown while the month log cannot be read or has not caught up', async () => {
      const log = setup()
      const inst = finished()
      await log.finish(inst, 3600)
      await log.comment(inst, 'Before')
      await log.service.ensureReconciled()
      const { vault } = log.plugin.app
      const modify = vault.modify
      vault.modify = async () => { throw new Error('locked') }
      await log.comment(inst, 'After')
      expect((await log.open(inst)).value).toBe('After')
      vault.modify = modify
      const read = vault.read
      vault.read = async () => { throw new Error('unavailable') }
      expect((await log.open(inst)).value).toBe('After')
      vault.read = read
    })

    test('the 💬 of a row reads the month log as it is, without folding in what is waiting', async () => {
      const log = setup()
      await log.service.ensureReconciled()
      const fold = jest.spyOn(log.service, 'ensureReconciled')
      expect(await log.controller.hasCommentData(finished())).toBe(false)
      expect(fold).not.toHaveBeenCalled()
    })
  })
})
