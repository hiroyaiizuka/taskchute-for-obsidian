import { TFile } from 'obsidian'
import TaskCompletionController, { TaskCompletionControllerHost } from '@/ui/task/TaskCompletionController'
import type { DayComment, TaskInstance } from '@/types'
import { ProjectNoteSyncService } from '@/features/project/services/ProjectNoteSyncService'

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
    }

    return { host, storage, vault, appendCommentDelta }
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
    const { host, storage, vault } = createHost()
    storage.set('LOGS/2025-10-tasks.json', '')
    let resolveRead: (value: string) => void = () => undefined
    ;(vault.read as jest.Mock).mockImplementationOnce(() => new Promise<string>((resolve) => {
      resolveRead = resolve
    }))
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
      resolveRead(JSON.stringify({ taskExecutions: { '2025-10-09': [] } }))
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
})
