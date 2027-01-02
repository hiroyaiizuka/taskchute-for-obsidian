import { registerViewIcons } from "@/ui/viewIcons"
import { watchNoteIds } from "@/services/observedRename"
import { peekLogFolder } from "@/services/folderNames"
import { goalName } from "@/features/goal/GoalConfig"
import { startGoalSession } from "@/features/goal/goalSession"
import { registerGoalCommands } from "@/features/goal/registerGoalCommands"
import { registerIssueCommands } from "@/features/issue/registerIssueCommands"
import { registerProjectInstructionsSync } from "@/features/project/instructions/registerProjectInstructionsSync"
import { registerProjectInstructionsCommand } from "@/features/project/instructions/registerProjectInstructionsCommand"
import { registerProjectInstructionsMigration } from "@/features/project/instructions/migrateProjectInstructions"
import { Notice } from 'obsidian'
import { TaskChuteView } from "../features/core/views/TaskChuteView"
import { TaskChuteSettingTab } from "../settings"
import { VIEW_TYPE_TASKCHUTE, VIEW_TYPE_PROJECT_BOARD, VIEW_TYPE_GOAL_TREE, VIEW_TYPE_GOALS, VIEW_TYPE_ISSUES, VIEW_TYPE_PROJECT, VIEW_TYPE_AI_CHAT, VIEW_TYPE_BOT, type TaskChutePlugin } from "../types"
import { BotService } from "@/features/bot/BotService"
import { projectConversation } from "@/features/coordinator/projectConversation"
import { moveConversation } from "@/features/coordinator/projectLinks"
import { BotView } from "@/features/bot/ui/BotView"
import { GoalTreeView } from "@/features/goal/ui/GoalTreeView"
import { GoalsView } from "@/features/goal/ui/GoalsView"
import { IssuesView } from "@/features/issue/ui/IssuesView"
import { registerIssueDrafts } from "@/features/issue/ui/movedDrafts"
import { closeChatRun } from "@/features/goal/closeChatRun"
import { resumeChatTask } from "@/features/goal/resumeSessionTask"
import { openCreateProject } from "@/features/project/createProjectFromDialog"
import { openProjectInstructionsEditor, projectDisplayName } from "@/features/project/instructions/openProjectInstructionsEditor"
import { listOpenProjects, watchPinnedProjects } from "@/features/project/openProjects"
import { projectMenuActions } from "@/features/project/projectMenuActions"
import { chatScreenChanged } from "@/features/ai-task/chat/chatScreen"
import { chatThreadStoreOf } from "@/features/ai-task/chat/ChatThreadStore"
import { SharedChatStore } from "@/features/ai-task/chat/SharedChatStore"
import { ChatView, type ChatViewHost } from "@/features/ai-task/ui/chat/ChatView"
import { TaskChuteViewController } from "./taskchute/TaskChuteViewController"
import { createCommandRegistrar } from "../commands/registerTaskCommands"
import type { CommandRegistrar } from "../types/Commands"
import { RibbonManager } from "./ribbon/RibbonManager"
import { initializeLocaleManager, t } from "../i18n"
import { ensureRequiredFolders, initializeServices } from "./serviceFactory"
import { isRendererReloadRequested } from "@/features/ai-task/registerProcessCleanup"
import { DEFAULT_SETTINGS } from "../settings"
import type { TaskChuteSettings } from "../types"
import { createProjectCommentsInitializer } from "@/features/project/services/initialProjectComments"
import { ProjectCommentsWindow } from "@/features/project/ui/ProjectCommentsWindow"
import { ProjectView } from "@/features/project/ui/ProjectView"
import ProjectBoardView from "../ui/project/ProjectBoardView"
import {
  attachPluginContext,
  createPluginContext,
  type PluginContext,
} from "./context/PluginContext"
import { TaskIdManager } from "../services/TaskIdManager"
import { ReminderSystemManager } from "../features/reminder/services/ReminderSystemManager"
import { createAiTaskManager } from "../features/ai-task"
import { registerAiTaskCommands } from "../features/ai-task/registerAiTaskCommands"
import { registerAiRequestProtocol } from "../features/ai-task/uri/registerAiRequestProtocol"
import type { AiTaskManager } from "../features/ai-task/services/AiTaskManager"
import { createLicenseManager } from "../features/license"

export async function prepareSettings(
  plugin: TaskChutePlugin,
): Promise<TaskChuteSettings> {
  const loaded = (await plugin.loadData() as Record<string, unknown> | undefined) ?? {}
  const settings = Object.assign(
    {},
    DEFAULT_SETTINGS,
    loaded,
  ) as TaskChuteSettings

  if (!settings.slotKeys) settings.slotKeys = {}
  if (typeof settings.useOrderBasedSort !== "boolean")
    settings.useOrderBasedSort = true
  // Retired setting: the plugin now always follows Obsidian's language.
  // Dropped so it stops being written back to data.json.
  Reflect.deleteProperty(settings, "languageOverride")
  if (typeof settings.showTaskCreationAdvancedSettings !== "boolean") {
    settings.showTaskCreationAdvancedSettings = false
  }
  // Leave the choice unset until the project folder is available at layout ready.
  if (loaded.projectCommentsEnabled === undefined) delete settings.projectCommentsEnabled
  if (typeof loaded.estimateEnabled !== "boolean") {
    // Always on until 3.2.0-beta.14: who set a time to end by goes on using it.
    settings.estimateEnabled = Array.isArray(settings.desiredEndTimes) && settings.desiredEndTimes.some(Boolean)
  }
  if (!Number.isFinite(settings.defaultReminderMinutes)) {
    settings.defaultReminderMinutes = 5
  } else {
    settings.defaultReminderMinutes = Math.max(
      0,
      Math.round(settings.defaultReminderMinutes ?? 5),
    )
  }
  if (typeof settings.aiTaskEnabled !== "boolean") {
    settings.aiTaskEnabled = false
  }
  // There is no run-mode setting any more: runs use the terminal where it can
  // run and fall back to conversation mode elsewhere. Drop a stored choice.
  delete settings.aiTaskRunMode
  if (!Number.isFinite(settings.aiTaskLogRetentionDays)) {
    settings.aiTaskLogRetentionDays = 30
  } else {
    settings.aiTaskLogRetentionDays = Math.max(
      1,
      Math.round(settings.aiTaskLogRetentionDays ?? 30),
    )
  }
  // Stored raw so the server can apply its own normalization; an empty string
  // must become undefined, or every request would fail with malformed_code.
  if (typeof settings.licenseCode === "string") {
    const trimmed = settings.licenseCode.trim()
    settings.licenseCode = trimmed.length > 0 ? trimmed : undefined
  } else if (settings.licenseCode !== undefined) {
    settings.licenseCode = undefined
  }

  // Lightweight migration from legacy individual paths -> new base model
  if (!settings.locationMode) {
    try {
      const legacy = loaded
      const getStr = (key: string) => (typeof legacy[key] === 'string' ? (legacy[key]) : '')
      const task = getStr('taskFolderPath')
      const log = getStr('logDataPath')
      const review = getStr('reviewDataPath')

      const extractBase = (p: string, suffix: string) => {
        const idx = p.lastIndexOf('/' + suffix)
        if (idx < 0) return null
        const group = p.substring(0, idx) // .../TaskChute
        const gidx = group.lastIndexOf('/TaskChute')
        if (gidx < 0) return null
        const base = group.substring(0, gidx) // may be ''
        return base
      }

      const bases = [
        extractBase(task, 'Task'),
        extractBase(log, 'Log'),
        extractBase(review, 'Review'),
      ].filter((b) => b !== null)

      if (bases.length > 0) {
        // If all extracted bases are equal
        const allSame = bases.every((b) => b === bases[0])
        const base = allSame ? bases[0] : bases[0]
        if (!base) {
          settings.locationMode = 'vaultRoot'
        } else {
          settings.locationMode = 'specifiedFolder'
          settings.specifiedFolder = base
        }
      }

      // Project folder migration
      const project = getStr('projectFolderPath')
      if (project) settings.projectsFolder = project
    } catch {
      // best-effort migration only
    }
  }

  // Normalize Google Calendar settings
  if (!settings.googleCalendar) {
    settings.googleCalendar = {
      enabled: false,
      defaultDurationMinutes: 60,
      includeNoteContent: true,
    }
  } else {
    if (settings.googleCalendar.includeNoteContent === false) {
      settings.googleCalendar.includeNoteContent = true
    }
    if (!Number.isFinite(settings.googleCalendar.defaultDurationMinutes)) {
      settings.googleCalendar.defaultDurationMinutes = 60
    }
  }

  return settings
}

export async function bootstrapPlugin(
  plugin: TaskChutePlugin,
): Promise<PluginContext> {
  const initializeProjectComments = createProjectCommentsInitializer(plugin)
  const { pathManager, dayStateService, routineAliasService } =
    await initializeServices(plugin)

  // A window that is about to reload (an update from before LEV-391) gets no
  // settings writes: one cut short leaves data.json half-written.
  pathManager.canSaveSettingsNow = () => !isRendererReloadRequested(plugin.app)
  plugin.register(() => pathManager.dispose())

  watchNoteIds(plugin)

  // Not during load: Obsidian lists the vault's folders only later, and
  // deciding Task or Tasks before that would make an empty Tasks (LEV-458).
  // The task IDs wait too: before then the task folder may resolve to the
  // new plural name while the old tasks are still in the singular one.
  // Obsidian keeps this callback after the plugin is turned off, so an
  // instance unloaded before the layout is ready must not touch the vault.
  let unloaded = false
  // Its definitions are read once when it is registered, before the folders
  // are known; the project folder hint is redrawn once they are.
  let settingTab: TaskChuteSettingTab | null = null
  plugin.register(() => {
    unloaded = true
  })
  plugin.app.workspace.onLayoutReady(() => {
    if (unloaded) return
    void (async () => {
      const foldersSaved = await ensureRequiredFolders(pathManager)
      if (unloaded) return
      try {
        if (foldersSaved && await initializeProjectComments(() => !unloaded && pathManager.canSaveSettingsNow())) {
          ProjectCommentsWindow.settingsChanged(plugin.app)
        }
      } catch (error) {
        plugin._log?.("warn", "Failed to initialize the project comments setting", error)
      }
      if (unloaded) return
      try {
        settingTab?.update()
      } catch (error) {
        plugin._log?.("warn", "Failed to refresh the settings tab", error)
      }
      try {
        await new TaskIdManager(plugin).ensureAllTaskIds()
      } catch (error) {
        plugin._log?.("warn", "Failed to assign task IDs", error)
      }
    })()
  })

  // Before the settings tab: registering a tab makes Obsidian read its
  // definitions right away to build the search index, and the pro page decides
  // its whole shape from whether this manager exists. Created later, that first
  // read sees nothing and the page keeps offering the "unexpected error" row
  // instead of the activation form. It is also the third gate in
  // createAiTaskManager below.
  try {
    plugin.licenseManager = createLicenseManager(plugin)
  } catch (error) {
    plugin._log?.("warn", "[TaskChute] Failed to initialize license manager:", error)
  }

  // Also before the settings tab, and for the same reason: that first read
  // resolves every label through t(), so the locale has to be settled or the
  // whole pane is captured in English no matter what Obsidian's language is.
  initializeLocaleManager()

  try {
    settingTab = new TaskChuteSettingTab(plugin.app, plugin)
    plugin.addSettingTab(settingTab)
  } catch (error) {
    plugin._log?.("warn", "Settings tab not available:", error)
  }

  registerViewIcons()

  plugin.registerView(
    VIEW_TYPE_TASKCHUTE,
    (leaf) => new TaskChuteView(leaf, plugin),
  )

  plugin.registerView(
    VIEW_TYPE_PROJECT_BOARD,
    (leaf) => new ProjectBoardView(leaf, plugin),
  )

  watchPinnedProjects(plugin)
  plugin.registerView(
    VIEW_TYPE_PROJECT,
    (leaf) => new ProjectView(leaf, plugin),
  )

  plugin.registerView(
    VIEW_TYPE_GOAL_TREE,
    (leaf) => new GoalTreeView(leaf, plugin),
  )

  plugin.registerView(
    VIEW_TYPE_GOALS,
    (leaf) => new GoalsView(leaf, plugin),
  )

  plugin.registerView(
    VIEW_TYPE_ISSUES,
    (leaf) => new IssuesView(leaf, plugin),
  )

  const chatHost: ChatViewHost = {
    app: plugin.app,
    recordsFolder: () => peekLogFolder(plugin.pathManager) ?? '',
    manager: () => plugin.aiTaskManager,
    settings: () => plugin.settings,
    resumeTask: (chat) => resumeChatTask(plugin, chat),
    stop: (record) => closeChatRun(plugin, record.id),
    cancelStart: (record) => closeChatRun(plugin, record.id, true),
    openSettings: () => {
      plugin.app.setting?.open()
      plugin.app.setting?.openTabById(plugin.manifest.id)
    },
    projects: () =>
      listOpenProjects(plugin.app, plugin.pathManager).map((file) => ({ path: file.path, name: projectDisplayName(plugin, file) })),
    projectName: (path) => {
      const file = plugin.app.vault.getFileByPath(path)
      return file ? projectDisplayName(plugin, file) : undefined
    },
    goalName: (path) => {
      const file = plugin.app.vault.getFileByPath(path)
      return file ? goalName(file.basename) : undefined
    },
    startGoalChat: (path, mode) => {
      const file = plugin.app.vault.getFileByPath(path)
      if (file) void startGoalSession(plugin, file, mode)
      else new Notice(t("aiChat.noteGone", "This note no longer exists."))
    },
    createProject: (onCreated) => openCreateProject(plugin, (file) => onCreated(file.path)),
    openNote: (path) => {
      const file = plugin.app.vault.getFileByPath(path)
      if (file) void plugin.app.workspace.getLeaf("tab").openFile(file)
      else new Notice(t("aiChat.noteGone", "This note no longer exists."))
    },
    editProject: (path) => {
      const file = plugin.app.vault.getFileByPath(path)
      if (file) void openProjectInstructionsEditor(plugin, file)
    },
    projectMenu: projectMenuActions(plugin),
    bots: () => plugin.bots?.chats,
    sharedChats: () => plugin.sharedChats,
  }
  plugin.registerView(VIEW_TYPE_AI_CHAT, (leaf) => new ChatView(leaf, chatHost))
  const sharedChats = new SharedChatStore(
    plugin.app,
    () => `${plugin.pathManager.getAiPath?.() ?? "TaskChute/AI"}/Chats`,
    (path) => plugin.pathManager.ensureFolderExists(path),
  )
  plugin.sharedChats = sharedChats
  plugin.app.workspace.onLayoutReady(() => {
    if (!unloaded) plugin.register(sharedChats.watch())
  })
  function followProject(from: string, to?: string) {
    try { moveConversation(plugin.app, from, to, plugin.aiTaskManager) }
    catch (error) { plugin._log?.("warn", "Failed to update the project chat index", error) }
  }
  plugin.registerEvent(
    plugin.app.vault.on("rename", (file, oldPath) => {
      // Also while AI is off: the chats are there again once it is on.
      const threads = plugin.aiTaskManager?.getChatThreads() ?? chatThreadStoreOf(plugin.app)
      threads.rename(oldPath, file.path)
      followProject(oldPath, file.path)
      ChatView.renameRightTabs(plugin.app, oldPath, file.path)
      sharedChats.rename(oldPath, file.path).catch((error: unknown) => console.error("[AiTask] Could not follow a rename in the chats", error))
      chatScreenChanged(plugin.app)
    }),
  )

  // Before the views that Obsidian brings back.
  const bots = new BotService(plugin)
  plugin.bots = bots
  plugin.registerEvent(plugin.app.vault.on("delete", file => followProject(file.path)))
  plugin.registerView(VIEW_TYPE_BOT, (leaf) => new BotView(leaf, plugin, bots,
    (chatLeaf, bot) => new ChatView(chatLeaf, chatHost, bot),
    selection => projectConversation(plugin, selection, () => chatHost.openSettings()),
    (chatLeaf, thread) => new ChatView(chatLeaf, chatHost, undefined, thread)))
  plugin.app.workspace.onLayoutReady(() => {
    if (!unloaded) plugin.register(bots.start())
  })

  const viewController = new TaskChuteViewController(plugin)
  const commandRegistrar: CommandRegistrar = createCommandRegistrar(
    plugin,
    viewController,
  )
  const ribbonManager = new RibbonManager(
    (icon, title, callback) => plugin.addRibbonIcon(icon, title, callback),
    () => viewController.activateView(),
  )
  ribbonManager.initialize()
  commandRegistrar.initialize()
  registerAiTaskCommands(plugin)
  registerAiRequestProtocol(plugin, viewController)
  registerProjectInstructionsSync(plugin)
  registerProjectInstructionsCommand(plugin)
  registerProjectInstructionsMigration(plugin)
  registerGoalCommands(plugin)
  registerIssueCommands(plugin)
  registerIssueDrafts(plugin)

  // Initialize reminder system (always enabled)
  let reminderManager: ReminderSystemManager | undefined
  try {
    reminderManager = new ReminderSystemManager({
      app: plugin.app,
      settings: plugin.settings,
      registerEvent: (eventRef) => {
        plugin.registerEvent(eventRef)
        return eventRef
      },
    })

    reminderManager.registerEditorEvents()
    reminderManager.startPeriodicTask()

    plugin._log?.("debug", "[TaskChute] Reminder system initialized")
  } catch (error) {
    plugin._log?.("warn", "[TaskChute] Failed to initialize reminder system:", error)
  }

  // Initialize the AI task manager (inert unless enabled AND on desktop AND licensed)
  let aiTaskManager: AiTaskManager | undefined
  try {
    aiTaskManager = createAiTaskManager(plugin)
    if (aiTaskManager) {
      plugin._log?.("debug", "[TaskChute] AI task manager initialized")
    }
  } catch (error) {
    plugin._log?.("warn", "[TaskChute] Failed to initialize AI task manager:", error)
  }

  const context = createPluginContext({
    pathManager,
    dayStateService,
    routineAliasService,
    viewController,
    commandRegistrar,
    ribbonManager,
    reminderManager,
    aiTaskManager,
  })

  attachPluginContext(plugin, context)

  return context
}
