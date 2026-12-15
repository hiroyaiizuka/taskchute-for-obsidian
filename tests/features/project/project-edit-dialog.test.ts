import type { TreeTaskNode } from '@/features/goal/GoalTreeModel'
/**
 * The project's "Edit" dialog: AI instructions only for Pro, and the
 * project's tasks (with subtasks) to rename or take out of the project.
 */
import { TFile, TFolder, type App } from 'obsidian'
import { nestTasks, type TreeTaskInput } from '@/features/goal/GoalTreeModel'
import { ProjectEditModal, type ProjectEditTask } from '@/features/project/instructions/ui/ProjectEditModal'
import {
  listAddableTasks,
  openProjectInstructionsEditor,
  savedTaskNames,
  planTaskRenames,
  saveTaskChanges,
} from '@/features/project/instructions/openProjectInstructionsEditor'
import { ProjectInstructionsStore } from '@/features/project/instructions/ProjectInstructionsStore'
import type { ProjectEditValue } from '@/features/project/instructions/ui/ProjectEditModal'
import { TaskCreationService } from '@/features/core/services/TaskCreationService'
import { startProjectSession } from '@/features/goal/goalSession'

jest.mock('obsidian', () => ({
  ...jest.requireActual('obsidian'),
  FileSystemAdapter: class {},
  Scope: class {
    escape?: () => boolean
    register(_modifiers: string[], key: string, run: () => boolean) {
      if (key === 'Escape') this.escape = run
    }
  },
}))
jest.mock('@/features/ai-task/services/detectAgentCli', () => ({
  createAgentCliDetector: () => ({ detect: async () => true }),
}))
jest.mock('@/features/goal/goalSession', () => ({
  ...jest.requireActual('@/features/goal/goalSession'),
  startProjectSession: jest.fn(async () => null),
}))
jest.mock('@/features/goal/createWithAi', () => ({
  ...jest.requireActual('@/features/goal/createWithAi'),
  offersCreateWithAi: jest.fn(() => true),
  projectSessionUnavailableReason: jest.fn(() => null),
}))

const flush = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve()
}

function makeFile(path: string): TFile {
  const file = new TFile()
  file.path = path
  file.basename = path.split('/').pop()!.replace(/\.md$/, '')
  file.extension = 'md'
  const parent = new TFolder()
  parent.path = path.slice(0, path.lastIndexOf('/'))
  file.parent = parent
  return file
}

/** Notes with frontmatter, and a Tasks folder that lists them. */
function vault(notes: Record<string, Record<string, unknown>>) {
  const files = new Map<string, TFile>()
  const frontmatters = new Map<string, Record<string, unknown>>()
  const tasks = new TFolder()
  tasks.path = 'Tasks'
  ;(tasks as unknown as { children: TFile[] }).children = []
  for (const [path, fm] of Object.entries(notes)) {
    const file = makeFile(path)
    files.set(path, file)
    frontmatters.set(path, { ...fm })
    if (path.startsWith('Tasks/')) (tasks as unknown as { children: TFile[] }).children.push(file)
  }
  const app = {
    vault: {
      getAbstractFileByPath: (path: string) => (path === 'Tasks' ? tasks : files.get(path) ?? null),
      cachedRead: jest.fn(async () => ''),
    },
    metadataCache: {
      getFileCache: (file: TFile) => ({ frontmatter: frontmatters.get(file.path) }),
      getFirstLinkpathDest: (linkpath: string) =>
        [...files.values()].find((file) => file.basename === linkpath || file.path === `${linkpath}.md`) ?? null,
      // Like Obsidian: the bare name, or the path when another note shares it.
      fileToLinktext: (file: TFile) =>
        [...files.values()].some((other) => other !== file && other.basename === file.basename)
          ? file.path.replace(/\.md$/, '')
          : file.basename,
    },
    fileManager: {
      processFrontMatter: jest.fn(async (file: TFile, edit: (fm: Record<string, unknown>) => void) => {
        const fm = { ...frontmatters.get(file.path) }
        edit(fm)
        frontmatters.set(file.path, fm)
      }),
      renameFile: jest.fn(async (file: TFile, target: string) => {
        files.delete(file.path)
        frontmatters.set(target, frontmatters.get(file.path) ?? {})
        frontmatters.delete(file.path)
        file.path = target
        file.basename = target.split('/').pop()!.replace(/\.md$/, '')
        files.set(target, file)
      }),
    },
  }
  return { app: app as unknown as App & typeof app, files, fm: (path: string) => frontmatters.get(path) }
}

describe('nestTasks', () => {
  const task = (name: string, extra: Partial<TreeTaskInput> = {}): TreeTaskInput => ({
    path: `Tasks/${name}.md`,
    name,
    goalPath: null,
    goalSource: null,
    isToday: false,
    ...extra,
  })

  test('nests subtasks under theirs, in goal_order, and lets a loop or a missing parent be a root', () => {
    const roots = nestTasks([
      task('b', { order: 2 }),
      task('a', { order: 1 }),
      task('a2', { parentTaskPath: 'Tasks/a.md', order: 2 }),
      task('a1', { parentTaskPath: 'Tasks/a.md', order: 1 }),
      task('x', { parentTaskPath: 'Tasks/y.md' }),
      task('y', { parentTaskPath: 'Tasks/x.md' }),
      task('lost', { parentTaskPath: 'Tasks/gone.md' }),
    ])
    expect(roots.map((t) => t.name)).toEqual(['a', 'b', 'lost', 'x', 'y'])
    expect(roots[0].subtasks.map((t) => t.name)).toEqual(['a1', 'a2'])
  })
})

describe('ProjectEditModal: tasks', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })
  const tasks: ProjectEditTask[] = [
    {
      path: 'Tasks/台本.md',
      name: '台本',
      subtasks: [{ path: 'Tasks/第1回.md', name: '第1回', subtasks: [] }],
    },
    { path: 'Tasks/告知.md', name: '告知', subtasks: [] },
  ]
  const open = (onSubmit: jest.Mock, instructions?: string) =>
    new ProjectEditModal({ app: {} as App, mode: 'edit', projectName: '講座', instructions, tasks, onSubmit }).open()
  const rows = () => Array.from(document.querySelectorAll<HTMLElement>('.project-edit-tasks__item'))
  const save = () => document.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()

  test('lists the tasks with subtasks under theirs, and has no instructions field without them', () => {
    open(jest.fn())
    expect(document.querySelector('.project-instructions-input')).toBeNull()
    expect(rows().map((row) => row.querySelector('input')!.value)).toEqual(['台本', '第1回', '告知'])
    expect(rows().map((row) => row.style.getPropertyValue('--project-edit-task-depth'))).toEqual(['0', '1', '0'])
  })

  test('saves new names, and removes a task with its subtasks; instructions stay null without the field', async () => {
    const onSubmit = jest.fn(async () => undefined)
    open(onSubmit)
    const [parent, child, other] = rows()
    other.querySelector('input')!.value = ' 告知文を書く '
    child.querySelector('input')!.value = '第1回の台本'
    parent.querySelector('button')!.click()
    expect(child.classList.contains('is-removed')).toBe(true)
    expect(child.querySelector('button')!.disabled).toBe(true)
    save()
    await flush()
    expect(onSubmit).toHaveBeenCalledWith({
      title: '講座',
      instructions: null,
      // No goal field in this dialog, so the goal is left as it is.
      goalPath: undefined,
      renamedTasks: [{ path: 'Tasks/告知.md', name: '告知文を書く' }],
      removedTaskPaths: ['Tasks/台本.md', 'Tasks/第1回.md'],
      addedTaskPaths: [],
      newTaskNames: [],
    })
  })

  test('"Keep" puts a removed task back, and the instructions field is there for Pro', async () => {
    const onSubmit = jest.fn(async () => undefined)
    open(onSubmit, '丁寧に答える')
    expect(document.querySelector<HTMLTextAreaElement>('.project-instructions-input')!.value).toBe('丁寧に答える')
    const button = rows()[2].querySelector('button')!
    expect(button.getAttribute('aria-label')).toBe('Remove')
    expect(button.getAttribute('data-icon')).toBe('x')
    button.click()
    expect(button.getAttribute('aria-label')).toBe('Keep')
    expect(button.getAttribute('data-icon')).toBe('rotate-ccw')
    button.click()
    save()
    await flush()
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ instructions: '丁寧に答える', removedTaskPaths: [] }))
  })
})

describe('ProjectEditModal: adding tasks', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })
  const tick = async () => {
    await Promise.resolve()
    await Promise.resolve()
  }
  const pick = async (path: string) => {
    const input = document.querySelector<HTMLInputElement>('.ai-task-link-row--project-task .ai-task-link-row__input')!
    input.focus()
    input.dispatchEvent(new Event('input'))
    await tick()
    document.querySelector<HTMLElement>(`.suggestion-item[data-id="${path}"]`)!.click()
    await tick()
  }

  test('finds tasks by name, lists the picked ones with Undo, and saves them as added', async () => {
    const onSubmit = jest.fn(async () => undefined)
    new ProjectEditModal({
      app: {} as App,
      mode: 'edit',
      projectName: '講座',
      tasks: [],
      addableTasks: [
        { id: 'Tasks/請求書.md', name: '請求書' },
        { id: 'Tasks/動画.md', name: '動画', context: '広告' },
        { id: 'Tasks/台本.md', name: '台本' },
      ],
      onSubmit,
    }).open()
    // Like the goal field: the resource's emoji and kind, and the same on each candidate.
    const taskRow = document.querySelector('.ai-task-link-row--project-task')!
    expect(taskRow.querySelector('.ai-task-link-row__icon')!.textContent).toBe('📝')
    expect(taskRow.querySelector('.ai-task-link-row__label')!.textContent).toBe('Task')
    const input = taskRow.querySelector<HTMLInputElement>('.ai-task-link-row__input')!
    input.focus()
    input.dispatchEvent(new Event('input'))
    await tick()
    expect(document.querySelector('.suggestion-item[data-id="Tasks/請求書.md"] .ai-task-link-suggest__name')!.textContent).toBe('📝 請求書')
    await pick('Tasks/動画.md')
    await pick('Tasks/台本.md')
    expect(document.querySelector('.project-edit-tasks__empty')).toBeNull()
    const added = () => Array.from(document.querySelectorAll<HTMLElement>('.project-edit-tasks__item.is-added'))
    // Named in a field like the project's own tasks, so it can be renamed too.
    const name = (row: HTMLElement) => row.querySelector<HTMLInputElement>('.project-edit-tasks__name')!
    expect(added().map((row) => name(row).value)).toEqual(['動画', '台本'])
    expect(added()[0].querySelector('.project-edit-tasks__added-from')!.textContent).toBe('広告')
    added()[1].querySelector('button')!.click()
    name(added()[0]).value = '紹介動画'
    document.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()
    await tick()
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ addedTaskPaths: ['Tasks/動画.md'], renamedTasks: [{ path: 'Tasks/動画.md', name: '紹介動画' }] }),
    )
  })

  test('a name no task has can be made as a new task: listed as new, saved by name, undone with ×', async () => {
    const onSubmit = jest.fn(async () => undefined)
    new ProjectEditModal({
      app: {} as App,
      mode: 'edit',
      projectName: '講座',
      tasks: [],
      addableTasks: [{ id: 'Tasks/台本.md', name: '台本' }],
      onSubmit,
    }).open()
    const input = document.querySelector<HTMLInputElement>('.ai-task-link-row--project-task .ai-task-link-row__input')!
    const offer = async (typed: string) => {
      input.value = typed
      input.dispatchEvent(new Event('input'))
      await tick()
      return document.querySelector<HTMLElement>('.suggestion-item.is-create')
    }
    // A name a task has: no offer to make one.
    expect(await offer('台本')).toBeNull()
    const create = await offer('サムネイル')
    expect(create!.textContent).toBe('+ Create “サムネイル” as a new task')
    create!.click()
    await tick()
    expect(input.value).toBe('')
    ;(await offer('告知'))!.click()
    await tick()
    const added = () => Array.from(document.querySelectorAll<HTMLElement>('.project-edit-tasks__item.is-added'))
    expect(added().map((row) => row.querySelector('.project-edit-tasks__added-from')!.textContent)).toEqual(['New', 'New'])
    added()[1].querySelector('button')!.click()
    // The new task is made under the name its field has at save.
    added()[0].querySelector<HTMLInputElement>('.project-edit-tasks__name')!.value = 'サムネイルを作る'
    document.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()
    await tick()
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ addedTaskPaths: [], newTaskNames: ['サムネイルを作る'] }))
  })
})

describe('ProjectEditModal: no second note by a name that is there', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })
  const tick = async () => {
    await Promise.resolve()
    await Promise.resolve()
  }

  test('a task in the project, one already picked, or one already to be made is not offered as new', async () => {
    new ProjectEditModal({
      app: {} as App,
      mode: 'edit',
      projectName: '講座',
      tasks: [{ path: 'Tasks/台本.md', name: '台本', subtasks: [{ path: 'Tasks/第1回.md', name: '第1回', subtasks: [] }] }],
      addableTasks: [{ id: 'Tasks/告知.md', name: '告知' }],
      onSubmit: jest.fn(async () => undefined),
    }).open()
    const input = document.querySelector<HTMLInputElement>('.ai-task-link-row--project-task .ai-task-link-row__input')!
    const offer = async (typed: string) => {
      input.value = typed
      input.dispatchEvent(new Event('input'))
      await tick()
      return document.querySelector<HTMLElement>('.suggestion-item.is-create')
    }
    expect(await offer('第1回')).toBeNull()
    await offer('告知')
    document.querySelector<HTMLElement>('.suggestion-item[data-id="Tasks/告知.md"]')!.click()
    await tick()
    // Picked, so the list no longer has it, but it is still not a new task.
    expect(await offer('告知')).toBeNull()
    ;(await offer('サムネイル'))!.click()
    await tick()
    expect(await offer('サムネイル')).toBeNull()
  })
})

describe('task changes', () => {
  test('an added task is linked to the project, before the renames', async () => {
    const v = vault({ 'Projects/講座.md': {}, 'Tasks/動画.md': { project: '[[広告]]', project_path: 'Projects/広告.md' } })
    const project = v.files.get('Projects/講座.md')!
    await saveTaskChanges(v.app, [], [], { project, addedPaths: ['Tasks/動画.md', 'Tasks/gone.md'] })
    expect(v.fm('Tasks/動画.md')).toEqual({ project: '[[講座]]' })
  })

  test('a task named like the project links to the project by its path', async () => {
    const v = vault({ 'Projects/講座.md': {}, 'Tasks/講座.md': {} })
    await saveTaskChanges(v.app, [], [], { project: v.files.get('Projects/講座.md')!, addedPaths: ['Tasks/講座.md'] })
    expect(v.fm('Tasks/講座.md')).toEqual({ project: '[[Projects/講座]]' })
  })

  test('the addable tasks are those not in the project, named by title, with their project as context', () => {
    const v = vault({
      'Projects/講座.md': {},
      'Projects/広告.md': {},
      'Tasks/台本.md': { project: '[[講座]]' },
      'Tasks/動画.md': { project: '[[広告]]' },
      'Tasks/x.md': { title: '請求書' },
    })
    const plugin = {
      app: v.app,
      settings: {},
      pathManager: { getTaskFolderPath: () => 'Tasks' },
    } as unknown as Parameters<typeof listAddableTasks>[0]
    expect(listAddableTasks(plugin, v.files.get('Projects/講座.md')!)).toEqual([
      { id: 'Tasks/x.md', name: '請求書' },
      { id: 'Tasks/動画.md', name: '動画', context: '広告' },
    ])
  })

  test('a removed task only loses its project link; its note stays', async () => {
    const v = vault({ 'Tasks/台本.md': { project: '[[講座]]', project_path: 'Projects/講座.md', target_date: '2026-12-05' } })
    await saveTaskChanges(v.app, [], ['Tasks/台本.md'])
    expect(v.fm('Tasks/台本.md')).toEqual({ target_date: '2026-12-05' })
    expect(v.files.has('Tasks/台本.md')).toBe(true)
  })

  test('a renamed task is renamed like a project note, its title with it', async () => {
    const v = vault({ 'Tasks/台本.md': { title: '台本' }, 'Tasks/告知.md': {} })
    const plans = planTaskRenames(v.app, [{ path: 'Tasks/台本.md', name: '台本を書く' }])
    expect(plans.map((plan) => plan.target)).toEqual(['Tasks/台本を書く.md'])
    await saveTaskChanges(v.app, plans, [])
    expect(v.app.fileManager.renameFile).toHaveBeenCalledTimes(1)
    expect(v.fm('Tasks/台本を書く.md')).toEqual({ title: '台本を書く' })
  })

  test('a name already taken is refused before anything is saved', () => {
    const v = vault({ 'Tasks/台本.md': {}, 'Tasks/告知.md': {} })
    expect(() => planTaskRenames(v.app, [{ path: 'Tasks/台本.md', name: '告知' }])).toThrow()
    expect(v.app.fileManager.renameFile).not.toHaveBeenCalled()
  })
})

describe('task changes: edge cases', () => {
  test('two tasks renamed to the same new name are refused before anything is saved', () => {
    const v = vault({ 'Tasks/台本.md': {}, 'Tasks/告知.md': {} })
    expect(() =>
      planTaskRenames(v.app, [
        { path: 'Tasks/台本.md', name: '同じ名前' },
        { path: 'Tasks/告知.md', name: '同じ名前' },
      ]),
    ).toThrow()
    expect(v.app.fileManager.renameFile).not.toHaveBeenCalled()
  })

  test('a name equal to the note name still changes a different title', async () => {
    const v = vault({ 'Tasks/Script.md': { title: 'Draft script' } })
    const plans = planTaskRenames(v.app, [{ path: 'Tasks/Script.md', name: 'Script' }])
    expect(plans.map((plan) => plan.target)).toEqual([null])
    await saveTaskChanges(v.app, plans, [])
    expect(v.app.fileManager.renameFile).not.toHaveBeenCalled()
    expect(v.fm('Tasks/Script.md')).toEqual({ title: 'Script' })
  })

  test('a removed subtask leaves a parent that stays, and keeps one removed with it', async () => {
    const v = vault({
      'Tasks/親.md': { project: '[[講座]]' },
      'Tasks/子.md': { project: '[[講座]]', parent_task: '[[親]]' },
      'Tasks/孫.md': { project: '[[講座]]', parent_task: '[[子]]' },
    })
    await saveTaskChanges(v.app, [], ['Tasks/子.md', 'Tasks/孫.md'])
    expect(v.fm('Tasks/子.md')).toEqual({})
    expect(v.fm('Tasks/孫.md')).toEqual({ parent_task: '[[子]]' })
    expect(v.fm('Tasks/親.md')).toEqual({ project: '[[講座]]' })
  })
})

describe('openProjectInstructionsEditor', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    jest.restoreAllMocks()
    ;(startProjectSession as jest.Mock).mockClear()
  })

  function setup(licensed: boolean, taskTitle?: string) {
    const v = vault({
      'Projects/講座.md': {},
      'Tasks/台本.md': { project: '[[講座]]', ...(taskTitle ? { title: taskTitle } : {}) },
      'Tasks/第1回.md': { project: '[[講座]]', parent_task: '[[台本]]' },
      'Tasks/別件.md': {},
    })
    const read = jest.spyOn(ProjectInstructionsStore.prototype, 'read').mockResolvedValue('指示')
    const save = jest.spyOn(ProjectInstructionsStore.prototype, 'save').mockResolvedValue(null)
    const plugin = {
      app: v.app,
      settings: {},
      pathManager: { getTaskFolderPath: () => 'Tasks', getProjectFolderPath: () => 'Projects' },
      licenseManager: { isActive: () => licensed },
    }
    return { v, read, save, plugin }
  }

  test('without Pro, AGENTS.md is neither read nor written, and the tasks are listed', async () => {
    const { v, read, save, plugin } = setup(false)
    await openProjectInstructionsEditor(plugin as never, v.files.get('Projects/講座.md')!)
    expect(document.querySelector('.project-instructions-input')).toBeNull()
    const names = Array.from(document.querySelectorAll<HTMLInputElement>('.project-edit-tasks__name')).map((input) => input.value)
    expect(names).toEqual(['台本', '第1回'])
    document.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()
    await flush()
    expect(read).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })

  async function openForBrainstorm(taskTitle?: string, prepare?: (v: ReturnType<typeof vault>) => void, goals = false) {
    const { v, save, plugin } = setup(true, taskTitle)
    for (const file of v.files.values()) Object.assign(file, { stat: { mtime: 1 } })
    prepare?.(v)
    if (goals) Object.assign(plugin.settings, { goalFeatureEnabled: true, goalsFolder: 'Goals' })
    const keymap = { pushScope: jest.fn(), popScope: jest.fn() }
    Object.assign(v.app, { keymap })
    Object.assign(plugin, { aiTaskManager: { startAgentSession: jest.fn(), preparePickedRun: jest.fn(), startPickedAgentSession: jest.fn() } })
    Object.assign(plugin.settings, { aiTaskEnabled: true, aiTaskEnabledHosts: ['antigravity'] })
    Object.assign(plugin.pathManager, { getAiLogsPath: () => '', getAiLogsMonthPath: () => '' })
    const open = jest.spyOn(ProjectEditModal.prototype, 'openWithFocus')
    await openProjectInstructionsEditor(plugin as never, v.files.get('Projects/講座.md')!)
    const modal = open.mock.instances[0] as unknown as ProjectEditModal
    const ai = modal.contentEl.querySelector<HTMLButtonElement>('.project-edit-ai')!
    const draft = modal.contentEl.querySelector<HTMLTextAreaElement>('.project-instructions-input')!
    draft.value = 'Keep me'
    const pick = async () => {
      ai.click()
      await flush()
      document.querySelector<HTMLButtonElement>('[data-ai-start="antigravity"]')!.click()
      // The real store serializes room writes, including retries after a failed link.
      for (let i = 0; i < 8; i++) await flush()
    }
    return { v, modal, ai, draft, keymap, save, pick, plugin }
  }

  async function saveNormally(modal: ProjectEditModal) {
    modal.contentEl.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()
    for (let i = 0; i < 8; i++) await flush()
  }

  test.each(['cancel', 'close', 'without goal', 'saving', 'locked', 'expired', 'instructions', 'added task', 'confirmed'])(
    'a confirmed project draft is fixed until launch or cancellation (%s)', async stage => {
      const goal = Object.assign(makeFile('Goals/Alpha.md'), { stat: { mtime: 1 } })
      const note = Object.assign(makeFile('Rooms/A/AGENTS.md'), { stat: { mtime: 1 } })
      const { v, modal, draft, ai, save, pick, plugin } = await openForBrainstorm(undefined, v => {
        const folder = Object.assign(new TFolder(), { path: 'Goals', children: [goal] })
        const lookup = v.app.vault.getAbstractFileByPath
        Object.assign(v.app.vault, { getAbstractFileByPath: (key: string) => key === folder.path ? folder : lookup(key) })
        v.files.set(goal.path, goal)
        v.files.set(note.path, note)
        Object.assign(v.fm('Projects/講座.md')!, { goal: '[[Alpha]]', ai_instructions: '[[Rooms/A/AGENTS]]' })
      }, stage !== 'without goal')
      let release!: () => void
      const wait = new Promise<void>(resolve => { release = resolve })
      const send = jest.fn()
      const lookup = jest.fn(async ({ current, prompt }: { current: () => boolean; prompt: string }) => {
        await wait
        if (current()) send(prompt)
        throw Object.assign(new Error('mock terminal'), { name: 'AiPickCancelledError' })
      })
      Object.assign(v.app, { workspace: { getLeavesOfType: () => [{ view: {} }] } })
      Object.assign(v.app.vault, { adapter: { exists: async (path: string) => path.endsWith('inbox') } })
      Object.assign(plugin, { aiTaskManager: { startAgentSession: jest.fn(), preparePickedRun: jest.fn(), startPickedAgentSession: lookup } })
      const real = jest.requireActual<typeof import('@/features/goal/goalSession')>('@/features/goal/goalSession')
      jest.mocked(startProjectSession).mockImplementationOnce(real.startProjectSession)
      let body = ''
      save.mockImplementationOnce(async (_file, text) => {
        if (stage === 'saving') await wait
        body = text
        note.stat.mtime++
        return note
      })
      if (stage === 'added task') {
        const input = modal.contentEl.querySelector<HTMLInputElement>('.ai-task-link-row--project-task input')!
        input.value = '別件'
        input.dispatchEvent(new Event('input'))
        await flush()
        document.querySelector<HTMLElement>('.suggestion-item')!.click()
        await flush()
      }
      const cancel = modal.contentEl.querySelector<HTMLButtonElement>('.mod-cancel')!
      await pick()
      expect(save).toHaveBeenCalledTimes(1)
      expect(lookup).toHaveBeenCalledTimes(stage === 'saving' ? 0 : 1)
      if (stage === 'locked') {
        expect(draft.disabled || draft.readOnly).toBe(true)
        expect(Array.from(modal.contentEl.querySelectorAll<HTMLInputElement>('input')).every(el => el.disabled || el.readOnly)).toBe(true)
        expect(modal.contentEl.querySelector<HTMLButtonElement>('.project-edit-tasks__remove')!.disabled).toBe(true)
        expect(ai.disabled).toBe(true)
        expect(cancel.disabled).toBe(false)
      }
      if (stage === 'close') modal.close()
      else if (stage === 'expired') goal.stat.mtime++
      else if (stage === 'instructions') note.stat.mtime++
      else if (stage === 'added task') {
        expect(v.fm('Tasks/別件.md')!.project).toBe('[[講座]]')
        v.files.set('Tasks/別件.md', makeFile('Tasks/別件.md'))
      }
      else if (stage !== 'confirmed') cancel.click()
      release()
      for (let i = 0; i < 8; i++) await flush()
      expect(body).toBe('Keep me')
      expect(send).toHaveBeenCalledTimes(stage === 'confirmed' ? 1 : 0)
      if (stage === 'confirmed') expect(send).toHaveBeenCalledWith(expect.stringContaining(note.path))
      if (stage === 'saving') expect(startProjectSession).not.toHaveBeenCalled()
      const stale = ['expired', 'instructions', 'added task'].includes(stage)
      expect(draft.isConnected).toBe(stale)
      if (stale) {
        expect(draft.disabled || draft.readOnly).toBe(false)
        expect(ai.disabled).toBe(false)
      }
    },
  )

  function mockTaskContent(v: ReturnType<typeof vault>) {
    const bodies = new Map<TFile, string>()
    const read = async (file: TFile) => {
      const fields = Object.entries(v.fm(file.path)!).map(([key, value]) => key + ': ' + JSON.stringify(value))
      return ['---', ...fields, '---', bodies.get(file) ?? 'Body'].join('\n')
    }
    Object.assign(v.app.vault, { read, cachedRead: read })
    return bodies
  }

  test.each(['old name reused', 'automatic', 'ordinary', 'immediate', 'renamed', 'third attempt', 'failed repair', 'other', 'body', 'replaced', 'during repair'])(
    'an added task stays linked to the same renamed project (%s)', async stage => {
      const { v, modal, pick, draft } = await openForBrainstorm(undefined, v => {
        v.fm('Projects/講座.md')!.title = '講座'
      })
      const bodies = mockTaskContent(v)
      const task = v.files.get('Tasks/別件.md')!
      const project = v.files.get('Projects/講座.md')!
      const input = modal.contentEl.querySelector<HTMLInputElement>('.ai-task-link-row--project-task input')!
      input.value = '別件'
      input.dispatchEvent(new Event('input'))
      await flush()
      document.querySelector<HTMLElement>('.suggestion-item')!.click()
      await flush()
      const added = modal.contentEl.querySelector<HTMLInputElement>('.is-added .project-edit-tasks__name')!
      expect(added.value).toBe('別件')
      if (stage === 'renamed') added.value = 'New task'
      modal.contentEl.querySelector<HTMLInputElement>('.project-edit-title')!.value = 'New'
      const write = v.app.fileManager.processFrontMatter
      const real = write.getMockImplementation()!
      let failures = stage === 'immediate' ? 0 : stage === 'third attempt' ? 2 : 1
      let taskWrites = 0
      write.mockImplementation(async (file, edit) => {
        if (file === project && failures-- > 0) throw new Error('locked')
        if (file === task) taskWrites++
        if (file === task && taskWrites === 2 && stage === 'failed repair') throw new Error('retry later')
        if (file === task && taskWrites === 2 && stage === 'during repair') {
          v.files.set(file.path, makeFile(file.path))
          v.fm(file.path)!.project = '[[Other]]'
        }
        await real(file, edit)
        file.stat.mtime++
      })
      await pick()
      expect(project.path).toBe('Projects/New.md')
      if (stage !== 'immediate') {
        expect(draft.isConnected).toBe(true)
        expect(startProjectSession).not.toHaveBeenCalled()
        expect(v.fm(task.path)!.project).toBe('[[講座]]')
        v.files.set('Projects/講座.md', makeFile('Projects/講座.md'))
        if (['automatic', 'ordinary', 'body', 'other'].includes(stage)) {
          v.fm(task.path)!.project = stage === 'other' ? '[[Other]]' : '[[New]]'
          task.stat.mtime++
          if (stage === 'body') bodies.set(task, 'External edit')
        }
        if (stage === 'replaced') v.files.set(task.path, makeFile(task.path))
        if (stage === 'third attempt' || stage === 'failed repair') {
          await pick()
          expect(startProjectSession).not.toHaveBeenCalled()
          expect(draft.isConnected).toBe(true)
        }
        if (stage === 'ordinary') await saveNormally(modal)
        else await pick()
      }
      const stale = ['other', 'body', 'replaced', 'during repair'].includes(stage)
      expect(draft.isConnected).toBe(stale)
      expect(startProjectSession).toHaveBeenCalledTimes(stale || stage === 'ordinary' ? 0 : 1)
      if (stale) {
        if (stage === 'other' || stage === 'during repair') expect(v.fm(task.path)!.project).toBe('[[Other]]')
        return
      }
      expect(v.fm(task.path)!.project).toBe('[[New]]')
      expect(v.fm(project.path)!.title).toBe('New')
      expect(taskWrites).toBe(stage === 'failed repair' ? 3 : ['automatic', 'ordinary'].includes(stage) ? 1 : 2)
      if (stage !== 'ordinary') expect(jest.mocked(startProjectSession).mock.calls[0][2].existingTasks).toContain(added.value)
    },
  )

  test.each(['retry', 'correct', 'ordinary', 'reused', 'index', 'index corrected', 'replacement', 'body', 'wrong parent'])(
    'a late parent link rewrite cannot lose the moved child or its pending title (%s)', async stage => {
      const { v, modal, pick, draft } = await openForBrainstorm(undefined, v => {
        v.fm('Tasks/第1回.md')!.title = '第1回'
      })
      const bodies = mockTaskContent(v)
      const child = v.files.get('Tasks/第1回.md')!
      const fields = modal.contentEl.querySelectorAll<HTMLInputElement>('.project-edit-tasks__name')
      fields[0].value = 'Parent'
      fields[1].value = 'Child'
      const write = v.app.fileManager.processFrontMatter
      const real = write.getMockImplementation()!
      write.mockImplementationOnce(async (file, edit) => {
        v.fm(file.path)!.parent_task = stage === 'wrong parent' ? '[[Other]]' : '[[Parent]]'
        if (stage === 'body') bodies.set(child, 'Edited elsewhere')
        file.stat.mtime++
        await real(file, edit)
      })
      await pick()
      expect(child.path).toBe('Tasks/Child.md')
      expect(draft.isConnected).toBe(true)
      expect(startProjectSession).not.toHaveBeenCalled()
      if (stage === 'replacement') v.files.set(child.path, makeFile(child.path))
      if (stage === 'reused') v.files.set('Tasks/第1回.md', makeFile('Tasks/第1回.md'))
      if (stage.startsWith('index')) {
        const indexed = v.app.metadataCache.getFileCache
        Object.assign(v.app.metadataCache, { getFileCache: (file: TFile) => file === child ? null : indexed(file) })
      }
      if (stage !== 'retry' && stage !== 'index') fields[1].value = 'Correction'
      if (stage === 'ordinary') await saveNormally(modal)
      else await pick()
      const stale = ['body', 'replacement', 'wrong parent'].includes(stage)
      expect(draft.isConnected).toBe(stale)
      expect(startProjectSession).toHaveBeenCalledTimes(stale || stage === 'ordinary' ? 0 : 1)
      expect(child.basename).toBe(stale ? 'Child' : fields[1].value)
      expect(v.fm(child.path)!.title).toBe(stale ? '第1回' : fields[1].value)
      if (!stale && stage !== 'ordinary') {
        expect(jest.mocked(startProjectSession).mock.calls[0][2].existingTasks).toEqual(['Parent', fields[1].value])
      }
    },
  )

  async function retryProjectTitle(add?: string) {
    const { v, modal, pick, draft } = await openForBrainstorm(undefined, v => {
      v.fm('Projects/講座.md')!.title = '講座'
      if (add === 'previous') {
        v.files.set('Projects/Other.md', makeFile('Projects/Other.md'))
        Object.assign(v.fm('Tasks/別件.md')!, { project: '[[Other]]', project_path: 'Projects/Other.md' })
      }
    })
    const bodies = mockTaskContent(v)
    const project = v.files.get('Projects/講座.md')!
    const task = v.files.get('Tasks/別件.md')!
    if (add) {
      const input = modal.contentEl.querySelector<HTMLInputElement>('.ai-task-link-row--project-task input')!
      input.value = '別件'
      input.dispatchEvent(new Event('input'))
      await flush()
      document.querySelector<HTMLElement>('.suggestion-item')!.click()
      await flush()
      if (add === 'renamed') modal.contentEl.querySelector<HTMLInputElement>('.is-added .project-edit-tasks__name')!.value = 'Moved'
    }
    modal.contentEl.querySelector<HTMLInputElement>('.project-edit-title')!.value = 'New'
    const write = v.app.fileManager.processFrontMatter
    const real = write.getMockImplementation()!
    let locked = true
    write.mockImplementation(async (file, edit) => {
      if (file === project && locked) {
        locked = false
        throw new Error('locked')
      }
      await real(file, edit)
      file.stat.mtime++
    })
    await pick()
    expect(project.basename).toBe('New')
    expect(draft.isConnected).toBe(true)
    expect(startProjectSession).not.toHaveBeenCalled()
    write.mockClear()
    return { v, modal, pick, draft, bodies, project, task, write }
  }

  test.each(['rename', 'remove', 'ordinary rename', 'ordinary remove', 'replacement', 'body', 'different project'])(
    'a project title retry can edit a previously untouched row after link updates (%s)', async stage => {
      const { v, modal, pick, draft, bodies, project } = await retryProjectTitle()
      const parent = v.files.get('Tasks/台本.md')!
      const child = v.files.get('Tasks/第1回.md')!
      for (const file of [parent, child]) {
        v.fm(file.path)!.project = stage === 'different project' ? '[[Other]]' : '[[New]]'
        file.stat.mtime++
      }
      if (stage === 'replacement') v.files.set(parent.path, makeFile(parent.path))
      if (stage === 'body') bodies.set(parent, 'Edited elsewhere')
      const remove = stage.endsWith('remove')
      if (remove) modal.contentEl.querySelector<HTMLButtonElement>('.project-edit-tasks__remove')!.click()
      else modal.contentEl.querySelector<HTMLInputElement>('.project-edit-tasks__name')!.value = 'Script'
      const ordinary = stage.startsWith('ordinary')
      if (ordinary) await saveNormally(modal)
      else await pick()
      const stale = ['body', 'replacement', 'different project'].includes(stage)
      expect(draft.isConnected).toBe(stale)
      expect(startProjectSession).toHaveBeenCalledTimes(stale || ordinary ? 0 : 1)
      expect(v.fm(project.path)!.title).toBe(stale ? '講座' : 'New')
      expect(parent.basename).toBe(stale || remove ? '台本' : 'Script')
      if (remove) {
        expect(v.fm(parent.path)!.project).toBeUndefined()
        expect(v.fm(child.path)!.project).toBeUndefined()
      }
      if (!stale && !ordinary) {
        expect(jest.mocked(startProjectSession).mock.calls[0][2].existingTasks).toEqual(remove ? [] : ['Script', '第1回'])
      }
    },
  )

  test.each(['undo', 'ordinary', 'renamed', 'previous', 'auto', 'other', 'replacement', 'body', 'during undo', 'retry'])(
    'a cancelled addition is not repaired into the renamed project (%s)', async stage => {
      const { v, modal, pick, draft, bodies, task, write } = await retryProjectTitle(stage)
      expect(v.fm(task.path)!.project).toBe('[[講座]]')
      modal.contentEl.querySelector<HTMLButtonElement>('.is-added .project-edit-tasks__remove')!.click()
      if (stage === 'replacement') v.files.set(task.path, makeFile(task.path))
      if (['auto', 'other', 'body'].includes(stage)) {
        v.fm(task.path)!.project = stage === 'other' ? '[[Other]]' : '[[New]]'
        if (stage === 'body') bodies.set(task, 'External edit')
        task.stat.mtime++
      }
      if (stage === 'retry') {
        const real = write.getMockImplementation()!
        let locked = true
        write.mockImplementation(async (file, edit) => {
          if (file !== task && locked) {
            locked = false
            throw new Error('still locked')
          }
          await real(file, edit)
        })
        await pick()
        expect(draft.isConnected).toBe(true)
        expect(startProjectSession).not.toHaveBeenCalled()
        expect(v.fm(task.path)!.project).toBeUndefined()
        write.mockClear()
      }
      if (stage === 'during undo') {
        const real = write.getMockImplementation()!
        write.mockImplementation(async (file, edit) => {
          if (file === task) {
            v.fm(task.path)!.project = '[[Other]]'
            task.stat.mtime++
          }
          await real(file, edit)
        })
      }
      if (stage === 'ordinary') await saveNormally(modal)
      else await pick()
      expect(draft.isConnected).toBe(false)
      expect(startProjectSession).toHaveBeenCalledTimes(stage === 'ordinary' ? 0 : 1)
      if (stage !== 'ordinary') expect(jest.mocked(startProjectSession).mock.calls[0][2].existingTasks).toEqual(['台本', '第1回'])
      if (['replacement', 'body', 'other', 'retry'].includes(stage)) expect(write.mock.calls.some(([f]) => f === task)).toBe(false)
      if (stage === 'previous') expect(v.fm(task.path)).toEqual({ project: '[[Other]]', project_path: 'Projects/Other.md' })
      else if (stage === 'other' || stage === 'during undo') expect(v.fm(task.path)!.project).toBe('[[Other]]')
      else if (stage === 'body') expect(v.fm(task.path)!.project).toBe('[[New]]')
      else if (stage !== 'replacement') expect(v.fm(task.path)!.project).toBeUndefined()
      if (stage === 'renamed') expect(task.basename).toBe('Moved')
    },
  )

  test.each(['automatic', 'ordinary', 'unrelated body', 'different parent', 'replacement', 'retry'])(
    'joint parent and child rename verifies only parent_task changed (%s)', async stage => {
      const { v, modal, pick, draft } = await openForBrainstorm()
      const bodies = mockTaskContent(v)
      const parent = v.files.get('Tasks/台本.md')!
      const child = v.files.get('Tasks/第1回.md')!
      const fields = modal.contentEl.querySelectorAll<HTMLInputElement>('.project-edit-tasks__name')
      fields[0].value = 'Parent'
      fields[1].value = 'Child'
      const move = v.app.fileManager.renameFile
      const real = move.getMockImplementation()!
      let unreadable = stage === 'retry'
      const read = v.app.vault.read
      Object.assign(v.app.vault, { read: async (file: TFile) => {
        if (file === child && parent.basename === 'Parent' && unreadable) throw new Error('index pending')
        return read(file)
      } })
      move.mockImplementation(async (file, path) => {
        await real(file, path)
        if (file !== parent) return
        v.fm(child.path)!.parent_task = stage === 'different parent' ? '[[Other]]' : '[[Parent]]'
        if (stage === 'unrelated body') bodies.set(child, 'External edit')
        if (stage === 'replacement') v.files.set(child.path, makeFile(child.path))
        child.stat.mtime++
      })
      if (stage === 'ordinary') await saveNormally(modal)
      else await pick()
      if (stage === 'retry') {
        expect(move).toHaveBeenCalledTimes(1)
        expect(draft.isConnected).toBe(true)
        expect(startProjectSession).not.toHaveBeenCalled()
        unreadable = false
        await pick()
      }
      const stale = ['different parent', 'replacement', 'unrelated body'].includes(stage)
      expect(move).toHaveBeenCalledTimes(stale ? 1 : 2)
      expect(child.path).toBe(stale ? 'Tasks/第1回.md' : 'Tasks/Child.md')
      expect(draft.isConnected).toBe(stale)
      expect(startProjectSession).toHaveBeenCalledTimes(stale || stage === 'ordinary' ? 0 : 1)
      if (!stale && stage !== 'ordinary') {
        expect(jest.mocked(startProjectSession).mock.calls[0][2].existingTasks).toEqual(['Parent', 'Child'])
      }
    },
  )

  test.each(['picker', 'saving', 'lookup', 'control'])('the editor keeps the selected goal ancestry through %s', async stage => {
    const goal = makeFile('Goals/Alpha.md')
    const parent = makeFile('Goals/Beta.md')
    const { v, draft, ai, save, plugin } = await openForBrainstorm(undefined, v => {
      const folder = Object.assign(new TFolder(), { path: 'Goals', children: [goal, parent] })
      const lookup = v.app.vault.getAbstractFileByPath
      Object.assign(v.app.vault, { getAbstractFileByPath: (path: string) => path === folder.path ? folder : lookup(path) })
      v.files.set(goal.path, goal)
      v.files.set(parent.path, parent)
      const cache = v.app.metadataCache.getFileCache
      Object.assign(v.app.metadataCache, { getFileCache: (file: TFile) =>
        file === goal ? { frontmatter: { parent_goal: '[[Beta]]' } } : cache(file) })
      v.fm('Projects/講座.md')!.goal = '[[Alpha]]'
    }, true)
    const change = () => v.files.set(parent.path, makeFile(parent.path))
    const send = jest.fn()
    if (stage === 'lookup') {
      Object.assign(v.app, { workspace: { getLeavesOfType: () => [{ view: {} }] } })
      Object.assign(v.app.vault, { adapter: { exists: async (key: string) => key.endsWith('inbox') } })
      Object.assign(plugin, { aiTaskManager: { startAgentSession: jest.fn(), preparePickedRun: jest.fn(),
        startPickedAgentSession: ({ current }: { current: () => boolean }) => {
          change()
          if (current()) send()
          throw Object.assign(new Error('expired'), { name: 'AiPickCancelledError' })
        } } })
      const real = jest.requireActual<typeof import('@/features/goal/goalSession')>('@/features/goal/goalSession')
      jest.mocked(startProjectSession).mockImplementationOnce(real.startProjectSession)
    }
    if (stage === 'saving') save.mockImplementationOnce(async () => { change(); return null })
    ai.click()
    await flush()
    if (stage === 'picker') change()
    document.querySelector<HTMLButtonElement>('[data-ai-start="antigravity"]')!.click()
    for (let i = 0; i < 10; i++) await flush()
    expect(send).not.toHaveBeenCalled()
    expect(save).toHaveBeenCalledTimes(stage === 'picker' ? 0 : 1)
    expect(startProjectSession).toHaveBeenCalledTimes(stage === 'control' || stage === 'lookup' ? 1 : 0)
    expect(draft.isConnected).toBe(stage !== 'control')
    expect(draft.value).toBe('Keep me')
  })

  test.each(['parent body', 'both', 'ordinary', 'correction', 'external', 'wrong parent', 'replacement'])(
    'task moves follow mutual body links separately from the parent field (%s)', async stage => {
      const { v, modal, pick, draft } = await openForBrainstorm('台本', v => {
        v.fm('Tasks/第1回.md')!.title = '第1回'
        v.fm('Projects/講座.md')!.title = '講座'
      })
      const bodies = mockTaskContent(v)
      const parent = v.files.get('Tasks/台本.md')!
      const child = v.files.get('Tasks/第1回.md')!
      const fields = modal.contentEl.querySelectorAll<HTMLInputElement>('.project-edit-tasks__name')
      fields[0].value = 'Parent'
      fields[1].value = 'Child'
      const refer = (file: TFile) => 'Refer [[' + file.basename + '|first]] and [again](./' + file.basename + '.md)'
      bodies.set(parent, refer(child))
      if (stage !== 'parent body') bodies.set(child, refer(parent))
      const move = v.app.fileManager.renameFile
      const real = move.getMockImplementation()!
      move.mockImplementation(async (file, path) => {
        await real(file, path)
        if (file === parent) {
          v.fm(child.path)!.parent_task = stage === 'wrong parent' ? '[[別件]]' : '[[Parent]]'
          if (stage !== 'parent body') bodies.set(child, refer(parent))
          child.stat.mtime++
        } else if (file === child) {
          bodies.set(parent, refer(child) + (stage === 'external' ? ' changed' : ''))
          parent.stat.mtime++
          if (stage === 'replacement') v.files.set(parent.path, makeFile(parent.path))
        }
      })
      if (stage === 'correction') {
        modal.contentEl.querySelector<HTMLInputElement>('.project-edit-title')!.value = 'New'
        const write = v.app.fileManager.processFrontMatter
        const realWrite = write.getMockImplementation()!
        write.mockImplementationOnce(realWrite).mockImplementationOnce(realWrite).mockRejectedValueOnce(new Error('locked'))
        await pick()
        expect(startProjectSession).not.toHaveBeenCalled()
        expect(child.basename).toBe('Child')
        fields[1].value = 'Correction'
      }
      if (stage === 'ordinary') await saveNormally(modal)
      else await pick()
      const stale = ['external', 'wrong parent', 'replacement'].includes(stage)
      if (stale) await saveNormally(modal)
      expect(draft.isConnected).toBe(stale)
      expect(startProjectSession).toHaveBeenCalledTimes(stale || stage === 'ordinary' ? 0 : 1)
      if (stage === 'wrong parent') expect(child.basename).toBe('第1回')
      if (stale) return
      expect(v.fm(parent.path)!.title).toBe('Parent')
      expect(v.fm(child.path)).toMatchObject({ title: fields[1].value, parent_task: '[[Parent]]' })
      expect(bodies.get(parent)).toBe(refer(child))
    },
  )

  test.each(['project', 'task', 'ordinary', 'correction', 'external', 'replacement', 'wrong link'])(
    'the selected goal can follow editor moves without accepting other purpose changes (%s)', async stage => {
      const goal = Object.assign(makeFile('Goals/Alpha.md'), { stat: { mtime: 1 } })
      const { v, modal, pick, draft } = await openForBrainstorm('台本', v => {
        const folder = Object.assign(new TFolder(), { path: 'Goals', children: [goal] })
        const lookup = v.app.vault.getAbstractFileByPath
        Object.assign(v.app.vault, { getAbstractFileByPath: (path: string) => path === folder.path ? folder : lookup(path) })
        v.files.set(goal.path, goal)
        Object.assign(v.fm('Projects/講座.md')!, { goal: '[[Alpha]]', title: '講座' })
      }, true)
      const bodies = mockTaskContent(v)
      const read = v.app.vault.read
      Object.assign(v.app.vault, { read: (file: TFile) => file === goal ? bodies.get(goal) : read(file) })
      const target = v.files.get(stage === 'task' ? 'Tasks/台本.md' : 'Projects/講座.md')!
      const purpose = () => 'Purpose [[' + target.basename + ']] and [note](../' + target.path + '#Section)'
      bodies.set(goal, purpose())
      const field = modal.contentEl.querySelector<HTMLInputElement>(stage === 'task' ? '.project-edit-tasks__name' : '.project-edit-title')!
      field.value = 'Edited'
      const move = v.app.fileManager.renameFile
      const real = move.getMockImplementation()!
      move.mockImplementation(async (file, path) => {
        await real(file, path)
        if (file !== target) return
        bodies.set(goal, stage === 'wrong link' ? purpose().replace('[[Edited]]', '[[別件]]')
          : purpose() + (stage === 'external' ? ' new purpose' : ''))
        goal.stat.mtime++
        if (stage === 'replacement') v.files.set(goal.path, makeFile(goal.path))
      })
      if (stage === 'correction') {
        v.app.fileManager.processFrontMatter.mockRejectedValueOnce(new Error('locked'))
        await pick()
        expect(target.basename).toBe('Edited')
        expect(startProjectSession).not.toHaveBeenCalled()
        field.value = 'Corrected'
      }
      if (stage === 'ordinary') await saveNormally(modal)
      else await pick()
      const stale = ['external', 'replacement', 'wrong link'].includes(stage)
      if (stale) {
        field.value = 'Blocked'
        await saveNormally(modal)
        expect(target.basename).toBe('Edited')
      }
      expect(draft.isConnected).toBe(stale)
      expect(startProjectSession).toHaveBeenCalledTimes(stale || stage === 'ordinary' ? 0 : 1)
      if (stale) return
      expect(v.fm(target.path)!.title).toBe(field.value)
      if (stage !== 'ordinary') expect(jest.mocked(startProjectSession).mock.calls[0][2].goalCurrent?.()).toBe(true)
    },
  )

  test.each(['markdown project', 'markdown instructions', 'ordinary markdown project', 'ordinary markdown instructions',
    'markdown retry', 'markdown delayed correction', 'markdown external', 'markdown wrong path', 'project', 'instructions', 'ordinary project', 'ordinary instructions', 'late', 'room', 'retry', 'ordinary delayed', 'delayed correction', 'body', 'wrong link', 'replacement'])(
    'only the editor’s own link updates may change the project or its draft (%s)', async stage => {
      const path = 'Rooms/Custom/AGENTS.md'
      const room = Object.assign(makeFile(path), { stat: { mtime: 1 } })
      const { v, modal, draft, pick, save } = await openForBrainstorm('台本', v => {
        v.files.set(room.path, room)
        Object.assign(v.fm('Projects/講座.md')!, { ai_instructions: '[[Rooms/Custom/AGENTS]]', title: '講座' })
      })
      save.mockRestore()
      const project = v.files.get('Projects/講座.md')!
      const task = v.files.get('Tasks/台本.md')!
      const subject = stage.includes('project') || stage === 'late' ? project : room
      const old = stage === 'room' ? '講座' : '台本'
      const markdown = stage.includes('markdown')
      const next = stage === 'room' ? 'New' : markdown ? 'New Script' : 'Script'
      const link = (name: string) => markdown
        ? 'Link [draft](' + (subject === project ? '../' : '../../') + (stage === 'markdown wrong path' && name === next ? 'Notes/' : 'Tasks/')
          + encodeURIComponent(name) + '.md#Intro) and [[' + name + '|alias]]'
        : 'Link [[' + name + ']] and [[' + name + '|alias]]'
      const original = link(old)
      draft.value = subject === room ? original : 'Keep me'
      const bodies = new Map([[project, original], [room, draft.value]])
      const read = async (file: TFile) => bodies.get(file) ?? ''
      Object.assign(v.app.vault, { read, cachedRead: read, process: async (file: TFile, edit: (text: string) => string) => {
        bodies.set(file, edit(bodies.get(file)!))
        file.stat.mtime++
      } })
      const field = stage === 'room' ? '.project-edit-title' : '.project-edit-tasks__name'
      modal.contentEl.querySelector<HTMLInputElement>(field)!.value = next
      const move = v.app.fileManager.renameFile
      const real = move.getMockImplementation()!
      const change = () => {
        const replacement = stage === 'wrong link' ? 'Other' : next
        bodies.set(subject, bodies.get(subject)!.replace(original, link(replacement)) + (['body', 'markdown external'].includes(stage) ? 'External edit' : ''))
        subject.stat.mtime++
        if (stage === 'replacement') v.files.set(subject.path, makeFile(subject.path))
      }
      move.mockImplementation(async (file, path) => {
        await real(file, path)
        if (stage !== 'late') change()
      })
      const write = v.app.fileManager.processFrontMatter
      const writeReal = write.getMockImplementation()!
      if (stage === 'late') write.mockImplementationOnce(async (file, edit) => { change(); await writeReal(file, edit) })
      if (stage.endsWith('retry') || stage.includes('delayed')) {
        modal.contentEl.querySelector<HTMLInputElement>('.project-edit-title')!.value = 'New'
        write.mockImplementationOnce(writeReal).mockRejectedValueOnce(new Error('title locked'))
        move.mockImplementation(async (file, path) => { await real(file, path); if (file === task && stage.endsWith('retry')) change() })
      }
      const ordinary = stage.startsWith('ordinary')
      if (ordinary) await saveNormally(modal)
      else await pick()
      if (stage.endsWith('retry')) {
        expect(draft.isConnected).toBe(true)
        expect(draft.value).toContain(link(next))
        draft.value += ' with correction'
      }
      if (stage.includes('delayed')) {
        expect(draft.isConnected).toBe(true)
        change()
        if (stage === 'delayed correction') draft.value += ' with correction'
        if (stage === 'markdown delayed correction') draft.value = 'Corrected ' + draft.value
      }
      if (draft.isConnected && !ordinary) await pick()
      if (draft.isConnected) await saveNormally(modal)
      const stale = ['body', 'wrong link', 'replacement', 'markdown external', 'markdown wrong path'].includes(stage)
      expect(startProjectSession).toHaveBeenCalledTimes(stale || ordinary ? 0 : 1)
      expect(draft.isConnected).toBe(stale)
      if (stale) {
        expect(draft.value).toBe(original)
        if (stage === 'body') expect(bodies.get(subject)).toContain('External edit')
        return
      }
      expect(v.fm(task.path)!.title).toBe(task.basename)
      expect(v.fm(project.path)!.title).toBe(project.basename)
      expect(bodies.get(subject)!.trim()).toBe((stage === 'markdown delayed correction' ? 'Corrected ' : '') + link(next) + (['retry', 'markdown retry', 'delayed correction'].includes(stage) ? ' with correction' : ''))
    },
  )

  test.each(['both', 'early', 'correction', 'ordinary', 'body', 'wrong parent', 'wrong project'])(
    'a task can follow both its parent and its project in one write (%s)', async stage => {
      const { v, modal, pick, draft } = await openForBrainstorm(undefined, v => {
        v.fm('Tasks/第1回.md')!.title = '第1回'
        v.fm('Projects/講座.md')!.title = '講座'
      })
      const bodies = mockTaskContent(v)
      const project = v.files.get('Projects/講座.md')!
      const parent = v.files.get('Tasks/台本.md')!
      const child = v.files.get('Tasks/第1回.md')!
      const fields = modal.contentEl.querySelectorAll<HTMLInputElement>('.project-edit-tasks__name')
      fields[0].value = 'Parent'
      if (stage !== 'correction') fields[1].value = 'Child'
      modal.contentEl.querySelector<HTMLInputElement>('.project-edit-title')!.value = 'New'
      const move = v.app.fileManager.renameFile
      const real = move.getMockImplementation()!
      move.mockImplementation(async (file, path) => {
        await real(file, path)
        if (file === parent && stage === 'early') {
          v.fm(child.path)!.parent_task = '[[Parent]]'
          child.stat.mtime++
        }
        if (file !== project) return
        v.fm(child.path)!.parent_task = stage === 'wrong parent' ? '[[Other]]' : '[[Parent]]'
        v.fm(child.path)!.project = stage === 'wrong project' ? '[[Other]]' : '[[New]]'
        v.fm(parent.path)!.project = '[[New]]'
        if (stage === 'body') bodies.set(child, 'External edit')
        child.stat.mtime++
        parent.stat.mtime++
      })
      if (stage === 'correction') v.app.fileManager.processFrontMatter.mockRejectedValueOnce(new Error('locked'))
      if (stage === 'ordinary') await saveNormally(modal)
      else await pick()
      if (stage === 'correction') {
        expect(draft.isConnected).toBe(true)
        fields[1].value = 'Corrected'
      }
      if (draft.isConnected) {
        if (stage === 'ordinary') await saveNormally(modal)
        else await pick()
      }
      const stale = ['body', 'wrong parent', 'wrong project'].includes(stage)
      expect(draft.isConnected).toBe(stale)
      expect(startProjectSession).toHaveBeenCalledTimes(stale || stage === 'ordinary' ? 0 : 1)
      if (stale) return
      expect(v.fm(child.path)).toMatchObject({ parent_task: '[[Parent]]', project: '[[New]]', title: fields[1].value })
      expect(v.fm(project.path)!.title).toBe('New')
      if (stage !== 'ordinary') {
        const launch = jest.mocked(startProjectSession).mock.calls[0][2]
        expect(launch.goalCurrent?.()).toBe(true)
        expect(launch.existingTasks).toEqual(['Parent', fields[1].value])
      }
    },
  )

  test.each(['picker', 'edited', 'ordinary', 'saving', 'writing', 'after write', 'lookup', 'unrelated', 'unchanged'])(
    'the goal selected in the editor remains the displayed note through %s', async stage => {
      const alpha = Object.assign(makeFile('Goals/Alpha.md'), { stat: { mtime: 1 } })
      const beta = Object.assign(makeFile('Goals/Beta.md'), { stat: { mtime: 1 } })
      const { v, modal, draft, ai, save, pick, plugin } = await openForBrainstorm(undefined, v => {
        const folder = Object.assign(new TFolder(), { path: 'Goals', children: [alpha, beta] })
        const lookup = v.app.vault.getAbstractFileByPath
        Object.assign(v.app.vault, { getAbstractFileByPath: (path: string) => path === folder.path ? folder : lookup(path) })
        for (const goal of [alpha, beta]) v.files.set(goal.path, goal)
      }, true)
      const replace = () => {
        const path = alpha.path
        alpha.path = 'Goals/Moved.md'
        v.files.set(alpha.path, alpha)
        v.files.set(path, makeFile(path))
      }
      const select = async (name: string) => {
        const input = modal.contentEl.querySelector<HTMLInputElement>('.project-goal-field input')!
        input.value = name
        input.dispatchEvent(new Event('input'))
        await flush()
        document.querySelector<HTMLElement>('.suggestion-item')!.click()
        await flush()
        expect(input.value).toBe(name)
      }
      await select('Alpha')
      const send = jest.fn()
      const lookup = jest.fn(({ current }: { current: () => boolean }) => {
        replace()
        if (current()) send()
        throw Object.assign(new Error('expired'), { name: 'AiPickCancelledError' })
      })
      if (stage === 'lookup') {
        Object.assign(v.app, { workspace: { getLeavesOfType: () => [{ view: {} }] } })
        Object.assign(v.app.vault, { adapter: { exists: async (path: string) => path.endsWith('inbox') } })
        Object.assign(plugin, { aiTaskManager: { startAgentSession: jest.fn(), preparePickedRun: jest.fn(), startPickedAgentSession: lookup } })
        const real = jest.requireActual<typeof import('@/features/goal/goalSession')>('@/features/goal/goalSession')
        jest.mocked(startProjectSession).mockImplementationOnce(real.startProjectSession)
      }
      if (stage === 'saving') save.mockImplementationOnce(async () => { replace(); return null })
      if (stage === 'writing' || stage === 'after write') {
        const write = v.app.fileManager.processFrontMatter
        const real = write.getMockImplementation()!
        write.mockImplementationOnce(async (file, edit) => {
          if (stage === 'writing') replace()
          await real(file, edit)
          if (stage === 'after write') replace()
        })
      }
      if (stage === 'ordinary') {
        replace()
        await saveNormally(modal)
      } else {
        ai.click()
        await flush()
        if (stage === 'picker') replace()
        if (stage === 'edited') alpha.stat.mtime++
        if (stage === 'unrelated') beta.stat.mtime++
        document.querySelector<HTMLButtonElement>('[data-ai-start="antigravity"]')!.click()
        for (let i = 0; i < 8; i++) await flush()
      }
      if (stage === 'lookup') {
        expect(lookup).toHaveBeenCalledTimes(1)
        expect(send).not.toHaveBeenCalled()
        expect(draft.isConnected).toBe(true)
        expect(draft.value).toBe('Keep me')
        return
      }
      const success = stage === 'unchanged' || stage === 'unrelated'
      expect(startProjectSession).toHaveBeenCalledTimes(success ? 1 : 0)
      expect(v.fm('Projects/講座.md')!.goal).toBe(success || stage === 'after write' ? '[[Alpha]]' : undefined)
      expect(draft.isConnected).toBe(!success)
      expect(draft.value).toBe('Keep me')
      if (success) expect(jest.mocked(startProjectSession).mock.calls[0][2].goal).toBe(alpha)
      if (stage === 'picker') {
        expect(save).not.toHaveBeenCalled()
        await select('Beta')
        await pick()
        expect(startProjectSession).toHaveBeenCalledTimes(1)
        expect(jest.mocked(startProjectSession).mock.calls[0][2].goal).toBe(beta)
      }
    },
  )

  test.each(['indexed before rename', 'indexed during rename', 'indexed after move', 'redirected'])(
    'ordinary project rename after a name conflict and first room creation (%s)', async stage => {
      const { v, modal, draft, save } = await openForBrainstorm()
      save.mockRestore()
      const project = v.files.get('Projects/講座.md')!
      const task = v.files.get('Tasks/台本.md')!
      const name = modal.contentEl.querySelector<HTMLInputElement>('.project-edit-title')!
      const taken = makeFile('Projects/Ads.md')
      v.files.set(taken.path, taken)
      name.value = 'Ads'
      await saveNormally(modal)
      expect(draft.isConnected).toBe(true)
      expect(v.app.fileManager.renameFile).not.toHaveBeenCalled()
      const oldPath = 'TaskChute/AI/Projects/講座/AGENTS.md'
      const newPath = 'TaskChute/AI/Projects/Landing page/AGENTS.md'
      const cache = v.app.metadataCache.getFileCache
      let indexed = stage === 'indexed before rename'
      Object.assign(v.app.metadataCache, { getFileCache: (file: TFile) =>
        file === project && !indexed ? { frontmatter: {} } : cache(file) })
      Object.assign(v.app.vault, {
        createFolder: async () => undefined,
        create: async (key: string) => {
          const file = Object.assign(makeFile(key), { stat: { mtime: 1 } })
          v.files.set(key, file)
          return file
        },
        rename: async (folder: TFolder, target: string) => {
          const file = v.files.get(oldPath)!
          v.files.delete(oldPath)
          folder.path = target
          file.path = target + '/AGENTS.md'
          v.files.set(file.path, file)
          indexed = true
          if (stage === 'redirected') v.fm(project.path)!.ai_instructions = '[[Other/AGENTS]]'
        },
      })
      const rename = v.app.fileManager.renameFile
      const real = rename.getMockImplementation()!
      rename.mockImplementationOnce(async (file, target) => {
        await real(file, target)
        v.fm(task.path)!.project = '[[Landing page]]'
        task.stat.mtime++
        if (stage === 'indexed during rename') indexed = true
      })
      name.value = 'Landing page'
      await saveNormally(modal)
      expect(rename).toHaveBeenCalledTimes(1)
      expect(v.fm(task.path)!.project).toBe('[[Landing page]]')
      expect(v.files.get(newPath)).toBeDefined()
      expect(v.fm(project.path)!.ai_instructions).toBe(stage === 'redirected'
        ? '[[Other/AGENTS]]' : '[[TaskChute/AI/Projects/Landing page/AGENTS]]')
      expect(draft.isConnected).toBe(stage === 'redirected')
      expect(startProjectSession).not.toHaveBeenCalled()
    },
  )

  test.each(['retry', 'ordinary', 'unchanged', 'body', 'title', 'different link', 'replacement', 'unreadable'])(
    'a pending title retry accepts only its own task project link rewrite (%s)', async stage => {
      const { v, modal, draft, pick } = await openForBrainstorm(undefined, v => {
        v.fm('Projects/講座.md')!.title = '講座'
      })
      const project = v.files.get('Projects/講座.md')!
      const task = v.files.get('Tasks/台本.md')!
      let body = 'Task body'
      const read = async (file: TFile) => {
        if (stage === 'unreadable') throw new Error('unavailable')
        const fm = v.fm(file.path)!
        return ['---', 'project: "' + String(fm.project) + '"', 'title: ' + (typeof fm.title === 'string' ? fm.title : 'Task'), '---', body].join('\n')
      }
      Object.assign(v.app.vault, { read, cachedRead: read })
      modal.contentEl.querySelector<HTMLInputElement>('.project-edit-tasks__name')!.value = 'Script'
      modal.contentEl.querySelector<HTMLInputElement>('.project-edit-title')!.value = 'New'
      const write = v.app.fileManager.processFrontMatter
      write.mockRejectedValueOnce(new Error('locked'))
      await pick()
      expect(task.path).toBe('Tasks/Script.md')
      expect(project.path).toBe('Projects/New.md')
      expect(write).toHaveBeenCalledTimes(1)
      expect(draft.isConnected).toBe(true)
      expect(startProjectSession).not.toHaveBeenCalled()
      if (stage !== 'unchanged') {
        v.fm(task.path)!.project = stage === 'different link' ? '[[Other]]' : '[[New]]'
        if (stage === 'body') body = 'Updated elsewhere'
        if (stage === 'title') v.fm(task.path)!.title = 'Updated elsewhere'
        if (stage === 'replacement') v.files.set(task.path, makeFile(task.path))
        task.stat.mtime++
      }
      if (stage === 'ordinary') await saveNormally(modal)
      else await pick()
      const repaired = ['ordinary', 'retry', 'unchanged'].includes(stage)
      expect(write).toHaveBeenCalledTimes(repaired ? 2 : 1)
      expect(v.fm(project.path)!.title).toBe(repaired ? 'New' : '講座')
      expect(v.app.fileManager.renameFile).toHaveBeenCalledTimes(2)
      expect(draft.isConnected).toBe(!repaired)
      expect(startProjectSession).toHaveBeenCalledTimes(repaired && stage !== 'ordinary' ? 1 : 0)
    },
  )

  test.each(['synced', 'edited', 'replaced', 'pre-existing', 'unreadable', 'edited during cleanup'])(
    'failed room creation never discards synced material or uncertain files (%s)', async stage => {
      const { v, draft, pick, save } = await openForBrainstorm()
      save.mockRestore()
      const path = 'TaskChute/AI/Projects/講座'
      const agents = path + '/AGENTS.md'
      const claude = path + '/CLAUDE.md'
      const folders = new Map<string, TFolder>()
      const body = new Map<string, string>()
      const lookup = v.app.vault.getAbstractFileByPath
      const create = (key: string, text: string) => {
        const file = Object.assign(makeFile(key), { stat: { mtime: 1 } })
        v.files.set(key, file)
        body.set(key, text)
        return file
      }
      Object.assign(v.app.vault, {
        getAbstractFileByPath: (key: string) => folders.get(key) ?? lookup(key),
        createFolder: async (key: string) => {
          const folder = Object.assign(new TFolder(), { path: key, children: [] })
          folders.set(key, folder)
          if (stage === 'pre-existing' && key === path) create(claude, 'My settings')
          return folder
        },
        create: async (key: string, text: string) => create(key, text),
        read: async (file: TFile) => {
          if (stage === 'unreadable') throw new Error('sync unavailable')
          const value = body.get(file.path)
          if (stage === 'edited during cleanup') file.stat.mtime++
          return value
        },
      })
      const trash = jest.fn<Promise<void>, [TFile | TFolder]>().mockResolvedValue(undefined)
      Object.assign(v.app.fileManager, { trashFile: trash })
      const disk = { ai_instructions: '[[Rooms/B/AGENTS]]' }
      v.app.fileManager.processFrontMatter.mockImplementationOnce(async (_file, edit) => {
        const sources = folders.get(path + '/sources')!
        sources.children.push(create(sources.path + '/synced.md', 'Keep'))
        folders.get(path)!.children.push(sources, v.files.get(agents)!, v.files.get(claude)!)
        if (stage === 'edited') body.set(claude, 'Keep my edits')
        if (stage === 'replaced') create(claude, '@AGENTS.md\n')
        edit(disk)
      })
      await pick()
      expect(v.app.fileManager.processFrontMatter).toHaveBeenCalledTimes(1)
      expect(disk.ai_instructions).toBe('[[Rooms/B/AGENTS]]')
      const expected = stage === 'synced' ? [agents, claude]
        : stage === 'unreadable' || stage === 'edited during cleanup' ? [] : [agents]
      expect(trash.mock.calls.map(([file]) => file.path).sort()).toEqual(expected)
      expect(startProjectSession).not.toHaveBeenCalled()
      expect(draft.isConnected).toBe(true)
    },
  )

  test.each(['redirected', 'replacement', 'delayed index'])('the first link write checks the actual project (%s)', async route => {
    const { v, draft, pick, save } = await openForBrainstorm()
    save.mockRestore()
    const project = v.files.get('Projects/講座.md')!
    const disk: Record<string, unknown> = {}
    const success = route === 'delayed index'
    const path = 'TaskChute/AI/Projects/講座/AGENTS.md'
    const room = new TFolder()
    room.path = path.slice(0, path.lastIndexOf('/'))
    const trashFile = jest.fn(async () => undefined)
    Object.assign(v.app.fileManager, { trashFile })
    const lookup = v.app.vault.getAbstractFileByPath
    let made = false
    Object.assign(v.app.vault, {
      getAbstractFileByPath: (key: string) => made && key === room.path ? room : lookup(key),
      createFolder: async (key: string) => { if (key === room.path) made = true },
      create: async (path: string) => {
        const note = makeFile(path)
        v.files.set(path, note)
        return note
      },
    })
    // The cache still shows no link when the frontmatter callback runs.
    v.app.fileManager.processFrontMatter.mockImplementationOnce(async (_file, edit) => {
      if (route === 'redirected') disk.ai_instructions = '[[Rooms/B/AGENTS]]'
      if (route === 'replacement') v.files.set(path, makeFile(path))
      edit(disk)
      project.stat.mtime++
    })
    await pick()
    expect(v.app.fileManager.processFrontMatter).toHaveBeenCalledTimes(1)
    if (route === 'replacement') {
      expect(disk.ai_instructions).toBeUndefined()
      expect(trashFile).not.toHaveBeenCalled()
    } else {
      expect(disk.ai_instructions).toBe(success ? '[[TaskChute/AI/Projects/講座/AGENTS]]' : '[[Rooms/B/AGENTS]]')
      // This mock cannot verify the created files' versions or contents.
      expect(trashFile).not.toHaveBeenCalled()
    }
    expect(startProjectSession).toHaveBeenCalledTimes(success ? 1 : 0)
    expect(draft.isConnected).toBe(!success)
    expect(draft.value).toBe('Keep me')
  })

  test.each(['absent', 'absent index', 'ordinary', 'project version', 'queue', 'process', 'unchanged'])(
    'a draft cannot adopt another instructions note on retry or ordinary save (%s)', async route => {
      const absent = route.startsWith('absent')
      const a = Object.assign(makeFile('Rooms/A/AGENTS.md'), { stat: { mtime: 1 } })
      const b = makeFile('Rooms/B/AGENTS.md')
      const { v, modal, ai, draft, save, pick } = await openForBrainstorm(undefined, v => {
        v.files.set(a.path, a)
        v.files.set(b.path, b)
        if (!absent) v.fm('Projects/講座.md')!.ai_instructions = '[[Rooms/A/AGENTS]]'
      })
      save.mockRestore()
      if (absent) draft.value = ''
      const project = v.files.get('Projects/講座.md')!
      const body = new Map([[a.path, 'Original'], [b.path, 'Other']])
      const redirect = () => {
        if (route !== 'project version') v.fm(project.path)!.ai_instructions = '[[Rooms/B/AGENTS]]'
        if (route !== 'absent index') project.stat.mtime++
      }
      let release!: () => void
      const process = jest.fn(async (file: TFile, edit: (content: string) => string) => {
        if (route === 'process') redirect()
        body.set(file.path, edit(body.get(file.path)!))
      })
      Object.assign(v.app.vault, { process })
      if (route === 'queue') {
        process.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
        const earlier = new ProjectInstructionsStore(v.app).save(project, 'Earlier')
        await saveNormally(modal)
        expect(process).toHaveBeenCalledTimes(1)
        redirect()
        release()
        await earlier
        for (let i = 0; i < 6; i++) await flush()
      } else {
        if (route !== 'process' && route !== 'unchanged') {
          ai.click()
          await flush()
          redirect()
          document.querySelector<HTMLButtonElement>('[data-ai-start="antigravity"]')!.click()
          await flush()
          expect(process).not.toHaveBeenCalled()
          expect(draft.isConnected).toBe(true)
        }
        if (absent || route === 'project version') await pick()
        else await saveNormally(modal)
      }
      expect(body.get(b.path)).toBe('Other')
      expect(body.get(a.path)?.trim()).toBe(route === 'unchanged' ? 'Keep me' : 'Original')
      expect(startProjectSession).not.toHaveBeenCalled()
      expect(draft.isConnected).toBe(route !== 'unchanged')
      expect(draft.value).toBe(absent ? '' : 'Keep me')
    },
  )

  test.each(['replacement', 'edited', 'saving', 'title', 'unrelated'])(
    'ordinary save after a rejected task move respects the displayed file (%s)', async route => {
      const { v, modal, draft, pick, save } = await openForBrainstorm('Original')
      const input = modal.contentEl.querySelector<HTMLInputElement>('.project-edit-tasks__name')!
      input.value = 'First attempt'
      const rename = v.app.fileManager.renameFile
      rename.mockRejectedValueOnce(new Error('locked'))
      await pick()
      expect(rename).toHaveBeenCalledTimes(1)
      expect(draft.isConnected).toBe(true)
      rename.mockClear()
      const path = 'Tasks/台本.md'
      const replace = (at = path) => {
        if (route === 'edited') v.files.get(at)!.stat.mtime++
        else v.files.set(at, makeFile(at))
        Object.assign(v.fm(at)!, { title: 'Unrelated', project: '[[Other]]' })
      }
      if (route === 'saving') save.mockImplementationOnce(async () => { replace(); return null })
      else if (route === 'title') {
        const write = v.app.fileManager.processFrontMatter
        const real = write.getMockImplementation()!
        write.mockImplementationOnce(async (file: TFile, edit: (fm: Record<string, unknown>) => void) => {
          replace(file.path)
          await real(file, edit)
        })
      } else if (route === 'unrelated') replace('Tasks/別件.md')
      else replace()
      input.value = 'Correction'
      await saveNormally(modal)
      const moved = route === 'title' || route === 'unrelated'
      expect(rename).toHaveBeenCalledTimes(moved ? 1 : 0)
      expect(v.fm(moved ? 'Tasks/Correction.md' : path)?.title).toBe(route === 'unrelated' ? 'Correction' : 'Unrelated')
      expect(draft.isConnected).toBe(route !== 'unrelated')
      expect(input.value).toBe('Correction')
      expect(startProjectSession).not.toHaveBeenCalled()
    },
  )

  test.each(['link', 'version', 'note', 'replacement', 'queue', 'process', 'unchanged'])(
    'the brainstorm draft stays bound to its instructions through %s', async route => {
      const a = Object.assign(makeFile('Rooms/A/AGENTS.md'), { stat: { mtime: 1 } })
      const b = makeFile('Rooms/B/AGENTS.md')
      const { v, ai, draft, save } = await openForBrainstorm(undefined, v => {
        v.files.set(a.path, a)
        v.files.set(b.path, b)
        v.fm('Projects/講座.md')!.ai_instructions = '[[Rooms/A/AGENTS]]'
      })
      save.mockRestore()
      const project = v.files.get('Projects/講座.md')!
      const body = new Map([[a.path, 'Original'], [b.path, 'Other']])
      const redirect = () => {
        v.fm(project.path)!.ai_instructions = '[[Rooms/B/AGENTS]]'
        project.stat.mtime++
      }
      let unblock!: () => void
      const process = jest.fn(async (file: TFile, edit: (content: string) => string) => {
        if (route === 'process') redirect()
        body.set(file.path, edit(body.get(file.path)!))
      })
      if (route === 'queue') process.mockImplementationOnce(() => new Promise<void>(resolve => { unblock = resolve }))
      Object.assign(v.app.vault, { process })
      const earlier = route === 'queue' ? new ProjectInstructionsStore(v.app).save(project, 'Earlier') : null
      ai.click()
      await flush()
      if (route === 'link') redirect()
      if (route === 'version') project.stat.mtime++
      if (route === 'note') a.stat.mtime++
      if (route === 'replacement') v.files.set(a.path, makeFile(a.path))
      document.querySelector<HTMLButtonElement>('[data-ai-start="antigravity"]')!.click()
      await flush()
      if (earlier) {
        expect(process).toHaveBeenCalledTimes(1)
        redirect()
        unblock()
        await earlier
      }
      for (let i = 0; i < 8; i++) await flush()
      expect(body.get(b.path)).toBe('Other')
      if (route === 'unchanged') {
        expect(body.get(a.path)?.trim()).toBe('Keep me')
        expect(startProjectSession).toHaveBeenCalledTimes(1)
        expect(draft.isConnected).toBe(false)
      } else {
        expect(body.get(a.path)).toBe('Original')
        expect(startProjectSession).not.toHaveBeenCalled()
        expect(draft.isConnected).toBe(true)
        expect(draft.value).toBe('Keep me')
      }
    },
  )

  test.each(['retry', 'choosing', 'saving', 'edited', 'after move'])(
    'a task shown in the editor cannot be replaced while %s', async route => {
      const { v, modal, draft, pick, save } = await openForBrainstorm('Original')
      const input = modal.contentEl.querySelector<HTMLInputElement>('.project-edit-tasks__name')!
      const path = 'Tasks/台本.md'
      const rename = v.app.fileManager.renameFile
      if (route === 'retry') {
        input.value = 'First attempt'
        rename.mockRejectedValueOnce(new Error('locked'))
        await pick()
        expect(rename).toHaveBeenCalledTimes(1)
        expect(startProjectSession).not.toHaveBeenCalled()
        rename.mockClear()
      }
      const replace = () => {
        if (route === 'edited') v.files.get(path)!.stat.mtime++
        else v.files.set(path, makeFile(path))
        Object.assign(v.fm(path)!, { title: 'Unrelated', project: '[[Other]]' })
      }
      if (route === 'saving') save.mockImplementationOnce(async () => { replace(); return null })
      else if (route === 'after move') {
        const move = rename.getMockImplementation()!
        rename.mockImplementationOnce(async (file, target) => {
          await move(file, target)
          v.files.set(target, makeFile(target))
          v.fm(target)!.title = 'Unrelated'
        })
      } else replace()
      input.value = 'Correction'
      await pick()
      expect(rename).toHaveBeenCalledTimes(route === 'after move' ? 1 : 0)
      expect(v.fm(route === 'after move' ? 'Tasks/Correction.md' : path)?.title).toBe('Unrelated')
      expect(startProjectSession).not.toHaveBeenCalled()
      expect(draft.isConnected).toBe(true)
      expect(input.value).toBe('Correction')
    },
  )

  test.each(['scope', 'close', 'backdrop'])('the first %s dismisses only the picker, then a retry works', async route => {
    const { modal, ai, draft, keymap, save, pick } = await openForBrainstorm()
    ai.click()
    await flush()
    if (route === 'scope') expect(keymap.pushScope.mock.calls[0]?.[0].escape()).toBe(false)
    else if (route === 'close') modal.close()
    else modal.containerEl.querySelector<HTMLElement>('.modal-bg')!.click()
    await flush()
    expect(document.querySelector('.ai-launch-picker')).toBeNull()
    expect(draft.isConnected).toBe(true)
    expect(draft.value).toBe('Keep me')
    expect(save).not.toHaveBeenCalled()
    expect(keymap.popScope).toHaveBeenCalledWith(keymap.pushScope.mock.calls[0][0])
    await pick()
    expect(startProjectSession).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledTimes(1)
    expect(keymap.popScope).toHaveBeenCalledTimes(2)
    expect(draft.isConnected).toBe(false)
    ;(startProjectSession as jest.Mock).mockClear()
  })

  test('replacing the project while choosing cannot save a draft into the replacement', async () => {
    const { v, draft, save, ai } = await openForBrainstorm()
    ai.click()
    await flush()
    v.files.set('Projects/講座.md', makeFile('Projects/講座.md'))
    document.querySelector<HTMLButtonElement>('[data-ai-start="antigravity"]')!.click()
    await flush()
    expect(save).not.toHaveBeenCalled()
    expect(startProjectSession).not.toHaveBeenCalled()
    expect(draft.isConnected).toBe(true)
    expect(draft.value).toBe('Keep me')
  })

  test.each(['title', 'moved', 'failed correction', 'replacement', 'original'])(
    'a corrected task name after a project rename failure uses the saved file (%s)', async route => {
      const { v, modal, draft, pick } = await openForBrainstorm('Old')
      const input = modal.contentEl.querySelector<HTMLInputElement>('.project-edit-tasks__name')!
      expect(input.value).toBe('Old')
      input.value = route === 'title' ? '台本' : 'Draft'
      modal.contentEl.querySelector<HTMLInputElement>('.project-edit-title')!.value = 'Updated'
      const task = v.files.get('Tasks/台本.md')!
      const rename = v.app.fileManager.renameFile
      const real = rename.getMockImplementation()!
      rename.mockImplementation(async (file: TFile, path: string) => {
        if (path === 'Projects/Updated.md') throw new Error('locked')
        await real(file, path)
      })
      await pick()
      expect(draft.isConnected).toBe(true)
      expect(startProjectSession).not.toHaveBeenCalled()
      expect(v.fm(task.path)?.title).toBe(input.value)
      rename.mockImplementation(real)
      if (route === 'replacement') v.files.set(task.path, makeFile(task.path))
      if (route === 'failed correction') rename.mockRejectedValueOnce(new Error('cannot update task'))
      const corrected = route === 'original' ? 'Old' : 'Final'
      input.value = corrected
      await pick()
      if (route === 'replacement' || route === 'failed correction') {
        expect(startProjectSession).not.toHaveBeenCalled()
        if (route === 'failed correction') expect(rename).toHaveBeenLastCalledWith(task, 'Tasks/Final.md')
        expect(v.files.has('Tasks/Final.md')).toBe(false)
        return
      }
      expect(task.path).toBe('Tasks/' + corrected + '.md')
      expect(v.fm(task.path)?.title).toBe(corrected)
      expect(startProjectSession).toHaveBeenCalledTimes(1)
      expect(startProjectSession).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({
        existingTasks: expect.arrayContaining([corrected]),
      }))
      expect(draft.isConnected).toBe(false)
    },
  )

  test.each(['New', 'Revised'])('retries the AI room after its project rename without repeating task writes (%s)', async next => {
    const { v, modal, draft, pick } = await openForBrainstorm()
    const title = modal.contentEl.querySelector<HTMLInputElement>('.project-edit-title')!
    const original = v.files.get('Projects/講座.md')!
    const follow = jest.spyOn(ProjectInstructionsStore.prototype, 'followProjectRename')
      .mockRejectedValueOnce(new Error('locked')).mockResolvedValue(undefined)
    const create = jest.spyOn(TaskCreationService.prototype, 'createTaskFile').mockImplementation(async name => {
      const file = makeFile('Tasks/' + name + '.md')
      v.files.set(file.path, file)
      return file
    })
    const input = modal.contentEl.querySelector<HTMLInputElement>('.ai-task-link-row--project-task .ai-task-link-row__input')!
    input.value = 'Outline'
    input.dispatchEvent(new Event('input'))
    await flush()
    document.querySelector<HTMLElement>('.suggestion-item.is-create')!.click()
    await flush()
    modal.contentEl.querySelector<HTMLInputElement>('.project-edit-tasks__name')!.value = 'Script'
    title.value = 'New'
    await pick()
    expect(v.files.get('Projects/New.md')).toBe(original)
    expect(draft.isConnected).toBe(true)
    expect(startProjectSession).not.toHaveBeenCalled()
    title.value = next
    await pick()
    expect(startProjectSession).toHaveBeenCalledTimes(1)
    expect(v.files.get('Projects/' + next + '.md')).toBe(original)
    expect(follow.mock.calls[1][1]).toBe('講座')
    expect(create).toHaveBeenCalledTimes(1)
    expect(v.fm('Tasks/Outline.md')!.project).toBe('[[' + next + ']]')
    expect(v.app.fileManager.renameFile.mock.calls.filter(([, path]) => path === 'Tasks/Script.md')).toHaveLength(1)
    expect(startProjectSession).toHaveBeenCalledWith(expect.anything(), original,
      expect.objectContaining({ existingTasks: expect.arrayContaining(['Script', 'Outline']) }))
    expect(draft.isConnected).toBe(false)
  })

  test.each(['title', 'link', 'corrected', 'delayed index', 'ordinary', 'external edit', 'rename event', 'new link'])(
    'a retry finishes the pending %s write before launching, without a second move', async stage => {
      const note = Object.assign(makeFile('TaskChute/AI/Projects/講座/AGENTS.md'), { stat: { mtime: 1 } })
      const oldLink = '[[TaskChute/AI/Projects/講座/AGENTS]]'
      const { v, modal, draft, pick, save } = await openForBrainstorm(undefined, v => {
        const fm = v.fm('Projects/講座.md')!
        if (stage === 'title') fm.title = '講座'
        v.files.set(note.path, note)
        fm.ai_instructions = oldLink
      })
      const original = v.files.get('Projects/講座.md')!
      save.mockRestore()
      const move = jest.fn(async (folder: TFolder, path: string) => {
        v.files.delete(note.path)
        folder.path = path
        note.path = path + '/AGENTS.md'
        note.stat.mtime++
        v.files.set(note.path, note)
      })
      let body = 'Original'
      const process = jest.fn(async (file: TFile, edit: (text: string) => string) => {
        body = edit(body)
        file.stat.mtime++
      })
      Object.assign(v.app.vault, { rename: move, process })
      const write = v.app.fileManager.processFrontMatter
      if (stage === 'rename event') {
        const rename = v.app.fileManager.renameFile
        const realRename = rename.getMockImplementation()!
        rename.mockImplementationOnce(async (file, path) => {
          const oldName = file.basename
          await realRename(file, path)
          // The rename event is delivered while fileManager.renameFile is pending.
          await new ProjectInstructionsStore(v.app).followProjectRename(file, oldName).catch(() => undefined)
        })
      }
      const real = write.getMockImplementation()!
      write.mockImplementation(async (file: TFile, edit: (fm: Record<string, unknown>) => void) => {
        await real(file, edit)
        file.stat.mtime++
      })
      if (stage === 'delayed index') {
        const read = v.app.metadataCache.getFileCache
        Object.assign(v.app.metadataCache, { getFileCache: (file: TFile) => file === original
          ? { frontmatter: { ai_instructions: oldLink } } : read(file) })
      }
      write.mockRejectedValueOnce(new Error('locked')).mockRejectedValueOnce(new Error('still locked'))
      modal.contentEl.querySelector<HTMLInputElement>('.project-edit-title')!.value = 'New'
      for (let attempt = 1; attempt <= 2; attempt++) {
        await pick()
        expect(v.files.get('Projects/New.md')).toBe(original)
        expect(write).toHaveBeenCalledTimes(attempt)
        expect(move).toHaveBeenCalledTimes(stage === 'title' ? 0 : 1)
        expect(draft.isConnected).toBe(true)
        expect(startProjectSession).not.toHaveBeenCalled()
      }
      expect(body.trim()).toBe('Keep me')
      if (stage !== 'title' && stage !== 'link') draft.value = 'Corrected'
      if (stage === 'external edit') {
        body = 'External'
        note.stat.mtime++
      }
      if (stage === 'new link') {
        const disk = { ai_instructions: '[[Rooms/B/AGENTS]]' }
        write.mockImplementationOnce(async (_file, edit) => { edit(disk) })
        await pick()
        expect(disk.ai_instructions).toBe('[[Rooms/B/AGENTS]]')
        expect(body.trim()).toBe('Keep me')
        expect(draft.isConnected).toBe(true)
        expect(startProjectSession).not.toHaveBeenCalled()
        return
      }
      if (stage === 'ordinary') await saveNormally(modal)
      else await pick()
      expect(v.app.fileManager.renameFile).toHaveBeenCalledTimes(1)
      expect(move).toHaveBeenCalledTimes(1)
      if (stage === 'external edit') {
        expect(body).toBe('External')
        expect(draft.isConnected).toBe(true)
        expect(startProjectSession).not.toHaveBeenCalled()
        return
      }
      expect(body.trim()).toBe(draft.value)
      expect(process).toHaveBeenCalledTimes(stage === 'title' || stage === 'link' ? 1 : 2)
      expect(draft.isConnected).toBe(false)
      if (stage === 'title') expect(v.fm(original.path)?.title).toBe('New')
      expect(note.path).toBe('TaskChute/AI/Projects/New/AGENTS.md')
      expect(v.files.get(note.path)).toBe(note)
      expect(v.fm(original.path)?.ai_instructions).toBe('[[TaskChute/AI/Projects/New/AGENTS]]')
      if (stage === 'ordinary') {
        expect(startProjectSession).not.toHaveBeenCalled()
        return
      }
      expect(startProjectSession).toHaveBeenCalledTimes(1)
      expect(startProjectSession).toHaveBeenCalledWith(expect.anything(), original, expect.objectContaining({ instructionsNote: note }))
      expect(draft.isConnected).toBe(false)
    },
  )

  test('a rejected first task rename preserves the draft for a corrected retry', async () => {
    const { v, modal, draft, pick } = await openForBrainstorm()
    const name = modal.contentEl.querySelector<HTMLInputElement>('.project-edit-tasks__name')!
    name.value = 'Draft'
    v.app.fileManager.renameFile.mockRejectedValueOnce(new Error('locked'))
    await pick()
    expect(startProjectSession).not.toHaveBeenCalled()
    expect(name.isConnected).toBe(true)
    expect(name.value).toBe('Draft')
    expect(draft.value).toBe('Keep me')
    name.value = 'Revised'
    await pick()
    expect(v.files.has('Tasks/Revised.md')).toBe(true)
    expect(startProjectSession).toHaveBeenCalledTimes(1)
    ;(startProjectSession as jest.Mock).mockClear()
  })

  test('cancel preserves the draft, save failure never launches and a second click cannot submit twice', async () => {
    const { v, save, plugin } = setup(true)
    Object.assign(plugin, { aiTaskManager: { startAgentSession: jest.fn(), preparePickedRun: jest.fn(), startPickedAgentSession: jest.fn() } })
    Object.assign(plugin.settings, { aiTaskEnabled: true, aiTaskEnabledHosts: ['antigravity'] })
    Object.assign(plugin.pathManager, { getAiLogsPath: () => '', getAiLogsMonthPath: () => '' })
    await openProjectInstructionsEditor(plugin as never, v.files.get('Projects/講座.md')!)
    const draft = document.querySelector<HTMLTextAreaElement>('.project-instructions-input')!
    draft.value = 'Unsaved draft'
    const ai = document.querySelector<HTMLButtonElement>('.project-edit-ai')!
    ai.click()
    await flush()
    expect(document.querySelector('.ai-launch-picker')).not.toBeNull()
    expect(document.querySelector('[data-mode]')).toBeNull()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flush()
    expect(save).not.toHaveBeenCalled()
    expect(draft.isConnected).toBe(true)
    expect(draft.value).toBe('Unsaved draft')
    const pick = async () => {
      ai.click()
      await flush()
      const row = document.querySelector<HTMLButtonElement>('[data-ai-start="antigravity"]')!
      row.click()
      row.click()
      await flush()
    }
    save.mockRejectedValueOnce(new Error('locked'))
    await pick()
    expect(save).toHaveBeenCalledTimes(1)
    expect(startProjectSession).not.toHaveBeenCalled()
    draft.value = 'Final draft'
    await pick()
    expect(save).toHaveBeenCalledTimes(2)
    expect(save).toHaveBeenLastCalledWith(expect.anything(), 'Final draft', expect.any(Function))
    expect(startProjectSession).toHaveBeenCalledTimes(1)
    expect(startProjectSession).toHaveBeenCalledWith(expect.anything(), expect.anything(),
      expect.objectContaining({ mode: 'brainstorm', choice: expect.objectContaining({ host: 'antigravity' }) }))
    ;(startProjectSession as jest.Mock).mockClear()
  })

  test('with Pro, the field shows AGENTS.md and saves it', async () => {
    const { v, save, plugin } = setup(true)
    await openProjectInstructionsEditor(plugin as never, v.files.get('Projects/講座.md')!)
    expect(document.querySelector<HTMLTextAreaElement>('.project-instructions-input')!.value).toBe('指示')
    document.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()
    await flush()
    expect(save).toHaveBeenCalledWith(v.files.get('Projects/講座.md'), '指示', expect.any(Function))
  })
})

describe('openProjectInstructionsEditor: saving the tasks', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    jest.restoreAllMocks()
    ;(startProjectSession as jest.Mock).mockClear()
  })

  const choice = { host: 'antigravity', modelId: '', effort: 'automatic', mode: 'brainstorm' } as const
  /** Opens the dialog without drawing it, and hands back what it would call. */
  async function open(notes: Record<string, Record<string, unknown>>) {
    const v = vault(notes)
    jest.spyOn(ProjectInstructionsStore.prototype, 'read').mockResolvedValue('')
    jest.spyOn(ProjectInstructionsStore.prototype, 'save').mockResolvedValue(null)
    jest.spyOn(ProjectInstructionsStore.prototype, 'findNote').mockReturnValue(null)
    let options: { onSubmit: (value: ProjectEditValue) => Promise<void>; onSubmitWithAi?: (value: ProjectEditValue, pick: typeof choice) => Promise<void> } | null = null
    jest.spyOn(ProjectEditModal.prototype, 'openWithFocus').mockImplementation(function (this: unknown) {
      options = (this as { options: NonNullable<typeof options> }).options
    })
    const plugin = {
      app: v.app,
      settings: {},
      pathManager: { getTaskFolderPath: () => 'Tasks', getProjectFolderPath: () => 'Projects' },
      licenseManager: { isActive: () => true },
    }
    Object.assign(plugin, { aiTaskManager: { preparePickedRun: jest.fn(), startPickedAgentSession: jest.fn(), startAgentSession: jest.fn() } })
    await openProjectInstructionsEditor(plugin as never, v.files.get('Projects/講座.md')!, { projectName: '講座' })
    return { v, options: options! }
  }

  const value = (changes: Partial<ProjectEditValue>): ProjectEditValue =>
    ({
      title: '講座',
      instructions: null,
      goalPath: undefined,
      renamedTasks: [],
      removedTaskPaths: [],
      addedTaskPaths: [],
      newTaskNames: [],
      ...changes,
    })

  test('the brainstorm gets a renamed task under the name it was saved as', async () => {
    const { options } = await open({ 'Projects/講座.md': {}, 'Tasks/Draft.md': { project: '[[講座]]' } })
    await options.onSubmitWithAi!(value({ renamedTasks: [{ path: 'Tasks/Draft.md', name: 'Plan: phase 1' }] }), choice)
    await flush()
    expect(startProjectSession).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ existingTasks: ['Plan phase 1'] }),
    )
  })

  test('when a task change fails, the brainstorm does not start', async () => {
    const { v, options } = await open({
      'Projects/講座.md': {},
      'Tasks/台本.md': { project: '[[講座]]' },
      'Tasks/告知.md': { project: '[[講座]]' },
    })
    const real = v.app.fileManager.processFrontMatter.getMockImplementation()!
    v.app.fileManager.processFrontMatter.mockImplementation(async (file: TFile, edit: (fm: Record<string, unknown>) => void) => {
      if (file.path === 'Tasks/告知.md') throw new Error('locked')
      return real(file, edit)
    })
    // Supply a valid pick and verify the first write so a missing-choice guard
    // cannot make this test pass without attempting the partial save.
    await options.onSubmitWithAi!(value({ removedTaskPaths: ['Tasks/台本.md', 'Tasks/告知.md'] }), choice)
    expect(v.fm('Tasks/台本.md')).toEqual({})
    expect(v.app.fileManager.processFrontMatter).toHaveBeenCalledTimes(2)
    await flush()
    expect(startProjectSession).not.toHaveBeenCalled()
  })

  test('new tasks are made after the renames, each linked on its own even when another fails', async () => {
    const { v, options } = await open({ 'Projects/講座.md': {}, 'Tasks/Draft.md': { project: '[[講座]]' } })
    const order: string[] = []
    v.app.fileManager.renameFile.mockImplementation(async (file: TFile, target: string) => {
      order.push(`rename ${target}`)
      v.files.delete(file.path)
      file.path = target
      file.basename = target.split('/').pop()!.replace(/\.md$/, '')
      v.files.set(target, file)
    })
    jest.spyOn(TaskCreationService.prototype, 'createTaskFile').mockImplementation(async (name: string) => {
      order.push(`create ${name}`)
      if (name === '壊れる') throw new Error('disk full')
      const file = makeFile(`Tasks/${name}.md`)
      v.files.set(file.path, file)
      return file
    })
    await options.onSubmit(value({ renamedTasks: [{ path: 'Tasks/Draft.md', name: 'Plan' }], newTaskNames: ['壊れる', 'サムネイル'] }))
    expect(order).toEqual(['rename Tasks/Plan.md', 'create 壊れる', 'create サムネイル'])
    expect(v.fm('Tasks/サムネイル.md')).toEqual(expect.objectContaining({ project: '[[講座]]' }))
  })
})

describe('savedTaskNames: a subtask whose removal failed', () => {
  test('stays the project\'s when its parent was removed', () => {
    const node = (path: string, name: string, subtasks: TreeTaskNode[] = []): TreeTaskNode =>
      ({ path, name, subtasks }) as unknown as TreeTaskNode
    const shown = [node('Tasks/台本.md', '台本', [node('Tasks/第1回.md', '第1回')])]
    // The dialog asked for both; only the parent's removal went through.
    expect(savedTaskNames(shown, { renamedTasks: [], removedTaskPaths: ['Tasks/台本.md'], addedTaskPaths: [] }, [])).toEqual(['第1回'])
  })
})

describe('saveTaskChanges: progress', () => {
  test('records each change as it goes through, by the path the dialog showed', async () => {
    const v = vault({ 'Projects/講座.md': {}, 'Tasks/台本.md': { project: '[[講座]]' }, 'Tasks/告知.md': {} })
    const progress = { linked: new Set<string>(), removed: new Set<string>(), renamed: new Set<string>() }
    const plans = planTaskRenames(v.app, [{ path: 'Tasks/台本.md', name: '台本を書く' }])
    await saveTaskChanges(v.app, plans, [], { project: v.files.get('Projects/講座.md')!, addedPaths: ['Tasks/告知.md'] }, progress)
    expect([...progress.linked]).toEqual(['Tasks/告知.md'])
    expect([...progress.renamed]).toEqual(['Tasks/台本.md'])
  })
})

describe('savedTaskNames', () => {
  const node = (path: string, name: string, subtasks: TreeTaskNode[] = []): TreeTaskNode =>
    ({ path, name, subtasks }) as unknown as TreeTaskNode

  test('the brainstorm gets the tasks as saved, not as the cache last saw them', () => {
    const shown = [node('Tasks/台本.md', '台本', [node('Tasks/第1回.md', '第1回')]), node('Tasks/告知.md', '告知', [node('Tasks/X.md', 'X')])]
    const names = savedTaskNames(
      shown,
      { renamedTasks: [{ path: 'Tasks/台本.md', name: '台本を書く' }], removedTaskPaths: ['Tasks/告知.md', 'Tasks/X.md'], addedTaskPaths: ['Tasks/別件.md'] },
      [{ id: 'Tasks/別件.md', name: '別件' }],
    )
    expect(names).toEqual(['台本を書く', '第1回', '別件'])
  })
})
