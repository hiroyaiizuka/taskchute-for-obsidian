import { isGoalFeatureEnabled } from '@/features/goal/GoalConfig'
import { openGoalScreen } from '@/features/goal/registerGoalCommands'
import { openIssueScreen } from '@/features/issue/registerIssueCommands'
import { App, Notice, WorkspaceLeaf } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import RoutineManagerModal from '@/features/routine/modals/RoutineManagerModal'
import NavigationLogController from './NavigationLogController'
import NavigationReviewController from './NavigationReviewController'
import NavigationRoutineController from './NavigationRoutineController'
import NavigationSettingsController from './NavigationSettingsController'
import { VIEW_TYPE_PROJECT_BOARD } from '@/types'
import type { RoutineTaskShape } from '@/types/routine'
import RecipeManagerModal from '@/features/recipe/modals/RecipeManagerModal'
import { t, type ScopedTranslator } from '@/i18n'
import { showLeaf } from '@/utils/showLeaf'
import {
  ensureProjectBase,
  isBasesKanbanSupported,
} from '@/features/project/services/ProjectBasesKanban'

export interface NavigationSectionHost {
  tv: ScopedTranslator<'taskChuteView'>
  app: App
  plugin: TaskChutePluginLike
  navigationState: { selectedSection: NavigationSection | null; isOpen: boolean }
  navigationContent?: HTMLElement
  reloadTasksAndRestore?: (options?: { runBoundaryCheck?: boolean }) => Promise<void> | void
  showRoutineEditModal?: (task: RoutineTaskShape, element?: HTMLElement) => void
  getWeekdayNames: () => string[]
  getCurrentDateString: () => string
  leaf: WorkspaceLeaf
}

export type NavigationSection = 'today' | 'routine' | 'goals' | 'issues' | 'recipes' | 'projects' | 'review' | 'log' | 'settings'

interface NavigationCallbacks {
  closeNavigation: () => void
  openNavigation: () => void
}

interface NavigationSectionDependencies {
  logController?: NavigationLogController
  reviewController?: NavigationReviewController
  routineController?: NavigationRoutineController
  settingsController?: NavigationSettingsController
}

export default class NavigationSectionController {
  private readonly logController: NavigationLogController
  private readonly reviewController: NavigationReviewController
  private readonly routineController: NavigationRoutineController
  private readonly settingsController: NavigationSettingsController

  constructor(
    private readonly host: NavigationSectionHost,
    private readonly callbacks: NavigationCallbacks,
    dependencies: NavigationSectionDependencies = {},
  ) {
    this.logController =
      dependencies.logController ??
      new NavigationLogController({
        plugin: this.host.plugin,
        leaf: this.host.leaf,
        navigationState: this.host.navigationState,
      })
    this.reviewController =
      dependencies.reviewController ??
      new NavigationReviewController({
        app: this.host.app,
        plugin: this.host.plugin,
        leaf: this.host.leaf,
        navigationState: this.host.navigationState,
        getCurrentDateString: this.host.getCurrentDateString
          ? () => this.host.getCurrentDateString()
          : undefined,
      })
    this.routineController =
      dependencies.routineController ??
      new NavigationRoutineController({
        tv: (key, fallback, vars) => this.host.tv(key, fallback, vars),
        app: this.host.app,
        plugin: this.host.plugin,
        navigationContent: this.host.navigationContent,
        reloadTasksAndRestore: this.host.reloadTasksAndRestore,
        showRoutineEditModal: this.host.showRoutineEditModal,
        getWeekdayNames: () => this.host.getWeekdayNames(),
      })
    this.settingsController =
      dependencies.settingsController ??
      new NavigationSettingsController({
        app: this.host.app,
        pluginId: this.host.plugin.manifest?.id ?? 'taskchute-plus',
        notifyFailure: (message) => new Notice(t('settings.openFailed', message)),
      })
  }

  async handleNavigationItemClick(section: NavigationSection): Promise<void> {
    // Its own screen: there is nowhere to go.
    if (section === 'today') {
      this.callbacks.closeNavigation()
      return
    }
    if (section === 'goals') {
      // LEV-426: only offered while goals are on.
      if (isGoalFeatureEnabled(this.host.plugin.settings)) {
        await openGoalScreen(this.host.plugin).catch((error: unknown) => {
          console.error(`[Navigation] Failed to open ${section}:`, error)
        })
      }
      this.callbacks.closeNavigation()
      return
    }
    if (section === 'issues') {
      await openIssueScreen(this.host.plugin).catch((error: unknown) => {
        console.error(`[Navigation] Failed to open ${section}:`, error)
      })
      this.callbacks.closeNavigation()
      return
    }
    if (section === 'projects') {
      if (!this.host.plugin.pathManager?.getChosenProjectFolderPath?.() && this.host.plugin.pathManager?.resolveGroupFolderPath) {
        await this.host.plugin.pathManager.resolveGroupFolderPath('project')
      }
      if (await this.openProjectBase()) {
        this.callbacks.closeNavigation()
        return
      }
      this.openProjectBoard()
      this.callbacks.closeNavigation()
      return
    }
    if (section === 'log') {
      if (this.host.plugin.pathManager?.resolveGroupFolderPath) {
        const folder = await this.host.plugin.pathManager.resolveGroupFolderPath('log')
        if (!folder) return
      }
      this.logController.openLogModal()
      this.callbacks.closeNavigation()
      return
    }
    if (section === 'review') {
      await this.reviewController.showReviewSection()
      this.callbacks.closeNavigation()
      return
    }
    if (section === 'routine') {
      if (this.host.plugin.pathManager?.resolveGroupFolderPath) {
        const folder = await this.host.plugin.pathManager.resolveGroupFolderPath('task')
        if (!folder) return
      }
      try {
        new RoutineManagerModal(this.host.app, this.host.plugin).open()
      } catch (error) {
        console.error('[Navigation] Failed to open RoutineManagerModal:', error)
        this.renderRoutineList()
        this.callbacks.openNavigation()
      }
      this.callbacks.closeNavigation()
      return
    }
    if (section === 'recipes') {
      if (this.host.plugin.settings.recipeFeatureEnabled !== true) {
        this.callbacks.closeNavigation()
        return
      }
      new RecipeManagerModal(this.host.app, this.host.plugin, {
        onRecipesChanged: () => this.host.reloadTasksAndRestore?.({ runBoundaryCheck: true }),
      }).open()
      this.callbacks.closeNavigation()
      return
    }
    if (section === 'settings') {
      this.settingsController.openSettings()
      this.callbacks.closeNavigation()
      return
    }
    const sectionKey = section as NavigationSection
    const label = this.host.tv(`navigation.${sectionKey}`, sectionKey)
    new Notice(this.host.tv('notices.sectionWip', '{section} is under construction', { section: label }))
  }

  renderRoutineList(): void {
    this.routineController.renderRoutineList()
  }

  /**
   * Opens the projects' Bases kanban when that is the chosen view and this
   * Obsidian has it. False sends the caller to TaskChute's own board — which
   * also explains an unset project folder.
   */
  private async openProjectBase(): Promise<boolean> {
    const { plugin, app } = this.host
    if (plugin.settings.projectBoardView !== 'bases' || !isBasesKanbanSupported()) return false
    if (!plugin.pathManager.getChosenProjectFolderPath?.() && plugin.pathManager.resolveGroupFolderPath) {
      await plugin.pathManager.resolveGroupFolderPath('project')
    }
    const folder = plugin.pathManager.getProjectFolderPath()
    if (!folder) return false
    try {
      const file = await ensureProjectBase(
        app,
        folder,
        t('settings.projectCandidates.heading', 'Projects'),
      )
      const open = app.workspace
        .getLeavesOfType('bases')
        .find((leaf) => (leaf.view as { file?: { path?: string } }).file?.path === file.path)
      const leaf = open ?? app.workspace.getLeaf(true)
      if (!open) await leaf.openFile(file)
      // With the Bases core plugin off, a .base file has no view to open in.
      if (leaf.view.getViewType() !== 'bases') {
        if (!open) leaf.detach()
        new Notice(
          t(
            'projectBoard.basesUnavailable',
            'Turn on the Bases core plugin to open projects as a kanban. Showing the TaskChute board instead.',
          ),
        )
        return false
      }
      await showLeaf(app.workspace, leaf)
      return true
    } catch (error) {
      console.error('[Navigation] Failed to open the projects base:', error)
      return false
    }
  }

  private openProjectBoard(): void {
    const workspace = this.host.app.workspace
    const existing = workspace.getLeavesOfType(VIEW_TYPE_PROJECT_BOARD)
    const leaf = existing.length > 0 ? existing[0] : workspace.getLeaf(true)
    if (!leaf) {
      console.error('[Navigation] No workspace leaf available')
      new Notice(
        t('projectBoard.errors.genericTitle', 'Unable to load projects'),
      )
      return
    }
    void leaf.setViewState({ type: VIEW_TYPE_PROJECT_BOARD, active: true }).then(() => showLeaf(workspace, leaf)).catch((error: unknown) => {
      console.error('[Navigation] Failed to open project board view:', error)
      new Notice(
        t('projectBoard.errors.genericTitle', 'Unable to load projects'),
      )
    })
  }

}
