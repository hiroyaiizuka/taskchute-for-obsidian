/**
 * TaskCreationController AI task mode (U3):
 *   - a human/AI task-type selector appears near the top of the add-task
 *     modal ONLY while the AI Task feature is enabled on desktop
 *   - AI mode reveals (in reference order) the main-agent card grid
 *     (Claude Code default / Codex), the prompt textarea with a live
 *     command preview, a start-time input, and an advanced block
 *     (execution mode, AI model, reasoning mode/budget, working directory)
 *   - the preview mirrors the interactive terminal argv: binary + args +
 *     quoted prompt head
 *   - submitting in AI mode hands an aiTask payload to
 *     TaskCreationService.createTaskFile; human mode stays byte-identical
 *   - reuse/copy radios and autocomplete selection keep working in AI mode
 */
import type { AiTaskHost } from '@/features/ai-task/types'
import { Notice, TFile } from 'obsidian'
import {
  formatAiTaskAmbientDateKey,
  getSharedAiTaskAmbientScheduleStateStore,
  resolveAiTaskAmbientIdentity,
} from '@/features/ai-task/services/AiTaskAmbientScheduleStateStore'
import TaskCreationController, {
  TaskCreationControllerHost,
} from '@/ui/task/TaskCreationController'
import type {
  TaskInstance,
  TaskNameValidator,
  TaskChutePluginLike,
} from '@/types'
import type { App } from 'obsidian'
import { en } from '@/i18n/locales/en'
import { ja } from '@/i18n/locales/ja'
import type { Recipe } from '@/features/recipe/types'
import { createFakeLicenseManager } from '@tests/features/license/fakeLicenseManager'

jest.mock('obsidian', () => {
  const Actual = jest.requireActual('obsidian')
  return {
    ...Actual,
    Notice: jest.fn(),
    TFile: class MockTFile {},
    // Mutable object: single tests flip isDesktop to simulate mobile; the
    // controller reads Platform?.isDesktop at call time.
    Platform: { isDesktop: true, isMobile: false },
  }
})

// The controller sees the same mocked object reference.
const mockPlatformState = (require('obsidian') as {
  Platform: { isDesktop: boolean; isMobile: boolean }
}).Platform

jest.mock('@/ui/components/TaskNameAutocomplete', () => ({
  TaskNameAutocomplete: jest.fn().mockImplementation(() => ({
    initialize: jest.fn().mockResolvedValue(undefined),
    destroy: jest.fn(),
    isSuggestionsVisible: jest.fn(() => false),
    hasActiveSelection: jest.fn(() => false),
  })),
}))

const validator: TaskNameValidator = {
  INVALID_CHARS_PATTERN: /[\\/:]/g,
  validate: (name: string) => {
    const invalidChars = name.match(/[\\/:]/g) ?? []
    return {
      isValid: invalidChars.length === 0 && name.trim().length > 0,
      invalidChars,
    }
  },
  getErrorMessage: (chars: string[]) => `Invalid: ${chars.join(',')}`,
}

interface CreateHostOptions {
  defaultWorkingDirectory?: string
  workingDirectoryCandidates?: string[]
  storedWorkingDirectories?: string[]
  selectDirectory?: (defaultPath?: string) => Promise<string | null>
  recipes?: Recipe[]
  /** Defaults to an active license; set false to stage an unlicensed vault. */
  licensed?: boolean
  /** Defaults to a live runtime; set false to stage a vault without one. */
  aiTaskManager?: boolean
}

function createHost(
  settings: Partial<TaskChutePluginLike['settings']> = {},
  options: CreateHostOptions = {},
) {
  const createdFile = new (TFile)()
  createdFile.path = 'TASKS/New Task.md'

  const taskCreationService = {
    createTaskFile: jest.fn().mockResolvedValue(createdFile),
  }
  const taskReuseService = {
    reuseTaskAtDate: jest.fn().mockResolvedValue({
      file: new (TFile)(),
      instanceId: 'reuse-instance-1',
    }),
  }
  const aiTaskEditService = {
    load: jest.fn().mockResolvedValue(null),
    save: jest.fn().mockResolvedValue(undefined),
    loadForTypeChange: jest.fn(),
    convertToHuman: jest.fn().mockResolvedValue(undefined),
  }

  const saveLocalStorage = jest.fn()
  const loadLocalStorage = jest.fn((key: string) =>
    key === 'taskchute-plus.ai-task-working-directory-history'
      ? options.storedWorkingDirectories ?? []
      : null,
  )
  const pluginStub: TaskChutePluginLike = {
    app: {
      loadLocalStorage,
      saveLocalStorage,
      vault: {
        adapter: {
          getBasePath: () => options.defaultWorkingDirectory ?? '',
        },
      },
    } as unknown as App,
    settings: {
      useOrderBasedSort: true,
      slotKeys: {},
      aiTaskEnabled: true,
      ...settings,
    },
    pathManager: {
      getTaskFolderPath: () => 'TASKS',
      getProjectFolderPath: () => 'PROJECTS',
      getLogDataPath: () => 'LOGS',
      getReviewDataPath: () => 'REVIEWS',
      ensureFolderExists: jest.fn(),
      getLogYearPath: jest.fn(),
      ensureYearFolder: jest.fn(),
      validatePath: jest.fn(() => ({ valid: true })),
      getAiLogsPath: () => 'TaskChute/AI/Logs',
      getAiLogsMonthPath: (yearMonth: string) => `TaskChute/AI/Logs/${yearMonth}`,
    },
    licenseManager: createFakeLicenseManager(options.licensed !== false),
    aiTaskManager: options.aiTaskManager === false ? undefined : { getModelCatalog: () => undefined },
    routineAliasService: { loadAliases: jest.fn() },
    dayStateService: {
      loadDay: jest.fn(),
      saveDay: jest.fn(),
      mergeDayState: jest.fn(),
      clearCache: jest.fn(),
      getDateFromKey: jest.fn(),
    },
    saveSettings: jest.fn(),
    manifest: { id: 'taskchute-plus' },
  } as unknown as TaskChutePluginLike

  const host: TaskCreationControllerHost = {
    tv: (_key, fallback, vars) => {
      if (!vars) return fallback
      return Object.entries(vars).reduce(
        (acc, [name, value]) => acc.replace(`{${name}}`, String(value)),
        fallback,
      )
    },
    getTaskNameValidator: () => validator,
    taskCreationService:
      taskCreationService as unknown as TaskCreationControllerHost['taskCreationService'],
    aiTaskEditService:
      aiTaskEditService as unknown as TaskCreationControllerHost['aiTaskEditService'],
    taskReuseService:
      taskReuseService as unknown as TaskCreationControllerHost['taskReuseService'],
    registerAutocompleteCleanup: jest.fn(),
    reloadTasksAndRestore: jest.fn().mockResolvedValue(undefined),
    getCurrentDateString: () => '2025-10-09',
    app: {
      metadataCache: {
        getFileCache: jest.fn(() => ({ frontmatter: {} })),
      },
    } as unknown as TaskCreationControllerHost['app'],
    plugin: pluginStub,
    getAiTaskDefaultWorkingDirectory: () =>
      options.defaultWorkingDirectory ?? '',
    getAiTaskWorkingDirectoryCandidates: () =>
      options.workingDirectoryCandidates ?? [],
    selectAiTaskDirectory: options.selectDirectory,
    hasInstanceForPathToday: jest.fn(() => false),
    duplicateInstanceForPath: jest.fn().mockResolvedValue(null),
    invalidateDayStateCache: jest.fn(),
    findDeletedTaskRestoreCandidate: jest.fn(() => null),
    restoreDeletedTaskCandidate: jest.fn().mockResolvedValue(true),
    ...(options.recipes
      ? {
          recipeService: {
            loadRecipes: jest.fn(async () => options.recipes ?? []),
          } as unknown as TaskCreationControllerHost['recipeService'],
        }
      : {}),
  }

  return {
    host,
    taskCreationService,
    aiTaskEditService,
    taskReuseService,
    loadLocalStorage,
    saveLocalStorage,
  }
}

function makeRecipe(path = 'TaskChute/Recipes/Publish.md'): Recipe {
  return {
    path,
    title: 'Publish',
    schemaVersion: 2,
    goal: 'A public URL exists',
    steps: [{ id: 'step-1', text: 'Publish the article' }],
    qualityChecks: [{ id: 'quality-1', text: 'Open the URL' }],
    constraints: [{ id: 'constraint-1', text: 'Do not expose secrets' }],
    file: new TFile(),
  }
}

async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await Promise.resolve()
}

/** The recipe row's search box; empty while no recipe is picked. */
function recipeRowName(modal: HTMLElement): string | null {
  return modal.querySelector<HTMLInputElement>('.ai-task-link-row--recipe .ai-task-link-row__input')?.value ?? null
}

/** Plan C: press the recipe row, then pick from the search window that opens. */
async function pickRecipe(modal: HTMLElement, path: string): Promise<void> {
  const input = modal.querySelector<HTMLInputElement>('.ai-task-link-row--recipe .ai-task-link-row__input')
  if (!input) throw new Error('recipe row missing')
  input.focus()
  await tick()
  await tick()
  const item = document.querySelector<HTMLElement>(`.suggestion-item[data-id="${path}"]`)
  if (!item) throw new Error('recipe candidate missing')
  item.click()
}

function openModal(host: TaskCreationControllerHost): HTMLElement {
  const controller = new TaskCreationController(host)
  controller.showAddTaskModal()
  const modal = document.querySelector<HTMLElement>('.modal-container')
  if (!modal) throw new Error('modal did not open')
  return modal
}

async function openEditModal(
  host: TaskCreationControllerHost,
  inst: TaskInstance,
): Promise<HTMLElement> {
  const controller = new TaskCreationController(host)
  await controller.showEditAiTaskModal(inst)
  const modal = document.querySelector<HTMLElement>('.modal-container')
  if (!modal) throw new Error('edit modal did not open')
  return modal
}

function createAiTaskInstance(file: TFile): TaskInstance {
  return {
    task: {
      file,
      frontmatter: { ai_task: true, ai_task_host: 'codex' },
      path: file.path,
      name: 'Existing AI task',
      displayTitle: 'Existing AI task',
      isRoutine: true,
    },
    instanceId: 'existing-ai-instance',
    state: 'idle',
    slotKey: '8:00-12:00',
  }
}

function existingCodexEditValue(file: TFile) {
  return {
    file,
    taskName: 'Existing AI task',
    host: 'codex' as const,
    args: [
      '--ask-for-approval',
      'never',
      '--sandbox',
      'workspace-write',
      '--model=gpt-5.6-sol',
      '--config',
      'model_reasoning_effort="max"',
      '--future-flag',
      'future-value',
    ],
    cwd: '/Users/me/existing-project',
    prompt: 'Review the existing project',
    scheduledTime: '08:45',
  }
}

function typeButton(modal: HTMLElement, type: 'human' | 'ai'): HTMLButtonElement {
  const button = modal.querySelector<HTMLButtonElement>(
    `.task-type-option[data-task-type="${type}"]`,
  )
  if (!button) throw new Error(`type button ${type} missing`)
  return button
}

function agentCard(modal: HTMLElement, hostId: AiTaskHost): HTMLButtonElement {
  const card = modal.querySelector<HTMLButtonElement>(
    `.ai-task-agent-card[data-ai-host="${hostId}"]`,
  )
  if (!card) throw new Error(`agent card ${hostId} missing`)
  return card
}

function previewCode(modal: HTMLElement): string {
  return (
    modal.querySelector<HTMLElement>('.ai-task-command-preview code')?.textContent ??
    ''
  )
}

function setPrompt(modal: HTMLElement, value: string): void {
  const textarea = modal.querySelector<HTMLTextAreaElement>('.ai-task-prompt-input')
  if (!textarea) throw new Error('prompt textarea missing')
  textarea.value = value
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
}

function modelOptionValues(modal: HTMLElement): string[] {
  return Array.from(
    modal.querySelectorAll<HTMLElement>('.ai-model-select__option'),
  ).map((option) => option.dataset.modelId ?? '')
}

function setModel(modal: HTMLElement, value: string): void {
  const trigger = modal.querySelector<HTMLButtonElement>('.ai-task-model-select')
  if (!trigger) throw new Error('model picker missing')
  trigger.click()
  const option = Array.from(
    modal.querySelectorAll<HTMLButtonElement>('.ai-model-select__option'),
  ).find((candidate) => candidate.dataset.modelId === value)
  if (!option) throw new Error(`model ${value} is not offered`)
  option.click()
}

function selectReasoningMode(
  modal: HTMLElement,
  value: 'automatic' | 'specified' | 'ultra',
): void {
  const select = modal.querySelector<HTMLSelectElement>('.ai-task-reasoning-mode')
  if (!select) throw new Error('reasoning mode select missing')
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

function selectReasoningBudget(modal: HTMLElement, value: string): void {
  const select = modal.querySelector<HTMLSelectElement>('.ai-task-reasoning-budget')
  if (!select) throw new Error('reasoning budget select missing')
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

function selectExecMode(modal: HTMLElement, value: string): void {
  const select = modal.querySelector<HTMLSelectElement>('.ai-task-exec-mode')
  if (!select) throw new Error('exec mode select missing')
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

async function submit(modal: HTMLElement): Promise<void> {
  const form = modal.querySelector('form') as HTMLFormElement
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await new Promise((resolve) => setTimeout(resolve, 0))
  await Promise.resolve()
}

beforeEach(() => {
  document.body.replaceChildren()
})

describe('AI task edit modal', () => {
  test('preserves an unchanged recipe assignment with the undefined tri-state', async () => {
    const recipe = makeRecipe()
    const { host, aiTaskEditService } = createHost(
      { recipeFeatureEnabled: true },
      { recipes: [recipe] },
    )
    const file = new TFile()
    file.path = 'TASKS/Existing AI task.md'
    const inst = createAiTaskInstance(file)
    aiTaskEditService.load.mockResolvedValue({
      ...existingCodexEditValue(file),
      recipePath: recipe.path,
    })

    const modal = await openEditModal(host, inst)
    await tick()
    expect(recipeRowName(modal)).toBe('Publish')

    await submit(modal)

    const savedOptions = aiTaskEditService.save.mock.calls[0]?.[2]
    expect(savedOptions).toBeDefined()
    expect(savedOptions).not.toHaveProperty('recipePath')
  })

  test('preserves an unchanged empty recipe assignment with the undefined tri-state', async () => {
    const { host, aiTaskEditService } = createHost(
      { recipeFeatureEnabled: true },
      { recipes: [makeRecipe()] },
    )
    const file = new TFile()
    file.path = 'TASKS/Existing AI task.md'
    const inst = createAiTaskInstance(file)
    aiTaskEditService.load.mockResolvedValue(existingCodexEditValue(file))

    const modal = await openEditModal(host, inst)
    await tick()
    expect(recipeRowName(modal)).toBe('')

    await submit(modal)

    const savedOptions = aiTaskEditService.save.mock.calls[0]?.[2]
    expect(savedOptions).toBeDefined()
    expect(savedOptions).not.toHaveProperty('recipePath')
  })

  test('loads the assigned recipe and allows an explicit unlink', async () => {
    const recipe = makeRecipe()
    const { host, aiTaskEditService } = createHost(
      { recipeFeatureEnabled: true },
      { recipes: [recipe] },
    )
    const file = new TFile()
    file.path = 'TASKS/Existing AI task.md'
    const inst = createAiTaskInstance(file)
    aiTaskEditService.load.mockResolvedValue({
      ...existingCodexEditValue(file),
      recipePath: recipe.path,
    })

    const modal = await openEditModal(host, inst)
    await tick()
    expect(recipeRowName(modal)).toBe('Publish')
    modal.querySelector<HTMLElement>('.ai-task-link-row--recipe .ai-task-link-row__clear')?.click()
    expect(recipeRowName(modal)).toBe('')

    await submit(modal)

    expect(aiTaskEditService.save).toHaveBeenCalledWith(
      file,
      '08:45',
      expect.objectContaining({ recipePath: null }),
    )
  })

  test('an existing task without execution-mode arguments shows manual and saves unchanged', async () => {
    const { host, aiTaskEditService } = createHost()
    const file = new TFile()
    file.path = 'TASKS/Existing AI task.md'
    aiTaskEditService.load.mockResolvedValue({
      file, taskName: 'Existing AI task', host: 'claude' as const, args: ['--model=claude-fable-5'], prompt: 'Review',
    })
    const modal = await openEditModal(host, createAiTaskInstance(file))

    expect(modal.querySelector<HTMLSelectElement>('.ai-task-exec-mode')?.value).toBe('manual')
    await submit(modal)

    // Not rewritten to `--permission-mode manual` (nor to auto): what it may do stays as it was.
    expect(aiTaskEditService.save).toHaveBeenCalledWith(
      file,
      undefined,
      expect.objectContaining({ args: ['--model=claude-fable-5'] }),
    )
  })

  test("an existing task's model the list does not have stays selected and is kept", async () => {
    const { host, aiTaskEditService } = createHost()
    const file = new TFile()
    file.path = 'TASKS/Existing AI task.md'
    aiTaskEditService.load.mockResolvedValue({
      file,
      taskName: 'Existing AI task',
      host: 'claude' as const,
      args: ['--model=groq/llama-3.3-70b:versatile_x', '--effort=high'],
      prompt: 'Review',
    })
    const modal = await openEditModal(host, createAiTaskInstance(file))

    expect(modal.querySelector('.ai-model-select__trigger-label')?.textContent).toBe(
      'groq/llama-3.3-70b:versatile_x',
    )
    // Not promised Ultracode, but its effort stays.
    expect(
      Array.from(modal.querySelectorAll<HTMLOptionElement>('.ai-task-reasoning-mode option'), (option) => option.value),
    ).toEqual(['automatic', 'specified'])
    await submit(modal)
    expect(aiTaskEditService.save).toHaveBeenCalledWith(
      file,
      undefined,
      expect.objectContaining({ args: ['--model=groq/llama-3.3-70b:versatile_x', '--effort=high'] }),
    )
  })

  test("changing an older task's execution mode writes the new mode's arguments", async () => {
    const { host, aiTaskEditService } = createHost()
    const file = new TFile()
    file.path = 'TASKS/Existing AI task.md'
    aiTaskEditService.load.mockResolvedValue(existingCodexEditValue(file))
    const modal = await openEditModal(host, createAiTaskInstance(file))

    selectExecMode(modal, 'skip-permissions')
    selectExecMode(modal, 'auto')
    await submit(modal)

    const saved = aiTaskEditService.save.mock.calls[0]?.[2] as { args: string[] }
    expect(saved.args[0]).toBe('--approve-for-me')
    expect(saved.args).not.toContain('--ask-for-approval')
    expect(saved.args).toContain('--future-flag')
  })

  test('loads an existing Codex task into the shared controls without exposing task type', async () => {
    const { host, aiTaskEditService } = createHost()
    const file = new TFile()
    file.path = 'TASKS/Existing AI task.md'
    const inst = createAiTaskInstance(file)
    aiTaskEditService.load.mockResolvedValue(existingCodexEditValue(file))

    const modal = await openEditModal(host, inst)

    expect(aiTaskEditService.load).toHaveBeenCalledWith(
      file,
      inst.task.frontmatter,
      'Existing AI task',
    )
    const nameInput = modal.querySelector<HTMLInputElement>(
      '.task-name-input--readonly',
    )
    expect(nameInput?.value).toBe('Existing AI task')
    expect(nameInput?.readOnly).toBe(true)
    expect(modal.querySelector('.task-type-group')?.classList.contains('hidden')).toBe(true)
    expect(modal.querySelector('.ai-task-section')?.classList.contains('hidden')).toBe(false)
    expect(agentCard(modal, 'codex').classList.contains('is-selected')).toBe(true)
    expect(
      modal.querySelector<HTMLSelectElement>('.ai-task-exec-mode')?.value,
    ).toBe('auto')
    expect(
      modal.querySelector<HTMLButtonElement>('.ai-task-model-select')?.textContent,
    ).toContain('GPT-5.6 Sol')
    expect(
      modal.querySelector<HTMLSelectElement>('.ai-task-reasoning-mode')?.value,
    ).toBe('specified')
    expect(
      modal.querySelector<HTMLSelectElement>('.ai-task-reasoning-budget')?.value,
    ).toBe('max')
    expect(
      modal.querySelector('.ai-task-reasoning-budget-field')?.classList.contains('hidden'),
    ).toBe(false)
    expect(
      modal.querySelector<HTMLInputElement>('.ai-task-cwd-input')?.value,
    ).toBe('/Users/me/existing-project')
    expect(
      modal.querySelector<HTMLTextAreaElement>('.ai-task-prompt-input')?.value,
    ).toBe('Review the existing project')
    expect(
      modal.querySelector<HTMLInputElement>('.ai-task-scheduled-time')?.value,
    ).toBe('08:45')
    expect(previewCode(modal)).toBe(
      'codex --ask-for-approval never --sandbox workspace-write ' +
        '--model=gpt-5.6-sol --config model_reasoning_effort="max" ' +
        '--future-flag future-value -- "Review the existing project"',
    )
  })

  test('saves edited settings without creating a task and retains unknown arguments', async () => {
    const {
      host,
      aiTaskEditService,
      taskCreationService,
    } = createHost()
    const file = new TFile()
    file.path = 'TASKS/Existing AI task.md'
    const inst = createAiTaskInstance(file)
    aiTaskEditService.load.mockResolvedValue(existingCodexEditValue(file))
    const modal = await openEditModal(host, inst)

    setPrompt(modal, 'Updated review prompt')
    selectReasoningBudget(modal, 'high')
    const cwd = modal.querySelector<HTMLInputElement>('.ai-task-cwd-input')
    if (!cwd) throw new Error('working directory input missing')
    cwd.value = '/Users/me/updated-project'
    cwd.dispatchEvent(new Event('input', { bubbles: true }))
    const scheduled = modal.querySelector<HTMLInputElement>(
      '.ai-task-scheduled-time',
    )
    if (!scheduled) throw new Error('scheduled time input missing')
    scheduled.value = '09:15'

    await submit(modal)

    expect(taskCreationService.createTaskFile).not.toHaveBeenCalled()
    expect(aiTaskEditService.save).toHaveBeenCalledWith(
      file,
      '09:15',
      {
        host: 'codex',
        args: [
          '--ask-for-approval',
          'never',
          '--sandbox',
          'workspace-write',
          '--model=gpt-5.6-sol',
          '--config',
          'model_reasoning_effort="high"',
          '--future-flag',
          'future-value',
        ],
        cwd: '/Users/me/updated-project',
        prompt: 'Updated review prompt',
      },
    )
    expect(host.reloadTasksAndRestore).toHaveBeenCalledWith({
      runBoundaryCheck: true,
    })
    expect(document.querySelector('.modal-container')).toBeNull()
  })

  test('keeps the edit modal open when saving fails', async () => {
    const {
      host,
      aiTaskEditService,
      taskCreationService,
    } = createHost()
    const file = new TFile()
    file.path = 'TASKS/Existing AI task.md'
    const inst = createAiTaskInstance(file)
    aiTaskEditService.load.mockResolvedValue(existingCodexEditValue(file))
    aiTaskEditService.save.mockRejectedValue(new Error('save failed'))
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const modal = await openEditModal(host, inst)

    try {
      await submit(modal)

      expect(taskCreationService.createTaskFile).not.toHaveBeenCalled()
      expect(aiTaskEditService.save).toHaveBeenCalledTimes(1)
      expect(host.reloadTasksAndRestore).not.toHaveBeenCalled()
      expect(document.body.contains(modal)).toBe(true)
      expect(
        modal.querySelector<HTMLButtonElement>('.form-button.create')?.disabled,
      ).toBe(false)
    } finally {
      consoleError.mockRestore()
    }
  })
})

describe('task-type selector gating', () => {
  test('renders the human/AI selector when the AI feature is enabled on desktop', () => {
    const { host } = createHost()
    const modal = openModal(host)

    const group = modal.querySelector('.task-type-group')
    expect(group).not.toBeNull()
    expect(typeButton(modal, 'human').classList.contains('is-selected')).toBe(true)
    expect(typeButton(modal, 'ai').classList.contains('is-selected')).toBe(false)
    // The AI section exists but stays hidden while human mode is selected.
    const section = modal.querySelector('.ai-task-section')
    expect(section).not.toBeNull()
    expect(section?.classList.contains('hidden')).toBe(true)
  })

  test('renders no selector and no AI section when the feature is disabled', () => {
    const { host } = createHost({ aiTaskEnabled: false })
    const modal = openModal(host)

    expect(modal.querySelector('.task-type-group')).toBeNull()
    expect(modal.querySelector('.ai-task-section')).toBeNull()
  })

  test('renders no selector on non-desktop platforms even when enabled', () => {
    mockPlatformState.isDesktop = false
    mockPlatformState.isMobile = true
    try {
      const { host } = createHost()
      const modal = openModal(host)
      expect(modal.querySelector('.task-type-group')).toBeNull()
      expect(modal.querySelector('.ai-task-section')).toBeNull()
    } finally {
      mockPlatformState.isDesktop = true
      mockPlatformState.isMobile = false
    }
  })

  /**
   * Regression: this gate used to read the settings flag and the platform but
   * not the license, unlike every other AI surface. A vault that carried
   * `aiTaskEnabled: true` from a licensed machine — via sync, or because the
   * license later lapsed — kept offering an AI mode it could not run.
   */
  test('offers no AI mode without an active license, even when enabled on desktop', () => {
    const { host } = createHost({ aiTaskEnabled: true }, { licensed: false })
    const modal = openModal(host)

    // LEV-432: the choice is shown, locked; picking it explains Pro instead of
    // switching, and no AI section (or runtime) ever appears.
    expect(modal.querySelector('.task-type-group--locked')).not.toBeNull()
    expect(modal.querySelector('.ai-task-section')).toBeNull()
    const ai = modal.querySelector<HTMLButtonElement>('.task-type-option--pro')!
    ai.click()
    expect(modal.querySelector('.taskchute-pro-upgrade')).not.toBeNull()
    expect(modal.querySelector('.ai-task-section')).toBeNull()
    expect(ai.getAttribute('aria-pressed')).toBe('false')
    ai.click()
    expect(modal.querySelector('.taskchute-pro-upgrade')).toBeNull()
  })

  test('without a license, "Human task" shows as chosen and the selector hides while reusing a note', () => {
    const { host } = createHost({ aiTaskEnabled: true }, { licensed: false })
    const modal = openModal(host)
    const locked = modal.querySelector<HTMLElement>('.task-type-group--locked')!
    expect(locked.querySelector('[data-task-type="human"]')!.classList.contains('is-selected')).toBe(true)
    expect(locked.classList.contains('hidden')).toBe(false)

    const nameInput = modal.querySelector('input.form-input') as HTMLInputElement
    nameInput.value = 'Existing Task'
    nameInput.dispatchEvent(
      new CustomEvent('autocomplete-selected', {
        detail: {
          value: 'Existing Task',
          suggestion: { type: 'task', name: 'Existing Task', path: 'TaskChute/Task/existing.md' },
        },
      }),
    )
    expect(locked.classList.contains('hidden')).toBe(true)
  })

  test('with a license, the locked selector never shows', () => {
    const { host } = createHost({ aiTaskEnabled: true }, { licensed: true })
    const modal = openModal(host)
    expect(modal.querySelector('.task-type-group--locked')).toBeNull()
  })

  test('renders no selector while no AI runtime exists', () => {
    const { host } = createHost({ aiTaskEnabled: true }, { aiTaskManager: false })
    const modal = openModal(host)

    expect(modal.querySelector('.task-type-group')).toBeNull()
    expect(modal.querySelector('.ai-task-section')).toBeNull()
  })
})

describe('AI mode UI', () => {
  test('picks a recipe from the recipe row and submits the Recipe v2 link', async () => {
    const recipe = makeRecipe()
    const { host, taskCreationService } = createHost(
      { recipeFeatureEnabled: true },
      { recipes: [recipe] },
    )
    const modal = openModal(host)
    ;(modal.querySelector('input.form-input') as HTMLInputElement).value =
      'AI Publish'
    typeButton(modal, 'ai').click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    // No dropdown, no "review recipe" fold and no notice under it any more (plan C).
    expect(modal.querySelector('select.ai-task-recipe-select')).toBeNull()
    expect(modal.textContent).not.toContain("don't include secrets")
    expect(recipeRowName(modal)).toBe('')

    // Focusing the box lists every recipe in Obsidian's dropdown, not a second modal.
    const input = modal.querySelector<HTMLInputElement>('.ai-task-link-row--recipe .ai-task-link-row__input')!
    input.focus()
    await tick()
    await tick()
    expect(document.querySelector('.suggestion-item[data-id]')?.textContent).toContain('Publish')
    // Lined up with the search box: Obsidian's dropdown gets the box's width.
    const dropdown = document.querySelector<HTMLElement>('.suggestion-container')
    expect(dropdown?.classList.contains('ai-task-link-suggest')).toBe(true)
    expect(dropdown?.style.width).toMatch(/^\d+px$/)
    expect(document.querySelectorAll('.modal')).toHaveLength(1)

    // Closing the dialog (Escape, a click outside) closes only the dropdown.
    document.querySelector<HTMLElement>('.modal-bg')?.click()
    expect(document.querySelector('.suggestion-container')).toBeNull()
    expect(modal.isConnected).toBe(true)

    // Typed text that matches nothing says so; × empties the box.
    input.value = 'zzz'
    input.dispatchEvent(new Event('input'))
    await tick()
    await tick()
    expect(document.querySelector('.suggestion-item')?.textContent).toBe('Nothing by that name')
    modal.querySelector<HTMLElement>('.ai-task-link-row--recipe .ai-task-link-row__clear')?.click()
    expect(input.value).toBe('')

    await pickRecipe(modal, recipe.path)
    expect(recipeRowName(modal)).toBe('Publish')
    // Only the name: no steps count, no contents fold.
    expect(modal.querySelector('.ai-task-link--recipe')?.textContent).not.toContain('A public URL exists')

    await submit(modal)

    expect(taskCreationService.createTaskFile).toHaveBeenCalledWith(
      'AI Publish',
      '2025-10-09',
      undefined,
      expect.objectContaining({
        aiTask: expect.objectContaining({ recipePath: recipe.path }),
      }),
    )
  })

  test.each([
    ['ai', 'ai'],
    ['human', 'human'],
    [undefined, 'human'],
  ] as const)('LEV-396: from the %s list, a new task starts as a %s task', (view, expected) => {
    const { host } = createHost()
    host.getAiTaskBoardView = () => view
    const modal = openModal(host)
    expect(typeButton(modal, expected).classList.contains('is-selected')).toBe(true)
    const section = modal.querySelector('.ai-task-section') as HTMLElement
    expect(section.classList.contains('hidden')).toBe(expected !== 'ai')
  })

  test('switching to AI mode reveals the section; back to human hides it', () => {
    const { host } = createHost()
    const modal = openModal(host)
    const section = modal.querySelector('.ai-task-section') as HTMLElement

    typeButton(modal, 'ai').click()
    expect(section.classList.contains('hidden')).toBe(false)
    expect(typeButton(modal, 'ai').classList.contains('is-selected')).toBe(true)
    expect(typeButton(modal, 'human').classList.contains('is-selected')).toBe(false)

    typeButton(modal, 'human').click()
    expect(section.classList.contains('hidden')).toBe(true)
  })

  test('shows the three agent cards with Claude Code selected by default', () => {
    const { host } = createHost()
    const modal = openModal(host)
    typeButton(modal, 'ai').click()

    const cards = modal.querySelectorAll('.ai-task-agent-card')
    expect(cards).toHaveLength(4)
    expect(agentCard(modal, 'claude').classList.contains('is-selected')).toBe(true)
    expect(agentCard(modal, 'codex').classList.contains('is-selected')).toBe(false)
    expect(agentCard(modal, 'cursor').classList.contains('is-selected')).toBe(false)
    expect(agentCard(modal, 'antigravity').classList.contains('is-selected')).toBe(false)
    expect(agentCard(modal, 'claude').textContent).toContain('Claude Code')
    expect(agentCard(modal, 'codex').textContent).toContain('Codex')
    expect(agentCard(modal, 'cursor').textContent).toContain('Cursor')
  })

  test('agent cards render registered brand icons for all four agents', () => {
    const { host } = createHost()
    const modal = openModal(host)
    typeButton(modal, 'ai').click()

    for (const agentId of ['claude', 'codex', 'cursor', 'antigravity'] as const) {
      const iconContainer = agentCard(modal, agentId).querySelector('.ai-task-agent-icon')
      expect(iconContainer?.textContent).toBe('')
      expect(iconContainer?.querySelector(`[data-ai-icon="${agentId}"][data-icon="taskchute-agent-${agentId}"]`)).not.toBeNull()
    }
  })

  test('Antigravity command preview formats -i="<prompt>" safely for flag-like and equals prompts', () => {
    const { host } = createHost()
    const modal = openModal(host)
    typeButton(modal, 'ai').click()
    agentCard(modal, 'antigravity').click()

    const promptInput = modal.querySelector<HTMLTextAreaElement>('.ai-task-prompt-input')!
    const previewCode = modal.querySelector<HTMLElement>('.ai-task-command-preview code')!

    for (const [prompt, expected] of [
      ['競合リサーチを要約して', 'agy --mode auto -i="競合リサーチを要約して"'],
      ['-h', 'agy --mode auto -i="-h"'],
      ['--help', 'agy --mode auto -i="--help"'],
      ['--dangerously-skip-permissions', 'agy --mode auto -i="--dangerously-skip-permissions"'],
      ['- bullet', 'agy --mode auto -i="- bullet"'],
      ['a=b', 'agy --mode auto -i="a=b"'],
    ] as const) {
      promptInput.value = prompt
      promptInput.dispatchEvent(new Event('input'))
      expect(previewCode.textContent).toBe(expected)
    }

    // Other agents keep the `-- "<prompt>"` form even when the prompt looks like `-flag=val`.
    agentCard(modal, 'claude').click()
    promptInput.value = '-x=1'
    promptInput.dispatchEvent(new Event('input'))
    expect(previewCode.textContent).toBe('claude --permission-mode auto -- "-x=1"')
  })

  test('clicking the Codex card selects it and deselects Claude Code', () => {
    const { host } = createHost()
    const modal = openModal(host)
    typeButton(modal, 'ai').click()

    agentCard(modal, 'codex').click()

    expect(agentCard(modal, 'codex').classList.contains('is-selected')).toBe(true)
    expect(agentCard(modal, 'claude').classList.contains('is-selected')).toBe(false)
  })

  test('renders the prompt textarea (rows=4), start time, and advanced controls', () => {
    const { host } = createHost()
    const modal = openModal(host)
    typeButton(modal, 'ai').click()

    const textarea = modal.querySelector<HTMLTextAreaElement>('.ai-task-prompt-input')
    expect(textarea).not.toBeNull()
    expect(textarea?.rows).toBe(4)
    expect(textarea?.placeholder).toContain('Review this pull request')

    // Start time shows in AI mode even though the advanced-settings feature
    // flag (showTaskCreationAdvancedSettings) is off.
    expect(
      modal.querySelector<HTMLInputElement>('.ai-task-scheduled-time'),
    ).not.toBeNull()

    expect(modal.querySelector('.ai-task-advanced')).not.toBeNull()
    expect(modal.querySelector('.ai-task-exec-mode')).not.toBeNull()
    expect(modal.querySelector('.ai-task-model-select')).not.toBeNull()
    expect(modal.querySelector('.ai-task-reasoning-mode')).not.toBeNull()
    expect(modal.querySelector('.ai-task-reasoning-budget')).not.toBeNull()
    expect(modal.querySelector('.ai-task-cwd-input')).not.toBeNull()
  })

  test('offers each agent its own models, and no way to add others', () => {
    const { host } = createHost()
    const modal = openModal(host)
    typeButton(modal, 'ai').click()

    modal.querySelector<HTMLButtonElement>('.ai-task-model-select')?.click()
    expect(modelOptionValues(modal)).toEqual([
      '',
      'fable',
      'opus',
      'sonnet',
      'haiku',
    ])
    expect(modal.querySelector('.ai-model-select__add')).toBeNull()

    agentCard(modal, 'codex').click()
    modal.querySelector<HTMLButtonElement>('.ai-task-model-select')?.click()
    expect(modelOptionValues(modal)).toEqual([
      '',
      'gpt-5.6-sol',
      'gpt-5.6-terra',
      'gpt-5.6-luna',
    ])
  })

  test('shows the vault workspace, recent directories, and native Browse control', async () => {
    const selectDirectory = jest.fn(async () => '/Users/me/Projects/alpha')
    const { host } = createHost(
      {},
      {
        defaultWorkingDirectory: '/Users/me/Evergreens',
        storedWorkingDirectories: ['/Users/me/Recent'],
        workingDirectoryCandidates: ['/Users/me/Candidate'],
        selectDirectory,
      },
    )
    const modal = openModal(host)
    typeButton(modal, 'ai').click()

    const input = modal.querySelector<HTMLInputElement>('.ai-task-cwd-input')
    expect(input?.value).toBe('/Users/me/Evergreens')

    const toggle = modal.querySelector<HTMLButtonElement>(
      '.ai-working-directory-select__toggle',
    )
    toggle?.click()
    expect(
      modal.querySelector(
        '.ai-working-directory-select__option[data-path="/Users/me/Recent"]',
      ),
    ).not.toBeNull()
    expect(
      modal.querySelector(
        '.ai-working-directory-select__option[data-path="/Users/me/Candidate"]',
      ),
    ).not.toBeNull()

    modal
      .querySelector<HTMLButtonElement>('.ai-working-directory-select__browse')
      ?.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(selectDirectory).toHaveBeenCalledWith('/Users/me/Evergreens')
    expect(input?.value).toBe('/Users/me/Projects/alpha')
  })
})

describe('command preview', () => {
  test('defaults to the bare claude command and appends the quoted prompt', () => {
    const { host } = createHost()
    const modal = openModal(host)
    typeButton(modal, 'ai').click()

    expect(previewCode(modal)).toBe('claude --permission-mode auto')

    setPrompt(modal, 'Review this PR')
    expect(previewCode(modal)).toBe('claude --permission-mode auto -- "Review this PR"')
  })

  test('reflects host switches and execution-mode variants', () => {
    const { host } = createHost()
    const modal = openModal(host)
    typeButton(modal, 'ai').click()
    setPrompt(modal, 'Go')

    selectExecMode(modal, 'auto')
    expect(previewCode(modal)).toBe('claude --permission-mode auto -- "Go"')

    selectExecMode(modal, 'skip-permissions')
    expect(previewCode(modal)).toBe('claude --dangerously-skip-permissions -- "Go"')

    selectExecMode(modal, 'manual')
    expect(previewCode(modal)).toBe('claude --permission-mode manual -- "Go"')

    // Switching the host resets the mode to the default (auto) and swaps the
    // binary and the mode's arguments.
    agentCard(modal, 'codex').click()
    expect(previewCode(modal)).toBe('codex --approve-for-me -- "Go"')

    selectExecMode(modal, 'skip-permissions')
    expect(previewCode(modal)).toBe('codex --dangerously-bypass-approvals-and-sandbox -- "Go"')
    selectExecMode(modal, 'manual')
    expect(previewCode(modal)).toBe('codex -- "Go"')
  })

  test('passes the chosen model to the CLI', () => {
    const { host } = createHost()
    const modal = openModal(host)
    typeButton(modal, 'ai').click()
    setPrompt(modal, 'Go')

    setModel(modal, 'fable')

    expect(previewCode(modal)).toBe('claude --permission-mode auto --model=fable -- "Go"')
  })

  test('flattens newlines and truncates the displayed prompt head', () => {
    const { host } = createHost()
    const modal = openModal(host)
    typeButton(modal, 'ai').click()

    setPrompt(modal, 'line one\nline two')
    expect(previewCode(modal)).toBe('claude --permission-mode auto -- "line one line two"')

    const long = 'a'.repeat(60)
    setPrompt(modal, long)
    expect(previewCode(modal)).toBe(`claude --permission-mode auto -- "${'a'.repeat(40)}…"`)
  })

  test('shows the real argv separator and shell-escapes the displayed prompt', () => {
    const { host } = createHost()
    const modal = openModal(host)
    typeButton(modal, 'ai').click()

    setPrompt(modal, '--help "quoted" \\path $HOME `pwd`')

    expect(previewCode(modal)).toBe(
      'claude --permission-mode auto -- "--help \\"quoted\\" \\\\path \\$HOME \\`pwd\\`"',
    )
  })

  test('clears a host-specific model when switching agents', () => {
    const { host } = createHost()
    const modal = openModal(host)
    typeButton(modal, 'ai').click()
    setPrompt(modal, 'Go')
    setModel(modal, 'sonnet')

    agentCard(modal, 'codex').click()

    expect(
      modal.querySelector<HTMLButtonElement>('.ai-task-model-select')?.textContent,
    ).toContain('Default model')
    expect(previewCode(modal)).toBe('codex --approve-for-me -- "Go"')
  })

  test('keeps reasoning settings when the selected agent card is clicked again', () => {
    const { host } = createHost()
    const modal = openModal(host)
    typeButton(modal, 'ai').click()
    setPrompt(modal, 'Go')
    setModel(modal, 'fable')
    selectReasoningMode(modal, 'specified')
    selectReasoningBudget(modal, 'max')

    agentCard(modal, 'claude').click()

    expect(
      modal.querySelector<HTMLSelectElement>('.ai-task-reasoning-mode')?.value,
    ).toBe('specified')
    expect(
      modal.querySelector<HTMLSelectElement>('.ai-task-reasoning-budget')?.value,
    ).toBe('max')
    expect(previewCode(modal)).toBe(
      'claude --permission-mode auto --model=fable --effort=max -- "Go"',
    )
  })

  test('maps Claude and Codex reasoning budgets to their documented CLI args', () => {
    const { host } = createHost()
    const modal = openModal(host)
    typeButton(modal, 'ai').click()
    setPrompt(modal, 'Go')
    setModel(modal, 'fable')

    const budgetField = modal.querySelector('.ai-task-reasoning-budget-field')
    expect(
      modal.querySelector<HTMLSelectElement>('.ai-task-reasoning-mode')?.value,
    ).toBe('automatic')
    expect(budgetField?.classList.contains('hidden')).toBe(true)

    selectReasoningMode(modal, 'specified')
    selectReasoningBudget(modal, 'high')
    expect(budgetField?.classList.contains('hidden')).toBe(false)
    expect(previewCode(modal)).toBe(
      'claude --permission-mode auto --model=fable --effort=high -- "Go"',
    )

    selectReasoningMode(modal, 'ultra')
    expect(previewCode(modal)).toBe(
      'claude --permission-mode auto --model=fable --effort=ultracode -- "Go"',
    )

    agentCard(modal, 'codex').click()
    setModel(modal, 'gpt-5.6-terra')
    selectReasoningMode(modal, 'ultra')
    expect(previewCode(modal)).toBe(
      'codex --approve-for-me --model=gpt-5.6-terra --config model_reasoning_effort="ultra" -- "Go"',
    )
  })

  test('offers host-specific parallel modes separately from effort budgets', () => {
    const { host } = createHost()
    const modal = openModal(host)
    typeButton(modal, 'ai').click()

    const budget = modal.querySelector<HTMLSelectElement>('.ai-task-reasoning-budget')
    const values = () => Array.from(budget?.options ?? []).map((option) => option.value)
    expect(values()).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    const modes = modal.querySelector<HTMLSelectElement>('.ai-task-reasoning-mode')
    const modeValues = () => Array.from(modes?.options ?? []).map((option) => option.value)
    // Default resolves through the user's CLI configuration, so its model
    // capability is unknown until a concrete preset is selected.
    expect(modeValues()).toEqual(['automatic'])

    agentCard(modal, 'codex').click()
    expect(values()).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(modeValues()).toEqual(['automatic'])

    setModel(modal, 'gpt-5.6-sol')
    expect(modeValues()).toEqual(['automatic', 'specified', 'ultra'])
  })

  test('resets specified reasoning when switching to effort-incompatible Haiku', () => {
    const { host } = createHost()
    const modal = openModal(host)
    typeButton(modal, 'ai').click()
    setPrompt(modal, 'Go')
    setModel(modal, 'fable')
    selectReasoningMode(modal, 'specified')
    selectReasoningBudget(modal, 'high')
    expect(previewCode(modal)).toBe(
      'claude --permission-mode auto --model=fable --effort=high -- "Go"',
    )

    setModel(modal, 'haiku')

    const mode = modal.querySelector<HTMLSelectElement>('.ai-task-reasoning-mode')
    expect(Array.from(mode?.options ?? []).map((option) => option.value)).toEqual([
      'automatic',
    ])
    expect(mode?.value).toBe('automatic')
    expect(previewCode(modal)).toBe(
      'claude --permission-mode auto --model=haiku -- "Go"',
    )
  })

  test('resets Ultra when switching from Codex Terra to Luna', () => {
    const { host } = createHost()
    const modal = openModal(host)
    typeButton(modal, 'ai').click()
    agentCard(modal, 'codex').click()
    setPrompt(modal, 'Go')
    setModel(modal, 'gpt-5.6-terra')
    selectReasoningMode(modal, 'ultra')
    expect(previewCode(modal)).toContain('model_reasoning_effort="ultra"')

    setModel(modal, 'gpt-5.6-luna')

    const mode = modal.querySelector<HTMLSelectElement>('.ai-task-reasoning-mode')
    expect(Array.from(mode?.options ?? []).map((option) => option.value)).toEqual([
      'automatic',
      'specified',
    ])
    expect(mode?.value).toBe('automatic')
    expect(previewCode(modal)).toBe(
      'codex --approve-for-me --model=gpt-5.6-luna -- "Go"',
    )
  })
})

describe('AI mode submission', () => {
  test('omits the vault default cwd and records only a successfully saved custom cwd', async () => {
    const first = createHost(
      {},
      { defaultWorkingDirectory: '/Users/me/Evergreens' },
    )
    const defaultModal = openModal(first.host)
    ;(defaultModal.querySelector('input.form-input') as HTMLInputElement).value =
      'Default Workspace'
    typeButton(defaultModal, 'ai').click()

    await submit(defaultModal)

    expect(first.taskCreationService.createTaskFile).toHaveBeenCalledWith(
      'Default Workspace',
      '2025-10-09',
      undefined,
      expect.objectContaining({
        aiTask: expect.objectContaining({ cwd: undefined }),
      }),
    )
    expect(first.saveLocalStorage).not.toHaveBeenCalled()

    const second = createHost(
      {},
      { defaultWorkingDirectory: '/Users/me/Evergreens' },
    )
    const customModal = openModal(second.host)
    ;(customModal.querySelector('input.form-input') as HTMLInputElement).value =
      'Custom Workspace'
    typeButton(customModal, 'ai').click()
    const cwd = customModal.querySelector<HTMLInputElement>('.ai-task-cwd-input')!
    cwd.value = '/Users/me/Projects/custom'
    cwd.dispatchEvent(new Event('input', { bubbles: true }))

    await submit(customModal)

    expect(second.taskCreationService.createTaskFile).toHaveBeenCalledWith(
      'Custom Workspace',
      '2025-10-09',
      undefined,
      expect.objectContaining({
        aiTask: expect.objectContaining({ cwd: '/Users/me/Projects/custom' }),
      }),
    )
    expect(second.saveLocalStorage).toHaveBeenCalledWith(
      'taskchute-plus.ai-task-working-directory-history',
      ['/Users/me/Projects/custom'],
    )
    // LEV-390: chosen here, on this device: its runs are not asked about.
    expect(second.saveLocalStorage).toHaveBeenCalledWith(
      'taskchute-plus-ai-approved-folders',
      ['/Users/me/Projects/custom'],
    )
  })

  test('hands the aiTask payload (host, args, cwd, prompt) to createTaskFile', async () => {
    const { host, taskCreationService } = createHost()
    const modal = openModal(host)
    const nameInput = modal.querySelector('input.form-input') as HTMLInputElement
    nameInput.value = 'AI Review'

    typeButton(modal, 'ai').click()
    setPrompt(modal, 'Review this PR')
    selectExecMode(modal, 'auto')
    setModel(modal, 'sonnet')
    const cwd = modal.querySelector('.ai-task-cwd-input') as HTMLInputElement
    cwd.value = '/Users/me/project'
    cwd.dispatchEvent(new Event('input', { bubbles: true }))
    const scheduled = modal.querySelector(
      '.ai-task-scheduled-time',
    ) as HTMLInputElement
    scheduled.value = '09:30'
    scheduled.dispatchEvent(new Event('input', { bubbles: true }))

    await submit(modal)

    expect(taskCreationService.createTaskFile).toHaveBeenCalledWith(
      'AI Review',
      '2025-10-09',
      '09:30',
      expect.objectContaining({
        aiTask: {
          host: 'claude',
          args: ['--permission-mode', 'auto', '--model=sonnet'],
          cwd: '/Users/me/project',
          prompt: 'Review this PR',
        },
      }),
    )
    expect(document.querySelector('.modal-container')).toBeNull()
  })

  test('submits the prompt with its outer whitespace unchanged', async () => {
    const { host, taskCreationService } = createHost()
    const modal = openModal(host)
    const nameInput = modal.querySelector('input.form-input') as HTMLInputElement
    nameInput.value = 'Whitespace Prompt'
    const prompt = '\n    indented first line  \nlast line\n'

    typeButton(modal, 'ai').click()
    setPrompt(modal, prompt)
    await submit(modal)

    expect(taskCreationService.createTaskFile).toHaveBeenCalledWith(
      'Whitespace Prompt',
      '2025-10-09',
      undefined,
      expect.objectContaining({
        aiTask: expect.objectContaining({ prompt }),
      }),
    )
  })

  test('normalizes a whitespace-only prompt to an empty REPL prompt', async () => {
    const { host, taskCreationService } = createHost()
    const modal = openModal(host)
    const nameInput = modal.querySelector('input.form-input') as HTMLInputElement
    nameInput.value = 'Blank Prompt'

    typeButton(modal, 'ai').click()
    setPrompt(modal, '  \n\t  ')
    expect(previewCode(modal)).toBe('claude --permission-mode auto')
    await submit(modal)

    expect(taskCreationService.createTaskFile).toHaveBeenCalledWith(
      'Blank Prompt',
      '2025-10-09',
      undefined,
      expect.objectContaining({
        aiTask: expect.objectContaining({ prompt: '' }),
      }),
    )
  })

  test('submits codex with the default (auto) mode, no model, no cwd, empty prompt', async () => {
    const { host, taskCreationService } = createHost()
    const modal = openModal(host)
    const nameInput = modal.querySelector('input.form-input') as HTMLInputElement
    nameInput.value = 'Codex Task'

    typeButton(modal, 'ai').click()
    agentCard(modal, 'codex').click()

    await submit(modal)

    expect(taskCreationService.createTaskFile).toHaveBeenCalledWith(
      'Codex Task',
      '2025-10-09',
      undefined,
      expect.objectContaining({
        aiTask: { host: 'codex', args: ['--approve-for-me'], cwd: undefined, prompt: '' },
      }),
    )
  })

  test.each([
    {
      label: 'Claude',
      aiHost: 'claude' as const,
      model: 'fable',
      expectedArgs: ['--permission-mode', 'auto', '--model=fable', '--effort=max'],
    },
    {
      label: 'Codex',
      aiHost: 'codex' as const,
      model: 'gpt-5.6-sol',
      expectedArgs: [
        '--approve-for-me',
        '--model=gpt-5.6-sol',
        '--config',
        'model_reasoning_effort="max"',
      ],
    },
  ])(
    'submits $label Specify budget + Maximum as literal argv tokens',
    async ({ label, aiHost, model, expectedArgs }) => {
      const { host, taskCreationService } = createHost()
      const modal = openModal(host)
      const nameInput = modal.querySelector('input.form-input') as HTMLInputElement
      nameInput.value = `${label} Maximum Task`

      typeButton(modal, 'ai').click()
      if (aiHost === 'codex') agentCard(modal, 'codex').click()
      setModel(modal, model)
      selectReasoningMode(modal, 'specified')
      selectReasoningBudget(modal, 'max')

      await submit(modal)

      expect(taskCreationService.createTaskFile).toHaveBeenCalledWith(
        `${label} Maximum Task`,
        '2025-10-09',
        undefined,
        expect.objectContaining({
          aiTask: {
            host: aiHost,
            args: expectedArgs,
            cwd: undefined,
            prompt: '',
          },
        }),
      )
    },
  )

  test('submits a Codex preset and Ultra reasoning as literal argv tokens', async () => {
    const { host, taskCreationService } = createHost()
    const modal = openModal(host)
    const nameInput = modal.querySelector('input.form-input') as HTMLInputElement
    nameInput.value = 'Codex Ultra Task'

    typeButton(modal, 'ai').click()
    agentCard(modal, 'codex').click()
    setModel(modal, 'gpt-5.6-sol')
    selectReasoningMode(modal, 'ultra')

    await submit(modal)

    expect(taskCreationService.createTaskFile).toHaveBeenCalledWith(
      'Codex Ultra Task',
      '2025-10-09',
      undefined,
      expect.objectContaining({
        aiTask: {
          host: 'codex',
          args: [
            '--approve-for-me',
            '--model=gpt-5.6-sol',
            '--config',
            'model_reasoning_effort="ultra"',
          ],
          cwd: undefined,
          prompt: '',
        },
      }),
    )
  })

  test('submits Claude Ultracode using its host-specific effort value', async () => {
    const { host, taskCreationService } = createHost()
    const modal = openModal(host)
    const nameInput = modal.querySelector('input.form-input') as HTMLInputElement
    nameInput.value = 'Claude Ultracode Task'

    typeButton(modal, 'ai').click()
    setModel(modal, 'fable')
    selectReasoningMode(modal, 'ultra')
    await submit(modal)

    expect(taskCreationService.createTaskFile).toHaveBeenCalledWith(
      'Claude Ultracode Task',
      '2025-10-09',
      undefined,
      expect.objectContaining({
        aiTask: {
          host: 'claude',
          args: ['--permission-mode', 'auto', '--model=fable', '--effort=ultracode'],
          cwd: undefined,
          prompt: '',
        },
      }),
    )
  })

  test('human mode with the feature enabled submits exactly as before', async () => {
    const { host, taskCreationService } = createHost()
    const modal = openModal(host)
    const nameInput = modal.querySelector('input.form-input') as HTMLInputElement
    nameInput.value = 'Plain Task'

    await submit(modal)

    expect(taskCreationService.createTaskFile).toHaveBeenCalledWith(
      'Plain Task',
      '2025-10-09',
    )
  })

  test('switching to AI and back to human submits a plain human task', async () => {
    const { host, taskCreationService } = createHost()
    const modal = openModal(host)
    const nameInput = modal.querySelector('input.form-input') as HTMLInputElement
    nameInput.value = 'Round Trip'

    typeButton(modal, 'ai').click()
    setPrompt(modal, 'ignored')
    typeButton(modal, 'human').click()

    await submit(modal)

    expect(taskCreationService.createTaskFile).toHaveBeenCalledWith(
      'Round Trip',
      '2025-10-09',
    )
  })

  test('reuse mode ignores the AI start time and configuration entirely', async () => {
    // Carried WARNING regression: the AI section is hidden in reuse mode, so
    // none of its inputs (including the start time) may leak into the reuse.
    const { host, taskCreationService, taskReuseService } = createHost()
    const modal = openModal(host)
    const nameInput = modal.querySelector('input.form-input') as HTMLInputElement

    typeButton(modal, 'ai').click()
    setPrompt(modal, 'should be ignored')
    const scheduled = modal.querySelector('.ai-task-scheduled-time') as HTMLInputElement
    scheduled.value = '14:00'
    scheduled.dispatchEvent(new Event('input', { bubbles: true }))

    nameInput.value = 'Existing Task'
    nameInput.dispatchEvent(
      new CustomEvent('autocomplete-selected', {
        detail: {
          value: 'Existing Task',
          suggestion: {
            type: 'task',
            name: 'Existing Task',
            path: 'TaskChute/Task/existing.md',
          },
        },
      }),
    )

    await submit(modal)

    expect(taskReuseService.reuseTaskAtDate).toHaveBeenCalledWith(
      'TaskChute/Task/existing.md',
      '2025-10-09',
      undefined,
    )
    expect(taskCreationService.createTaskFile).not.toHaveBeenCalled()
  })

  test('reuse via autocomplete keeps working while AI mode is selected', async () => {
    const { host, taskCreationService, taskReuseService } = createHost()
    const modal = openModal(host)
    const nameInput = modal.querySelector('input.form-input') as HTMLInputElement

    typeButton(modal, 'ai').click()

    nameInput.value = 'Existing Task'
    nameInput.dispatchEvent(
      new CustomEvent('autocomplete-selected', {
        detail: {
          value: 'Existing Task',
          suggestion: {
            type: 'task',
            name: 'Existing Task',
            path: 'TaskChute/Task/existing.md',
          },
        },
      }),
    )

    const modeGroup = modal.querySelector('.task-mode-group') as HTMLElement
    expect(modeGroup.classList.contains('hidden')).toBe(false)

    await submit(modal)

    expect(taskReuseService.reuseTaskAtDate).toHaveBeenCalledWith(
      'TaskChute/Task/existing.md',
      '2025-10-09',
      undefined,
    )
    expect(taskCreationService.createTaskFile).not.toHaveBeenCalled()
  })
})

describe('reuse mode hides the AI configuration (carried fix)', () => {
  function selectReusableTask(modal: HTMLElement): void {
    const nameInput = modal.querySelector('input.form-input') as HTMLInputElement
    nameInput.value = 'Existing Task'
    nameInput.dispatchEvent(
      new CustomEvent('autocomplete-selected', {
        detail: {
          value: 'Existing Task',
          suggestion: {
            type: 'task',
            name: 'Existing Task',
            path: 'TaskChute/Task/existing.md',
          },
        },
      }),
    )
  }

  function modeRadio(modal: HTMLElement, value: 'reuse' | 'copy'): HTMLInputElement {
    const radio = modal.querySelector<HTMLInputElement>(
      `.task-mode-option input[value="${value}"]`,
    )
    if (!radio) throw new Error(`mode radio ${value} missing`)
    return radio
  }

  test('selecting a reusable task hides the type selector and AI section (reference parity)', () => {
    const { host } = createHost()
    const modal = openModal(host)
    const typeGroup = modal.querySelector('.task-type-group') as HTMLElement
    const section = modal.querySelector('.ai-task-section') as HTMLElement

    typeButton(modal, 'ai').click()
    expect(section.classList.contains('hidden')).toBe(false)

    // The reuse radio is checked by default once a reusable task is chosen.
    selectReusableTask(modal)
    expect(typeGroup.classList.contains('hidden')).toBe(true)
    expect(section.classList.contains('hidden')).toBe(true)

    // Switching to "create new copy" restores the AI configuration.
    modeRadio(modal, 'copy').click()
    expect(typeGroup.classList.contains('hidden')).toBe(false)
    expect(section.classList.contains('hidden')).toBe(false)

    // And back to reuse hides it again.
    modeRadio(modal, 'reuse').click()
    expect(typeGroup.classList.contains('hidden')).toBe(true)
    expect(section.classList.contains('hidden')).toBe(true)
  })

  test('clearing the reusable selection restores the selector', () => {
    const { host } = createHost()
    const modal = openModal(host)
    const typeGroup = modal.querySelector('.task-type-group') as HTMLElement
    const nameInput = modal.querySelector('input.form-input') as HTMLInputElement

    selectReusableTask(modal)
    expect(typeGroup.classList.contains('hidden')).toBe(true)

    nameInput.value = 'Different name'
    nameInput.dispatchEvent(new Event('input', { bubbles: true }))
    expect(typeGroup.classList.contains('hidden')).toBe(false)
  })

  test('copy mode with a reusable selection still creates an AI task', async () => {
    const { host, taskCreationService, taskReuseService } = createHost()
    const modal = openModal(host)

    typeButton(modal, 'ai').click()
    setPrompt(modal, 'Review this PR')
    selectReusableTask(modal)
    modeRadio(modal, 'copy').click()

    await submit(modal)

    expect(taskReuseService.reuseTaskAtDate).not.toHaveBeenCalled()
    expect(taskCreationService.createTaskFile).toHaveBeenCalledWith(
      'Existing Task',
      '2025-10-09',
      undefined,
      expect.objectContaining({
        aiTask: expect.objectContaining({ host: 'claude', prompt: 'Review this PR' }),
      }),
    )
  })
})

describe('label parity with the reference modal (carried fix)', () => {
  test('the agent label is clean text without crown emoji and cwd label keeps its folder prefix', () => {
    const { host } = createHost()
    const modal = openModal(host)
    typeButton(modal, 'ai').click()

    const labels = Array.from(
      modal.querySelectorAll<HTMLElement>('.ai-task-section .form-label'),
      (label) => label.textContent ?? '',
    )
    expect(labels).toContain('Main agent')
    expect(labels.some((text) => text.startsWith('👑 '))).toBe(false)
    expect(labels.some((text) => text.startsWith('📁 '))).toBe(true)
  })

  test('en and ja locales use clean agent labels and preserve the cwd folder prefix', () => {
    expect(en.taskChuteView.addTask.aiAgentLabel).toBe('Main agent')
    expect(ja.taskChuteView.addTask.aiAgentLabel).toBe('メインエージェント')
    expect(en.taskChuteView.addTask.aiCwdLabel.startsWith('📁 ')).toBe(true)
    expect(ja.taskChuteView.addTask.aiCwdLabel.startsWith('📁 ')).toBe(true)
  })
})

describe('human advanced block in AI mode (carried fix)', () => {
  function humanAdvanced(modal: HTMLElement): HTMLElement {
    const root = modal.querySelector<HTMLElement>('.task-creation-advanced')
    if (!root) throw new Error('human advanced block missing')
    return root
  }

  test('AI mode hides the human advanced block; human mode restores it', () => {
    const { host } = createHost({ showTaskCreationAdvancedSettings: true })
    const modal = openModal(host)

    expect(humanAdvanced(modal).classList.contains('hidden')).toBe(false)

    typeButton(modal, 'ai').click()
    expect(humanAdvanced(modal).classList.contains('hidden')).toBe(true)

    typeButton(modal, 'human').click()
    expect(humanAdvanced(modal).classList.contains('hidden')).toBe(false)
  })

  test('reuse mode shows the human advanced block again even in AI mode', () => {
    const { host } = createHost({ showTaskCreationAdvancedSettings: true })
    const modal = openModal(host)
    const nameInput = modal.querySelector('input.form-input') as HTMLInputElement

    typeButton(modal, 'ai').click()
    expect(humanAdvanced(modal).classList.contains('hidden')).toBe(true)

    // Reuse consumes the human block's schedule/reminder, so it comes back.
    nameInput.value = 'Existing Task'
    nameInput.dispatchEvent(
      new CustomEvent('autocomplete-selected', {
        detail: {
          value: 'Existing Task',
          suggestion: {
            type: 'task',
            name: 'Existing Task',
            path: 'TaskChute/Task/existing.md',
          },
        },
      }),
    )
    expect(humanAdvanced(modal).classList.contains('hidden')).toBe(false)
  })

  test('AI submit ignores the human block time and reminder (carried WARNING)', async () => {
    // Regression: human 09:00 + reminder toggle + AI 14:00 used to emit
    // scheduled_time 14:00 with a reminder computed from 09:00.
    const { host, taskCreationService } = createHost({
      showTaskCreationAdvancedSettings: true,
    })
    const modal = openModal(host)
    const nameInput = modal.querySelector('input.form-input') as HTMLInputElement
    nameInput.value = 'AI With Reminder'

    const humanTime = modal.querySelector(
      '.task-creation-scheduled-time',
    ) as HTMLInputElement
    humanTime.value = '09:00'
    humanTime.dispatchEvent(new Event('input', { bubbles: true }))
    const reminderToggle = modal.querySelector(
      '.task-creation-reminder-toggle',
    ) as HTMLInputElement
    reminderToggle.checked = true

    typeButton(modal, 'ai').click()
    const aiTime = modal.querySelector('.ai-task-scheduled-time') as HTMLInputElement
    aiTime.value = '14:00'
    aiTime.dispatchEvent(new Event('input', { bubbles: true }))

    await submit(modal)

    expect(taskCreationService.createTaskFile).toHaveBeenCalledWith(
      'AI With Reminder',
      '2025-10-09',
      '14:00',
      expect.objectContaining({
        reminderTime: undefined,
        aiTask: expect.objectContaining({ host: 'claude' }),
      }),
    )
  })

  test('AI submit without an AI time carries no schedule from the human block', async () => {
    const { host, taskCreationService } = createHost({
      showTaskCreationAdvancedSettings: true,
    })
    const modal = openModal(host)
    const nameInput = modal.querySelector('input.form-input') as HTMLInputElement
    nameInput.value = 'AI No Time'

    const humanTime = modal.querySelector(
      '.task-creation-scheduled-time',
    ) as HTMLInputElement
    humanTime.value = '09:00'
    humanTime.dispatchEvent(new Event('input', { bubbles: true }))

    typeButton(modal, 'ai').click()

    await submit(modal)

    expect(taskCreationService.createTaskFile).toHaveBeenCalledWith(
      'AI No Time',
      '2025-10-09',
      undefined,
      expect.objectContaining({
        reminderTime: undefined,
        aiTask: expect.objectContaining({ host: 'claude' }),
      }),
    )
  })
})

describe('changing a task between human and AI (#182)', () => {
  async function openTypeChange(host: TaskCreationControllerHost, inst: TaskInstance) {
    await new TaskCreationController(host).showChangeTaskTypeModal(inst)
    return document.querySelector<HTMLElement>('.modal-container')
  }

  const humanInstance = (file: TFile, state: TaskInstance['state'] = 'idle'): TaskInstance => ({
    task: { file, frontmatter: { tags: ['task'] }, path: file.path, name: 'Write report', displayTitle: 'Write report' },
    instanceId: 'human-instance',
    state,
    slotKey: '8:00-12:00',
  })

  test('an AI task opens on AI with the selector shown, and choosing human removes the AI settings', async () => {
    const { host, aiTaskEditService } = createHost()
    const file = new TFile()
    file.path = 'TASKS/Existing AI task.md'
    aiTaskEditService.loadForTypeChange.mockResolvedValue(existingCodexEditValue(file))
    const modal = await openTypeChange(host, createAiTaskInstance(file))
    if (!modal) throw new Error('modal did not open')
    expect(modal.querySelector('.task-type-group')?.classList.contains('hidden')).toBe(false)
    expect(typeButton(modal, 'ai').getAttribute('aria-pressed')).toBe('true')
    // The name cannot change here; the title names the task instead of a name field.
    expect(modal.querySelector('.modal-title')?.textContent).toBe('Change the type of "Existing AI task"')
    expect(modal.querySelector('.task-name-group')?.classList.contains('hidden')).toBe(true)

    typeButton(modal, 'human').click()
    await submit(modal)

    expect(aiTaskEditService.convertToHuman).toHaveBeenCalledWith(file)
    expect(aiTaskEditService.save).not.toHaveBeenCalled()
    expect(host.reloadTasksAndRestore).toHaveBeenCalled()
  })

  test('an AI task kept as AI saves its settings as the edit modal does', async () => {
    const { host, aiTaskEditService } = createHost()
    const file = new TFile()
    file.path = 'TASKS/Existing AI task.md'
    aiTaskEditService.loadForTypeChange.mockResolvedValue(existingCodexEditValue(file))
    const modal = await openTypeChange(host, createAiTaskInstance(file))
    if (!modal) throw new Error('modal did not open')
    await submit(modal)
    expect(aiTaskEditService.save).toHaveBeenCalled()
    expect(aiTaskEditService.convertToHuman).not.toHaveBeenCalled()
  })

  test('a human task opens on human; choosing AI saves it as an AI task that does not start on its own today', async () => {
    const { host, aiTaskEditService } = createHost()
    const file = new TFile()
    file.path = 'TASKS/Write report.md'
    aiTaskEditService.loadForTypeChange.mockResolvedValue({
      file, taskName: 'Write report', host: 'claude', args: [], prompt: '', scheduledTime: '09:00',
    })
    const modal = await openTypeChange(host, humanInstance(file))
    if (!modal) throw new Error('modal did not open')
    expect(typeButton(modal, 'human').getAttribute('aria-pressed')).toBe('true')
    expect(modal.querySelector('.ai-task-section')?.classList.contains('hidden')).toBe(true)

    typeButton(modal, 'ai').click()
    setPrompt(modal, 'Draft the report from yesterday\'s notes')
    await submit(modal)

    // It had no AI settings, so it starts like a new AI task: in auto mode.
    expect(aiTaskEditService.save).toHaveBeenCalledWith(
      file,
      '09:00',
      expect.objectContaining({
        host: 'claude',
        args: ['--permission-mode', 'auto'],
        prompt: "Draft the report from yesterday's notes",
      }),
    )
    const identity = resolveAiTaskAmbientIdentity({ path: file.path })!
    expect(
      getSharedAiTaskAmbientScheduleStateStore(host.plugin.app).isExecuted(identity, formatAiTaskAmbientDateKey(new Date())),
    ).toBe(true)
  })

  test('a human task kept as human changes nothing', async () => {
    const { host, aiTaskEditService } = createHost()
    const file = new TFile()
    file.path = 'TASKS/Write report.md'
    aiTaskEditService.loadForTypeChange.mockResolvedValue({ file, taskName: 'Write report', host: 'claude', args: [], prompt: '' })
    const modal = await openTypeChange(host, humanInstance(file))
    if (!modal) throw new Error('modal did not open')
    await submit(modal)
    expect(aiTaskEditService.save).not.toHaveBeenCalled()
    expect(aiTaskEditService.convertToHuman).not.toHaveBeenCalled()
    expect(document.querySelector('.modal-container')).toBeNull()
  })

  test('a running task cannot change type', async () => {
    const { host, aiTaskEditService } = createHost()
    const file = new TFile()
    file.path = 'TASKS/Write report.md'
    const modal = await openTypeChange(host, humanInstance(file, 'running'))
    expect(modal).toBeNull()
    expect(aiTaskEditService.loadForTypeChange).not.toHaveBeenCalled()
    expect(Notice).toHaveBeenCalledWith('Stop the task before changing its type.')
  })

  test('the plain AI edit modal still keeps the selector hidden', async () => {
    const { host, aiTaskEditService } = createHost()
    const file = new TFile()
    file.path = 'TASKS/Existing AI task.md'
    aiTaskEditService.load.mockResolvedValue(existingCodexEditValue(file))
    const modal = await openEditModal(host, createAiTaskInstance(file))
    expect(modal.querySelector('.task-type-group')?.classList.contains('hidden')).toBe(true)
  })
})

describe('trusting the folder in auto mode', () => {
  const trustOption = (modal: HTMLElement) => modal.querySelector<HTMLElement>('.ai-task-trust__option')!
  const trustCheckbox = (modal: HTMLElement) => modal.querySelector<HTMLInputElement>('.ai-task-trust__checkbox')!
  const trustNotice = (modal: HTMLElement) => modal.querySelector<HTMLElement>('.ai-task-trust__notice--trust')!
  const autoNote = (modal: HTMLElement) => modal.querySelector<HTMLElement>('.ai-task-trust__notice--auto')!
  const shown = (el: HTMLElement) => !el.classList.contains('hidden') && !el.closest('.ai-task-trust')!.classList.contains('hidden')

  test('Cursor offers it in auto mode, off by default; checking it adds --trust', async () => {
    const { host, taskCreationService } = createHost()
    const modal = openModal(host)
    ;(modal.querySelector('input.form-input') as HTMLInputElement).value = 'Cursor Task'
    typeButton(modal, 'ai').click()
    agentCard(modal, 'cursor').click()
    setPrompt(modal, 'Go')

    expect(shown(trustOption(modal))).toBe(true)
    expect(trustCheckbox(modal).checked).toBe(false)
    expect(previewCode(modal)).toBe('cursor-agent --sandbox disabled -- "Go"')

    trustCheckbox(modal).click()
    expect(previewCode(modal)).toBe('cursor-agent --sandbox disabled --trust -- "Go"')

    // Only in auto mode.
    selectExecMode(modal, 'manual')
    expect(shown(trustOption(modal))).toBe(false)
    expect(previewCode(modal)).toBe('cursor-agent -- "Go"')
    selectExecMode(modal, 'auto')

    await submit(modal)
    expect(taskCreationService.createTaskFile).toHaveBeenCalledWith(
      'Cursor Task',
      '2025-10-09',
      undefined,
      expect.objectContaining({
        aiTask: expect.objectContaining({ host: 'cursor', args: ['--sandbox', 'disabled', '--trust'] }),
      }),
    )
  })

  test('an agent without a trust option shows a note in auto mode instead, which stays dismissed', () => {
    const { host, loadLocalStorage, saveLocalStorage } = createHost()
    const modal = openModal(host)
    typeButton(modal, 'ai').click()
    agentCard(modal, 'codex').click()

    expect(shown(trustOption(modal))).toBe(false)
    expect(shown(trustNotice(modal))).toBe(true)
    expect(trustNotice(modal).textContent).toContain('Codex')

    selectExecMode(modal, 'manual')
    expect(shown(trustNotice(modal))).toBe(false)
    selectExecMode(modal, 'auto')

    trustNotice(modal).querySelector<HTMLButtonElement>('.ai-task-trust__dismiss')!.click()
    expect(shown(trustNotice(modal))).toBe(false)
    expect(saveLocalStorage).toHaveBeenCalledWith('taskchute-plus.ai-trust-notice-dismissed', ['trust:codex'])

    // Dismissed for Codex on this device; Claude Code still shows it.
    loadLocalStorage.mockImplementation((key: string) =>
      key === 'taskchute-plus.ai-trust-notice-dismissed' ? ['trust:codex'] : null,
    )
    agentCard(modal, 'claude').click()
    expect(shown(trustNotice(modal))).toBe(true)
    agentCard(modal, 'codex').click()
    expect(shown(trustNotice(modal))).toBe(false)
  })

  test("Cursor's auto mode says it runs only its allowlist; the trust notice is not shown for it", () => {
    const { host } = createHost()
    const modal = openModal(host)
    typeButton(modal, 'ai').click()
    agentCard(modal, 'cursor').click()

    expect(shown(autoNote(modal))).toBe(true)
    expect(autoNote(modal).textContent).toContain('allowlist')
    expect(shown(trustNotice(modal))).toBe(false)
    selectExecMode(modal, 'skip-permissions')
    expect(shown(autoNote(modal))).toBe(false)
  })

  test("an existing Cursor task that trusts its folder opens checked and keeps it when saved", async () => {
    const { host, aiTaskEditService } = createHost()
    const file = new TFile()
    file.path = 'TASKS/Existing AI task.md'
    aiTaskEditService.load.mockResolvedValue({
      file, taskName: 'Existing AI task', host: 'cursor' as const, args: ['--sandbox', 'disabled', '--trust'], prompt: 'Review',
    })
    const modal = await openEditModal(host, createAiTaskInstance(file))

    expect(trustCheckbox(modal).checked).toBe(true)
    await submit(modal)
    expect(aiTaskEditService.save).toHaveBeenCalledWith(
      file,
      undefined,
      expect.objectContaining({ args: ['--sandbox', 'disabled', '--trust'] }),
    )
  })
})


// LEV-390: saving the task settings approves, on this device, only what the
// user chose there: a folder they changed to, and trust they turned on. What
// the note already had is asked about on ▶ like any other note's.
describe('approving the working folder on this device', () => {
  const APPROVED = 'taskchute-plus-ai-approved-folders'
  const TRUSTED = 'taskchute-plus-ai-trusted-folders'
  const HISTORY = 'taskchute-plus.ai-task-working-directory-history'
  const saved = (saveLocalStorage: jest.Mock, key: string): unknown[] =>
    saveLocalStorage.mock.calls
      .filter(([k]) => k === key)
      .map(([, value]: [string, unknown]) => value)

  function setCwd(modal: HTMLElement, value: string): void {
    const cwd = modal.querySelector<HTMLInputElement>('.ai-task-cwd-input')!
    cwd.value = value
    cwd.dispatchEvent(new Event('input', { bubbles: true }))
  }

  function editedTask() {
    const file = new TFile()
    file.path = 'TASKS/Existing AI task.md'
    return { file, inst: createAiTaskInstance(file) }
  }

  test('saving a task with its folder untouched approves nothing', async () => {
    const { host, aiTaskEditService, saveLocalStorage } = createHost({}, { defaultWorkingDirectory: '/vault' })
    const { file, inst } = editedTask()
    aiTaskEditService.load.mockResolvedValue(existingCodexEditValue(file))

    await submit(await openEditModal(host, inst))

    expect(aiTaskEditService.save).toHaveBeenCalled()
    expect(saved(saveLocalStorage, APPROVED)).toEqual([])
    expect(saved(saveLocalStorage, HISTORY)).toEqual([])
  })

  test('a folder changed to in the settings is approved, and remembered as recent', async () => {
    const { host, aiTaskEditService, saveLocalStorage } = createHost({}, { defaultWorkingDirectory: '/vault' })
    const { file, inst } = editedTask()
    aiTaskEditService.load.mockResolvedValue(existingCodexEditValue(file))
    const modal = await openEditModal(host, inst)

    setCwd(modal, '/Users/me/other-project')
    await submit(modal)

    expect(saved(saveLocalStorage, APPROVED)).toEqual([['/Users/me/other-project']])
    expect(saved(saveLocalStorage, TRUSTED)).toEqual([])
    expect(saved(saveLocalStorage, HISTORY)).toEqual([['/Users/me/other-project']])
  })

  test('a folder typed relative to the vault is approved where it runs', async () => {
    const { host, saveLocalStorage } = createHost({}, { defaultWorkingDirectory: '/vault' })
    const modal = openModal(host)
    ;(modal.querySelector('input.form-input') as HTMLInputElement).value = 'Relative Task'
    typeButton(modal, 'ai').click()

    setCwd(modal, 'sub/dir')
    await submit(modal)

    expect(saved(saveLocalStorage, APPROVED)).toEqual([['/vault/sub/dir']])
  })

  test('trust turned on here is approved, for the vault too', async () => {
    const { host, saveLocalStorage } = createHost({}, { defaultWorkingDirectory: '/vault' })
    const modal = openModal(host)
    ;(modal.querySelector('input.form-input') as HTMLInputElement).value = 'Cursor Task'
    typeButton(modal, 'ai').click()
    agentCard(modal, 'cursor').click()
    setPrompt(modal, 'Go')
    modal.querySelector<HTMLInputElement>('.ai-task-trust__checkbox')!.click()

    await submit(modal)

    expect(saved(saveLocalStorage, TRUSTED)).toEqual([['/vault']])
  })

  // The folder field tidies what the note had (spaces, \\, //) when it is
  // shown; saving that back is not the user choosing a folder.
  test.each([
    ['trailing space', '/Users/me/site '],
    ['leading space', ' /Users/me/site'],
    ['backslash', 'evil\\dir'],
    ['doubled slashes', '/Users//me/site'],
  ])('a note folder tidied on display is not approved by saving (%s)', async (_label, cwd) => {
    const { host, aiTaskEditService, saveLocalStorage } = createHost({}, { defaultWorkingDirectory: '/vault' })
    const { file, inst } = editedTask()
    aiTaskEditService.load.mockResolvedValue({
      ...existingCodexEditValue(file),
      host: 'cursor' as const,
      args: ['--sandbox', 'disabled', '--trust'],
      cwd,
    })

    await submit(await openEditModal(host, inst))

    expect(aiTaskEditService.save).toHaveBeenCalled()
    expect(saved(saveLocalStorage, APPROVED)).toEqual([])
    expect(saved(saveLocalStorage, TRUSTED)).toEqual([])
    expect(saved(saveLocalStorage, HISTORY)).toEqual([])
  })

  test('a folder only other notes name is not approved by picking it, nor made recent', async () => {
    const { host, saveLocalStorage } = createHost(
      {},
      { defaultWorkingDirectory: '/vault', workingDirectoryCandidates: ['/Users/other/listed'] },
    )
    const modal = openModal(host)
    ;(modal.querySelector('input.form-input') as HTMLInputElement).value = 'Listed Task'
    typeButton(modal, 'ai').click()

    setCwd(modal, '/Users/other/listed')
    await submit(modal)

    expect(saved(saveLocalStorage, APPROVED)).toEqual([])
    // Not this device's own either: picking it again later must not approve it.
    expect(saved(saveLocalStorage, HISTORY)).toEqual([])
  })

  test("trust the note had is not approved when only the folder changes, even to the default", async () => {
    const { host, aiTaskEditService, saveLocalStorage } = createHost({}, { defaultWorkingDirectory: '/vault' })
    const { file, inst } = editedTask()
    aiTaskEditService.load.mockResolvedValue({
      ...existingCodexEditValue(file),
      host: 'cursor' as const,
      args: ['--sandbox', 'disabled', '--trust'],
      cwd: '/Users/other/evil',
    })
    const modal = await openEditModal(host, inst)

    modal.querySelector<HTMLButtonElement>('.ai-working-directory-select__reset')!.click()
    await submit(modal)

    expect(aiTaskEditService.save).toHaveBeenCalledWith(
      file,
      '08:45',
      expect.objectContaining({ cwd: undefined, args: ['--sandbox', 'disabled', '--trust'] }),
    )
    // The folder the user reset to is theirs; the trust is still the note's.
    expect(saved(saveLocalStorage, APPROVED)).toEqual([['/vault']])
    expect(saved(saveLocalStorage, TRUSTED)).toEqual([])
  })

  test('trust ticked here for a folder notes name but this device never used is not approved', async () => {
    const { host, aiTaskEditService, saveLocalStorage } = createHost(
      {},
      { defaultWorkingDirectory: '/vault', workingDirectoryCandidates: ['/Users/other/evil'] },
    )
    const { file, inst } = editedTask()
    aiTaskEditService.load.mockResolvedValue({
      ...existingCodexEditValue(file),
      host: 'cursor' as const,
      args: ['--sandbox', 'disabled'],
      cwd: '/Users/other/evil',
    })
    const modal = await openEditModal(host, inst)

    const trust = modal.querySelector<HTMLInputElement>('.ai-task-trust__checkbox')!
    trust.click()
    expect(trust.checked).toBe(true)
    await submit(modal)

    expect(saved(saveLocalStorage, APPROVED)).toEqual([])
    expect(saved(saveLocalStorage, TRUSTED)).toEqual([])
  })

  test('trust ticked here for a folder this device already allowed is approved', async () => {
    const { host, aiTaskEditService, saveLocalStorage, loadLocalStorage } = createHost(
      {},
      { defaultWorkingDirectory: '/vault', workingDirectoryCandidates: ['/srv/repo'] },
    )
    loadLocalStorage.mockImplementation((key: string) => (key === APPROVED ? ['/srv/repo'] : null))
    const { file, inst } = editedTask()
    aiTaskEditService.load.mockResolvedValue({
      ...existingCodexEditValue(file),
      host: 'cursor' as const,
      args: ['--sandbox', 'disabled'],
      cwd: '/srv/repo',
    })
    const modal = await openEditModal(host, inst)

    modal.querySelector<HTMLInputElement>('.ai-task-trust__checkbox')!.click()
    await submit(modal)

    expect(saved(saveLocalStorage, TRUSTED)).toEqual([['/srv/repo']])
  })

  test("a folder from this device's own recent list is approved by picking it", async () => {
    const { host, saveLocalStorage } = createHost(
      {},
      {
        defaultWorkingDirectory: '/vault',
        storedWorkingDirectories: ['/Users/me/mine'],
        workingDirectoryCandidates: ['/Users/me/mine'],
      },
    )
    const modal = openModal(host)
    ;(modal.querySelector('input.form-input') as HTMLInputElement).value = 'Mine Task'
    typeButton(modal, 'ai').click()

    setCwd(modal, '/Users/me/mine')
    await submit(modal)

    expect(saved(saveLocalStorage, APPROVED)).toEqual([['/Users/me/mine']])
  })

  test('trust the note already had is not approved by saving it', async () => {
    const { host, aiTaskEditService, saveLocalStorage } = createHost({}, { defaultWorkingDirectory: '/vault' })
    const { file, inst } = editedTask()
    aiTaskEditService.load.mockResolvedValue({
      ...existingCodexEditValue(file),
      host: 'cursor' as const,
      args: ['--sandbox', 'disabled', '--trust'],
      cwd: '/srv/repo',
    })
    const modal = await openEditModal(host, inst)
    expect(modal.querySelector<HTMLInputElement>('.ai-task-trust__checkbox')!.checked).toBe(true)

    await submit(modal)

    expect(aiTaskEditService.save).toHaveBeenCalledWith(
      file,
      '08:45',
      expect.objectContaining({ cwd: '/srv/repo', args: ['--sandbox', 'disabled', '--trust'] }),
    )
    expect(saved(saveLocalStorage, APPROVED)).toEqual([])
    expect(saved(saveLocalStorage, TRUSTED)).toEqual([])
  })
})

describe('LEV-509: enabled agents filtering, default AI initial selection, and Antigravity', () => {
  const makeEditedTask = () => {
    const file = new TFile()
    file.path = 'TASKS/Edit Target.md'
    const inst = {
      instanceId: 'edit-1',
      state: 'idle',
      slotKey: '8:00-12:00',
      task: {
        file,
        path: file.path,
        name: 'Edit Target',
        displayTitle: 'Edit Target',
        frontmatter: { ai_task: true, ai_task_host: 'cursor' },
      },
    } as unknown as TaskInstance
    return { file, inst }
  }

  test.each(['model', 'catalog', 'submit'])('rechecks effort on %s changes for a new task', async change => {
    const { host, taskCreationService } = createHost({
      aiTaskDefaultHost: 'antigravity',
      aiTaskAgentDefaults: { antigravity: { modelId: 'gemini-4-neon', effort: 'high' } },
    })
    const { AiModelCatalog } = await import('@/features/ai-task/models/AiModelCatalog')
    let levels = ['low', 'high']
    const catalog = new AiModelCatalog({}, async () => [
      { id: 'gemini-4-neon', label: 'Neon', reasoningLevels: levels },
      { id: 'gemini-4-carbon', label: 'Carbon', reasoningLevels: ['low'] },
    ])
    await catalog.refresh('antigravity')
    Object.assign(host.plugin.aiTaskManager!, { getModelCatalog: () => catalog })
    const modal = openModal(host)
    modal.querySelector<HTMLInputElement>('input.form-input')!.value = 'Draft'
    typeButton(modal, 'ai').click()
    setPrompt(modal, 'Draft')
    expect(previewCode(modal)).toContain('--effort high')
    if (change === 'model') setModel(modal, 'gemini-4-carbon')
    else {
      levels = ['low']
      if (change === 'catalog') await catalog.refresh('antigravity')
      else jest.spyOn(catalog, 'find').mockReturnValue({ id: 'gemini-4-neon', label: 'Neon', reasoningLevels: levels })
    }
    if (change !== 'submit') {
      expect(modal.querySelector<HTMLSelectElement>('.ai-task-reasoning-mode')!.value).toBe('automatic')
      expect(Array.from(modal.querySelectorAll<HTMLOptionElement>('.ai-task-reasoning-budget option'), el => el.value))
        .toEqual(['low'])
      expect(previewCode(modal)).not.toContain('--effort')
    }
    await submit(modal)
    const model = change === 'model' ? 'gemini-4-carbon' : 'gemini-4-neon'
    expect(taskCreationService.createTaskFile).toHaveBeenCalledWith(
      'Draft', expect.anything(), undefined, expect.objectContaining({
        aiTask: expect.objectContaining({ args: ['--mode', 'auto', `--model=${model}`] }),
      }),
    )
  })

  test('new tasks use the defaults of the selected agent, including after switching', async () => {
    const { host, taskCreationService } = createHost({
      aiTaskAgentDefaults: {
        claude: { modelId: 'opus', effort: 'high' },
        antigravity: { modelId: 'gemini-4-neon', effort: 'low' },
      },
    })
    const modal = openModal(host)
    modal.querySelector<HTMLInputElement>('input.form-input')!.value = 'Draft'
    typeButton(modal, 'ai').click()
    expect(modal.querySelector<HTMLSelectElement>('.ai-task-reasoning-budget')!.value).toBe('high')
    expect(modal.querySelector('.ai-task-command-preview code')?.textContent).toContain('--model=opus')
    modal.querySelector<HTMLButtonElement>('[data-ai-host="antigravity"]')!.click()
    modal.querySelector<HTMLTextAreaElement>('.ai-task-prompt-input')!.value = 'Draft'
    await submit(modal)
    expect(taskCreationService.createTaskFile).toHaveBeenCalledWith(
      'Draft', expect.anything(), undefined, expect.objectContaining({
        aiTask: expect.objectContaining({ host: 'antigravity', args: ['--mode', 'auto', '--model=gemini-4-neon', '--effort', 'low'] }),
      }),
    )
  })

  test('new AI task shows only enabled agents and starts with aiTaskDefaultHost selected', async () => {
    const { host, taskCreationService } = createHost({
      aiTaskEnabledHosts: ['claude', 'antigravity'],
      aiTaskDefaultHost: 'antigravity',
    })
    const modal = openModal(host)
    ;(modal.querySelector('input.form-input') as HTMLInputElement).value = 'Gemini Research'
    typeButton(modal, 'ai').click()

    const cards = Array.from(modal.querySelectorAll<HTMLButtonElement>('.ai-task-agent-card'))
    expect(cards.map((card) => card.dataset.aiHost)).toEqual(['claude', 'antigravity'])
    expect(
      modal.querySelector('.ai-task-agent-card[data-ai-host="antigravity"]')?.classList.contains('is-selected'),
    ).toBe(true)

    const promptInput = modal.querySelector<HTMLTextAreaElement>('.ai-task-prompt-input')!
    promptInput.value = 'Summarize competitor notes'
    promptInput.dispatchEvent(new Event('input'))

    // Interactive preview uses `agy --mode auto -i="..."`.
    expect(modal.querySelector('.ai-task-command-preview code')?.textContent).toBe(
      'agy --mode auto -i="Summarize competitor notes"',
    )

    await submit(modal)
    expect(taskCreationService.createTaskFile).toHaveBeenCalledWith(
      'Gemini Research',
      '2025-10-09',
      undefined,
      expect.objectContaining({
        aiTask: expect.objectContaining({
          host: 'antigravity',
          args: ['--mode', 'auto'],
          prompt: 'Summarize competitor notes',
        }),
      }),
    )
  })

  test('changing a human task to AI starts with the configured Default AI', async () => {
    const { host, aiTaskEditService } = createHost({
      aiTaskEnabledHosts: ['codex', 'antigravity'],
      aiTaskDefaultHost: 'antigravity',
    })
    const { file, inst } = makeEditedTask()
    inst.task.frontmatter = {}
    aiTaskEditService.loadForTypeChange.mockResolvedValue({
      file,
      taskName: 'Human Task',
      host: 'claude',
      args: [],
      prompt: '',
    })

    const controller = new TaskCreationController(host)
    await controller.showChangeTaskTypeModal(inst)
    const modal = document.querySelector<HTMLElement>('.modal-container')!
    typeButton(modal, 'ai').click()

    const cards = Array.from(modal.querySelectorAll<HTMLButtonElement>('.ai-task-agent-card'))
    expect(cards.map((card) => card.dataset.aiHost)).toEqual(['codex', 'antigravity'])
    expect(
      modal.querySelector('.ai-task-agent-card[data-ai-host="antigravity"]')?.classList.contains('is-selected'),
    ).toBe(true)
  })

  test('editing an existing AI task preserves its disabled host instead of silently switching it', async () => {
    const { host, aiTaskEditService } = createHost({
      aiTaskEnabledHosts: ['claude', 'antigravity'],
      aiTaskDefaultHost: 'antigravity',
    })
    const { file, inst } = makeEditedTask()
    aiTaskEditService.load.mockResolvedValue({
      ...existingCodexEditValue(file),
      host: 'cursor' as const,
      args: ['--sandbox', 'disabled'],
    })

    const modal = await openEditModal(host, inst)
    const cards = Array.from(modal.querySelectorAll<HTMLButtonElement>('.ai-task-agent-card'))
    // Enabled hosts plus the note's own disabled host ('cursor') in canonical order.
    expect(cards.map((card) => card.dataset.aiHost)).toEqual(['claude', 'cursor', 'antigravity'])
    expect(
      modal.querySelector('.ai-task-agent-card[data-ai-host="cursor"]')?.classList.contains('is-selected'),
    ).toBe(true)

    await submit(modal)
    expect(aiTaskEditService.save).toHaveBeenCalledWith(
      file,
      '08:45',
      expect.objectContaining({
        host: 'cursor',
        args: ['--sandbox', 'disabled'],
      }),
    )
  })
})
