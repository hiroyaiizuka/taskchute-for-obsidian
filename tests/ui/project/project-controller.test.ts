import ProjectController from '@/ui/project/ProjectController'
import { TaskChutePluginLike, TaskData, TaskInstance } from '@/types'
import ProjectPickerModal from '@/ui/modals/ProjectPickerModal'
import { Notice, TFile } from 'obsidian'
import { t } from '@/i18n'
import { ProjectBoardService } from '@/services/projects'

jest.mock('@/ui/modals/ProjectPickerModal', () => {
  return {
    __esModule: true,
    default: jest.fn().mockImplementation(() => ({
      open: jest.fn(),
      close: jest.fn(),
    })),
  }
})

const MockedProjectPickerModal = ProjectPickerModal as jest.MockedClass<typeof ProjectPickerModal>

describe('ProjectController', () => {
  function attachCreateEl(target: HTMLElement): void {
    const typed = target as HTMLElement & {
      empty?: () => void
    }
    typed.createEl = (function (this: HTMLElement, tag: string, options: Record<string, unknown> = {}) {
      const el = document.createElement(tag)
      if (options.cls) el.className = options.cls as string
      if (options.text) el.textContent = options.text as string
      if (options.attr) {
        Object.entries(options.attr as Record<string, string>).forEach(([key, value]) => {
          el.setAttribute(key, value)
        })
      }
      attachCreateEl(el)
      this.appendChild(el)
      return el
    }) as unknown as HTMLElement['createEl']
    typed.empty = function () {
      while (this.firstChild) {
        this.removeChild(this.firstChild)
      }
    }
  }

  function createController(
    overrides: Partial<TaskData> = {},
    statusByPath: Record<string, string> = {},
  ) {
    const projectFolder = 'PROJ'
    const taskList = document.createElement('div')
    attachCreateEl(taskList)

    const app = {
      vault: {
        getMarkdownFiles: jest.fn(() => [] as TFile[]),
        getAbstractFileByPath: jest.fn(() => null),
      },
      metadataCache: {
        getFileCache: jest.fn((file: TFile) => {
          const status = statusByPath[file.path]
          return status ? { frontmatter: { status } } : {}
        }),
      },
      fileManager: {
        processFrontMatter: jest.fn(),
        trashFile: jest.fn(),
      },
      workspace: {
        getLeaf: jest.fn(() => ({ openFile: jest.fn() })),
        splitActiveLeaf: jest.fn(() => ({ openFile: jest.fn() })),
        setActiveLeaf: jest.fn(),
      },
      setting: {
        open: jest.fn(),
        openTabById: jest.fn(),
      },
    }

    const plugin = {
      settings: {
        projectsFolder: projectFolder,
        projectTemplatePath: null,
        projectTitlePrefix: 'Project - ',
      },
      pathManager: {
        getProjectFolderPath: () => projectFolder,
        getTaskFolderPath: () => 'TASKS',
        getLogDataPath: () => 'LOGS',
        getReviewDataPath: () => 'REVIEWS',
        ensureFolderExists: jest.fn(),
        ensureYearFolder: jest.fn(),
        validatePath: jest.fn(() => ({ valid: true })),
      },
      manifest: { id: 'taskchute-plus' },
      app,
      routineAliasService: {
        loadAliases: jest.fn(),
      },
      dayStateService: {
        loadDay: jest.fn(),
        saveDay: jest.fn(),
        mergeDayState: jest.fn(),
        clearCache: jest.fn(),
        getDateFromKey: jest.fn(),
      },
      saveSettings: jest.fn(),
    } as unknown as TaskChutePluginLike

    const controllerOptions = {
      app,
      plugin,
      tv: (_key: string, fallback: string, vars?: Record<string, string>) => {
        if (vars && vars.title && fallback.includes('{title}')) {
          return fallback.replace('{title}', vars.title)
        }
        return fallback
      },
      getInstanceDisplayTitle: () => 'Sample task',
      renderTaskList: jest.fn(),
      getTaskListElement: () => taskList,
      registerDisposer: jest.fn(),
    }

    const controller = new ProjectController(
      controllerOptions as unknown as ConstructorParameters<typeof ProjectController>[0],
    )

    const task: TaskData = {
      name: 'Sample',
      path: 'TASKS/sample.md',
      projectPath: overrides.projectPath,
      projectTitle: overrides.projectTitle,
      file: overrides.file,
    } as TaskData

    const inst: TaskInstance = {
      task,
      instanceId: 'inst-1',
      slotKey: 'none',
      state: 'idle',
    }

    const taskItem = document.createElement('div')
    attachCreateEl(taskItem)
    taskItem.setAttribute('data-task-path', task.path || '')
    const projectDisplay = document.createElement('div')
    attachCreateEl(projectDisplay)
    projectDisplay.className = 'taskchute-project-display'
    taskItem.appendChild(projectDisplay)
    taskList.appendChild(taskItem)

    return { controller, controllerOptions, inst, projectDisplay, app, plugin }
  }

  test('selecting a same-named project stores the unambiguous link and clearing it removes both fields', async () => {
    const file = Object.assign(new TFile(), { path: 'TASKS/Atlas.md', basename: 'Atlas' })
    const project = Object.assign(new TFile(), { path: 'PROJ/Atlas.md', basename: 'Atlas' })
    const { app, inst, controller } = createController({ file })
    const fm: Record<string, unknown> = { project_path: 'Old/Atlas.md' }
    inst.task.frontmatter = { ...fm }
    Object.assign(app.metadataCache, { fileToLinktext: () => 'PROJ/Atlas' })
    ;(app.vault.getAbstractFileByPath as jest.Mock).mockImplementation((path: string) => path === file.path ? file : project)
    app.fileManager.processFrontMatter.mockImplementation(async (_file, edit) => edit(fm))
    await controller.setProjectForTask(inst.task, project.path)
    expect(fm).toEqual({ project: '[[PROJ/Atlas]]' })
    expect(inst.task).toMatchObject({ project: fm.project, projectPath: project.path, projectTitle: 'Atlas' })
    expect(inst.task.frontmatter).toEqual(fm)
    await controller.setProjectForTask(inst.task, '')
    expect(fm).toEqual({})
    expect(inst.task.frontmatter).toEqual({})
    expect([inst.task.project, inst.task.projectPath, inst.task.projectTitle]).toEqual([undefined, undefined, undefined])
  })

  test.each(['replacement', undefined])('a note replaced while the picker is open keeps its own project (%s)', async (taskId) => {
    const file = Object.assign(new TFile(), { path: 'TASKS/sample.md', basename: 'sample' })
    const { app, inst, controller } = createController({ file, projectPath: 'PROJ/Original.md' })
    inst.task.taskId = 'original'
    inst.task.frontmatter = { taskId: 'original', project: '[[Original]]' }
    const fm = { taskId, project: '[[Replacement]]' }
    ;(app.vault.getAbstractFileByPath as jest.Mock).mockReturnValue(file)
    app.fileManager.processFrontMatter.mockImplementation(async (_file, edit) => edit(fm))
    await controller.setProjectForTask(inst.task, '')
    expect(fm.project).toBe('[[Replacement]]')
    expect(inst.task.projectPath).toBe('PROJ/Original.md')
    expect(inst.task.frontmatter.project).toBe('[[Original]]')
  })

  test.each(['original', undefined])('choosing a project cannot edit a different file with the same ID (%s)', async taskId => {
    const file = Object.assign(new TFile(), { path: 'TASKS/sample.md' })
    const replacement = Object.assign(new TFile(), { path: file.path })
    const project = Object.assign(new TFile(), { path: 'PROJ/Other.md', basename: 'Other', extension: 'md' })
    const { app, controller, inst, projectDisplay } = createController({
      file, projectPath: 'PROJ/Original.md', projectTitle: 'Original',
    })
    inst.task.taskId = taskId
    const fm = { taskId, project: '[[Keep]]' }
    let current = file
    Object.assign(app.metadataCache, { fileToLinktext: () => project.basename })
    ;(app.vault.getAbstractFileByPath as jest.Mock).mockImplementation((path: string) => {
      if (path === 'PROJ') return { children: [project] }
      if (path === project.path) return project
      return path === file.path ? current : null
    })
    app.fileManager.processFrontMatter.mockImplementation(async (_file, edit) => {
      current = replacement
      edit(fm)
    })
    MockedProjectPickerModal.mockClear()
    jest.mocked(Notice).mockClear()
    controller.updateProjectDisplay(inst)
    projectDisplay.querySelector<HTMLElement>('.taskchute-project-button')!.click()
    const [, picker] = MockedProjectPickerModal.mock.calls[0]
    await picker.onSubmit(picker.projectFiles[0].path)

    expect(fm.project).toBe('[[Keep]]')
    expect(projectDisplay.querySelector('.taskchute-project-name')?.textContent).toBe('Original')
    expect(Notice).toHaveBeenCalledTimes(1)
    expect(Notice).toHaveBeenCalledWith(t('taskChuteView.notices.taskNoteChanged'))
  })

  test('a refused picker leaves the redrawn project button bound to the new task', async () => {
    const file = Object.assign(new TFile(), { path: 'TASKS/sample.md' })
    const { app, controller, inst, projectDisplay } = createController({
      file, projectPath: 'PROJ/Original.md', projectTitle: 'Original',
    })
    const replacement = Object.assign(new TFile(), { path: file.path })
    const task = { ...inst.task, file: replacement, projectPath: 'PROJ/Keep.md', projectTitle: 'Keep' }
    const fm = { project: '[[Keep]]' }
    app.fileManager.processFrontMatter.mockImplementation(async (_file, edit) => edit(fm))
    MockedProjectPickerModal.mockClear()
    const open = () => projectDisplay.querySelector<HTMLElement>('.taskchute-project-button')!.click()
    controller.updateProjectDisplay(inst)
    open()
    ;(app.vault.getAbstractFileByPath as jest.Mock).mockReturnValue(replacement)
    controller.updateProjectDisplay({ ...inst, task })
    await MockedProjectPickerModal.mock.calls[0][1].onSubmit('')
    expect(projectDisplay.querySelector('.taskchute-project-name')?.textContent).toBe('Keep')
    expect(fm.project).toBe('[[Keep]]')

    open()
    const [, picker] = MockedProjectPickerModal.mock.calls[1]
    expect(picker.currentProjectPath).toBe(task.projectPath)
    await picker.onSubmit('')
    expect(fm.project).toBeUndefined()
    expect(projectDisplay.querySelector('.taskchute-project-placeholder')).toBeTruthy()
  })

  test('updateProjectDisplay renders assigned project button and link', () => {
    const { controller, inst, projectDisplay } = createController({
      projectPath: 'PROJ/Project - Alpha.md',
      projectTitle: 'Project - Alpha',
    })

    controller.updateProjectDisplay(inst)

    const button = projectDisplay.querySelector('.taskchute-project-button')
    const name = projectDisplay.querySelector('.taskchute-project-name')
    const link = projectDisplay.querySelector('.taskchute-external-link')

    expect(button?.getAttribute('aria-label')).toBe(button?.getAttribute('title'))
    expect(button?.getAttribute('aria-label')).toContain('Alpha')
    expect(name?.textContent).toBe('Alpha')
    expect(link).toBeTruthy()
  })

  test('updateProjectDisplay renders placeholder when project missing', () => {
    const { controller, inst, projectDisplay } = createController({ projectPath: undefined, projectTitle: undefined })

    controller.updateProjectDisplay(inst)

    const placeholder = projectDisplay.querySelector('.taskchute-project-placeholder')
    expect(placeholder).toBeTruthy()
    expect(placeholder?.textContent).toBe('Click to set project')
  })

  test('showProjectModal opens the project picker with project options', async () => {
    const file = Object.assign(new TFile(), { path: 'TASKS/sample.md' })
    const { controller, controllerOptions, inst, app, projectDisplay } = createController({ file }, {
      'PROJ/Project - Alpha.md': 'todo',
    })
    const projectFile = new TFile()
    projectFile.path = 'PROJ/Project - Alpha.md'
    projectFile.basename = 'Project - Alpha'
    projectFile.extension = 'md'
    Object.assign(app.metadataCache, { fileToLinktext: () => projectFile.basename })
    app.fileManager.processFrontMatter.mockImplementation(async (_file, edit) => edit({}))
    ;(app.vault.getMarkdownFiles as jest.Mock).mockReturnValue([projectFile])
    ;(app.vault.getAbstractFileByPath as jest.Mock).mockImplementation((path: string) => {
      if (path === file.path) return file
      if (path === 'PROJ') return { path: 'PROJ', children: [projectFile] }
      if (path === projectFile.path) return projectFile
      return null
    })

    MockedProjectPickerModal.mockClear()

    controller.showProjectModal(inst)

    expect(MockedProjectPickerModal).toHaveBeenCalledTimes(1)
    const [modalAppArg, modalOptions] = MockedProjectPickerModal.mock.calls[0] as [
      unknown,
      {
        displayTitle: string
        projectFiles: TFile[]
        onSubmit?: (projectPath: string) => Promise<void> | void
      },
    ]
    expect(modalAppArg).toBe(app)
    expect(modalOptions.displayTitle).toBe('Sample task')
    expect(modalOptions.projectFiles).toHaveLength(1)

    await modalOptions.onSubmit?.(projectFile.path)

    expect(inst.task.projectPath).toBe(projectFile.path)
    expect(projectDisplay.querySelector('.taskchute-project-name')?.textContent).toBe('Alpha')

    expect(controllerOptions.registerDisposer).toHaveBeenCalledTimes(1)
    const disposer = (controllerOptions.registerDisposer).mock.calls[0][0] as () => void
    const instance = MockedProjectPickerModal.mock.results[0]?.value as {
      open: jest.Mock
      close?: jest.Mock
    }
    expect(instance?.close?.mock.calls.length ?? 0).toBe(0)
    disposer()
    expect(instance?.close).toHaveBeenCalled()
  })

  test('a project made from the modal is created as todo, and its path is what gets linked', async () => {
    const { controller, inst } = createController()
    const create = jest
      .spyOn(ProjectBoardService.prototype, 'createProject')
      .mockResolvedValue({ path: 'PROJ/Project - Launch.md' } as Awaited<ReturnType<ProjectBoardService['createProject']>>)
    MockedProjectPickerModal.mockClear()

    controller.showProjectModal(inst)

    const [, modalOptions] = MockedProjectPickerModal.mock.calls[0] as [
      unknown,
      { createProject?: (title: string) => Promise<string> },
    ]
    await expect(modalOptions.createProject?.('Launch')).resolves.toBe('PROJ/Project - Launch.md')
    expect(create).toHaveBeenCalledWith({ title: 'Launch', status: 'todo' })
    create.mockRestore()
  })

  test('without a project folder, the modal does not open; settings open to choose one', () => {
    const { controller, inst, app, plugin } = createController()
    ;(plugin.pathManager as unknown as { getProjectFolderPath: () => string | null }).getProjectFolderPath = () => null
    MockedProjectPickerModal.mockClear()

    controller.showProjectModal(inst)

    expect(MockedProjectPickerModal).not.toHaveBeenCalled()
    expect(app.setting.open).toHaveBeenCalled()
    expect(app.setting.openTabById).toHaveBeenCalledWith('taskchute-plus')
  })

  test('showProjectModal includes files without status metadata', async () => {
    const { controller, inst, app } = createController()
    const projectFile = new TFile()
    projectFile.path = 'PROJ/Project - Beta.md'
    projectFile.basename = 'Project - Beta'
    projectFile.extension = 'md'
    ;(app.vault.getMarkdownFiles as jest.Mock).mockReturnValue([projectFile])
    ;(app.vault.getAbstractFileByPath as jest.Mock).mockImplementation((path: string) => {
      if (path === 'PROJ') return { path: 'PROJ', children: [projectFile] }
      if (path === projectFile.path) return projectFile
      return null
    })

    MockedProjectPickerModal.mockClear()

    controller.showProjectModal(inst)

    expect(MockedProjectPickerModal).toHaveBeenCalledTimes(1)
    const [, modalOptions] = MockedProjectPickerModal.mock.calls[0] as [unknown, { projectFiles: TFile[] }]
    expect(modalOptions.projectFiles).toHaveLength(1)
    expect(modalOptions.projectFiles[0].path).toBe(projectFile.path)
  })
})
