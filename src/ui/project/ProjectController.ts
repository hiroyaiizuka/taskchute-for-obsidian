import { isProjectInstructionsFrontmatter } from '@/features/project/instructions/ProjectInstructionsConfig'
import { Notice, TFile } from 'obsidian'
import { applyProjectLink } from '@/features/project/projectLink'
import { rememberTaskProject } from '@/features/project/taskProject'
import { TaskData, TaskInstance, TaskChutePluginLike, ProjectBoardStatus } from '@/types'
import ProjectPickerModal from '../modals/ProjectPickerModal'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { ProjectBoardService } from '@/services/projects'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import { t, type ScopedTranslator } from '@/i18n'

export interface ProjectControllerHost {
  app: TaskChutePluginLike['app']
  plugin: TaskChutePluginLike
  tv: ScopedTranslator<'taskChuteView'>
  getInstanceDisplayTitle: (inst: TaskInstance) => string
  renderTaskList: () => void
  getTaskListElement: () => HTMLElement | null | undefined
  registerDisposer?: (cleanup: () => void) => void
}

export default class ProjectController {
  constructor(private readonly host: ProjectControllerHost) {}

  async updateTaskProject(inst: TaskInstance, projectName: string): Promise<void> {
    try {
      const displayTitle = this.host.getInstanceDisplayTitle(inst)
      let file: TFile | null = inst.task.file instanceof TFile ? inst.task.file : null
      if (!file && inst.task.path) {
        const byPath = this.host.app.vault.getAbstractFileByPath(inst.task.path)
        file = byPath instanceof TFile ? byPath : null
      }
      if (!file) {
        const taskFolderPath = this.host.plugin.pathManager.getTaskFolderPath()
        const fallbackBase = inst.task.name || displayTitle
        const fallbackPath = `${taskFolderPath}/${fallbackBase}.md`
        const byFallback = this.host.app.vault.getAbstractFileByPath(fallbackPath)
        file = byFallback instanceof TFile ? byFallback : null
      }

      if (!file) {
        new Notice(
          this.host.tv('project.fileMissing', 'Task file "{title}.md" not found', {
            title: displayTitle,
          }),
        )
        return
      }

      const projectFolderPath = this.host.plugin.pathManager.getProjectFolderPath()
      const project = projectName && projectFolderPath
        ? this.host.app.vault.getAbstractFileByPath(`${projectFolderPath}/${projectName}.md`)
        : null
      await this.writeProject(inst.task, file, project instanceof TFile ? project : null, projectName)

      this.host.renderTaskList()

      const message = projectName
        ? this.host.tv('project.linked', 'Linked "{title}" to {project}', {
            title: displayTitle,
            project: projectName,
          })
        : this.host.tv('project.unlinked', 'Removed project link from "{title}"', {
            title: displayTitle,
          })
      new Notice(message)
    } catch (error) {
      console.error('Failed to update project:', error)
      new Notice(this.host.tv('notices.projectUpdateFailed', 'Failed to update project'))
    }
  }

  showProjectModal(inst: TaskInstance): void {
    this.showUnifiedProjectModal(inst)
  }

  showUnifiedProjectModal(inst: TaskInstance): void {
    try {
      const projectsFolder = this.host.plugin.pathManager.getProjectFolderPath()
      if (!projectsFolder) {
        new Notice(
          t(
            'notices.projectFolderUnset',
            'Project files location is not set. Open settings to choose a folder.',
          ),
        )
        const settingApi = this.host.app.setting
        try {
          const manifestId = this.host.plugin?.manifest?.id
          if (settingApi && manifestId) {
            settingApi.open()
            settingApi.openTabById(manifestId)
          }
        } catch {
          // ignore setting API issues
        }
        return
      }

      const displayTitle = this.host.getInstanceDisplayTitle(inst)
      const projectFiles = this.getProjectFiles()
      const modal = new ProjectPickerModal(this.host.app, {
        plugin: this.host.plugin,
        tv: (key, fallback, vars) => this.host.tv(key, fallback, vars),
        displayTitle,
        projectFiles,
        currentProjectPath: inst.task.projectPath ?? undefined,
        onSubmit: async (projectPath) => {
          await this.setProjectForTask(inst.task, projectPath)
          this.updateProjectDisplay(inst)
        },
        // As todo, so it is among the projects this modal offers next time
        // and sits in the board's todo column.
        createProject: async (title) => {
          const created = await new ProjectBoardService(this.host.plugin).createProject({ title, status: 'todo' })
          return created.path
        },
      })
      this.host.registerDisposer?.(() => modal.close())
      modal.open()
    } catch (error) {
      console.error('Failed to show project modal:', error)
      new Notice(this.host.tv('notices.projectPickerFailed', 'Failed to open project picker'))
    }
  }

  getProjectFiles(): TFile[] {
    const projectFolderPath = this.host.plugin.pathManager.getProjectFolderPath()
    if (!projectFolderPath) return []

    const inScope = listFilesInFolder(this.host.app, projectFolderPath, { markdownOnly: true })

    const filtered = inScope.filter((file) => {
      const cache = this.host.app.metadataCache.getFileCache(file)
      if (isProjectInstructionsFrontmatter(cache?.frontmatter)) return false
      const statusValue = cache?.frontmatter?.status as unknown
      const status = normalizeProjectModalStatus(statusValue)
      return status === 'todo' || status === 'in-progress'
    })

    return filtered.sort((a, b) =>
      a.path.localeCompare(b.path, undefined, { sensitivity: 'base' }),
    )
  }

  private async writeProject(task: TaskData, file: TFile, project: TFile | null, fallback = ''): Promise<void> {
    const link = project ? this.host.app.metadataCache.fileToLinktext(project, file.path, true) : fallback
    let written = task.frontmatter
    await this.host.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      // A picker can stay open while another task replaces the file.
      if (task.taskId && task.taskId !== extractTaskIdFromFrontmatter(fm)) {
        throw new Error('The original task is no longer at this path')
      }
      applyProjectLink(fm, link || null)
      written = fm
    })
    // Never mutate Obsidian's cached frontmatter object.
    task.frontmatter = { ...task.frontmatter }
    applyProjectLink(task.frontmatter, link || null)
    rememberTaskProject(this.host.app.vault, file, written, project)
    task.project = link ? `[[${link}]]` : undefined
    task.projectPath = project?.path
    task.projectTitle = project?.basename
  }

  async setProjectForTask(task: TaskData, projectPath: string): Promise<void> {
    try {
      if (!task.file || !(task.file instanceof TFile)) {
        new Notice(this.host.tv('notices.taskFileMissing', 'Task file not found'))
        return
      }

      const project = projectPath ? this.host.app.vault.getAbstractFileByPath(projectPath) : null
      if (projectPath && !(project instanceof TFile)) {
        new Notice(this.host.tv('project.fileMissingPath', 'Project file not found: {path}', { path: projectPath }))
        return
      }
      await this.writeProject(task, task.file, project instanceof TFile ? project : null)
      new Notice(this.host.tv('project.settingsSaved', 'Project settings saved'))
    } catch (error) {
      console.error('Failed to set project:', error)
      new Notice(this.host.tv('notices.projectSetFailed', 'Failed to set project'))
    }
  }

  updateProjectDisplay(inst: TaskInstance): void {
    const taskList = this.host.getTaskListElement()
    if (!taskList) return
    const taskItem = taskList.querySelector(`[data-task-path="${inst.task.path}"]`)
    if (!taskItem) return

    const projectDisplay = taskItem.querySelector('.taskchute-project-display')
    if (!projectDisplay) return

    projectDisplay.empty()
    if (inst.task.projectPath && inst.task.projectTitle) {
      const prefix = this.host.plugin.settings.projectTitlePrefix ?? ''
      let displayName = inst.task.projectTitle
      if (prefix && displayName.startsWith(prefix)) {
        displayName = displayName.slice(prefix.length).trimStart()
      }
      if (!displayName || displayName.length === 0) {
        displayName = inst.task.projectTitle || this.host.tv('project.none', 'No project')
      }

      const projectButton = projectDisplay.createSpan( {
        cls: 'taskchute-project-button',
        attr: {
          title: this.host.tv('project.tooltipAssigned', 'Project: {title}', { title: displayName }),
        },
      })
      projectButton.createSpan( { cls: 'taskchute-project-icon', text: '📁' })
      projectButton.createSpan( { cls: 'taskchute-project-name', text: displayName })
      projectButton.addEventListener('click', (event) => {
        event.stopPropagation()
        this.showUnifiedProjectModal(inst)
      })

      const externalLink = projectDisplay.createSpan( {
        cls: 'taskchute-external-link',
        text: '🔗',
        attr: { title: this.host.tv('project.openNote', 'Open project note') },
      })
      externalLink.addEventListener('click', (event) => {
        void (async () => {
          event.stopPropagation()
          if (inst.task.projectPath) {
            await this.openProjectInSplit(inst.task.projectPath)
          }
        })()
      })
    } else {
      const placeholderLabel = this.host.tv('project.clickToSet', 'Click to set project')
      const placeholder = projectDisplay.createSpan( {
        cls: 'taskchute-project-placeholder',
        text: placeholderLabel,
        attr: { title: placeholderLabel },
      })
      placeholder.addEventListener('click', (event) => {
        event.stopPropagation()
        this.showProjectModal(inst)
      })
    }
  }

  async openProjectInSplit(projectPath: string): Promise<void> {
    try {
      const file = this.host.app.vault.getAbstractFileByPath(projectPath)
      if (file instanceof TFile) {
        const leaf = this.host.app.workspace.getLeaf('split')
        await leaf.openFile(file)
      } else {
        new Notice(
          this.host.tv('project.fileMissingPath', 'Project file not found: {path}', {
            path: projectPath,
          }),
        )
      }
    } catch (error) {
      console.error('Failed to open project:', error)
      new Notice(this.host.tv('notices.projectOpenFailed', 'Failed to open project file'))
    }
  }
}
function normalizeProjectModalStatus(value: unknown): ProjectBoardStatus {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (normalized === 'done' || normalized === 'completed') {
      return 'done'
    }
    if (normalized === 'in-progress' || normalized === 'in_progress' || normalized === 'in progress') {
      return 'in-progress'
    }
    if (normalized === 'todo' || normalized === 'to-do' || normalized === 'not started') {
      return 'todo'
    }
  }
  return 'todo'
}
