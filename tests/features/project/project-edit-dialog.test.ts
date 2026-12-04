/**
 * The project's "Edit" dialog: AI instructions only for Pro, and the
 * project's tasks (with subtasks) to rename or take out of the project.
 */
import { TFile, TFolder, type App } from 'obsidian'
import { nestTasks, type TreeTaskInput } from '@/features/goal/GoalTreeModel'
import { ProjectEditModal, type ProjectEditTask } from '@/features/project/instructions/ui/ProjectEditModal'
import {
  openProjectInstructionsEditor,
  planTaskRenames,
  saveTaskChanges,
} from '@/features/project/instructions/openProjectInstructionsEditor'
import { ProjectInstructionsStore } from '@/features/project/instructions/ProjectInstructionsStore'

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
    },
    fileManager: {
      processFrontMatter: jest.fn(async (file: TFile, edit: (fm: Record<string, unknown>) => void) => {
        const fm = { ...frontmatters.get(file.path) }
        edit(fm)
        frontmatters.set(file.path, fm)
      }),
      renameFile: jest.fn(async (file: TFile, target: string) => {
        files.delete(file.path)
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
    })
  })

  test('"Keep" puts a removed task back, and the instructions field is there for Pro', async () => {
    const onSubmit = jest.fn(async () => undefined)
    open(onSubmit, '丁寧に答える')
    expect(document.querySelector<HTMLTextAreaElement>('.project-instructions-input')!.value).toBe('丁寧に答える')
    const button = rows()[2].querySelector('button')!
    button.click()
    expect(button.textContent).toBe('Keep')
    button.click()
    save()
    await flush()
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ instructions: '丁寧に答える', removedTaskPaths: [] }))
  })
})

describe('task changes', () => {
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
  })

  function setup(licensed: boolean) {
    const v = vault({
      'Projects/講座.md': {},
      'Tasks/台本.md': { project: '[[講座]]' },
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

  test('with Pro, the field shows AGENTS.md and saves it', async () => {
    const { v, save, plugin } = setup(true)
    await openProjectInstructionsEditor(plugin as never, v.files.get('Projects/講座.md')!)
    expect(document.querySelector<HTMLTextAreaElement>('.project-instructions-input')!.value).toBe('指示')
    document.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()
    await flush()
    expect(save).toHaveBeenCalledWith(v.files.get('Projects/講座.md'), '指示')
  })
})
