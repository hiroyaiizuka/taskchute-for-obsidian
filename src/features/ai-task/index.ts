/**
 * AI Task - feature entry point
 *
 * createAiTaskManager wires the whole feature (Node gateway, binary locator,
 * dispatchers, log writer, run manager) behind the shared gate in
 * ./availability. When any gate fails it returns undefined and nothing
 * AI-related is instantiated, keeping mobile, unlicensed and opted-out vaults
 * completely inert.
 */

import { buildTaskGoalPath } from '@/features/goal/GoalPath'
import { ThreadMarkStore } from '@/features/coordinator/threadMarks'
import { goalFolderForUi } from '@/features/goal/GoalLinks'
import { readLinkedGoal } from '@/features/goal/EffectiveGoal'
import { ProjectInstructionsProvider, resolveTaskProjectFile } from '@/features/project/instructions/ProjectInstructionsProvider'
import { memoryLearner } from '@/features/project/learned/projectMemoryOf'
import { Platform, type App } from 'obsidian'
import type { PathManagerLike, PluginLogFn, TaskChutePluginLike, TaskChuteSettings } from '@/types'
import { evaluateAiTaskAvailability } from './availability'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { joinVaultPath } from '@/utils/vaultPath'
import { resolveAcpLaunch } from './acp/acpAgents'
import { checkAcpSetup, signInToAgent, type AcpSetupDeps } from './acp/acpSetup'
import { getAiQuotas } from './quota/AiQuotas'
import { chatThreadStoreOf } from './chat/ChatThreadStore'
import { ChatCommandStore } from './chat/ChatCommandStore'
import { ChatConversation, type ChatConversationDeps } from './chat/ChatConversation'
import { BotNoteFollower } from './chat/BotNoteFollower'
import { ChatLearner } from './chat/ChatLearner'
import { ChatRecorder } from './chat/chatRecorder'
import type { SharedChatStore } from './chat/SharedChatStore'
import { vaultPathOf } from './ui/chat/vaultLink'
import { chatNoticeText } from './chat/chatWording'
import type { AiRunMode, AiTaskHost } from './types'
import { createRunLedger } from './ledger/createRunLedger'
import { AiTaskLogWriter } from './services/AiTaskLogWriter'
import {
  AiTaskManager,
  type AiTaskManagerDeps,
  type ChatConversationOptions,
} from './services/AiTaskManager'
import { BinaryLocator } from './services/BinaryLocator'
import { NodeProcessGateway } from './services/NodeProcessGateway'
import type { AiDispatcher } from './services/dispatchers/Dispatcher'
import { listAiAgents, mapAiAgents } from './agents'
import { AiModelCatalog } from './models/AiModelCatalog'
import { createDefaultModelReader, createModelListFetcher } from './models/modelListSources'
import { AgentSessionHistory } from './sessions/AgentSessionHistory'
import { SessionArchiveStore } from './sessions/SessionArchiveStore'
import { IndexedDbSessionTextStore } from './sessions/SessionTextStore'
import {
  TerminalDispatcher,
  type AiTerminalDispatcher,
} from './services/dispatchers/TerminalDispatcher'
import { BrokerTerminalDispatcher } from './services/dispatchers/BrokerTerminalDispatcher'
import { TerminalSessionBrokerClient, locateNodeOnDisk } from './services/TerminalSessionBroker'
import { WorkspaceFileService } from './services/WorkspaceFileService'
import { createShellForegroundProbe } from './services/terminal-title/ShellForegroundProbe'
import { createWindowsShellForegroundProbe } from './services/terminal-title/WindowsShellForegroundProbe'
import { WINDOWS_SHELL_ARGS } from './services/windows/WindowsInteractiveShell'
import { RecipeService } from '../recipe/services/RecipeService'
import { RecipeContextProvider } from '../recipe/services/RecipeContextProvider'
import { AiRunSessionStateStore } from './services/AiRunSessionStateStore'
import { folderConsentNeeded } from './services/AiFolderConsent'
import { isOwnedByTaskNote } from './services/taskRunOwner'
import { reloadRendererOnce } from './registerProcessCleanup'
import {
  acquireRetainedAiTaskManager,
  AI_TASK_TERMINAL_RENDERER_LEASE_GENERATION_STORAGE_KEY,
  createAiTaskTerminalRendererLeaseIdentity,
  getAiTaskRuntimeLeaseGeneration,
  retainAiTaskManager,
} from './services/AiTaskRuntimeLease'

export interface AiTaskPluginLike {
  app: App
  settings: TaskChuteSettings
  pathManager: PathManagerLike
  /** Ownership token used to reject stale old-plugin unload callbacks. */
  aiTaskRuntimeLeaseGeneration?: number
  /**
   * Entitlement gate. Structural on purpose: the AI task feature only needs to
   * ask whether the license is active, and tests fake it with a single method.
   */
  licenseManager?: { isActive: () => boolean }
  manifest?: { version: string }
  bots?: { chats: { instructions(room: string, runId: string): Promise<string | undefined>; writeNotes(room: string, blockId: string, code: string): void } }
  sharedChats?: SharedChatStore
  aiTaskManager?: Pick<AiTaskManager, 'ask'>
  _log?: PluginLogFn
}

const DEFAULT_LOG_RETENTION_DAYS = 30

function getVaultBasePath(app: App): string | undefined {
  const adapter = app.vault.adapter as unknown as
    | { getBasePath?: () => unknown }
    | undefined
  const basePath = adapter?.getBasePath?.()
  if (typeof basePath !== 'string' || basePath.trim().length === 0) {
    return undefined
  }
  return basePath
}

/** What every conversation of this vault needs. */
function acpDeps(plugin: AiTaskPluginLike, gateway: NodeProcessGateway, locator: BinaryLocator, cwd: string): AcpSetupDeps {
  return {
    locator,
    gateway,
    hasCodexOverride: () => Boolean(plugin.settings.aiTaskCodexPath?.trim()),
    cwd,
    clientVersion: plugin.manifest?.version ?? '',
    onQuota: (host, status) => getAiQuotas(plugin.app).set(host, status),
  }
}

function chatDeps(
  plugin: AiTaskPluginLike,
  gateway: NodeProcessGateway,
  locator: BinaryLocator,
  { host, cwd }: Pick<ChatConversationDeps, 'host' | 'cwd'>,
): Omit<ChatConversationDeps, keyof ChatConversationOptions> {
  const { vault } = plugin.app
  const deps = acpDeps(plugin, gateway, locator, cwd)
  return {
    clientVersion: deps.clientVersion,
    commandStore: new ChatCommandStore(plugin.app),
    gateway,
    resolveLaunch: () => resolveAcpLaunch(host, deps),
    checkSetup: (onChange) => checkAcpSetup(host, deps, onChange),
    noteUri: (path) => fileUri(joinVaultPath(vaultBasePath(plugin.app) ?? '', path)),
    readNote: async (path) => {
      const file = vault.getFileByPath(path)
      if (!file) throw new Error('The note is gone')
      return vault.cachedRead(file)
    },
    noticeText: (notice) => chatNoticeText(host, notice),
    onQuota: (status) => deps.onQuota?.(host, status),
  }
}

/** A path as a file: address; one of Windows gets the slash its drive needs. */
function fileUri(path: string): string {
  const parts = path.replace(/\\/gu, '/').split('/').map((part, index) => (index === 0 ? part : encodeURIComponent(part)))
  const joined = parts.join('/')
  return `file://${joined.startsWith('/') ? '' : '/'}${joined}`
}

function vaultBasePath(app: App): string | undefined {
  const adapter = app.vault.adapter as unknown as { getBasePath?: () => unknown }
  const path = adapter.getBasePath?.()
  return typeof path === 'string' && path.length > 0 ? path : undefined
}

/**
 * Create the AiTaskManager for this plugin instance, or undefined when the
 * feature is disabled, the platform is not desktop, or the license is not
 * active. Returning undefined keeps unlicensed vaults completely inert rather
 * than building a runtime that would then have to refuse every run.
 */
export function createAiTaskManager(plugin: AiTaskPluginLike): AiTaskManager | undefined {
  plugin.aiTaskRuntimeLeaseGeneration = undefined
  const availability = evaluateAiTaskAvailability(plugin)
  if (!availability.available) {
    if (availability.reason === 'unlicensed') {
      plugin._log?.('debug', '[AiTask] No active license; feature disabled')
    } else if (availability.reason === 'unsupported-paths') {
      plugin._log?.('warn', '[AiTask] Path manager lacks AI log paths; feature disabled')
    }
    return undefined
  }

  // Runtime-validated by the availability gate; the cast makes the optional
  // path methods required.
  const logPathManager = plugin.pathManager as PathManagerLike & {
    getAiLogsPath: () => string
    getAiLogsMonthPath: (yearMonth: string) => string
  }

  const log = (level: 'warn' | 'error' | 'debug', ...args: unknown[]): void => {
    plugin._log?.(level, ...args)
  }

  const gateway = new NodeProcessGateway()
  const binaryLocator = new BinaryLocator(gateway, () =>
    Object.fromEntries(
      listAiAgents().map(({ pathSetting }) => [pathSetting.key, plugin.settings[pathSetting.key]]),
    ),
  )
  const dispatchers: Record<AiTaskHost, AiDispatcher> = mapAiAgents((agent) =>
    agent.createDispatcher(gateway),
  )
  const logWriter = new AiTaskLogWriter({
    app: plugin.app,
    pathManager: {
      getAiLogsPath: () => logPathManager.getAiLogsPath(),
      getAiLogsMonthPath: (yearMonth: string) => logPathManager.getAiLogsMonthPath(yearMonth),
      ensureFolderExists: (path: string) => logPathManager.ensureFolderExists(path),
    },
    getRetentionDays: () => {
      const value = plugin.settings.aiTaskLogRetentionDays
      return typeof value === 'number' && Number.isFinite(value)
        ? value
        : DEFAULT_LOG_RETENTION_DAYS
    },
    log,
  })
  const recipeService = new RecipeService(
    plugin as unknown as TaskChutePluginLike,
  )
  const localStorageApp = plugin.app as unknown as {
    loadLocalStorage?: (key: string) => unknown
    saveLocalStorage?: (key: string, value: unknown) => void
  }
  const sessionState =
    typeof localStorageApp.loadLocalStorage === 'function' &&
    typeof localStorageApp.saveLocalStorage === 'function'
      ? new AiRunSessionStateStore(
          {
            loadLocalStorage: (key) => localStorageApp.loadLocalStorage?.(key),
            saveLocalStorage: (key, value) => {
              localStorageApp.saveLocalStorage?.(key, value)
            },
          },
          { log },
        )
      : undefined
  const rendererLeaseGenerationStore =
    typeof localStorageApp.loadLocalStorage === 'function' &&
    typeof localStorageApp.saveLocalStorage === 'function'
      ? {
          load: () =>
            localStorageApp.loadLocalStorage?.(
              AI_TASK_TERMINAL_RENDERER_LEASE_GENERATION_STORAGE_KEY,
            ),
          save: (generation: number) => {
            localStorageApp.saveLocalStorage?.(
              AI_TASK_TERMINAL_RENDERER_LEASE_GENERATION_STORAGE_KEY,
              generation,
            )
          },
        }
      : undefined
  const vaultPath = getVaultBasePath(plugin.app)
  const brokerIdentity = vaultPath === undefined ? undefined : `taskchute-plus:${vaultPath}`
  // Reserve before constructing the client. AiTaskManager's constructor can
  // synchronously restore terminal sessions; no temporary random owner may
  // ever reach the broker before the runtime slot is retained.
  const initialRendererLease =
    createAiTaskTerminalRendererLeaseIdentity(
      rendererLeaseGenerationStore,
    )
  const conpty = gateway.getPtyTransport() === 'conpty'
  const windowsBuildNumber = gateway.getWindowsBuildNumber()
  let loggedTerminalUnavailable = false
  // Windows runs the broker on the user's own Node.js. Without one, ConPTY
  // sessions stay renderer-owned and end with the window, as before.
  const brokerRuntimeAvailable =
    !conpty || locateNodeOnDisk(gateway.getBaseEnv()).length > 0
  if (!brokerRuntimeAvailable) {
    log('debug', '[AiTask] No Node.js found; terminals end when the window reloads')
  }
  const terminalDispatcher: AiTerminalDispatcher =
    // ConPTY support is known only once its probe has run, before any spawn.
    (conpty || gateway.isPtySupported()) &&
    brokerIdentity !== undefined &&
    brokerRuntimeAvailable
      ? new BrokerTerminalDispatcher(
          gateway,
          new TerminalSessionBrokerClient({
            identity: brokerIdentity,
            rendererLeaseToken: initialRendererLease.token,
            rendererLeaseOwnerId: initialRendererLease.ownerId,
            rendererLeaseGeneration: initialRendererLease.generation,
            getEnv: () => gateway.getBaseEnv(),
            // A + terminal can be the first thing opened, before any AI task
            // has captured the login shell's PATH that nvm & co. live on.
            prepareEnv: () => gateway.refreshLoginShellPath(),
            log: (level, ...args) => log(level, ...args),
          }),
          (level, ...args) => log(level, ...args),
        )
      : new TerminalDispatcher(gateway)

  const sessionHistory = new AgentSessionHistory(
    {
      homeDirectory: () => gateway.getHomeDirectory(),
      listEntries: (path) => gateway.listEntries(path),
      stat: (path) => gateway.statPath(path),
      readRange: (path, position, length) => gateway.readFileRange(path, position, length),
      readSqliteTable: (path, table, keys) => gateway.readSqliteTable(path, table, keys),
    },
    new Map(
      listAiAgents().flatMap((agent) => (agent.sessions ? [[agent.id, agent.sessions] as const] : [])),
    ),
    new SessionArchiveStore({
      loadLocalStorage: (key) => localStorageApp.loadLocalStorage?.(key),
      saveLocalStorage: (key, value) => localStorageApp.saveLocalStorage?.(key, value),
    }),
    // Conversations extracted for search stay on this device, out of the vault.
    new IndexedDbSessionTextStore(window.indexedDB),
  )

  // Model lists come from the CLIs installed here, so they stay on this device.
  const modelCatalog = new AiModelCatalog(
    {
      loadLocalStorage: (key) => localStorageApp.loadLocalStorage?.(key),
      saveLocalStorage: (key, value) => localStorageApp.saveLocalStorage?.(key, value),
    },
    createModelListFetcher(gateway, binaryLocator),
    createDefaultModelReader(gateway),
  )

  const setupDeps = acpDeps(plugin, gateway, binaryLocator, vaultBasePath(plugin.app) ?? '')
  const projectInstructionsProvider = new ProjectInstructionsProvider(plugin.app, () => plugin.settings.projectTitlePrefix ?? '')
  const chatThreads = chatThreadStoreOf(plugin.app)
  const aiPath = plugin.pathManager.getAiPath?.bind(plugin.pathManager)
  const learn = memoryLearner(plugin, projectInstructionsProvider)
  const deps: AiTaskManagerDeps = {
    app: plugin.app,
    sessionHistory,
    modelCatalog,
    dispatchers,
    binaryLocator,
    logWriter,
    terminal: {
      dispatcher: terminalDispatcher,
      isSupported: () => gateway.isPtySupported(),
      ensureSupported: async () => {
        await gateway.ensurePtyCapability()
        const reason = gateway.getPtyUnavailableReason()
        if (reason !== undefined && !loggedTerminalUnavailable) {
          loggedTerminalUnavailable = true
          log('warn', '[AiTask] Terminal mode unavailable; using conversation mode', reason)
        }
      },
      getUnavailableReason: () => gateway.getPtyUnavailableReason(),
      ...(conpty
        ? {
            windowsPty: {
              backend: 'conpty' as const,
              ...(windowsBuildNumber === null ? {} : { buildNumber: windowsBuildNumber }),
            },
          }
        : {}),
      makeTempFilePath: (prefix: string) => gateway.makeTempFilePath(prefix),
      readAndDeleteFile: (path: string) => gateway.readAndDeleteFile(path),
      cliExitFile: {
        path: (runId: string) => gateway.cliExitFilePath(runId),
        create: (path: string) => gateway.createCliExitFile(path),
        read: (path: string) => gateway.readCliExitFile(path),
        remove: (path: string) => gateway.deleteCliExitFile(path),
      },
      // Plain shell sessions (+ and split) spawn the user's login shell; on
      // Windows, PowerShell (see WindowsInteractiveShell).
      ...(conpty
        ? {
            getShellPath: () => gateway.getWindowsInteractiveShellPath(),
            getShellArgs: () => WINDOWS_SHELL_ARGS,
          }
        : { getShellPath: () => gateway.getShellPath() }),
      // Their tabs are named after the program in the foreground: POSIX `ps`,
      // or what the ConPTY host writes next to the transcript on Windows.
      ...(conpty
        ? {
            probeShellForeground: createWindowsShellForegroundProbe({
              readForeground: (path) => gateway.readConPtyForeground(path),
            }),
          }
        : {
            probeShellForeground: createShellForegroundProbe({
              readTtyPath: (path) => gateway.readPtyTtyPath(path),
              execCapture: (command, args, timeoutMs) =>
                gateway.execCapture(command, args, timeoutMs),
            }),
          }),
    },
    workspaceFiles: new WorkspaceFileService(gateway),
    projectInstructionsProvider,
    chatOriginProvider: {
      getOrigin: (taskFile, frontmatter) => {
        const project = resolveTaskProjectFile(plugin.app, taskFile.path, frontmatter)
        if (project) return { project: project.path }
        const folder = goalFolderForUi(plugin.settings)
        const goal = folder ? readLinkedGoal(plugin.app, taskFile.path, frontmatter, folder) : null
        return goal ? { goal: goal.path } : {}
      },
      getInstructions: async (path) => {
        const project = plugin.app.vault.getFileByPath(path)
        return project ? projectInstructionsProvider.getInstructionsOf(project) : null
      },
      getMemory: async (path) => {
        const project = plugin.app.vault.getFileByPath(path)
        return project ? projectInstructionsProvider.getMemoryOf(project) : null
      },
      getGoalPath: async (path) => {
        const folder = goalFolderForUi(plugin.settings)
        const project = plugin.app.vault.getFileByPath(path)
        if (!folder || !project) return []
        const frontmatter = plugin.app.metadataCache.getFileCache(project)?.frontmatter
        return (await buildTaskGoalPath(plugin.app, path, frontmatter, folder))?.entries ?? []
      },
      getBotInstructions: async (room, runId) => plugin.bots?.chats.instructions(room, runId),
    },
    chatThreads,
    threadMarks: aiPath && new ThreadMarkStore(plugin.app.vault,
      () => `${aiPath()}/Chats`, path => plugin.pathManager.ensureFolderExists(path)),
    recordChat: (conversation, thread) => {
      const recorder =
        plugin.sharedChats &&
        new ChatRecorder(plugin.sharedChats, conversation, thread, (path) =>
          vaultPathOf(path, vaultBasePath(plugin.app), !Platform.isLinux),
        )
      const bots = plugin.bots?.chats
      const notes =
        bots &&
        new BotNoteFollower(conversation, (blockId, code) => {
          const room = thread()?.bot
          if (room !== undefined) bots.writeNotes(room, blockId, code)
        })
      const learner = new ChatLearner(conversation, thread, learn, ({ host, sessionId }, count) => deps.chatThreads?.learned(host, sessionId, count))
      return {
        look: () => {
          recorder?.look()
          notes?.look()
          learner.look()
        },
      }
    },
    // LEV-425: only while goals are on and have a folder, like the goal UI.
    goalPathProvider: {
      getGoalPath: async (taskFile, frontmatter) => {
        const folder = goalFolderForUi(plugin.settings)
        return folder ? buildTaskGoalPath(plugin.app, taskFile.path, frontmatter, folder) : null
      },
    },
    recipeContextProvider: new RecipeContextProvider({
      isFeatureEnabled: () => plugin.settings.recipeFeatureEnabled === true,
      getRecipeFolderPath: () => recipeService.getRecipeFolderPath(),
      loadRecipe: (path) => recipeService.loadRecipe(path),
    }),
    chat: {
      quietFolder: () => gateway.getTempDirectory(),
      createConversation: (options) => new ChatConversation({ ...options, ...chatDeps(plugin, gateway, binaryLocator, options) }),
      checkSetup: (host, onChange) => checkAcpSetup(host, setupDeps, onChange),
      signIn: (host, signal) => signInToAgent(host, setupDeps, signal),
    },
    whenVaultReady: (callback) => plugin.app.workspace.onLayoutReady(callback),
    getRunMode: (): AiRunMode => 'chat',
    isOwnedByTaskNote: (owner, taskPath) =>
      isOwnedByTaskNote(plugin.app, plugin.pathManager.getTaskFolderPath(), owner, taskPath),
    listTaskNotes: () => listFilesInFolder(plugin.app, plugin.pathManager.getTaskFolderPath(), { markdownOnly: true }),
    // A folder (or trust) this device has not approved never spawns (LEV-390).
    isWorkingFolderAllowed: (run) => folderConsentNeeded(localStorageApp, run) === null,
    sessionState,
    createRunLedger: () =>
      createRunLedger({
        app: plugin.app,
        home: gateway.getHomeDirectory(),
        vaultPath,
        listLogFiles: () => logWriter.listLogFiles(),
        log,
      }),
    log,
  }

  const retained = acquireRetainedAiTaskManager(
    plugin.app,
    deps,
    undefined,
    undefined,
    rendererLeaseGenerationStore,
    () => {
      // Updating from a release that sent the broker token without proof
      // (LEV-391). Its terminal handles keep broker clients this bundle cannot
      // reach, so reload the window once: that ends them all, and the broker
      // sessions are restored by the next renderer as on any reload.
      log('warn', '[AiTask] Reloading once to retire the previous release\'s terminal clients')
      reloadRendererOnce(plugin.app)
    },
  )
  if (retained) {
    plugin.aiTaskRuntimeLeaseGeneration =
      getAiTaskRuntimeLeaseGeneration(retained)
    log('debug', '[AiTask] Adopted live runtime after plugin reload')
    return retained
  }

  try {
    // AiTaskManager restores persisted sessions in its constructor. Assign
    // the final slot identity first, otherwise that early attach can publish
    // a random temporary owner after retainAiTaskManager activates the real
    // owner and roll the broker back to stale renderer state.
    void Promise.resolve(
      terminalDispatcher.setRendererLeaseToken?.(
        initialRendererLease.token,
        initialRendererLease.ownerId,
        initialRendererLease.generation,
      ),
    ).catch((error) => {
      log(
        'warn',
        '[AiTask] Initial terminal renderer lease activation failed',
        error,
      )
    })
  } catch (error) {
    log(
      'warn',
      '[AiTask] Initial terminal renderer lease assignment failed',
      error,
    )
  }
  const manager = new AiTaskManager(deps)
  retainAiTaskManager(
    plugin.app,
    manager,
    undefined,
    initialRendererLease,
    rendererLeaseGenerationStore,
  )
  plugin.aiTaskRuntimeLeaseGeneration =
    getAiTaskRuntimeLeaseGeneration(manager)
  return manager
}
