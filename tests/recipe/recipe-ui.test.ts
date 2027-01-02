import { renderRecipeEmptyState } from '@/features/recipe/ui/RecipeEmptyState'
import { RecipeIconRenderer } from '@/features/recipe/ui/RecipeIconRenderer'
import { RecipeRunPopover } from '@/features/recipe/ui/RecipeRunPopover'
import RecipeManagerModal from '@/features/recipe/modals/RecipeManagerModal'
import { RecipeSelectModal } from '@/features/recipe/modals/RecipeSelectModal'
import { RecipeEditorForm } from '@/features/recipe/ui/RecipeEditorForm'
import { setObsidianLanguage } from '@tests/utils/locale'
import { Notice, TFile } from 'obsidian'
import * as confirmModalModule from '@/ui/modals/ConfirmModal'


const setActiveDocument = (doc: Document): void => {
  ;(globalThis as typeof globalThis & { activeDocument: Document }).activeDocument = doc
}

function pointerEvent(type: string, clientX: number, clientY: number): PointerEvent {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX,
    clientY,
    pointerId: 1,
    isPrimary: true,
  })
}

/**
 * Reordering runs on Pointer Events, so rows carry no listeners: the drop
 * target is whatever `elementFromPoint` reports, which the test has to declare.
 * The move clears the 6px threshold that separates a drag from a tap.
 */
function dragHandleOntoRow(handle: HTMLElement, targetRow: HTMLElement): void {
  const hitTest = jest.spyOn(document, 'elementFromPoint').mockReturnValue(targetRow)
  try {
    handle.dispatchEvent(pointerEvent('pointerdown', 0, 0))
    handle.dispatchEvent(pointerEvent('pointermove', 0, 40))
    handle.dispatchEvent(pointerEvent('pointerup', 0, 40))
  } finally {
    hitTest.mockRestore()
  }
}

// createEl / empty come from tests/setup/obsidian-dom-globals.ts, which
// installs them on Node.prototype before any test body runs.

type RecipeFileEntry = {
  file: TFile
  content: string
  frontmatter: Record<string, unknown>
}

function createRecipeFolderLookup(files: Map<string, RecipeFileEntry>) {
  return jest.fn((path: string) => {
    if (path === 'TaskChute/Recipes' || path === 'TaskChute/Task') {
      return {
        path,
        children: Array.from(files.values())
          .map((entry) => entry.file)
          .filter((file) => file.path.startsWith(`${path}/`)),
      }
    }
    return files.get(path)?.file ?? null
  })
}

describe('recipe UI helpers', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    setObsidianLanguage('ja')
    ;(Notice as unknown as jest.Mock).mockClear?.()
  })

  afterEach(() => {
    setObsidianLanguage('en')
  })

  test('empty state offers in-modal creation', () => {
    const container = document.createElement('div')
    const onCreate = jest.fn()

    renderRecipeEmptyState(container, { onCreate })

    expect(container.textContent).toContain('レシピがありません。')
    expect(container.textContent).toContain('このモーダルで作成しますか？')
    const button = container.querySelector<HTMLButtonElement>('.recipe-empty-create-button')
    expect(button?.textContent).toBe('レシピを作成')

    button?.click()

    expect(onCreate).toHaveBeenCalledTimes(1)
  })

  test('recipe empty state uses english locale strings', () => {
    setObsidianLanguage('en')
    const container = document.createElement('div')

    renderRecipeEmptyState(container, { onCreate: jest.fn() })

    expect(container.textContent).toContain('No recipes yet.')
    expect(container.textContent).toContain('Create one in this modal?')
    expect(container.querySelector<HTMLButtonElement>('.recipe-empty-create-button')?.textContent).toBe('Create recipe')
  })

  test('shared recipe editor keeps existing checklist ids through edits and reordering', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const editor = new RecipeEditorForm(container, {
      title: '公開準備',
      goal: '公開できる',
      steps: [
        { id: 'step-a', text: '下書き' },
        { id: 'step-b', text: '公開' },
      ],
      qualityChecks: [{ id: 'quality-a', text: 'リンク確認' }],
      constraints: ['個人情報を含めない'],
    })

    const inputs = container.querySelectorAll<HTMLInputElement>('.recipe-step-input')
    inputs[0].value = '下書きを作る'
    inputs[0].dispatchEvent(new Event('input', { bubbles: true }))
    const handles = container.querySelectorAll<HTMLButtonElement>('.recipe-step-drag-handle')
    const rows = container.querySelectorAll<HTMLElement>('.recipe-steps-list .recipe-step-row')
    dragHandleOntoRow(handles[0], rows[1])

    expect(editor.getValue()).toEqual({
      title: '公開準備',
      goal: '公開できる',
      steps: [
        { id: 'step-b', text: '公開' },
        { id: 'step-a', text: '下書きを作る' },
      ],
      qualityChecks: [{ id: 'quality-a', text: 'リンク確認' }],
      constraints: ['個人情報を含めない'],
    })
  })

  describe('checklist reordering by pointer', () => {
    function createEditor(): { container: HTMLElement; editor: RecipeEditorForm } {
      const container = document.createElement('div')
      document.body.appendChild(container)
      const editor = new RecipeEditorForm(container, {
        title: '公開準備',
        steps: [
          { id: 'step-a', text: '下書き' },
          { id: 'step-b', text: '公開' },
        ],
        qualityChecks: [{ id: 'quality-a', text: 'リンク確認' }],
      })
      return { container, editor }
    }

    const stepTexts = (container: HTMLElement): string[] =>
      Array.from(container.querySelectorAll<HTMLInputElement>('.recipe-step-input'))
        .map((input) => input.value)
        .filter((value) => value.length > 0)

    test('the grips carry no draggable attribute -- iPadOS never fires dragstart', () => {
      const { container } = createEditor()

      const grips = container.querySelectorAll('.recipe-list-drag-handle')
      expect(grips.length).toBeGreaterThan(0)
      grips.forEach((grip) => {
        expect(grip.getAttribute('draggable')).toBeNull()
      })
    })

    test('a press that never clears the threshold leaves the order alone', () => {
      const { container } = createEditor()
      const handle = container.querySelectorAll<HTMLButtonElement>('.recipe-step-drag-handle')[0]
      const rows = container.querySelectorAll<HTMLElement>('.recipe-steps-list .recipe-step-row')
      const hitTest = jest.spyOn(document, 'elementFromPoint').mockReturnValue(rows[1])

      handle.dispatchEvent(pointerEvent('pointerdown', 0, 0))
      handle.dispatchEvent(pointerEvent('pointermove', 0, 3))
      handle.dispatchEvent(pointerEvent('pointerup', 0, 3))
      hitTest.mockRestore()

      expect(stepTexts(container)).toEqual(['下書き', '公開'])
      expect(document.querySelector('.recipe-reorder-drag-ghost')).toBeNull()
    })

    test('pointercancel abandons the drag and removes the ghost', () => {
      const { container } = createEditor()
      const handle = container.querySelectorAll<HTMLButtonElement>('.recipe-step-drag-handle')[0]
      const rows = container.querySelectorAll<HTMLElement>('.recipe-steps-list .recipe-step-row')
      const hitTest = jest.spyOn(document, 'elementFromPoint').mockReturnValue(rows[1])

      handle.dispatchEvent(pointerEvent('pointerdown', 0, 0))
      handle.dispatchEvent(pointerEvent('pointermove', 0, 40))
      expect(document.querySelector('.recipe-reorder-drag-ghost')).not.toBeNull()

      handle.dispatchEvent(pointerEvent('pointercancel', 0, 40))
      hitTest.mockRestore()

      expect(stepTexts(container)).toEqual(['下書き', '公開'])
      expect(document.querySelector('.recipe-reorder-drag-ghost')).toBeNull()
      expect(rows[0].classList.contains('recipe-run-step--dragging')).toBe(false)
      expect(rows[1].classList.contains('recipe-run-step--drop-after')).toBe(false)
    })

    test('the accent line marks the edge the row will land against', () => {
      const { container } = createEditor()
      const handles = container.querySelectorAll<HTMLButtonElement>('.recipe-step-drag-handle')
      const rows = container.querySelectorAll<HTMLElement>('.recipe-steps-list .recipe-step-row')

      // Dragging the first row down: it comes to rest below the row it is over.
      const downwards = jest.spyOn(document, 'elementFromPoint').mockReturnValue(rows[1])
      handles[0].dispatchEvent(pointerEvent('pointerdown', 0, 0))
      handles[0].dispatchEvent(pointerEvent('pointermove', 0, 40))
      expect(rows[1].classList.contains('recipe-run-step--drop-after')).toBe(true)
      expect(rows[1].classList.contains('recipe-run-step--drop-before')).toBe(false)
      handles[0].dispatchEvent(pointerEvent('pointercancel', 0, 40))
      downwards.mockRestore()

      // Dragging the second row up: it comes to rest above the row it is over.
      const upwards = jest.spyOn(document, 'elementFromPoint').mockReturnValue(rows[0])
      handles[1].dispatchEvent(pointerEvent('pointerdown', 0, 40))
      handles[1].dispatchEvent(pointerEvent('pointermove', 0, 0))
      expect(rows[0].classList.contains('recipe-run-step--drop-before')).toBe(true)
      expect(rows[0].classList.contains('recipe-run-step--drop-after')).toBe(false)
      handles[1].dispatchEvent(pointerEvent('pointercancel', 0, 0))
      upwards.mockRestore()

      expect(container.querySelector('.recipe-run-step--drop-before')).toBeNull()
      expect(container.querySelector('.recipe-run-step--drop-after')).toBeNull()
    })

    test('the grip drops both tooltip sources while dragging', () => {
      const { container } = createEditor()
      const handle = container.querySelectorAll<HTMLButtonElement>('.recipe-step-drag-handle')[0]
      const label = handle.getAttribute('title')
      expect(label).toBeTruthy()
      expect(handle.getAttribute('aria-label')).toBe(label)

      handle.dispatchEvent(pointerEvent('pointerdown', 0, 0))
      handle.dispatchEvent(pointerEvent('pointermove', 0, 40))

      // The pointer stays on the grip for the whole drag, so both the browser's
      // `title` tooltip and Obsidian's `aria-label` one would hang over the rows
      // being aimed at. Neither can be stacked out of the way: the browser draws
      // its own outside the page, and Obsidian's sits far below the popover.
      expect(handle.getAttribute('title')).toBeNull()
      expect(handle.getAttribute('aria-label')).toBeNull()
      // The clone brings the row's other tooltip sources along too -- the remove
      // button's included -- and decoration should never raise one.
      expect(
        document
          .querySelector('.recipe-reorder-drag-ghost')
          ?.querySelector('[title], [aria-label]'),
      ).toBeNull()

      handle.dispatchEvent(pointerEvent('pointercancel', 0, 40))

      expect(handle.getAttribute('title')).toBe(label)
      expect(handle.getAttribute('aria-label')).toBe(label)
    })

    test('tearing down the form mid-drag takes the ghost with it', () => {
      const { container, editor } = createEditor()
      const handle = container.querySelectorAll<HTMLButtonElement>('.recipe-step-drag-handle')[0]

      handle.dispatchEvent(pointerEvent('pointerdown', 0, 0))
      handle.dispatchEvent(pointerEvent('pointermove', 0, 40))
      expect(document.querySelector('.recipe-reorder-drag-ghost')).not.toBeNull()

      // Escape closes the dialog: the row and its grip go away, so no further
      // pointer event will ever arrive to clean up after the drag.
      editor.destroy()
      container.remove()

      expect(document.querySelector('.recipe-reorder-drag-ghost')).toBeNull()
    })

    test('a step will not drop onto a quality check row', () => {
      const { container } = createEditor()
      const handle = container.querySelectorAll<HTMLButtonElement>('.recipe-step-drag-handle')[0]
      const qualityRow = container.querySelector<HTMLElement>(
        '.recipe-quality-checks-list .recipe-step-row',
      )

      dragHandleOntoRow(handle, qualityRow as HTMLElement)

      expect(stepTexts(container)).toEqual(['下書き', '公開'])
    })
  })

  test('recipe select modal can be closed when no recipes exist', async () => {
    const modal = new RecipeSelectModal({} as never, {
      service: {
        loadRecipes: jest.fn(async () => []),
        assignRecipeToTask: jest.fn(),
        saveRecipe: jest.fn(),
      } as never,
      instance: {
        task: { path: 'TaskChute/Task/Workout.md', name: '運動 - 有酸素 15分' },
      } as never,
      onAssigned: jest.fn(),
    })

    modal.open()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(document.querySelector('.recipe-empty-create-state')).not.toBeNull()
    const closeButton = document.querySelector<HTMLElement>('.modal .modal-close-button')
    expect(closeButton).not.toBeNull()

    closeButton?.click()

    expect(document.querySelector('.recipe-modal-content')).toBeNull()
  })

  test('recipe select modal opens and closes in the document that was focused', () => {
    const originalActiveDocument = activeDocument
    const sourceDoc = document.implementation.createHTMLDocument('source')
    const focusedDoc = document.implementation.createHTMLDocument('focused')
    const sourceAdd = jest.spyOn(sourceDoc, 'addEventListener')
    const sourceRemove = jest.spyOn(sourceDoc, 'removeEventListener')
    const focusedRemove = jest.spyOn(focusedDoc, 'removeEventListener')
    const modal = new RecipeSelectModal({} as never, {
      service: {
        loadRecipes: jest.fn(async () => []),
        assignRecipeToTask: jest.fn(),
        saveRecipe: jest.fn(),
      } as never,
      instance: {
        task: { path: 'TaskChute/Task/Workout.md', name: '運動 - 有酸素 15分' },
      } as never,
      onAssigned: jest.fn(),
    })

    try {
      setActiveDocument(sourceDoc)
      modal.open()

      expect(sourceDoc.querySelector('.modal-container')).not.toBeNull()

      setActiveDocument(focusedDoc)
      modal.close()

      // Torn down where it opened; never leaks into the newly focused window.
      expect(sourceDoc.querySelector('.modal-container')).toBeNull()
      expect(focusedDoc.querySelector('.modal-container')).toBeNull()
    } finally {
      modal.close()
      setActiveDocument(originalActiveDocument)
      sourceAdd.mockRestore()
      sourceRemove.mockRestore()
      focusedRemove.mockRestore()
    }
  })

  test('recipe manager can be closed when no recipes exist', async () => {
    const plugin = {
      app: {
        vault: {
          getMarkdownFiles: jest.fn(() => []),
          getAbstractFileByPath: jest.fn(),
          read: jest.fn(),
          modify: jest.fn(),
          create: jest.fn(),
        },
        metadataCache: { getFileCache: jest.fn() },
        fileManager: { trashFile: jest.fn(), processFrontMatter: jest.fn() },
        workspace: { openLinkText: jest.fn() },
      },
      pathManager: {
        getRecipeFolderPath: () => 'TaskChute/Recipes',
        getTaskFolderPath: () => 'TaskChute/Task',
        ensureFolderExists: jest.fn(),
      },
    }
    const modal = new RecipeManagerModal(plugin.app as never, plugin as never)

    modal.open()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(document.querySelector('.recipe-empty-create-state')).not.toBeNull()
    const closeButton = document.querySelector<HTMLElement>('.modal .modal-close-button')
    expect(closeButton).not.toBeNull()

    closeButton?.click()

    expect(document.querySelector('.recipe-modal-content')).toBeNull()
  })

  test('recipe manager opens and closes in the document that was focused', () => {
    const originalActiveDocument = activeDocument
    const sourceDoc = document.implementation.createHTMLDocument('source')
    const focusedDoc = document.implementation.createHTMLDocument('focused')
    const sourceAdd = jest.spyOn(sourceDoc, 'addEventListener')
    const sourceRemove = jest.spyOn(sourceDoc, 'removeEventListener')
    const focusedRemove = jest.spyOn(focusedDoc, 'removeEventListener')
    const plugin = {
      app: {
        vault: {
          getMarkdownFiles: jest.fn(() => []),
          getAbstractFileByPath: jest.fn(),
          read: jest.fn(),
          modify: jest.fn(),
          create: jest.fn(),
        },
        metadataCache: { getFileCache: jest.fn() },
        fileManager: { trashFile: jest.fn(), processFrontMatter: jest.fn() },
        workspace: { openLinkText: jest.fn() },
      },
      pathManager: {
        getRecipeFolderPath: () => 'TaskChute/Recipes',
        getTaskFolderPath: () => 'TaskChute/Task',
        ensureFolderExists: jest.fn(),
      },
    }
    const modal = new RecipeManagerModal(plugin.app as never, plugin as never)

    try {
      setActiveDocument(sourceDoc)
      modal.open()

      expect(sourceDoc.querySelector('.modal-container')).not.toBeNull()

      setActiveDocument(focusedDoc)
      modal.close()

      // Torn down where it opened; never leaks into the newly focused window.
      expect(sourceDoc.querySelector('.modal-container')).toBeNull()
      expect(focusedDoc.querySelector('.modal-container')).toBeNull()
    } finally {
      modal.close()
      setActiveDocument(originalActiveDocument)
      sourceAdd.mockRestore()
      sourceRemove.mockRestore()
      focusedRemove.mockRestore()
    }
  })

  test('recipe select modal shows simple autocomplete suggestions only after typing', async () => {
    const modal = new RecipeSelectModal({} as never, {
      service: {
        loadRecipes: jest.fn(async () => [
          {
            path: 'TaskChute/Recipes/Bath.md',
            title: 'お風呂に入る',
            steps: [{ id: 'step-1', text: '歯磨きする' }],
            file: {},
          },
          {
            path: 'TaskChute/Recipes/Morning.md',
            title: '朝ルーチン',
            steps: [{ id: 'step-1', text: '水を飲む' }],
            file: {},
          },
        ]),
        assignRecipeToTask: jest.fn(),
        saveRecipe: jest.fn(),
      } as never,
      instance: {
        task: { path: 'TaskChute/Task/Workout.md', name: '運動 - 有酸素 15分' },
      } as never,
      onAssigned: jest.fn(),
    })

    modal.open()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(document.body.textContent).not.toContain('お風呂に入る')
    expect(document.body.textContent).not.toContain('朝ルーチン')
    expect(document.querySelector('.taskchute-autocomplete-suggestions')).toBeNull()

    const search = document.querySelector<HTMLInputElement>('.recipe-search-input')
    search!.value = 'お'
    search!.dispatchEvent(new Event('input', { bubbles: true }))

    const suggestions = document.querySelector('.taskchute-autocomplete-suggestions')
    expect(suggestions?.textContent).toContain('お風呂に入る')
    expect(suggestions?.textContent).not.toContain('既存レシピを使う')
    expect(suggestions?.textContent).not.toContain('新規作成')
    expect(document.body.textContent).not.toContain('朝ルーチン')
    modal.close()
  })

  test('recipe select modal assigns existing recipe only after selecting and saving', async () => {
    const assignRecipeToTask = jest.fn()
    const onAssigned = jest.fn()
    const modal = new RecipeSelectModal({} as never, {
      service: {
        loadRecipes: jest.fn(async () => [
          {
            path: 'TaskChute/Recipes/Bath.md',
            title: 'お風呂に入る',
            steps: [{ id: 'step-1', text: '歯磨きする' }],
            file: {},
          },
        ]),
        assignRecipeToTask,
        saveRecipe: jest.fn(),
      } as never,
      instance: {
        task: { path: 'TaskChute/Task/Workout.md', name: '運動 - 有酸素 15分' },
      } as never,
      onAssigned,
    })

    modal.open()
    await new Promise((resolve) => setTimeout(resolve, 0))

    const search = document.querySelector<HTMLInputElement>('.recipe-search-input')
    search!.value = 'お'
    search!.dispatchEvent(new Event('input', { bubbles: true }))

    document.querySelector<HTMLElement>('.taskchute-autocomplete-suggestions .suggestion-item')?.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true }),
    )
    expect(assignRecipeToTask).not.toHaveBeenCalled()
    expect(search!.value).toBe('お風呂に入る')
    expect(document.querySelector('.taskchute-autocomplete-suggestions')).toBeNull()

    document.querySelector<HTMLButtonElement>('.recipe-select-save-button')?.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(assignRecipeToTask).toHaveBeenCalledWith(modal['options'].instance, 'TaskChute/Recipes/Bath.md')
    expect(onAssigned).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.recipe-modal-content')).toBeNull()
  })

  test('recipe select modal does not treat reload failure after assignment as assignment failure', async () => {
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    const assignRecipeToTask = jest.fn()
    const onAssigned = jest.fn(async () => {
      throw new Error('reload failed')
    })
    const modal = new RecipeSelectModal({} as never, {
      service: {
        loadRecipes: jest.fn(async () => [
          {
            path: 'TaskChute/Recipes/Bath.md',
            title: 'お風呂に入る',
            steps: [{ id: 'step-1', text: '歯磨きする' }],
            file: {},
          },
        ]),
        assignRecipeToTask,
        saveRecipe: jest.fn(),
      } as never,
      instance: {
        task: { path: 'TaskChute/Task/Workout.md', name: '運動 - 有酸素 15分' },
      } as never,
      onAssigned,
    })

    try {
      modal.open()
      await new Promise((resolve) => setTimeout(resolve, 0))

      const search = document.querySelector<HTMLInputElement>('.recipe-search-input')
      search!.value = 'お'
      search!.dispatchEvent(new Event('input', { bubbles: true }))
      document.querySelector<HTMLElement>('.taskchute-autocomplete-suggestions .suggestion-item')?.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      )
      document.querySelector<HTMLButtonElement>('.recipe-select-save-button')?.click()
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(assignRecipeToTask).toHaveBeenCalledWith(modal['options'].instance, 'TaskChute/Recipes/Bath.md')
      expect(onAssigned).toHaveBeenCalledTimes(1)
      expect(Notice).not.toHaveBeenCalledWith('レシピの設定に失敗しました')
      expect(document.querySelector('.recipe-modal-content')).toBeNull()
    } finally {
      consoleErrorSpy.mockRestore()
      modal.close()
    }
  })

  test('assigned recipe can be removed from the task settings flow', async () => {
    const unassignRecipeFromTask = jest.fn()
    const onAssigned = jest.fn()
    const modal = new RecipeSelectModal({} as never, {
      service: {
        loadRecipes: jest.fn(async () => [{
          path: 'TaskChute/Recipes/Bath.md',
          title: 'お風呂に入る',
          steps: [{ id: 'step-1', text: '歯磨きする' }],
          file: {},
        }]),
        unassignRecipeFromTask,
      } as never,
      instance: {
        task: {
          path: 'TaskChute/Task/Workout.md',
          name: '運動',
          recipePath: 'TaskChute/Recipes/Bath.md',
        },
      } as never,
      onAssigned,
    })

    modal.open()
    await new Promise((resolve) => setTimeout(resolve, 0))
    document.querySelector<HTMLButtonElement>('.recipe-select-clear-button')?.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(unassignRecipeFromTask).toHaveBeenCalledWith(modal['options'].instance)
    expect(onAssigned).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.recipe-modal-content')).toBeNull()
  })

  test('create pre-fills task title and retries assignment without creating a duplicate recipe', async () => {
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    const savedRecipe = {
      path: 'TaskChute/Recipes/運動.md',
      title: '運動',
      steps: [{ id: 'step-1', text: '着替える' }],
      file: {},
    }
    const saveRecipe = jest.fn(async () => savedRecipe)
    const assignRecipeToTask = jest.fn()
      .mockRejectedValueOnce(new Error('assign failed'))
      .mockResolvedValueOnce(undefined)
    const modal = new RecipeSelectModal({} as never, {
      service: {
        loadRecipes: jest.fn(async () => []),
        saveRecipe,
        assignRecipeToTask,
      } as never,
      instance: {
        task: { path: 'TaskChute/Task/Workout.md', name: '運動' },
      } as never,
      onAssigned: jest.fn(),
    })

    try {
      modal.open()
      await new Promise((resolve) => setTimeout(resolve, 0))
      document.querySelector<HTMLButtonElement>('.recipe-empty-create-button')?.click()
      expect(document.querySelector<HTMLInputElement>('.recipe-title-input')?.value).toBe('運動')
      const stepInput = document.querySelector<HTMLInputElement>('.recipe-step-input')!
      stepInput.value = '着替える'
      stepInput.dispatchEvent(new Event('input', { bubbles: true }))
      document.querySelector<HTMLFormElement>('.recipe-edit-form')?.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      )
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(saveRecipe).toHaveBeenCalledTimes(1)
      expect(document.querySelector<HTMLInputElement>('.recipe-search-input')?.value).toBe('運動')
      document.querySelector<HTMLButtonElement>('.recipe-select-save-button')?.click()
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(saveRecipe).toHaveBeenCalledTimes(1)
      expect(assignRecipeToTask).toHaveBeenCalledTimes(2)
    } finally {
      consoleErrorSpy.mockRestore()
      modal.close()
    }
  })

  test('recipe select modal creates an unmatched recipe from inline step fields', async () => {
    const savedRecipe = {
      path: 'TaskChute/Recipes/ジム基本.md',
      title: 'ジム基本',
      steps: [
        { id: 'step-1', text: '散歩する' },
        { id: 'step-2', text: '筋トレをする' },
      ],
      file: {},
    }
    const saveRecipe = jest.fn(async () => savedRecipe)
    const assignRecipeToTask = jest.fn()
    const onAssigned = jest.fn()
    const modal = new RecipeSelectModal({} as never, {
      service: {
        loadRecipes: jest.fn(async () => [
          {
            path: 'TaskChute/Recipes/Bath.md',
            title: 'お風呂に入る',
            steps: [{ id: 'step-1', text: '歯磨きする' }],
            file: {},
          },
        ]),
        saveRecipe,
        assignRecipeToTask,
      } as never,
      instance: {
        task: { path: 'TaskChute/Task/Workout.md', name: '運動 - 有酸素 15分' },
      } as never,
      onAssigned,
    })

    modal.open()
    await new Promise((resolve) => setTimeout(resolve, 0))

    const search = document.querySelector<HTMLInputElement>('.recipe-search-input')
    search!.value = 'ジム基本'
    search!.dispatchEvent(new Event('input', { bubbles: true }))

    expect(document.querySelector('.taskchute-autocomplete-suggestions')).toBeNull()
    expect(document.body.textContent).not.toContain('一致するレシピがありません')
    expect(document.body.textContent).not.toContain('新規作成')
    expect(document.body.textContent).toContain('完了基準')
    expect(document.body.textContent).toContain('手順')
    expect(document.body.textContent).toContain('品質基準')
    expect(document.body.textContent).toContain('制約・ルール')
    expect(document.querySelector<HTMLInputElement>('.recipe-step-input')).not.toBeNull()

    const saveButton = document.querySelector<HTMLButtonElement>('.recipe-select-save-button')
    expect(saveButton?.disabled).toBe(true)
    expect(saveRecipe).not.toHaveBeenCalled()
    expect(assignRecipeToTask).not.toHaveBeenCalled()

    const stepInput = document.querySelector<HTMLInputElement>('.recipe-step-input')
    stepInput!.value = '筋トレをする'
    stepInput!.dispatchEvent(new Event('input', { bubbles: true }))
    expect(saveButton?.disabled).toBe(false)
    expect(document.querySelectorAll('.recipe-step-drag-handle')).toHaveLength(1)

    document.querySelector<HTMLButtonElement>('.recipe-steps-group > .taskchute-add-row')?.click()
    const stepInputs = Array.from(document.querySelectorAll<HTMLInputElement>('.recipe-step-input'))
    expect(stepInputs).toHaveLength(2)
    stepInputs[1].value = '散歩する'
    stepInputs[1].dispatchEvent(new Event('input', { bubbles: true }))
    expect(document.querySelectorAll('.recipe-step-drag-handle')).toHaveLength(2)

    const handles = Array.from(document.querySelectorAll<HTMLButtonElement>('.recipe-step-drag-handle'))
    const rows = Array.from(document.querySelectorAll<HTMLElement>('.recipe-step-row'))
    dragHandleOntoRow(handles[0], rows[1])
    expect(Array.from(document.querySelectorAll<HTMLInputElement>('.recipe-step-input')).map((input) => input.value)).toEqual([
      '散歩する',
      '筋トレをする',
    ])

    saveButton?.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(saveRecipe).toHaveBeenCalledWith({
      title: 'ジム基本',
      goal: '',
      steps: ['散歩する', '筋トレをする'],
      qualityChecks: [],
      constraints: [],
    })
    expect(assignRecipeToTask).toHaveBeenCalledWith(modal['options'].instance, 'TaskChute/Recipes/ジム基本.md')
    expect(onAssigned).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.recipe-modal-content')).toBeNull()
  })

  test('task recipe badge renders only clickable file icon', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const renderer = new RecipeIconRenderer({
      tv: (_, fallback) => fallback,
      getSummary: jest.fn().mockResolvedValue({ checked: 0, total: 3 }),
      onClick: jest.fn(),
    })

    renderer.render(container, {
      instanceId: 'inst-1',
      task: { recipePath: 'TaskChute/Recipes/Gym.md' },
    } as never)

    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(container.querySelector('button.recipe-task-badge')).toBeNull()
    expect(container.querySelector('span.recipe-task-badge')).not.toBeNull()
    expect(container.querySelector('.recipe-file-icon')).not.toBeNull()
    expect(container.querySelector('.recipe-task-badge-progress')).toBeNull()
    expect(container.querySelector('.recipe-file-icon-check')).toBeNull()
    expect(container.textContent).toBe('')
  })

  test('task recipe badge removes itself when linked recipe is missing', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const renderer = new RecipeIconRenderer({
      tv: (_, fallback) => fallback,
      getSummary: jest.fn().mockResolvedValue(null),
      onClick: jest.fn(),
    })

    renderer.render(container, {
      instanceId: 'inst-1',
      task: { recipePath: 'TaskChute/Recipes/Missing.md' },
    } as never)

    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(container.querySelector('.recipe-task-badge')).toBeNull()
  })

  test('closing the run popover mid-drag takes the ghost with it', async () => {
    const anchor = document.createElement('button')
    document.body.appendChild(anchor)
    const popover = new RecipeRunPopover({
      service: {
        loadRecipe: jest.fn(async () => ({
          path: 'TaskChute/Recipes/A.md',
          title: 'aaa',
          file: {},
          steps: [
            { id: 'step-1-a', text: 'a' },
            { id: 'step-2-b', text: 'b' },
          ],
        })),
        saveRecipe: jest.fn(),
      } as never,
      getDateKey: () => '2026-05-04',
      getProgress: () => undefined,
      setProgress: jest.fn(),
      openRecipeEditor: jest.fn(),
      onProgressChanged: jest.fn(),
    })

    await popover.show({
      instanceId: 'TaskChute/Task/A.md_2026-05-04_111_aaa',
      task: { path: 'TaskChute/Task/A.md', recipePath: 'TaskChute/Recipes/A.md' },
    } as never, anchor)

    const handle = document.querySelectorAll<HTMLButtonElement>('.recipe-step-drag-handle')[0]
    handle.dispatchEvent(pointerEvent('pointerdown', 0, 0))
    handle.dispatchEvent(pointerEvent('pointermove', 0, 40))
    expect(document.querySelector('.recipe-reorder-drag-ghost')).not.toBeNull()

    // Escape takes the popover -- and the grip -- away, so no pointerup or
    // pointercancel will ever arrive to end the drag.
    popover.close()

    expect(document.querySelector('.recipe-reorder-drag-ghost')).toBeNull()
    anchor.remove()
  })

  test('run popover stores drag ordering only in daily progress state without saving recipe source', async () => {
    const anchor = document.createElement('button')
    document.body.appendChild(anchor)
    const saveRecipe = jest.fn()
    const setProgress = jest.fn()
    const openRecipeEditor = jest.fn()
    const popover = new RecipeRunPopover({
      service: {
        loadRecipe: jest.fn(async () => ({
          path: 'TaskChute/Recipes/A.md',
          title: 'aaa',
          file: {},
          steps: [
            { id: 'step-1-a', text: 'a' },
            { id: 'step-2-b', text: 'b' },
          ],
        })),
        saveRecipe,
      } as never,
      getDateKey: () => '2026-05-04',
      getProgress: () => undefined,
      setProgress,
      openRecipeEditor,
      onProgressChanged: jest.fn(),
    })

    await popover.show({
      instanceId: 'TaskChute/Task/A.md_2026-05-04_111_aaa',
      task: { path: 'TaskChute/Task/A.md', recipePath: 'TaskChute/Recipes/A.md' },
    } as never, anchor)

    expect(document.body.textContent).toContain('aaa')
    expect(document.body.textContent).not.toContain('リセット')
    expect(document.body.textContent).not.toContain('Markdownを開く')
    expect(document.body.textContent).toContain('0/2')
    expect(document.body.textContent).not.toContain('完了')
    expect(document.querySelector('.recipe-run-summary')).toBeNull()
    expect(document.querySelector('.recipe-run-edit-button')).not.toBeNull()
    expect(document.querySelector('.recipe-run-header > .recipe-run-edit-button')).not.toBeNull()
    expect(document.querySelectorAll('.recipe-step-drag-handle')).toHaveLength(2)
    expect(document.body.textContent).not.toContain('↑')
    expect(document.body.textContent).not.toContain('↓')

    const handles = Array.from(document.querySelectorAll<HTMLButtonElement>('.recipe-step-drag-handle'))
    const rows = Array.from(document.querySelectorAll<HTMLElement>('.recipe-run-step'))
    dragHandleOntoRow(handles[0], rows[1])
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(saveRecipe).not.toHaveBeenCalled()
    expect(setProgress).toHaveBeenCalledWith(
      'task:TaskChute/Task/A.md::TaskChute/Recipes/A.md',
      expect.objectContaining({
        recipePath: 'TaskChute/Recipes/A.md',
        checkedStepIds: [],
        stepOrder: ['step-2-b', 'step-1-a'],
      }),
      '2026-05-04',
    )
    expect(document.querySelectorAll('.recipe-run-step-text')[0]?.textContent).toBe('b')
    expect(document.querySelectorAll('.recipe-run-step-text')[1]?.textContent).toBe('a')

    document.querySelector<HTMLButtonElement>('.recipe-run-edit-button')?.click()
    expect(openRecipeEditor).toHaveBeenCalledWith('TaskChute/Recipes/A.md')
    expect(document.querySelector('.recipe-run-popover')).toBeNull()
  })

  test('run popover tracks procedure and quality progress independently', async () => {
    const anchor = document.createElement('button')
    document.body.appendChild(anchor)
    const setProgress = jest.fn()
    const popover = new RecipeRunPopover({
      service: {
        loadRecipe: jest.fn(async () => ({
          path: 'TaskChute/Recipes/Publish.md',
          title: '公開',
          goal: 'URLを共有できている',
          steps: [{ id: 'step-a', text: '公開する' }],
          qualityChecks: [{ id: 'quality-a', text: 'リンク切れがない' }],
          constraints: [{ id: 'constraint-a', text: '個人情報を含めない' }],
          file: {},
        })),
      } as never,
      getDateKey: () => '2026-07-17',
      getProgress: () => undefined,
      setProgress,
      openRecipeEditor: jest.fn(),
      onProgressChanged: jest.fn(),
    })

    await popover.show({
      instanceId: 'publish-instance',
      task: { path: 'TaskChute/Task/Publish.md', recipePath: 'TaskChute/Recipes/Publish.md' },
    } as never, anchor)

    expect(document.querySelector('.recipe-run-goal')?.textContent).toContain('URLを共有できている')
    expect(document.querySelector('.recipe-run-section--steps')?.textContent).toContain('0/1')
    expect(document.querySelector('.recipe-run-section--quality')?.textContent).toContain('0/1')
    expect(document.querySelector('.recipe-run-constraints')?.textContent).toContain('個人情報を含めない')

    const qualityCheckbox = document.querySelector<HTMLInputElement>(
      '.recipe-run-section--quality input[type="checkbox"]',
    )!
    qualityCheckbox.checked = true
    qualityCheckbox.dispatchEvent(new Event('change', { bubbles: true }))

    expect(setProgress).toHaveBeenCalledWith(
      'publish-instance::TaskChute/Recipes/Publish.md',
      expect.objectContaining({
        checkedStepIds: [],
        checkedQualityCheckIds: ['quality-a'],
      }),
      '2026-07-17',
    )
  })

  test('run popover applies saved step order per task/date progress entry only', async () => {
    const anchor = document.createElement('button')
    document.body.appendChild(anchor)
    const loadRecipe = jest.fn(async () => ({
      path: 'TaskChute/Recipes/A.md',
      title: 'aaa',
      file: {},
      steps: [
        { id: 'step-1-a', text: 'a' },
        { id: 'step-2-b', text: 'b' },
      ],
    }))
    const getProgress = jest.fn((key: string, dateKey: string) => {
      if (key === 'task:TaskChute/Task/A.md::TaskChute/Recipes/A.md' && dateKey === '2026-05-04') {
        return {
          recipePath: 'TaskChute/Recipes/A.md',
          checkedStepIds: [],
          stepOrder: ['step-2-b', 'step-1-a'],
          updatedAt: 1,
        }
      }
      return undefined
    })
    const popover = new RecipeRunPopover({
      service: { loadRecipe, saveRecipe: jest.fn() } as never,
      getDateKey: () => '2026-05-04',
      getProgress,
      setProgress: jest.fn(),
      openRecipeEditor: jest.fn(),
      onProgressChanged: jest.fn(),
    })

    await popover.show({
      instanceId: 'TaskChute/Task/A.md_2026-05-04_111_aaa',
      task: { path: 'TaskChute/Task/A.md', recipePath: 'TaskChute/Recipes/A.md' },
    } as never, anchor)

    expect(document.querySelectorAll('.recipe-run-step-text')[0]?.textContent).toBe('b')
    expect(document.querySelectorAll('.recipe-run-step-text')[1]?.textContent).toBe('a')

    popover.close()
    await popover.show({
      instanceId: 'TaskChute/Task/B.md_2026-05-04_111_bbb',
      task: { path: 'TaskChute/Task/B.md', recipePath: 'TaskChute/Recipes/A.md' },
    } as never, anchor)

    expect(document.querySelectorAll('.recipe-run-step-text')[0]?.textContent).toBe('a')
    expect(document.querySelectorAll('.recipe-run-step-text')[1]?.textContent).toBe('b')
  })

  test('run popover saves progress to click-time date when recipe load resolves after date changes', async () => {
    const anchor = document.createElement('button')
    document.body.appendChild(anchor)
    let currentDate = '2026-05-04'
    let resolveRecipe: ((value: unknown) => void) | null = null
    const getDateKey = jest.fn(() => currentDate)
    const getProgress = jest.fn()
    const setProgress = jest.fn()
    const popover = new RecipeRunPopover({
      service: {
        loadRecipe: jest.fn(() => new Promise((resolve) => {
          resolveRecipe = resolve
        })),
      } as never,
      getDateKey,
      getProgress,
      setProgress,
      openRecipeEditor: jest.fn(),
      onProgressChanged: jest.fn(),
    })

    const showPromise = popover.show({
      instanceId: 'TaskChute/Task/A.md_2026-05-04_111_aaa',
      task: { path: 'TaskChute/Task/A.md', recipePath: 'TaskChute/Recipes/A.md' },
    } as never, anchor)
    currentDate = '2026-05-05'
    ;(resolveRecipe as ((value: unknown) => void) | null)?.({
      path: 'TaskChute/Recipes/A.md',
      title: 'aaa',
      file: {},
      steps: [{ id: 'step-1-a', text: 'a' }],
    })
    await showPromise

    const checkbox = document.querySelector<HTMLInputElement>('.recipe-run-step input[type="checkbox"]')
    checkbox!.checked = true
    checkbox!.dispatchEvent(new Event('change', { bubbles: true }))

    expect(getProgress).toHaveBeenCalledWith('task:TaskChute/Task/A.md::TaskChute/Recipes/A.md', '2026-05-04')
    expect(setProgress).toHaveBeenCalledWith(
      'task:TaskChute/Task/A.md::TaskChute/Recipes/A.md',
      expect.objectContaining({
        recipePath: 'TaskChute/Recipes/A.md',
        checkedStepIds: ['step-1-a'],
      }),
      '2026-05-04',
    )
  })

  test('run popover ignores stale recipe loads when another badge is opened first', async () => {
    const anchorA = document.createElement('button')
    const anchorB = document.createElement('button')
    document.body.append(anchorA, anchorB)
    let resolveA: ((value: unknown) => void) | null = null
    let resolveB: ((value: unknown) => void) | null = null
    const loadRecipe = jest.fn((path: string) => new Promise((resolve) => {
      if (path === 'TaskChute/Recipes/A.md') {
        resolveA = resolve
      } else {
        resolveB = resolve
      }
    }))
    const popover = new RecipeRunPopover({
      service: { loadRecipe } as never,
      getDateKey: () => '2026-05-04',
      getProgress: () => undefined,
      setProgress: jest.fn(),
      openRecipeEditor: jest.fn(),
      onProgressChanged: jest.fn(),
    })

    const firstShow = popover.show({
      instanceId: 'TaskChute/Task/A.md_2026-05-04_111_aaa',
      task: { path: 'TaskChute/Task/A.md', recipePath: 'TaskChute/Recipes/A.md' },
    } as never, anchorA)
    const secondShow = popover.show({
      instanceId: 'TaskChute/Task/B.md_2026-05-04_111_bbb',
      task: { path: 'TaskChute/Task/B.md', recipePath: 'TaskChute/Recipes/B.md' },
    } as never, anchorB)

    ;(resolveB as ((value: unknown) => void) | null)?.({
      path: 'TaskChute/Recipes/B.md',
      title: 'new recipe',
      file: {},
      steps: [{ id: 'step-b', text: 'b' }],
    })
    await secondShow
    expect(document.body.textContent).toContain('new recipe')

    ;(resolveA as ((value: unknown) => void) | null)?.({
      path: 'TaskChute/Recipes/A.md',
      title: 'old recipe',
      file: {},
      steps: [{ id: 'step-a', text: 'a' }],
    })
    await firstShow

    expect(document.querySelectorAll('.recipe-run-popover')).toHaveLength(1)
    expect(document.body.textContent).toContain('new recipe')
    expect(document.body.textContent).not.toContain('old recipe')
    popover.close()
  })

  test('run popover removes outside listeners from the document that registered them', async () => {
    const originalActiveDocument = activeDocument
    const sourceDoc = document.implementation.createHTMLDocument('source')
    const focusedDoc = document.implementation.createHTMLDocument('focused')
    const sourceAdd = jest.spyOn(sourceDoc, 'addEventListener')
    const sourceRemove = jest.spyOn(sourceDoc, 'removeEventListener')
    const focusedRemove = jest.spyOn(focusedDoc, 'removeEventListener')
    const anchor = sourceDoc.createElement('button')
    sourceDoc.body.appendChild(anchor)
    const popover = new RecipeRunPopover({
      service: {
        loadRecipe: jest.fn(async () => ({
          path: 'TaskChute/Recipes/A.md',
          title: 'aaa',
          file: {},
          steps: [{ id: 'step-1-a', text: 'a' }],
        })),
      } as never,
      getDateKey: () => '2026-05-04',
      getProgress: () => undefined,
      setProgress: jest.fn(),
      openRecipeEditor: jest.fn(),
      onProgressChanged: jest.fn(),
    })

    try {
      setActiveDocument(sourceDoc)
      await popover.show({
        instanceId: 'TaskChute/Task/A.md_2026-05-04_111_aaa',
        task: { path: 'TaskChute/Task/A.md', recipePath: 'TaskChute/Recipes/A.md' },
      } as never, anchor)

      expect(sourceAdd).toHaveBeenCalledWith('click', expect.any(Function))
      expect(sourceAdd).toHaveBeenCalledWith('touchend', expect.any(Function))

      setActiveDocument(focusedDoc)
      popover.close()

      expect(sourceRemove).toHaveBeenCalledWith('click', expect.any(Function))
      expect(sourceRemove).toHaveBeenCalledWith('touchend', expect.any(Function))
      expect(focusedRemove).not.toHaveBeenCalledWith('click', expect.any(Function))
      expect(focusedRemove).not.toHaveBeenCalledWith('touchend', expect.any(Function))
    } finally {
      popover.close()
      setActiveDocument(originalActiveDocument)
      sourceAdd.mockRestore()
      sourceRemove.mockRestore()
      focusedRemove.mockRestore()
    }
  })

  test('run popover clamps position using the anchor document window', async () => {
    const iframe = document.createElement('iframe')
    document.body.appendChild(iframe)
    const popoutDocument = iframe.contentDocument
    const popoutWindow = iframe.contentWindow
    if (!popoutDocument || !popoutWindow) {
      throw new Error('iframe window unavailable')
    }
    Object.defineProperty(popoutWindow, 'innerWidth', { configurable: true, value: 120 })
    Object.defineProperty(popoutWindow, 'innerHeight', { configurable: true, value: 100 })
    const anchor = popoutDocument.createElement('button')
    popoutDocument.body.appendChild(anchor)
    Object.defineProperty(anchor, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        top: 80,
        right: 110,
        bottom: 90,
        left: 100,
        width: 10,
        height: 10,
        x: 100,
        y: 80,
        toJSON: () => ({}),
      } as DOMRect),
    })
    const rectSpy = jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('recipe-run-popover')) {
        return {
          top: 0,
          right: 50,
          bottom: 40,
          left: 0,
          width: 50,
          height: 40,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }
      }
      return {
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        width: 0,
        height: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }
    })
    const popover = new RecipeRunPopover({
      service: {
        loadRecipe: jest.fn(async () => ({
          path: 'TaskChute/Recipes/A.md',
          title: 'aaa',
          file: {},
          steps: [{ id: 'step-1-a', text: 'a' }],
        })),
      } as never,
      getDateKey: () => '2026-05-04',
      getProgress: () => undefined,
      setProgress: jest.fn(),
      openRecipeEditor: jest.fn(),
      onProgressChanged: jest.fn(),
    })

    try {
      await popover.show({
        instanceId: 'TaskChute/Task/A.md_2026-05-04_111_aaa',
        task: { path: 'TaskChute/Task/A.md', recipePath: 'TaskChute/Recipes/A.md' },
      } as never, anchor)

      const popoverEl = popoutDocument.querySelector<HTMLElement>('.recipe-run-popover')
      expect(popoverEl?.style.getPropertyValue('--taskchute-tooltip-left')).toBe('60px')
      expect(popoverEl?.style.getPropertyValue('--taskchute-tooltip-top')).toBe('34px')
    } finally {
      popover.close()
      rectSpy.mockRestore()
      iframe.remove()
    }
  })

  test('run popover preserves existing completion timestamps when another step is checked', async () => {
    const anchor = document.createElement('button')
    document.body.appendChild(anchor)
    const setProgress = jest.fn()
    const now = new Date('2026-05-04T02:00:00.000Z').getTime()
    const dateNowSpy = jest.spyOn(Date, 'now').mockReturnValue(now)
    const popover = new RecipeRunPopover({
      service: {
        loadRecipe: jest.fn(async () => ({
          path: 'TaskChute/Recipes/A.md',
          title: 'aaa',
          file: {},
          steps: [
            { id: 'step-1-a', text: 'a' },
            { id: 'step-2-b', text: 'b' },
          ],
        })),
      } as never,
      getDateKey: () => '2026-05-04',
      getProgress: () => ({
        recipePath: 'TaskChute/Recipes/A.md',
        checkedStepIds: ['step-1-a'],
        completedAtByStepId: {
          'step-1-a': '2026-05-04T01:00:00.000Z',
        },
        updatedAt: 1,
      }),
      setProgress,
      openRecipeEditor: jest.fn(),
      onProgressChanged: jest.fn(),
    })

    try {
      await popover.show({
        instanceId: 'TaskChute/Task/A.md_2026-05-04_111_aaa',
        task: { path: 'TaskChute/Task/A.md', recipePath: 'TaskChute/Recipes/A.md' },
      } as never, anchor)

      const checkboxes = Array.from(document.querySelectorAll<HTMLInputElement>('.recipe-run-step input[type="checkbox"]'))
      expect(checkboxes[0]?.checked).toBe(true)
      const secondCheckbox = checkboxes[1]
      if (!secondCheckbox) {
        throw new Error('second recipe step checkbox not found')
      }
      secondCheckbox.checked = true
      secondCheckbox.dispatchEvent(new Event('change', { bubbles: true }))

      expect(setProgress).toHaveBeenCalledWith(
        'task:TaskChute/Task/A.md::TaskChute/Recipes/A.md',
        expect.objectContaining({
          checkedStepIds: ['step-1-a', 'step-2-b'],
          completedAtByStepId: {
            'step-1-a': '2026-05-04T01:00:00.000Z',
            'step-2-b': '2026-05-04T02:00:00.000Z',
          },
        }),
        '2026-05-04',
      )
    } finally {
      dateNowSpy.mockRestore()
      popover.close()
    }
  })

  test('recipe manager edit form reorders source recipe steps with drag handle before save', async () => {
    const file = new TFile()
    file.path = 'TaskChute/Recipes/A.md'
    file.basename = 'A'
    file.extension = 'md'
    const files = new Map([
      [file.path, {
        file,
        content: '---\ntaskchute_recipe: true\ntitle: "aaa"\n---\n\n- [ ] a\n- [ ] b\n',
        frontmatter: { taskchute_recipe: true, title: 'aaa' },
      }],
    ])
    const plugin = {
      app: {
        vault: {
          getMarkdownFiles: jest.fn(() => [file]),
          getAbstractFileByPath: createRecipeFolderLookup(files),
          read: jest.fn(async (target: TFile) => files.get(target.path)?.content ?? ''),
          process: jest.fn(async (target: TFile, change: (content: string) => string) => {
            const entry = files.get(target.path)!
            entry.content = change(entry.content)
            return entry.content
          }),
          create: jest.fn(),
        },
        metadataCache: {
          getFileCache: jest.fn((target: TFile) => ({ frontmatter: files.get(target.path)?.frontmatter ?? {} })),
        },
        fileManager: { trashFile: jest.fn(), processFrontMatter: jest.fn() },
        workspace: { openLinkText: jest.fn() },
      },
      pathManager: {
        getRecipeFolderPath: () => 'TaskChute/Recipes',
        getTaskFolderPath: () => 'TaskChute/Task',
        ensureFolderExists: jest.fn(),
      },
    }
    const modal = new RecipeManagerModal(plugin.app as never, plugin as never)

    modal.open()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(document.querySelector('.modal-title')?.textContent).toBe('レシピ一覧')
    expect(document.querySelector('.recipe-source-open-button')).not.toBeNull()
    expect(document.querySelector('.recipe-card-delete-button')).not.toBeNull()
    document.querySelector<HTMLButtonElement>('.recipe-card-edit-button')?.click()

    expect(document.querySelectorAll('.recipe-step-drag-handle')).toHaveLength(2)
    expect(document.querySelector('.recipe-usage-details')).toBeNull()
    expect(document.body.textContent).not.toContain('使用中のタスク')
    expect(document.querySelector('.recipe-edit-form .recipe-danger-button')).toBeNull()
    const handles = Array.from(document.querySelectorAll<HTMLButtonElement>('.recipe-step-drag-handle'))
    const rows = Array.from(document.querySelectorAll<HTMLElement>('.recipe-step-row'))
    dragHandleOntoRow(handles[0], rows[1])
    await new Promise((resolve) => setTimeout(resolve, 0))

    document.querySelector<HTMLFormElement>('.recipe-edit-form')?.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    )
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(files.get(file.path)?.content).toMatch(
      /- \[ \] b <!-- taskchute-step-id: [^ ]+ -->\n- \[ \] a <!-- taskchute-step-id: [^ ]+ -->/u,
    )
    modal.close()
  })

  test('recipe manager source button opens recipe markdown file', async () => {
    const file = new TFile()
    file.path = 'TaskChute/Recipes/A.md'
    file.basename = 'A'
    file.extension = 'md'
    const files = new Map([
      [file.path, {
        file,
        content: '---\ntaskchute_recipe: true\ntitle: "aaa"\n---\n\n- [ ] a\n',
        frontmatter: { taskchute_recipe: true, title: 'aaa' },
      }],
    ])
    const openLinkText = jest.fn()
    const plugin = {
      app: {
        vault: {
          getMarkdownFiles: jest.fn(() => [file]),
          getAbstractFileByPath: createRecipeFolderLookup(files),
          read: jest.fn(async (target: TFile) => files.get(target.path)?.content ?? ''),
          modify: jest.fn(),
          create: jest.fn(),
        },
        metadataCache: {
          getFileCache: jest.fn((target: TFile) => ({ frontmatter: files.get(target.path)?.frontmatter ?? {} })),
        },
        fileManager: { trashFile: jest.fn(), processFrontMatter: jest.fn() },
        workspace: { openLinkText },
      },
      pathManager: {
        getRecipeFolderPath: () => 'TaskChute/Recipes',
        getTaskFolderPath: () => 'TaskChute/Task',
        ensureFolderExists: jest.fn(),
      },
    }
    const modal = new RecipeManagerModal(plugin.app as never, plugin as never)

    modal.open()
    await new Promise((resolve) => setTimeout(resolve, 0))
    document.querySelector<HTMLButtonElement>('.recipe-source-open-button')?.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(openLinkText).toHaveBeenCalledWith('TaskChute/Recipes/A.md', '', false)
    expect(document.querySelector('.recipe-modal-content')).toBeNull()
  })

  test('recipe manager closes on cancel when edit was opened directly from task popover', async () => {
    const file = new TFile()
    file.path = 'TaskChute/Recipes/A.md'
    file.basename = 'A'
    file.extension = 'md'
    const files = new Map([
      [file.path, {
        file,
        content: '---\ntaskchute_recipe: true\ntitle: "aaa"\n---\n\n- [ ] a\n',
        frontmatter: { taskchute_recipe: true, title: 'aaa' },
      }],
    ])
    const plugin = {
      app: {
        vault: {
          getMarkdownFiles: jest.fn(() => [file]),
          getAbstractFileByPath: createRecipeFolderLookup(files),
          read: jest.fn(async (target: TFile) => files.get(target.path)?.content ?? ''),
          modify: jest.fn(),
          create: jest.fn(),
        },
        metadataCache: {
          getFileCache: jest.fn((target: TFile) => ({ frontmatter: files.get(target.path)?.frontmatter ?? {} })),
        },
        fileManager: { trashFile: jest.fn(), processFrontMatter: jest.fn() },
        workspace: { openLinkText: jest.fn() },
      },
      pathManager: {
        getRecipeFolderPath: () => 'TaskChute/Recipes',
        getTaskFolderPath: () => 'TaskChute/Task',
        ensureFolderExists: jest.fn(),
      },
    }
    const modal = new RecipeManagerModal(plugin.app as never, plugin as never, {
      initialRecipePath: 'TaskChute/Recipes/A.md',
    })

    modal.open()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(document.querySelector('.modal-title')?.textContent).toBe('レシピ編集')

    const cancelButton = Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent === 'キャンセル')
    cancelButton?.click()

    expect(document.querySelector('.recipe-modal-content')).toBeNull()
  })

  describe("opened from a task's ⚙ menu (LEV-345)", () => {
    const setup = ({ fromTask = true } = {}) => {
      const recipeFile = new TFile()
      recipeFile.path = 'TaskChute/Recipes/A.md'
      recipeFile.basename = 'A'
      recipeFile.extension = 'md'
      const taskFile = new TFile()
      taskFile.path = 'TaskChute/Task/Write.md'
      taskFile.basename = 'Write'
      taskFile.extension = 'md'
      const files = new Map([
        [recipeFile.path, {
          file: recipeFile,
          content: '---\ntaskchute_recipe: true\ntitle: "aaa"\n---\n\n- [ ] a\n',
          frontmatter: { taskchute_recipe: true, title: 'aaa' },
        }],
        [taskFile.path, {
          file: taskFile,
          content: '---\nrecipe: "[[TaskChute/Recipes/A.md]]"\n---\n',
          frontmatter: { recipe: '[[TaskChute/Recipes/A.md]]' },
        }],
      ])
      const taskFrontmatter: Record<string, unknown> = { recipe: '[[TaskChute/Recipes/A.md]]' }
      const plugin = {
        app: {
          vault: {
            getMarkdownFiles: jest.fn(() => [recipeFile, taskFile]),
            getAbstractFileByPath: createRecipeFolderLookup(files),
            read: jest.fn(async (target: TFile) => files.get(target.path)?.content ?? ''),
            process: jest.fn(async (target: TFile, change: (content: string) => string) => change(files.get(target.path)?.content ?? '')),
            create: jest.fn(),
          },
          metadataCache: {
            getFileCache: jest.fn((target: TFile) => ({ frontmatter: files.get(target.path)?.frontmatter ?? {} })),
          },
          fileManager: {
            trashFile: jest.fn(),
            processFrontMatter: jest.fn(async (_file: TFile, fn: (fm: Record<string, unknown>) => void) => {
              fn(taskFrontmatter)
            }),
          },
          workspace: { openLinkText: jest.fn() },
        },
        pathManager: {
          getRecipeFolderPath: () => 'TaskChute/Recipes',
          getTaskFolderPath: () => 'TaskChute/Task',
          ensureFolderExists: jest.fn(),
        },
      }
      const onUnassigned = jest.fn()
      const onRecipesChanged = jest.fn()
      const modal = new RecipeManagerModal(plugin.app as never, plugin as never, {
        initialRecipePath: 'TaskChute/Recipes/A.md',
        onRecipesChanged,
        ...(fromTask ? { unassignFromTask: {
          instance: {
            task: { file: taskFile, path: taskFile.path, name: taskFile.basename, frontmatter: taskFrontmatter },
            instanceId: 'workout', state: 'idle' as const, slotKey: 'none',
          },
          onUnassigned,
        } } : {}),
      })
      const buttonTexts = () =>
        Array.from(document.querySelectorAll<HTMLButtonElement>('.modal-button-container button')).map((b) => b.textContent)
      return { modal, onUnassigned, onRecipesChanged, taskFrontmatter, buttonTexts, plugin }
    }

    test("opens the same edit dialog as the popover's ✏, with Remove recipe added", async () => {
      const { modal, buttonTexts } = setup()
      modal.open()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(document.querySelector('.modal-title')?.textContent).toBe('レシピ編集')
      expect((document.querySelector('.recipe-title-input') as HTMLInputElement).value).toBe('aaa')
      expect(buttonTexts()).toEqual(['レシピを解除', 'キャンセル', '保存'])
      const remove = document.querySelector<HTMLButtonElement>('.recipe-unassign-button')!
      expect(remove.classList.contains('mod-secondary')).toBe(true)
      modal.close()
    })

    test('Remove recipe takes the recipe off the task and closes the dialog', async () => {
      const { modal, onUnassigned, taskFrontmatter } = setup()
      modal.open()
      await new Promise((resolve) => setTimeout(resolve, 0))
      document.querySelector<HTMLButtonElement>('.recipe-unassign-button')!.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(taskFrontmatter.recipe).toBeUndefined()
      expect(onUnassigned).toHaveBeenCalledTimes(1)
      expect(document.querySelector('.recipe-modal-content')).toBeNull()
    })

    test('saving closes the dialog and refreshes the task list, instead of moving on to the recipe list', async () => {
      const { modal, onRecipesChanged, plugin } = setup()
      modal.open()
      await new Promise((resolve) => setTimeout(resolve, 0))
      const goal = document.querySelector<HTMLTextAreaElement>('.recipe-goal-input')!
      goal.value = 'done when shared'
      goal.dispatchEvent(new Event('input'))
      document.querySelector<HTMLButtonElement>('.recipe-edit-form button[type="submit"]')!.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(plugin.app.vault.process).toHaveBeenCalled()
      expect(document.querySelector('.recipe-modal-content')).toBeNull()
      expect(onRecipesChanged).toHaveBeenCalledTimes(1)
    })

    test("from the popover's ✏ (no task), there is no Remove recipe", async () => {
      const { modal, buttonTexts } = setup({ fromTask: false })
      modal.open()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(buttonTexts()).toEqual(['キャンセル', '保存'])
      modal.close()
    })
  })

  test('recipe manager returns to list on cancel when edit was opened from recipe list', async () => {
    const file = new TFile()
    file.path = 'TaskChute/Recipes/A.md'
    file.basename = 'A'
    file.extension = 'md'
    const files = new Map([
      [file.path, {
        file,
        content: '---\ntaskchute_recipe: true\ntitle: "aaa"\n---\n\n- [ ] a\n',
        frontmatter: { taskchute_recipe: true, title: 'aaa' },
      }],
    ])
    const plugin = {
      app: {
        vault: {
          getMarkdownFiles: jest.fn(() => [file]),
          getAbstractFileByPath: createRecipeFolderLookup(files),
          read: jest.fn(async (target: TFile) => files.get(target.path)?.content ?? ''),
          modify: jest.fn(),
          create: jest.fn(),
        },
        metadataCache: {
          getFileCache: jest.fn((target: TFile) => ({ frontmatter: files.get(target.path)?.frontmatter ?? {} })),
        },
        fileManager: { trashFile: jest.fn(), processFrontMatter: jest.fn() },
        workspace: { openLinkText: jest.fn() },
      },
      pathManager: {
        getRecipeFolderPath: () => 'TaskChute/Recipes',
        getTaskFolderPath: () => 'TaskChute/Task',
        ensureFolderExists: jest.fn(),
      },
    }
    const modal = new RecipeManagerModal(plugin.app as never, plugin as never)

    modal.open()
    await new Promise((resolve) => setTimeout(resolve, 0))
    document.querySelector<HTMLButtonElement>('.recipe-card-edit-button')?.click()

    const cancelButton = Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent === 'キャンセル')
    cancelButton?.click()

    expect(document.querySelector('.modal-title')?.textContent).toBe('レシピ一覧')
    expect(document.querySelector('.recipe-modal-content')).not.toBeNull()
    modal.close()
  })

  test('recipe manager deletes recipe from routine-style confirmation modal, not edit form', async () => {
    const file = new TFile()
    file.path = 'TaskChute/Recipes/A.md'
    file.basename = 'A'
    file.extension = 'md'
    const files = new Map([
      [file.path, {
        file,
        content: '---\ntaskchute_recipe: true\ntitle: "aaa"\n---\n\n- [ ] a\n',
        frontmatter: { taskchute_recipe: true, title: 'aaa' },
      }],
    ])
    const trashFile = jest.fn(async (target: TFile) => {
      files.delete(target.path)
    })
    const plugin = {
      app: {
        vault: {
          getMarkdownFiles: jest.fn(() => Array.from(files.values()).map((entry) => entry.file)),
          getAbstractFileByPath: createRecipeFolderLookup(files),
          read: jest.fn(async (target: TFile) => files.get(target.path)?.content ?? ''),
          modify: jest.fn(),
          create: jest.fn(),
        },
        metadataCache: {
          getFileCache: jest.fn((target: TFile) => ({ frontmatter: files.get(target.path)?.frontmatter ?? {} })),
        },
        fileManager: { trashFile, processFrontMatter: jest.fn() },
        workspace: { openLinkText: jest.fn() },
      },
      pathManager: {
        getRecipeFolderPath: () => 'TaskChute/Recipes',
        getTaskFolderPath: () => 'TaskChute/Task',
        ensureFolderExists: jest.fn(),
      },
    }
    const modal = new RecipeManagerModal(plugin.app as never, plugin as never)

    modal.open()
    await new Promise((resolve) => setTimeout(resolve, 0))
    document.querySelector<HTMLButtonElement>('.recipe-card-delete-button')?.click()

    // Deletion reuses the shared confirm dialog, stacked above the manager.
    const confirmModal = document.querySelector('.taskchute-confirm-modal')
    expect(confirmModal).not.toBeNull()
    expect(document.body.lastElementChild?.querySelector('.taskchute-confirm-modal')).not.toBeNull()
    expect(document.body.textContent).toContain('「aaa」を削除しますか？')
    expect(document.body.textContent).toContain('紐付いているタスクからも解除されます。')
    expect(document.body.textContent).not.toContain('自動解除されません')

    document.querySelector<HTMLButtonElement>('.taskchute-confirm-modal .form-button.danger')?.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(trashFile).toHaveBeenCalledWith(file)
    expect(document.querySelector('.routine-confirm')).toBeNull()
    modal.close()
  })

  test('recipe manager notifies caller after deleting a recipe', async () => {
    const file = new TFile()
    file.path = 'TaskChute/Recipes/A.md'
    file.basename = 'A'
    file.extension = 'md'
    const files = new Map([
      [file.path, {
        file,
        content: '---\ntaskchute_recipe: true\ntitle: "aaa"\n---\n\n- [ ] a\n',
        frontmatter: { taskchute_recipe: true, title: 'aaa' },
      }],
    ])
    const trashFile = jest.fn(async (target: TFile) => {
      files.delete(target.path)
    })
    const processFrontMatter = jest.fn()
    const onRecipesChanged = jest.fn()
    const plugin = {
      app: {
        vault: {
          getMarkdownFiles: jest.fn(() => Array.from(files.values()).map((entry) => entry.file)),
          getAbstractFileByPath: createRecipeFolderLookup(files),
          read: jest.fn(async (target: TFile) => files.get(target.path)?.content ?? ''),
          modify: jest.fn(),
          create: jest.fn(),
        },
        metadataCache: {
          getFileCache: jest.fn((target: TFile) => ({ frontmatter: files.get(target.path)?.frontmatter ?? {} })),
        },
        fileManager: { trashFile, processFrontMatter },
        workspace: { openLinkText: jest.fn() },
      },
      pathManager: {
        getRecipeFolderPath: () => 'TaskChute/Recipes',
        getTaskFolderPath: () => 'TaskChute/Task',
        ensureFolderExists: jest.fn(),
      },
    }
    const modal = new RecipeManagerModal(plugin.app as never, plugin as never, { onRecipesChanged })

    modal.open()
    await new Promise((resolve) => setTimeout(resolve, 0))
    document.querySelector<HTMLButtonElement>('.recipe-card-delete-button')?.click()
    document.querySelector<HTMLButtonElement>('.taskchute-confirm-modal .form-button.danger')?.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(trashFile).toHaveBeenCalledWith(file)
    expect(onRecipesChanged).toHaveBeenCalledTimes(1)
    modal.close()
  })

  test('recipe manager Escape on delete confirmation does not close parent modal', async () => {
    const file = new TFile()
    file.path = 'TaskChute/Recipes/A.md'
    file.basename = 'A'
    file.extension = 'md'
    const files = new Map([
      [file.path, {
        file,
        content: '---\ntaskchute_recipe: true\ntitle: "aaa"\n---\n\n- [ ] a\n',
        frontmatter: { taskchute_recipe: true, title: 'aaa' },
      }],
    ])
    const plugin = {
      app: {
        vault: {
          getMarkdownFiles: jest.fn(() => Array.from(files.values()).map((entry) => entry.file)),
          getAbstractFileByPath: createRecipeFolderLookup(files),
          read: jest.fn(async (target: TFile) => files.get(target.path)?.content ?? ''),
          modify: jest.fn(),
          create: jest.fn(),
        },
        metadataCache: {
          getFileCache: jest.fn((target: TFile) => ({ frontmatter: files.get(target.path)?.frontmatter ?? {} })),
        },
        fileManager: { trashFile: jest.fn(), processFrontMatter: jest.fn() },
        workspace: { openLinkText: jest.fn() },
      },
      pathManager: {
        getRecipeFolderPath: () => 'TaskChute/Recipes',
        getTaskFolderPath: () => 'TaskChute/Task',
        ensureFolderExists: jest.fn(),
      },
    }
    const modal = new RecipeManagerModal(plugin.app as never, plugin as never)

    modal.open()
    await new Promise((resolve) => setTimeout(resolve, 0))
    document.querySelector<HTMLButtonElement>('.recipe-card-delete-button')?.click()
    const confirmModal = document.querySelector('.taskchute-confirm-modal')
    expect(confirmModal).not.toBeNull()

    // Obsidian routes Escape to the topmost modal only, so dismissing the
    // confirmation leaves the manager open behind it.
    document.querySelector<HTMLButtonElement>('.taskchute-confirm-modal .form-button.cancel')?.click()

    expect(document.querySelector('.taskchute-confirm-modal')).toBeNull()
    expect(document.querySelector('.recipe-modal-content')).not.toBeNull()
    expect(document.querySelector('.modal-title')?.textContent).toBe('レシピ一覧')
    modal.close()
  })

  test('recipe manager closes when clicking outside the modal content', async () => {
    const file = new TFile()
    file.path = 'TaskChute/Recipes/A.md'
    file.basename = 'A'
    file.extension = 'md'
    const files = new Map([
      [file.path, {
        file,
        content: '---\ntaskchute_recipe: true\ntitle: "aaa"\n---\n\n- [ ] a\n',
        frontmatter: { taskchute_recipe: true, title: 'aaa' },
      }],
    ])
    const plugin = {
      app: {
        vault: {
          getMarkdownFiles: jest.fn(() => [file]),
          getAbstractFileByPath: createRecipeFolderLookup(files),
          read: jest.fn(async (target: TFile) => files.get(target.path)?.content ?? ''),
          modify: jest.fn(),
          create: jest.fn(),
        },
        metadataCache: {
          getFileCache: jest.fn((target: TFile) => ({ frontmatter: files.get(target.path)?.frontmatter ?? {} })),
        },
        fileManager: { trashFile: jest.fn(), processFrontMatter: jest.fn() },
        workspace: { openLinkText: jest.fn() },
      },
      pathManager: {
        getRecipeFolderPath: () => 'TaskChute/Recipes',
        getTaskFolderPath: () => 'TaskChute/Task',
        ensureFolderExists: jest.fn(),
      },
    }
    const modal = new RecipeManagerModal(plugin.app as never, plugin as never)

    modal.open()
    await new Promise((resolve) => setTimeout(resolve, 0))
    document.querySelector<HTMLElement>('.recipe-modal-content')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(document.querySelector('.recipe-modal-content')).not.toBeNull()

    document.querySelector<HTMLElement>('.modal-bg')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))

    expect(document.querySelector('.recipe-modal-content')).toBeNull()
  })
})

describe('recipe v2 accessibility and guarded editing', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    setObsidianLanguage('ja')
  })

  afterEach(() => {
    jest.restoreAllMocks()
    setObsidianLanguage('en')
  })

  test('editor exposes validation errors and focuses the first invalid field', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const editor = new RecipeEditorForm(container)
    const title = container.querySelector<HTMLInputElement>('.recipe-title-input')!
    const goal = container.querySelector<HTMLTextAreaElement>('.recipe-goal-input')!
    const error = container.querySelector<HTMLElement>('.recipe-form-error')!

    expect(editor.validate()).toBe(false)
    expect(title.getAttribute('aria-invalid')).toBe('true')
    expect(title.getAttribute('aria-describedby')).toBe(error.id)
    expect(document.activeElement).toBe(title)

    title.value = '公開準備'
    title.dispatchEvent(new Event('input', { bubbles: true }))
    expect(editor.validate()).toBe(false)
    expect(title.hasAttribute('aria-invalid')).toBe(false)
    expect(goal.getAttribute('aria-invalid')).toBe('true')
    expect(goal.getAttribute('aria-describedby')).toBe(error.id)
    expect(document.activeElement).toBe(goal)
  })

  test('editor reorders a checklist with Alt+Arrow and preserves item ids', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const editor = new RecipeEditorForm(container, {
      title: '公開準備',
      steps: [
        { id: 'step-a', text: '下書き' },
        { id: 'step-b', text: '公開' },
      ],
    })
    const firstHandle = container.querySelector<HTMLButtonElement>('.recipe-step-drag-handle')!

    firstHandle.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      altKey: true,
      bubbles: true,
    }))

    expect(editor.getValue().steps).toEqual([
      { id: 'step-b', text: '公開' },
      { id: 'step-a', text: '下書き' },
    ])
    expect(document.activeElement).toBe(container.querySelectorAll('.recipe-step-drag-handle')[1])
  })

  test('select modal is an accessible dialog with keyboard combobox and explicit create flow', async () => {
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    opener.focus()
    const modal = new RecipeSelectModal({} as never, {
      service: {
        loadRecipes: jest.fn(async () => [{
          path: 'TaskChute/Recipes/Publish.md',
          title: '公開準備',
          steps: [{ id: 'step-a', text: '公開する' }],
          file: {},
        }]),
      } as never,
      instance: {
        task: { path: 'TaskChute/Task/Publish.md', name: '記事を公開する' },
      } as never,
      onAssigned: jest.fn(),
    })

    modal.open()
    await new Promise((resolve) => setTimeout(resolve, 0))

    const dialog = document.querySelector<HTMLElement>('.recipe-modal-content')!
    const search = dialog.querySelector<HTMLInputElement>('.recipe-search-input')!
    expect(dialog.getAttribute('role')).toBe('dialog')
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)).not.toBeNull()
    expect(search.getAttribute('role')).toBe('combobox')

    search.value = '公'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    expect(search.getAttribute('aria-expanded')).toBe('true')
    expect(document.getElementById(search.getAttribute('aria-controls')!)?.getAttribute('role')).toBe('listbox')
    expect(search.getAttribute('aria-activedescendant')).toBeTruthy()
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(search.value).toBe('公開準備')
    expect(search.getAttribute('aria-expanded')).toBe('false')

    dialog.querySelector<HTMLButtonElement>('.recipe-select-create-new-button')?.click()
    expect(document.querySelector<HTMLInputElement>('.recipe-title-input')?.value).toBe('記事を公開する')

    modal.close()
    expect(document.activeElement).toBe(opener)
  })

  test('select modal asks before discarding a dirty create form', async () => {
    const confirm = jest.spyOn(confirmModalModule, 'showConfirmModal').mockResolvedValue(false)
    const modal = new RecipeSelectModal({} as never, {
      service: { loadRecipes: jest.fn(async () => []) } as never,
      instance: { task: { path: 'TaskChute/Task/A.md', name: 'A' } } as never,
      onAssigned: jest.fn(),
    })
    modal.open()
    await new Promise((resolve) => setTimeout(resolve, 0))
    document.querySelector<HTMLButtonElement>('.recipe-empty-create-button')?.click()
    const goal = document.querySelector<HTMLTextAreaElement>('.recipe-goal-input')!
    goal.value = '完了できる'
    goal.dispatchEvent(new Event('input', { bubbles: true }))

    document.querySelector<HTMLElement>('.modal .modal-close-button')?.click()
    await Promise.resolve()
    expect(confirm).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ destructive: true }))
    expect(document.querySelector('.recipe-modal-content')).not.toBeNull()

    confirm.mockResolvedValue(true)
    document.querySelector<HTMLElement>('.modal .modal-close-button')?.click()
    await Promise.resolve()
    await Promise.resolve()
    expect(document.querySelector('.recipe-modal-content')).toBeNull()
  })

  test('manager modal guards backdrop dismissal while its editor is dirty', async () => {
    const confirm = jest.spyOn(confirmModalModule, 'showConfirmModal').mockResolvedValue(false)
    const plugin = {
      app: {
        vault: {
          getMarkdownFiles: jest.fn(() => []),
          getAbstractFileByPath: jest.fn(),
          read: jest.fn(),
          modify: jest.fn(),
          create: jest.fn(),
        },
        metadataCache: { getFileCache: jest.fn() },
        fileManager: { trashFile: jest.fn(), processFrontMatter: jest.fn() },
        workspace: { openLinkText: jest.fn() },
      },
      pathManager: {
        getRecipeFolderPath: () => 'TaskChute/Recipes',
        getTaskFolderPath: () => 'TaskChute/Task',
        ensureFolderExists: jest.fn(),
      },
    }
    const modal = new RecipeManagerModal(plugin.app as never, plugin as never)
    modal.open()
    await new Promise((resolve) => setTimeout(resolve, 0))
    document.querySelector<HTMLButtonElement>('.recipe-empty-create-button')?.click()
    const goal = document.querySelector<HTMLTextAreaElement>('.recipe-goal-input')!
    goal.value = '公開済み'
    goal.dispatchEvent(new Event('input', { bubbles: true }))

    // Obsidian's backdrop is `.modal-bg`; clicking it routes through close().
    const overlay = document.querySelector<HTMLElement>('.modal-bg')!
    overlay.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await Promise.resolve()
    expect(confirm).toHaveBeenCalled()
    expect(document.querySelector('.recipe-modal-content')).not.toBeNull()

    confirm.mockResolvedValue(true)
    overlay.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await Promise.resolve()
    await Promise.resolve()
    expect(document.querySelector('.recipe-modal-content')).toBeNull()
  })

  test('run popover links its anchor, supports keyboard reorder, and restores focus on Escape', async () => {
    const anchor = document.createElement('button')
    document.body.appendChild(anchor)
    anchor.focus()
    const setProgress = jest.fn()
    const popover = new RecipeRunPopover({
      service: {
        loadRecipe: jest.fn(async () => ({
          path: 'TaskChute/Recipes/A.md',
          title: '公開準備',
          file: {},
          steps: [
            { id: 'step-a', text: '下書き' },
            { id: 'step-b', text: '公開' },
          ],
          qualityChecks: [{ id: 'quality-a', text: 'リンク確認' }],
        })),
      } as never,
      getDateKey: () => '2026-07-17',
      getProgress: () => ({
        recipePath: 'TaskChute/Recipes/A.md',
        checkedStepIds: [],
        checkedQualityCheckIds: [],
        qualityChecksUpdatedAt: 17,
        updatedAt: 17,
      }),
      setProgress,
      openRecipeEditor: jest.fn(),
      onProgressChanged: jest.fn(),
    })

    await popover.show({
      instanceId: 'instance-a',
      task: { path: 'TaskChute/Task/A.md', recipePath: 'TaskChute/Recipes/A.md' },
    } as never, anchor)

    const dialog = document.querySelector<HTMLElement>('.recipe-run-popover')!
    expect(dialog.getAttribute('role')).toBe('dialog')
    expect(anchor.getAttribute('aria-expanded')).toBe('true')
    expect(anchor.getAttribute('aria-controls')).toBe(dialog.id)
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)).not.toBeNull()

    dialog.querySelector<HTMLButtonElement>('.recipe-run-section--steps .recipe-step-drag-handle')
      ?.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'ArrowDown',
        altKey: true,
        bubbles: true,
      }))
    expect(setProgress).toHaveBeenCalledWith(
      'instance-a::TaskChute/Recipes/A.md',
      expect.objectContaining({
        stepOrder: ['step-b', 'step-a'],
        stepsUpdatedAt: expect.any(Number),
        qualityChecksUpdatedAt: 17,
      }),
      '2026-07-17',
    )

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(document.querySelector('.recipe-run-popover')).toBeNull()
    expect(anchor.getAttribute('aria-expanded')).toBe('false')
    expect(anchor.hasAttribute('aria-controls')).toBe(false)
    expect(document.activeElement).toBe(anchor)
  })
})
