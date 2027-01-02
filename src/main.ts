import { Notice, Plugin } from 'obsidian'

import type { TaskChuteSettings } from "./types"
import type { PathService } from "./services/PathService"
import type { RoutineAliasService } from "./features/routine/services/RoutineAliasService"
import type DayStatePersistenceService from "./services/DayStatePersistenceService"
import type { TaskChuteViewController } from "./app/taskchute/TaskChuteViewController"
import type { ReminderSystemManager } from "./features/reminder/services/ReminderSystemManager"
import type { AiTaskManager } from "./features/ai-task/services/AiTaskManager"
import type { LicenseManager } from "./features/license/services/LicenseManager"
import { LICENSE_REFRESH_INTERVAL_MS } from "./features/license/config"
import { checkSeatRegistration } from "./features/license/ui/notifySeatReleased"
import { syncAiTaskManagerToLicense } from "./features/ai-task/licenseGate"
import { notifyAiTaskSettingsChanged } from "./features/ai-task/notifyAiTaskSettingsChanged"
import { watchUnappliedProposals } from "./features/goal/proposal/UnappliedProposalWatcher"
import {
  getSharedAiTaskManagersPendingDisposal,
  isRendererReloadRequested,
  previousReleaseAiTaskRuntimeRemains,
  registerAiTaskAppShutdownCleanup,
  reloadRendererOnce,
  retirePreviousReleaseAiTaskRuntime,
} from "./features/ai-task/registerProcessCleanup"
import { finishObsidianConfigSaves, waitUntilProcessesClosed, waitUntilStarted } from "./features/ai-task/finishObsidianConfigSaves"
import { createAiTaskAmbientScheduler } from "./features/ai-task/AiTaskAmbientRuntime"
import type { AiTaskAmbientScheduler } from "./features/ai-task/services/AiTaskAmbientScheduler"
import {
  AI_TASK_RUNTIME_HANDOFF_GRACE_MS,
  releaseAfterConfigSaveTimeout,
  retainsChatsOfEarlierRelease,
  retireLegacyRetainedAiTaskManager,
  scheduleAiTaskManagerHotReloadHandoff,
} from "./features/ai-task/services/AiTaskRuntimeLease"
import { VIEW_TYPE_TASKCHUTE } from "./types"
import { openSettingsModal } from "./ui/modals/PathSettingsModal"
import { bootstrapPlugin, prepareSettings } from "./app/bootstrap"
import type { PluginContext } from "./app/context/PluginContext"
import { setGoalTitlePrefix } from '@/features/goal/GoalConfig'
import { watchSessionTaskEnds } from '@/features/goal/sessionTaskEnd'
import { initializeLocaleManager, t } from '@/i18n'

export default class TaskChutePlusPlugin extends Plugin {
  settings!: TaskChuteSettings
  pathManager!: PathService
  routineAliasService!: RoutineAliasService
  dayStateService!: DayStatePersistenceService
  globalTimerInterval?: ReturnType<Window['setInterval']> | null
  private viewController!: TaskChuteViewController
  /** The TaskChute views, for work that starts a task outside them (a goal or project session, LEV-607). */
  get taskChuteViews(): TaskChuteViewController | undefined {
    return this.viewController
  }
  /** Reminder manager for notification scheduling (exposed for TaskChuteView) */
  reminderManager?: ReminderSystemManager
  /** AI task run manager (present only when enabled on desktop and licensed) */
  aiTaskManager?: AiTaskManager
  /** Entitlement state. Always created; gates the AI task feature. */
  licenseManager?: LicenseManager
  /**
   * Lifecycle fence for AI settings callbacks that can outlive saveSettings().
   * The generation also rejects callbacks if this same instance is reloaded.
   */
  aiTaskLifecycleActive = false
  aiTaskLifecycleGeneration = 0
  private cancelConfigSaveWait?: () => void
  private reloadDeferred = false
  private reloadsOnceStarted = false
  /** Lease generation captured by this exact plugin instance. */
  aiTaskRuntimeLeaseGeneration?: number
  /** Plugin-owned Ambient routine clock (one instance, independent of views). */
  private aiTaskAmbientScheduler?: AiTaskAmbientScheduler
  /** Disabled managers whose SIGTERM -> SIGKILL disposal is still pending */
  readonly aiTaskManagersPendingDisposal =
    getSharedAiTaskManagersPendingDisposal(this.app, window, () => { this.reloadDeferred = true })

  // Simple logger/notification wrapper.
  // `level` stays as wide as PluginLogFn declares it: only "warn" and "error"
  // are acted on, nothing indexes console[level], and narrowing it here would
  // make the plugin unassignable to the host interfaces that take `this`.
  _log(level?: string, ...args: unknown[]): void {
    try {
      if (level === "warn") {
        console.warn(...args)
      } else if (level === "error") {
        console.error(...args)
      } else {
        console.debug(...args)
      }
    } catch {
      // Ignore logging errors in production builds
    }
  }

  _notify(message: string | DocumentFragment, timeout?: number): void {
    try {
      new Notice(message, timeout)
    } catch (error) {
      this._log("warn", "[Notice]", message, error)
    }
  }

  async onload(): Promise<void> {
    this.aiTaskLifecycleGeneration += 1
    this.aiTaskLifecycleActive = true
    // Before anything decides whether AI tasks may run (LEV-391).
    const root = window as { __taskchutePlusLatestStartV1__?: TaskChutePlusPlugin }
    const previous = root.__taskchutePlusLatestStartV1__
    const retry = this.reloadDeferred || (previous?.app === this.app && previous.reloadDeferred)
    if ((retry || previousReleaseAiTaskRuntimeRemains(this.app)) && !isRendererReloadRequested(this.app)) {
      // Switched off and on while Obsidian reads main.js, this plugin is loaded twice and the first instance is
      // never unloaded. The two share no module, so the window tells which one started last.
      previous?.cancelConfigSaveWait?.()
      root.__taskchutePlusLatestStartV1__ = this
      this.reloadDeferred = retry
      // Once it is let go of, only the start before tells that there were chats.
      this.reloadsOnceStarted = retainsChatsOfEarlierRelease(this.app) || (retry && previous?.reloadsOnceStarted === true)
      if (this.reloadsOnceStarted) {
        // Start nothing here: the window reloads, and the next one starts this plugin.
        void this.reloadOnceStarted()
        return
      }
      if (!(await this.finishConfigSaves(this.newConfigSaveWait()))) return
      this.reloadDeferred = false
      if (retry && !previousReleaseAiTaskRuntimeRemains(this.app)) reloadRendererOnce(this.app)
    }
    retirePreviousReleaseAiTaskRuntime(this.app)

    this.settings = await prepareSettings(this)
    setGoalTitlePrefix(this.settings.goalTitlePrefix)

    const context: PluginContext = await bootstrapPlugin(this)
    this.viewController = context.viewController
    this.reminderManager = context.reminderManager
    registerAiTaskAppShutdownCleanup(this)
    const ambientScheduler = createAiTaskAmbientScheduler(
      this,
      this.viewController,
    )
    this.aiTaskAmbientScheduler = ambientScheduler
    // Leaf creation is reliable only after Obsidian has restored the layout.
    // If the plugin unloads first, dispose() makes the callback a no-op.
    this.app.workspace.onLayoutReady(() => {
      // Goal and project sessions brought back with the runtime end their tasks too (LEV-607).
      watchSessionTaskEnds(this)
      if (this.aiTaskAmbientScheduler !== ambientScheduler) return
      if (this.aiTaskLifecycleActive) this.register(watchUnappliedProposals(this))
      void ambientScheduler.start().catch((error) => {
        this._log('warn', '[AiTaskAmbientScheduler] Startup failed', error)
      })
    })

    this.startLicenseRefresh()
  }

  private async reloadOnceStarted(): Promise<void> {
    const starting = this.newConfigSaveWait()
    await waitUntilStarted(this.app, starting.signal)
    if (starting.signal.aborted || !(await this.finishConfigSaves(starting))) return
    // Switched off or loaded again from here on, nothing else tells the next start that a reload is due.
    this.reloadDeferred = true
    const closing = this.newConfigSaveWait()
    retireLegacyRetainedAiTaskManager(this.app)
    await waitUntilProcessesClosed(closing.signal)
    // Once more: Obsidian may have booked a save meanwhile, and the old runtime has written its chats.
    if (closing.signal.aborted || !(await this.finishConfigSaves(closing))) return
    this.reloadDeferred = false
    reloadRendererOnce(this.app)
  }

  private newConfigSaveWait(): AbortController {
    const wait = new AbortController()
    this.cancelConfigSaveWait = () => wait.abort()
    return wait
  }

  /** False when this start must not go on to the reload. */
  private async finishConfigSaves(wait: AbortController): Promise<boolean> {
    const generation = this.aiTaskLifecycleGeneration
    const root = window as { __taskchutePlusLatestStartV1__?: TaskChutePlusPlugin }
    const ready = await finishObsidianConfigSaves(this.app, this.manifest.id, wait)
    // Switched off during the wait: leave the old runtime to its own timer. Loaded again: to that start.
    if (this.aiTaskLifecycleGeneration !== generation || root.__taskchutePlusLatestStartV1__ !== this) return false
    this.cancelConfigSaveWait = undefined
    if (!ready) {
      releaseAfterConfigSaveTimeout(this.app)
      this.reloadDeferred = true
      this.aiTaskLifecycleActive = false
      initializeLocaleManager()
      const notice = new Notice(t('notices.configSaveTimeout', 'Settings are still being saved. You can no longer control AI tasks from the previous version here. AI tasks in a terminal may keep running for a while. Wait about a minute, then restart Obsidian.'), 0)
      this.cancelConfigSaveWait = () => {
        notice.hide()
        this.cancelConfigSaveWait = undefined
      }
    }
    return ready
  }

  /**
   * Keep the auth token fresh in the background.
   *
   * Deliberately not awaited during onload: entitlement was already decided
   * offline from the stored token, so a slow or unreachable server must not
   * delay startup, and a failed refresh leaves the current state untouched.
   */
  private startLicenseRefresh(): void {
    const manager = this.licenseManager
    if (!manager) return

    this.register(
      manager.onChange(() => {
        void syncAiTaskManagerToLicense(this)
          .catch((error) => {
            this._log('warn', '[License] Failed to apply license change', error)
          })
          // Even a failed sync leaves the views describing an entitlement that
          // may be gone, so re-render either way; the view reads the current
          // state rather than trusting what it drew last.
          .finally(() => {
            notifyAiTaskSettingsChanged(this.app)
          })
      }),
    )

    // One call: the seat check and the token refresh have to happen in that
    // order, and syncFromServer is what guarantees it. Renewing first would
    // re-register this device id and hand back a seat released elsewhere before
    // anything had the chance to notice it was gone.
    const refresh = () => {
      void checkSeatRegistration(this).catch((error) => {
        this._log('warn', '[License] Refresh failed', error)
      })
    }

    this.app.workspace.onLayoutReady(refresh)
    this.registerInterval(window.setInterval(refresh, LICENSE_REFRESH_INTERVAL_MS))
  }

  onunload(): void {
    // Invalidate pending settings callbacks before any runtime handoff begins.
    this.aiTaskLifecycleActive = false
    this.aiTaskLifecycleGeneration += 1
    this.cancelConfigSaveWait?.()

    // Clear timer intervals
    if (this.globalTimerInterval) {
      window.clearInterval(this.globalTimerInterval)
      this.globalTimerInterval = null
    }

    // Dispose reminder system
    this.reminderManager?.dispose()

    // Stop Ambient checks and resume/focus listeners.
    this.aiTaskAmbientScheduler?.dispose()
    this.aiTaskAmbientScheduler = undefined

    // Keep live PTY handles for a short renderer-local plugin hot-reload
    // handoff. A real renderer reload detaches from the external PTY broker;
    // workspace quit and settings OFF still await full broker shutdown.
    if (this.aiTaskManager) {
      scheduleAiTaskManagerHotReloadHandoff(
        this.aiTaskManager,
        undefined,
        AI_TASK_RUNTIME_HANDOFF_GRACE_MS,
        this.aiTaskRuntimeLeaseGeneration,
      )
    }

    // Clear boundary check timeout
    const view = this.viewController?.getView?.()
    if (view && view.boundaryCheckTimeout) {
      const timeout = view.boundaryCheckTimeout
      const timeoutWindow = view.boundaryCheckWindow ?? activeWindow
      view.boundaryCheckTimeout = null
      view.boundaryCheckWindow = null
      timeoutWindow.clearTimeout(timeout)
    }

    // Clean up views
    this.viewController?.dispose?.()
    this.app.workspace.getLeavesOfType(VIEW_TYPE_TASKCHUTE).forEach((leaf) => {
      if (leaf.view && leaf.view.onunload) {
        leaf.view.onunload()
      }
    })
  }

  async saveSettings(): Promise<void> {
    const finish = this.pathManager?.noteFolderNamesSaving(this.settings.folderNames)
    try {
      await this.saveData(this.settings)
    } catch (error) {
      finish?.(false)
      throw error
    }
    finish?.(true)
  }

  showSettingsModal(): void {
    openSettingsModal(this)
  }
}
