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
  retirePreviousReleaseAiTaskRuntime,
} from "./features/ai-task/registerProcessCleanup"
import { finishObsidianConfigSaves } from "./features/ai-task/finishObsidianConfigSaves"
import { createAiTaskAmbientScheduler } from "./features/ai-task/AiTaskAmbientRuntime"
import type { AiTaskAmbientScheduler } from "./features/ai-task/services/AiTaskAmbientScheduler"
import {
  AI_TASK_RUNTIME_HANDOFF_GRACE_MS,
  scheduleAiTaskManagerHotReloadHandoff,
} from "./features/ai-task/services/AiTaskRuntimeLease"
import { VIEW_TYPE_TASKCHUTE } from "./types"
import { openSettingsModal } from "./ui/modals/PathSettingsModal"
import { bootstrapPlugin, prepareSettings } from "./app/bootstrap"
import { SettingsFile } from "./services/SettingsFile"
import { initializeLocaleManager, t } from "./i18n"
import type { PluginContext } from "./app/context/PluginContext"
import { setGoalTitlePrefix } from '@/features/goal/GoalConfig'
import { watchSessionTaskEnds } from '@/features/goal/sessionTaskEnd'

export default class TaskChutePlusPlugin extends Plugin {
  settings!: TaskChuteSettings
  private readonly settingsFile = new SettingsFile(this, () => super.loadData(), (settings) => super.saveData(settings))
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
  /** Lease generation captured by this exact plugin instance. */
  aiTaskRuntimeLeaseGeneration?: number
  /** Plugin-owned Ambient routine clock (one instance, independent of views). */
  private aiTaskAmbientScheduler?: AiTaskAmbientScheduler
  /** Disabled managers whose SIGTERM -> SIGKILL disposal is still pending */
  readonly aiTaskManagersPendingDisposal =
    getSharedAiTaskManagersPendingDisposal(this.app)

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
    const generation = this.aiTaskLifecycleGeneration
    // Before anything decides whether AI tasks may run (LEV-391).
    if (previousReleaseAiTaskRuntimeRemains(this.app) && !isRendererReloadRequested(this.app)) {
      // Switched off and on while Obsidian reads main.js, this plugin is loaded twice and the first instance is
      // never unloaded. The two share no module, so the window tells which one started last.
      const root = window as { __taskchutePlusLatestStartV1__?: object }
      root.__taskchutePlusLatestStartV1__ = this
      const current = (): boolean => this.aiTaskLifecycleGeneration === generation && root.__taskchutePlusLatestStartV1__ === this
      await finishObsidianConfigSaves(this.app, this.manifest.id, current)
      // Switched off during the wait: leave the old runtime to its own timer. Loaded again: to that start.
      if (!current()) return
    }
    retirePreviousReleaseAiTaskRuntime(this.app)

    const settings = await prepareSettings(this.settingsFile)
    // Turned off during the wait.
    if (this.settingsFile.readAgain && this.aiTaskLifecycleGeneration !== generation) return
    const { loadedFrom } = this.settingsFile
    if (loadedFrom === 'neither') return this.offerDefaults()
    this.settings = settings
    if (loadedFrom === 'copy') {
      this.saveSettings().catch((error) => this._log('warn', '[TaskChute] Could not write the restored settings', error))
    }
    setGoalTitlePrefix(this.settings.goalTitlePrefix)

    const context: PluginContext = await bootstrapPlugin(this)
    if (loadedFrom === 'copy') this._notify(t('settings.file.restored'), 0)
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

  /** Nothing is registered at this point: until the button is pressed, nothing can be opened and nothing is written. */
  private offerDefaults(): void {
    initializeLocaleManager()
    const fragment = createFragment()
    fragment.createDiv({ cls: 'taskchute-proposal-notice', text: t('settings.file.unreadable') })
    const button = fragment.createEl('button', { cls: 'taskchute-proposal-review', text: t('settings.file.useDefaults') })
    const notice = new Notice(fragment, 0)
    this.register(() => notice.hide())
    button.addEventListener('click', () => {
      this.settingsFile.setAside()
        .catch((error) => this._log('error', '[TaskChute] Could not rename data.json', error))
        .then(() => (this.aiTaskLifecycleActive ? this.onload() : undefined))
        .catch((error) => this._log('error', '[TaskChute] Could not start', error))
    }, { once: true })
  }

  /** In turn with the saves: nobody reads what a save under way is about to replace. */
  loadData(): Promise<unknown> {
    return this.settingsFile.read()
  }

  saveSettings(): Promise<void> {
    return this.settingsFile.save(() => this.settings)
  }

  showSettingsModal(): void {
    openSettingsModal(this)
  }
}
