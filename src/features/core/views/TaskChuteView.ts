import { unverifiedRun, belongs, keepPathSlot, lateIds, lateKey, ambiguousSlot, moveAssignedSlots, moveSlotOwner, protectedPath, rememberKeys, separateSlot, takenSince, trackRename, usedAgain } from '@/services/observedRename'
import { viewIconId } from '@/ui/viewIcons'
import { EventRef, ItemView, Notice, Platform, TAbstractFile, TFile, WorkspaceLeaf } from 'obsidian'
import {
  TaskData,
  TaskInstance,
  NavigationState,
  TaskNameValidator,
  AutocompleteInstance,
  DayState,
  TaskChutePluginLike,
  DeletedInstance,
  VIEW_TYPE_TASKCHUTE,
} from "@/types"
import { TimerService } from "@/services/TimerService"
import { notifyNoteChanged, requireTaskNote, TaskNoteChanged } from "@/services/taskNoteIdentity"
import { loadTasksRefactored } from "../helpers"
import {
  InvalidRunningTasksDataError,
  isDetachedTimer,
  isNewDetachedCopy,
  rowBelongs,
  timersOfNotes,
  RunningTasksService,
  taskFromRunningRecord,
  timerNoteReplaced,
  timerSelector,
  type RunningTaskDeletion,
} from "@/features/core/services/RunningTasksService"
import { refreshTaskProject } from "@/features/project/taskProject"
import { ExecutionLogService } from "@/features/log/services/ExecutionLogService"
import DayStateStoreService from "@/services/DayStateStoreService"
import TaskOrderManager from "@/features/core/services/TaskOrderManager"
import { TaskLoaderService } from "@/features/core/services/TaskLoaderService"
import type { TaskLoaderHost } from "@/features/core/services/TaskLoaderService"
import type { RoutineTaskShape } from "@/types/routine"
import { TaskCreationService } from "@/features/core/services/TaskCreationService"
import { TaskReuseService } from "@/features/core/services/TaskReuseService"
import { checkSeatRegistration } from "@/features/license/ui/notifySeatReleased"
import { getCurrentLocale, t, type ScopedKey, type Variables } from "@/i18n"
import { TASKCHUTE_NAME } from "@/constants"
import { DayListReading, LoadAbandonedError } from "@/features/core/services/DayListReading"
import { ListInParts } from "@/features/core/services/ListInParts"
import TaskReloadCoordinator from "@/features/core/services/TaskReloadCoordinator"
import { TaskNoteWatcher } from "@/features/core/services/TaskNoteWatcher"
import type {
  DayStateCacheClearMode,
  TaskReloadCoordinatorHost,
} from "@/features/core/services/TaskReloadCoordinator"
import TaskExecutionService, {
  CrossDayStartPayload,
  calculateCrossDayDuration,
} from "@/features/core/services/TaskExecutionService"
import {
  RequestedTaskChange,
  type UndoneRun,
  type TaskTimerChange,
  type TaskTimerChangeOutcome,
} from "@/features/core/services/RequestedTaskChange"
import type { RunningTaskRecord } from "@/features/core/services/RunningTasksService"
import type { OnlyTimer } from "@/features/ai-task/uri/AiRequestHandler"
import NavigationController from "@/ui/navigation/NavigationController"
import ProjectController from "@/ui/project/ProjectController"
import { GoogleCalendarService } from "@/features/calendar/services/GoogleCalendarService"
import { CalendarExportModal } from "@/features/calendar/ui/CalendarExportModal"
import TaskDragController from "@/ui/tasklist/TaskDragController"
import TaskMutationService from "@/features/core/services/TaskMutationService"
import type { DuplicateInstanceOptions, TaskMutationHost } from "@/features/core/services/TaskMutationService"
import TaskListRenderer from "@/ui/tasklist/TaskListRenderer"
import type { TaskListRendererHost } from "@/ui/tasklist/TaskListRenderer"
import type { DragPointer } from "@/ui/tasklist/TaskListPointerDrag"
import TaskContextMenuController from "@/ui/tasklist/TaskContextMenuController"
import TaskTimeController from "@/ui/time/TaskTimeController"
import TaskCreationController, {
  CreatedTaskTarget,
  DeletedTaskRestoreCandidate,
} from "@/ui/task/TaskCreationController"
import TaskScheduleController from "@/ui/task/TaskScheduleController"
import TaskCompletionController from "@/ui/task/TaskCompletionController"
import TaskSettingsTooltipController from "@/ui/task/TaskSettingsTooltipController"
import TaskSelectionController from "@/ui/task/TaskSelectionController"
import TaskKeyboardController from "@/ui/task/TaskKeyboardController"
import AccentContrastController from "@/ui/tasklist/AccentContrastController"
import RoutineController from "@/features/routine/controllers/RoutineController"
import TaskHeaderController from "@/ui/header/TaskHeaderController"
import { showConfirmModal, type ConfirmModalOptions } from "@/ui/modals/ConfirmModal"
import { skipPermissionsConfirmOptions } from "@/features/ai-task/ui/skipPermissionsConfirm"
import type { DeleteChoice } from "@/ui/task/deleteChoice"
import { permanentDeleteWarning, trashIsRecoverable } from "@/features/goal/ui/trashWording"
import { showDisambiguateStopTimeDateModal } from "@/ui/modals/DisambiguateStopTimeDateModal"
import TaskViewLayout from "@/ui/layout/TaskViewLayout"
import { ReminderSettingsModal } from "@/features/reminder/modals/ReminderSettingsModal"
import { isDeleted as isDeletedEntry, isLegacyDeletionEntry, getEffectiveDeletedAt } from "@/services/dayState/conflictResolver"
import { peekLogFolder, peekTaskFolder } from "@/services/folderNames"
import type { PathService } from "@/services/PathService"
import { SectionConfigService } from "@/services/SectionConfigService"
import { normalizeReminderTime } from "@/features/reminder/services/ReminderFrontmatterService"
import { RecipeService } from "@/features/recipe/services/RecipeService"
import { TaskRecipeAssignmentService } from "@/features/recipe/services/TaskRecipeAssignmentService"
import { RecipeRunPopover } from "@/features/recipe/ui/RecipeRunPopover"
import { RecipeSelectModal } from "@/features/recipe/modals/RecipeSelectModal"
import RecipeManagerModal from "@/features/recipe/modals/RecipeManagerModal"
import { isSessionChoice, type AiLaunchChoice } from "@/features/ai-task/config/aiLaunchChoice"
import { getEnabledAiHosts } from "@/features/ai-task/config/enabledAgents"
import { canUsePickedLaunch, checkPickedEffort, notifyPickUnavailable } from "@/features/goal/pickedLaunchSupport"
import { resumeSessionOfTask } from "@/features/goal/resumeSessionTask"
import { isSessionTaskNote } from "@/features/goal/sessionTaskNote"
import { watchSessionTaskEnds } from "@/features/goal/sessionTaskEnd"
import { evaluateAiTaskAvailability, isAiTaskFeatureAvailable } from "@/features/ai-task/availability"
import { chatScreenChanged, type ChatScope } from "@/features/ai-task/chat/chatScreen"
import { showAiChatRun } from "@/features/ai-task/ui/chat/showAiChat"
import { endEarlierDayRun, endEarlierDayRuns, type EarlierChatHold } from "@/features/goal/endEarlierDayRuns"
import {
  AiPromptNotFoundError,
  AiRunAlreadyActiveError,
  AiWorkingFolderNotAllowedError,
} from "@/features/ai-task/services/AiTaskManager"
import { AiBinaryNotFoundError } from "@/features/ai-task/services/BinaryLocator"
import { readAiTaskConfig } from "@/features/ai-task/services/AiTaskFrontmatterReader"
import { holdsTask, isTimerOfRun, isTimerTakenOver, whileStarting } from "@/features/ai-task/services/taskRunOwner"
import { captureThreadTimer, followThreadTimerEdit } from "@/features/coordinator/threadStops"
import {
  isSkipPermissionsAllowedOnThisDevice,
  resolveSkipPermissionsForRun,
  type AiRunTrigger,
} from "@/features/ai-task/services/AiSkipPermissionsConsent"
import {
  approveFolderOnThisDevice,
  displayFolder,
  displayName,
  folderConsentNeeded,
  folderKey,
  type FolderConsentRequest,
} from "@/features/ai-task/services/AiFolderConsent"
import { AiTaskEditService } from "@/features/ai-task/services/AiTaskEditService"
import { AiTaskObsidianLinkCoordinator } from "@/features/ai-task/services/AiTaskObsidianLinkCoordinator"
import { AiTaskLinkSync } from "@/features/ai-task/services/AiTaskLinkSync"
import { readTaskFrontmatter } from "@/utils/taskFrontmatter"
import { baseInstanceId, loadTaskCandidateForDate, occupiesPastBase, rememberSeparateRow, taskDataFromNote } from "@/features/core/services/TaskLoaderService"
import { createTaskActionRunner, findTaskFileByTaskId } from "@/features/task-actions/createTaskActionRunner"
import type { TaskActionRunner } from "@/features/task-actions/TaskActionRunner"
import {
  TaskActionAiTaskStarter,
  type AiTaskStartOutcome,
} from "@/features/task-actions/TaskActionAiTaskStarter"
import { readTaskActions } from "@/features/task-actions/TaskActionsConfig"
import { TaskActionsModal } from "@/features/task-actions/ui/TaskActionsModal"
import { ESTIMATE_FIELD, normalizeEstimate } from "@/features/estimate/estimateMinutes"
import { DayForecastController } from "@/features/estimate/DayForecastController"
import { averageMinutes } from "@/features/estimate/pastMinutes"
import { TaskGoalController } from "@/features/goal/ui/TaskGoalController"
import { shouldOfferProUpgrade } from "@/features/license/ui/ProUpgradePrompt"
import { ProUpgradeModal } from "@/features/license/ui/ProUpgradeModal"
import { readObsidianTaskLinkConfig } from "@/features/ai-task/services/ObsidianTaskLinkConfig"
import { collectAiTaskWorkingDirectoryCandidates } from "@/features/ai-task/services/AiTaskWorkingDirectoryCandidates"
import { matchesAiTaskBoardView, showLegacyTimerOnAiBoard } from "@/features/ai-task/services/BoardViewFilter"
import type {
  AiTaskStartReservation,
  AiTaskManager,
  PreparedAiRun,
} from "@/features/ai-task/services/AiTaskManager"
import RoutineService from "@/features/routine/services/RoutineService"
import { getScheduledTime } from "@/utils/fieldMigration"
import { extractTaskIdFromFrontmatter } from "@/services/TaskIdManager"
import { CommentsController, canCommentWhileRunning, type RunningCommentChange } from "@/features/comments/CommentsController"
import { ProjectNoteSyncService } from "@/features/project/services/ProjectNoteSyncService"
import { preserveCommentFocus } from "@/features/comments/ui/commentDom"

/** At or below this view width, comments are added and rewritten in a modal. */
const COMMENTS_NARROW_WIDTH_PX = 600
/** A save that takes longer than this does not keep a reload waiting. */
const MOST_SAVE_WAIT_MS = 3000
import type {
  AiRunRecord,
  AiRunStatus,
  AiTaskBoardView,
} from "@/features/ai-task/types"

/**
 * Per-device persistence key of the AI board view (App#saveLocalStorage /
 * App#loadLocalStorage — device-local by design, never synced with the vault).
 */
export const AI_TASK_BOARD_VIEW_STORAGE_KEY = 'taskchute-plus.ai-task-board-view'

/**
 * Why a timer stops. 'settling': its AI ended, or was lost sight of (a renamed
 * note), so an AI still at work under the old name is left alone.
 */
type TimerStopCause = 'user' | 'settling'

const timerKey = (row: TaskInstance) => JSON.stringify([row.date, row.instanceId, row.startTime?.getTime()])
// A completed run can reuse the base row ID. Its log only keeps whole seconds.
const startSecond = (row: TaskInstance) => row.startTime ? Math.floor(row.startTime.getTime() / 1000) : undefined

interface TimerStartSnapshot {
  state: TaskInstance['state']
  startTime?: Date
  stopTime?: Date
  slotKey?: string
  originalSlotKey?: string
  currentInstance: TaskInstance | null
  dispatchedTimer?: string
}

interface ActiveHumanStart {
  readonly matchesRow: (row: TaskInstance) => boolean
  dispatchedTimer: string
  movedRow?: TaskInstance
  /** The start time as edited while the start waits, and the timers it replaced. */
  edit?: { readonly row: TaskInstance; readonly replaced: readonly string[] }
  cancelled: boolean
}

const resumedTimers = new WeakMap<AiRunRecord, { before: TimerStartSnapshot; duplicate: boolean }>()

const isHeldByAnotherNote = (error: unknown): boolean =>
  error instanceof AiRunAlreadyActiveError && error.byAnotherNote
/** Automatic starts held for their folder, told once per app session (LEV-390). */
const folderNotApprovedNotified = new Set<string>()

export interface AmbientAiTaskRunResult {
  satisfiedPaths: string[]
  startedRuns: AmbientAiTaskStartedRun[]
  /** Held back by the chat of an earlier day, which is still needed. */
  waiting?: Array<EarlierChatHold & { path: string; name: string }>
}

/** Authoritative timer state produced by the background Ambient view. */
export interface AmbientAiTaskStartedRun {
  /** Exact manager record to reveal in every already-open AI Runs pane. */
  runId: string
  path: string
  instanceId: string
  /** Epoch milliseconds copied from the TaskExecutionService start transition. */
  startTime: number
  slotKey: string
  originalSlotKey: string | undefined
}

class NavigationStateManager implements NavigationState {
  selectedSection: "routine" | "recipes" | "review" | "log" | "settings" | null = null
  isOpen: boolean = false
}


/** Linked AI run exits already finished by one of the mounted leaves (#183). */
const claimedLinkedAiRunExits = new Set<string>()

export class TaskChuteView
  extends ItemView
  implements TaskLoaderHost, TaskReloadCoordinatorHost, TaskMutationHost
{
  // Core Properties
  public readonly plugin: TaskChutePluginLike
  public tasks: TaskData[] = []
  public taskInstances: TaskInstance[] = []
  /** Non-due linked AI routines available only for event materialization. */
  public linkedAiTaskCandidates: TaskInstance[] = []
  public currentInstance: TaskInstance | null = null
  public globalTimerInterval: ReturnType<Window['setInterval']> | null = null
  public timerService: TimerService | null = null
  public readonly runningTasksService: RunningTasksService
  public readonly executionLogService: ExecutionLogService
  public readonly taskCreationService: TaskCreationService
  public readonly taskReuseService: TaskReuseService
  public readonly taskLoader: TaskLoaderService
  public readonly taskReloadCoordinator: TaskReloadCoordinator
  public readonly navigationController: NavigationController
  public readonly projectController: ProjectController
  public readonly googleCalendarService: GoogleCalendarService
  public readonly taskDragController: TaskDragController
  public readonly taskMutationService: TaskMutationService
  public readonly taskListRenderer: TaskListRenderer
  private readonly taskListRendererHost: TaskListRendererHost
  private readonly taskContextMenuController: TaskContextMenuController
  private readonly taskSelectionController: TaskSelectionController
  private readonly taskKeyboardController: TaskKeyboardController
  private readonly accentContrastController: AccentContrastController
  public readonly taskTimeController: TaskTimeController
  public readonly taskCreationController: TaskCreationController
  public readonly taskScheduleController: TaskScheduleController
  public readonly taskCompletionController: TaskCompletionController
  public readonly taskSettingsTooltipController: TaskSettingsTooltipController
  public readonly taskHeaderController: TaskHeaderController
  public readonly routineController: RoutineController
  private readonly taskViewLayout: TaskViewLayout
  public readonly taskExecutionService: TaskExecutionService
  private readonly aiTaskObsidianLinkCoordinator: AiTaskObsidianLinkCoordinator
  private readonly aiTaskLinkSync: AiTaskLinkSync
  private readonly taskActionRunner: TaskActionRunner
  private readonly aiTaskStarter: TaskActionAiTaskStarter
  private readonly requestedTaskChange: RequestedTaskChange
  private readonly taskGoalController: TaskGoalController
  /** LEV-500: the row estimates and the forecast line at the top of the list. */
  private readonly dayForecastController: DayForecastController
  public readonly recipeService: RecipeService
  private readonly recipeRunPopover: RecipeRunPopover
  private recipeNote?: TFile | null
  private recipeLogFolder?: string
  public sectionConfig: SectionConfigService

  // Date Navigation
  public currentDate: Date

  // UI Elements
  private taskListElement?: HTMLElement
  public navigationPanel?: HTMLElement
  public navigationOverlay?: HTMLElement
  public navigationContent?: HTMLElement

  // Comments while working (#181): the day's box and the running rows' panels
  private commentsController: CommentsController | null = null

  // AI Task pane (mounted only while plugin.aiTaskManager exists)
  /** Watches the AI manager for linked runs whose process ends on its own (#183). */
  private linkedAiRunExitWatch: {
    manager: AiTaskManager
    dispose: () => void
  } | null = null
  /** Selected board view (render-only filter); restored in the constructor */
  private aiTaskBoardView: AiTaskBoardView = 'human'
  /**
   * Per-instance generation used to invalidate an async AI preflight/start
   * when stop (or a newer start) wins the race before dispatch completes.
   */
  private readonly aiStartGenerations = new WeakMap<TaskInstance, number>()

  // State Management
  public useOrderBasedSort: boolean
  public readonly navigationState: NavigationStateManager
  public autocompleteInstances: AutocompleteInstance[] = []
  public readonly dayStateCache: Map<string, DayState> = new Map()
  public currentDayState: DayState | null = null
  public currentDayStateKey: string | null = null
  public readonly dayStateManager: DayStateStoreService
  public readonly taskOrderManager: TaskOrderManager
  private managedDisposers: Array<() => void> = []

  // Boundary Check (idle-task-auto-move feature)
  public boundaryCheckTimeout: ReturnType<Window['setTimeout']> | null = null
  public boundaryCheckWindow: Window | null = null

  // Debounce Timer
  public renderDebounceTimer: ReturnType<Window['setTimeout']> | null = null

  // Debounce Timer for state file modification detection (cross-device sync)
  private stateFileModifyDebounceTimer: ReturnType<Window['setTimeout']> | null =
    null
  private stateFileModifyDebounceWindow: Window | null = null
  private stateFileModifyPendingMonthKeys: Set<string> = new Set()
  private stateFileModifyRequiresFullReload = false

  // Write barrier: queued external changes during loadTasks barrier
  private pendingExternalMergeMonthKeys: Set<string> = new Set()
  private pendingReloadAfterBarrier = false
  private pendingFullReloadAfterBarrier = false
  private isClosingOrClosed = false
  /** The rows were read again, their timers not yet. */
  private beforeTimers = false
  private boardDate: string | null | undefined = undefined
  private reading?: DayListReading
  private listInParts?: ListInParts
  /** The load under way, and the end of its write barrier. */
  private loadUnderWay: { lowered?: Promise<void> } | null = null
  /** A save did not end in time: the next reloads do not wait for it. */
  private saveHangs = false
  /** Ends the wait for the saves of a day that is no longer shown. */
  private stopWaiting: (() => void) | undefined
  /** How many changes of the day from elsewhere are being merged. */
  private syncsTakenIn = 0
  /** The day as it was when the list was last loaded. */
  private readText: string | undefined
  /** The day whose rows are on screen. */
  private drawnDate: string | undefined
  /** When the tasks still to be read were started, by instance and by note. */
  private readonly unreadTimers = new Map<string, Date>()
  private activeHumanStarts?: Set<ActiveHumanStart>
  private retryInitialFolders?: () => Promise<boolean>
  private initialWatch?: { active: () => boolean; needsRender: boolean }

  // Debug helper flag
  // Task Name Validator
  private TaskNameValidator: TaskNameValidator = {
    INVALID_CHARS_PATTERN: new RegExp("[:|/\\#^]", "g"),

    validate(this: TaskNameValidator, taskName: string) {
      const invalidChars = taskName.match(this.INVALID_CHARS_PATTERN)
      return {
        isValid: !invalidChars,
        invalidChars: invalidChars ? [...new Set(invalidChars)] : [],
      }
    },

    getErrorMessage(invalidChars: string[]) {
      return t(
        "taskChuteView.validator.invalidChars",
        `Task name contains invalid characters: ${invalidChars.join(", ")}`,
        { chars: invalidChars.join(", ") },
      )
    },
  }

  public getTaskNameValidator(): TaskNameValidator {
    return this.TaskNameValidator
  }

  public tv(
    key: ScopedKey<"taskChuteView">,
    fallback: string,
    vars?: Variables,
  ): string {
    return t(`taskChuteView.${key}`, fallback, vars)
  }

  public getWeekdayNames(): string[] {
    const locale = getCurrentLocale()
    if (locale === "ja") {
      return [
        this.tv("labels.weekdays.sunday", "Sun"),
        this.tv("labels.weekdays.monday", "Mon"),
        this.tv("labels.weekdays.tuesday", "Tue"),
        this.tv("labels.weekdays.wednesday", "Wed"),
        this.tv("labels.weekdays.thursday", "Thu"),
        this.tv("labels.weekdays.friday", "Fri"),
        this.tv("labels.weekdays.saturday", "Sat"),
      ]
    }
    return [
      this.tv("labels.weekdays.sundayShort", "Sun"),
      this.tv("labels.weekdays.mondayShort", "Mon"),
      this.tv("labels.weekdays.tuesdayShort", "Tue"),
      this.tv("labels.weekdays.wednesdayShort", "Wed"),
      this.tv("labels.weekdays.thursdayShort", "Thu"),
      this.tv("labels.weekdays.fridayShort", "Fri"),
      this.tv("labels.weekdays.saturdayShort", "Sat"),
    ]
  }

  constructor(leaf: WorkspaceLeaf, plugin: TaskChutePluginLike) {
    super(leaf)
    this.plugin = plugin
    this.app = plugin.app

    // Restore the per-device board view (anything but 'ai' → 'human')
    this.aiTaskBoardView = this.loadAiTaskBoardView()

    // Initialize current date
    const today = new Date()
    this.currentDate = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate(),
    )

    // Initialize sort preference
    this.useOrderBasedSort = this.plugin.settings.useOrderBasedSort !== false

    // Initialize navigation state
    this.navigationState = new NavigationStateManager()

    // Section config
    this.sectionConfig = new SectionConfigService(this.plugin.settings.customSections)

    // Services
    this.runningTasksService = new RunningTasksService(this.plugin)
    this.executionLogService = new ExecutionLogService(this.plugin)
    this.taskCreationService = new TaskCreationService(this.plugin)
    this.taskReuseService = new TaskReuseService(this.plugin)
    this.taskLoader = new TaskLoaderService()
    this.taskReloadCoordinator = new TaskReloadCoordinator(this, () => {
      const paths: Partial<PathService> = this.plugin.pathManager
      return !this.isClosingOrClosed && (paths?.canVerify?.() !== false || !!paths.captureEstablishedRead?.(['log']))
    })
    this.recipeService = new RecipeService(this.plugin)
    this.recipeRunPopover = new RecipeRunPopover({
      service: this.recipeService,
      getDateKey: () => this.getCurrentDateString(),
      progressTarget: (inst, date, recipe) => {
        const logFolder = peekLogFolder(this.plugin.pathManager)
        if (!this.recipeLogFolder || !logFolder || this.dayStateManager.isFolderHeld() ||
          this.recipeLogFolder !== logFolder) {
          return { key: '', hold: 'folder' }
        }
        // A reload can leave the open popover holding the pre-rename instance.
        const { file, path, taskId, recipePath } = inst.task
        const renamed = file && file.path !== path && taskId && !inst.isDuplicate && date === this.getCurrentDateString()
          ? this.taskInstances.find(row =>
            row.instanceId === inst.instanceId && row.state === 'running' && !row.isDuplicate && !isDetachedTimer(row) &&
            row.task.file === file && row.task.taskId === taskId && row.task.recipePath === recipePath)
          : undefined
        return this.recipeService.progressTarget(renamed ?? inst, date, recipe, this.dayStateManager.getRecipeProgress(date))
      },
      getProgress: (key, dateKey) => this.recipeProgressOf(this.recipeNote, key, dateKey),
      setProgress: (key, progress, dateKey) => {
        const file = this.recipeNote
        this.recipeService.progressWriter.set(this.dayStateManager, dateKey, file, key, progress,
          () => this.recipeRunPopover.unconfirmed(file, dateKey, progress.recipePath))
      },
      openRecipeEditor: (path) => {
        if (!this.isRecipeFeatureEnabled()) return
        new RecipeManagerModal(this.app, this.plugin, {
          initialRecipePath: path,
          onRecipesChanged: () => this.reloadTasksAndRestore({ runBoundaryCheck: true }),
        }).open()
      },
      onProgressChanged: () => this.renderTaskList(),
    })
    this.navigationController = new NavigationController(this)
    this.projectController = new ProjectController({
      app: this.app,
      plugin: this.plugin,
      tv: (key, fallback, vars) => this.tv(key, fallback, vars),
      getInstanceDisplayTitle: (inst) => this.getInstanceDisplayTitle(inst),
      renderTaskList: () => this.renderTaskList(),
      getTaskListElement: () => this.getTaskListElement(),
      registerDisposer: (cleanup) => this.registerManagedDisposer(cleanup),
    })
    this.googleCalendarService = new GoogleCalendarService(this.app)
    this.googleCalendarService.setSectionConfig(this.sectionConfig)
    this.runningTasksService.setSectionConfig(this.sectionConfig)
    this.taskDragController = new TaskDragController({
      getTaskInstances: () => this.taskInstances,
      sortByOrder: (instances) => this.sortByOrder(instances),
      getStatePriority: (state) => this.getStatePriority(state),
      normalizeState: (state) => this.normalizeState(state),
      // The rows of a list being read again have no numbers yet: a move among them would number all anew.
      moveTaskToSlot: (inst, slot, index) =>
        this.tellToWait("waitReorder", this.isListHeld() || !this.taskReloadCoordinator.rowsStay)
          ? undefined : this.taskMutationService.moveInstanceToSlot(inst, slot, index),
      tv: (key, fallback, vars) => this.tv(key, fallback, vars),
    })
    this.taskListRendererHost = this.createTaskListRendererHost()
    this.taskListRenderer = new TaskListRenderer(this.taskListRendererHost)
    this.taskContextMenuController = new TaskContextMenuController({
      tv: (key, fallback, vars) => this.tv(key, fallback, vars),
      app: this.app,
      startInstance: (instance) => this.startInstance(instance),
      stopInstance: (instance) => this.stopDisplayedRow(instance),
      resetTaskToIdle: (instance) => this.resetTaskToIdle(instance),
      duplicateInstance: async (instance) =>
        this.tellToWait("waitDuplicate") ? undefined : this.duplicateInstance(instance),
      deleteRoutineTask: (instance, choice) => this.deleteRoutineTask(instance, choice),
      deleteNonRoutineTask: (instance, choice) => this.deleteNonRoutineTask(instance, choice),
      showDeleteConfirmDialog: (instance) =>
        this.showDeleteConfirmDialog(instance),
      hasExecutionHistory: (path) => this.hasExecutionHistory(path),
    })
    this.taskSelectionController = new TaskSelectionController({
      tv: (key, fallback, vars) => this.tv(key, fallback, vars),
      getContainer: () => this.containerEl,
      duplicateInstance: async (instance) =>
        this.tellToWait("waitDuplicate") ? undefined : this.duplicateInstance(instance),
      deleteTask: (instance, choice) => this.deleteTask(instance, choice),
      resetTaskToIdle: (instance) => this.resetTaskToIdle(instance),
      showDeleteConfirmDialog: (instance) =>
        this.showDeleteConfirmDialog(instance),
      notify: (message) => new Notice(message),
    })
    this.taskKeyboardController = new TaskKeyboardController({
      registerManagedDomEvent: (target, event, handler) =>
        this.registerManagedDomEvent(
          target,
          event,
          handler,
        ),
      getContainer: () => this.containerEl,
      selectionController: this.taskSelectionController,
    })
    this.accentContrastController = new AccentContrastController({
      getContainer: () => this.containerEl,
    })
    this.taskMutationService = new TaskMutationService(this)
    this.taskTimeController = new TaskTimeController({
      tv: (key, fallback, vars) => this.tv(key, fallback, vars),
      app: this.app,
      renderTaskList: () => this.renderTaskList(),
      reloadTasksAndRestore: (options) => this.reloadTasksAndRestore(options),
      getInstanceDisplayTitle: (inst) => this.getInstanceDisplayTitle(inst),
      persistSlotAssignment: (inst) => { if (!isDetachedTimer(inst)) this.persistSlotAssignment(inst) },
      executionLogService: this.executionLogService,
      calculateCrossDayDuration: (start, stop) =>
        this.calculateCrossDayDuration(start, stop),
      saveRunningTasksState: (next, previous) => this.saveRunningTasksState(next, previous),
      stopInstance: (instance, stopTime) => this.stopDisplayedRow(instance, stopTime),
      confirmStopNextDay: () => this.confirmStopNextDay(),
      disambiguateStopTimeDate: (sameDayDate, nextDayDate) =>
        this.disambiguateStopTimeDate(sameDayDate, nextDayDate),
      setCurrentInstance: (instance) => this.setCurrentInstance(instance),
      startGlobalTimer: () => this.startGlobalTimer(),
      restartTimerService: () => this.restartTimerService(),
      removeTaskLogForInstanceOnCurrentDate: (instanceId, taskId, start) =>
        this.removeTaskLogForInstanceOnCurrentDate(instanceId, taskId, start),
      getCurrentDate: () => new Date(this.currentDate),
      getSectionConfig: () => this.sectionConfig,
      syncDuplicateSlotWithScheduledTime: (inst, params) =>
        this.taskMutationService.syncDuplicateSlotWithScheduledTime(inst, params),
      saveScheduledTime: (inst, scheduledTime) =>
        this.updateTaskScheduledTime(inst, scheduledTime),
      captureAiStop: (inst) => isDetachedTimer(inst) ? () => Promise.resolve() : this.captureAiStop(inst),
      onInstanceResetToIdle: async (inst, { wasRunning, previousState }) => {
        if (isDetachedTimer(inst)) return
        if (wasRunning) {
          this.cancelActiveHumanStart(inst)
          await this.aiTaskObsidianLinkCoordinator.handleSourceStopped(inst)
        }
        // The title-based partner search is scoped to the displayed day.
        if (!inst.date || inst.date === this.getCurrentDateString()) {
          await this.aiTaskLinkSync.afterResetToIdle(inst, previousState)
        }
      },
      onInstanceStopped: async (inst) => {
        if (isDetachedTimer(inst)) return
        this.cancelActiveHumanStart(inst)
        await this.aiTaskObsidianLinkCoordinator.handleSourceStopped(inst)
        await this.aiTaskLinkSync.afterStopped(inst)
      },
      canStart: async (inst) => {
        if (isSessionTaskNote(inst.task.frontmatter)) return true
        const run = readAiTaskConfig(inst.task.frontmatter) && this.plugin.aiTaskManager?.getActiveRunForTask(inst.task.path)
        // On the list of an earlier day the timer is of that day, as its AI is.
        return !run || this.getCurrentDateString() !== this.formatDateKey(new Date()) ||
          !(await this.isRunOfEarlierDay(run)) || this.endEarlierChat(inst, run, 'manual')
      },
      onInstanceStarted: async (inst) => {
        if (isDetachedTimer(inst)) return
        this.maybeStartAiRunForInstance(inst)
        await this.aiTaskObsidianLinkCoordinator.handleSourceStarted(inst)
        await this.aiTaskLinkSync.afterStarted(inst)
      },
    })
    this.taskCreationController = new TaskCreationController({
      tv: (key, fallback, vars) => this.tv(key, fallback, vars),
      getTaskNameValidator: () => this.getTaskNameValidator(),
      taskCreationService: this.taskCreationService,
      aiTaskEditService: new AiTaskEditService(
        this.app,
        new TaskRecipeAssignmentService({
          app: this.app,
          getRecipeFolderPath: () => this.recipeService.getRecipeFolderPath(),
        }),
      ),
      recipeService: this.recipeService,
      getAiTaskBoardView: () => this.getAiTaskBoardView(),
      showBoardOf: (path) => this.showBoardOf(path),
      taskReuseService: this.taskReuseService,
      hasInstanceForPathToday: (path) => this.hasInstanceForPathToday(path),
      duplicateInstanceForPath: (path, options, selected) =>
        this.duplicateInstanceForPath(path, options, selected),
      invalidateDayStateCache: (dateKey) => this.invalidateDayStateCache(dateKey),
      registerAutocompleteCleanup: (cleanup) =>
        this.registerAutocompleteCleanup(cleanup),
      reloadTasksAndRestore: (options) => this.reloadTasksAndRestore(options),
      getCurrentDateString: () => this.getCurrentDateString(),
      app: this.app,
      plugin: this.plugin,
      getAiTaskDefaultWorkingDirectory: () => {
        const adapter = this.app.vault.adapter as unknown as {
          getBasePath?: () => unknown
        }
        try {
          const basePath = adapter.getBasePath?.()
          return typeof basePath === 'string' ? basePath : ''
        } catch {
          return ''
        }
      },
      getAiTaskWorkingDirectoryCandidates: () => {
        const folder = peekTaskFolder(this.plugin.pathManager)
        return folder ? collectAiTaskWorkingDirectoryCandidates(this.app, folder) : []
      },
      getDocumentContext: () => {
        const doc = this.containerEl?.ownerDocument ?? activeDocument
        const defaultView = (doc.defaultView) ?? null
        return {
          doc,
          win: defaultView ?? window,
        }
      },
      findDeletedTaskRestoreCandidate: (taskName) =>
        this.findDeletedTaskRestoreCandidate(taskName),
      restoreDeletedTaskCandidate: (candidate) =>
        this.restoreDeletedTaskCandidate(candidate),
      openGoogleCalendarExportForCreatedTask: (target) =>
        this.openGoogleCalendarExportForCreatedTask(target),
    })
    this.taskScheduleController = new TaskScheduleController({
      tv: (key, fallback, vars) => this.tv(key, fallback, vars),
      getInstanceDisplayTitle: (inst) => this.getInstanceDisplayTitle(inst),
      reloadTasksAndRestore: (options) => this.reloadTasksAndRestore(options),
      app: this.app,
      getCurrentDate: () => new Date(this.currentDate),
      registerDisposer: (cleanup) => this.registerManagedDisposer(cleanup),
      removeDuplicateInstanceFromCurrentDate: (inst) =>
        this.removeDuplicateInstanceFromCurrentDate(inst),
      isDuplicateInstance: (inst) => this.taskMutationService.isDuplicatedTask(inst),
      moveDuplicateInstanceToDate: (inst, dateStr) =>
        this.moveDuplicateInstanceToDate(inst, dateStr),
      moveNonRoutineSlotOverrideToDate: (inst, dateStr) =>
        this.moveNonRoutineSlotOverrideToDate(inst, dateStr),
      onInstanceMoved: (inst, dateStr) =>
        this.aiTaskLinkSync.afterMoved(inst, dateStr),
      moveRunningTaskToDate: async (inst, dateStr) => {
        const previousKey = timerKey({ ...inst, date: inst.date ?? this.getCurrentDateString() })
        const moved = await this.runningTasksService.moveRunningTaskToDateStrict({
          targetDate: dateStr,
          ...timerSelector(inst, this.getCurrentDateString()),
        })
        if (moved > 0 && this.activeHumanStarts) {
          const nextKey = timerKey({ ...inst, date: dateStr })
          for (const active of this.activeHumanStarts) {
            if (active.dispatchedTimer === previousKey && active.matchesRow(inst)) {
              active.dispatchedTimer = nextKey
              active.movedRow = inst
            }
          }
        }
        return moved
      },
      hideRoutineInstanceForDate: (inst, dateStr) =>
        this.hideRoutineInstanceForDate(inst, dateStr),
    })
    this.taskCompletionController = new TaskCompletionController({
      tv: (key, fallback, vars) => this.tv(key, fallback, vars),
      renderTaskList: () => this.renderTaskList(),
      getInstanceDisplayTitle: (inst) => this.getInstanceDisplayTitle(inst),
      calculateCrossDayDuration: (start, stop) =>
        this.calculateCrossDayDuration(start, stop),
      getCurrentDate: () => new Date(this.currentDate),
      app: this.app,
      plugin: this.plugin,
      appendCommentDelta: (dateKey, entry) =>
        this.executionLogService.appendCommentDelta(dateKey, entry),
      loggedEntry: (instanceId, startTime) => this.executionLogService.loggedEntry(instanceId, startTime),
      getRunningComments: (inst) =>
        inst.instanceId ? this.commentsController?.commentsFor(inst.instanceId) ?? [] : [],
      deleteRunningComment: (_inst, comment, redraw) => void this.commentsController?.deleteRunningComment(comment, redraw),
      updateRunningComment: (_inst, comment, text, redraw) =>
        this.commentsController?.updateRunningComment(comment, text, redraw) ?? false,
    })
    this.taskGoalController = new TaskGoalController(
      this.app,
      () => this.plugin.settings,
      () => this.renderTaskList(),
    )
    this.dayForecastController = new DayForecastController({
      app: this.app,
      tv: (key, fallback, vars) => this.tv(key, fallback, vars),
      getCurrentDate: () => this.currentDate,
      getBoardView: () => this.getAiTaskBoardView(),
      getDesiredEndTimes: () => this.plugin.settings.desiredEndTimes,
      getPastMinutes: async (inst) =>
        averageMinutes((await this.executionLogService.loggedRuns()).get(inst.task.path ?? "") ?? []),
      renderTaskList: () => this.renderTaskList(),
      registerDisposer: (cleanup) => this.registerManagedDisposer(cleanup),
    })
    this.taskSettingsTooltipController = new TaskSettingsTooltipController({
      tv: (key, fallback, vars) => this.tv(key, fallback, vars),
      resetTaskToIdle: (inst) => this.resetTaskToIdle(inst),
      showScheduledTimeEditModal: (inst) =>
        this.showScheduledTimeEditModal(inst),
      showTaskMoveDatePicker: (inst, anchor) => {
        if (!this.tellToWait("waitMove")) this.taskScheduleController.showTaskMoveDatePicker(inst, anchor)
      },
      duplicateInstance: async (inst) =>
        this.tellToWait("waitDuplicate") ? undefined : this.duplicateInstance(inst, true),
      deleteRoutineTask: (inst, choice) => this.deleteRoutineTask(inst, choice),
      deleteNonRoutineTask: (inst, choice) => this.deleteNonRoutineTask(inst, choice),
      hasExecutionHistory: (path) => this.hasExecutionHistory(path),
      showDeleteConfirmDialog: (inst) => this.showDeleteConfirmDialog(inst),
      showReminderSettingsDialog: (inst) => this.showReminderSettingsDialog(inst),
      showRecipeSelectModal: (inst) => this.showRecipeSelectModal(inst),
      hasRecipeAssigned: (inst) => this.recipeService.hasRecipe(inst.task.recipePath),
      isRecipeFeatureEnabled: () => this.isRecipeFeatureEnabled(),
      openGoogleCalendarExport: (inst) =>
        this.openGoogleCalendarExport(inst),
      isGoogleCalendarEnabled: () =>
        this.plugin.settings.googleCalendar?.enabled === true,
      showProjectModal: (inst) => this.projectController.showProjectModal(inst),
      showChangeTaskTypeModal: (inst) => {
        void this.taskCreationController.showChangeTaskTypeModal(inst)
      },
      isAiTaskFeatureEnabled: () => this.isAiTaskFeatureEnabled(),
      showTaskActionsModal: (inst) => this.showTaskActionsModal(inst),
      isGoalFeatureAvailable: () => this.taskGoalController.isAvailable(),
      describeTaskGoal: (inst) => this.taskGoalController.describe(inst),
      showGoalPicker: (inst) => this.taskGoalController.showPicker(inst),
      shouldOfferProUpgrade: () => shouldOfferProUpgrade(this.plugin),
      showProUpgradeForTaskType: () => {
        new ProUpgradeModal(this.app, {
          pluginId: this.plugin.manifest.id,
          title: this.tv('changeType.proTitle', 'Make it an AI task'),
          message: this.tv(
            'changeType.proMessage',
            'Turning a task into an AI task, which an AI agent runs for you, needs TaskChute Plus Pro.',
          ),
        }).open()
      },
    })
    this.taskHeaderController = new TaskHeaderController({
      tv: (key, fallback, vars) => this.tv(key, fallback, vars),
      getCurrentDate: () => new Date(this.currentDate),
      setCurrentDate: (date) => {
        this.currentDate = new Date(
          date.getFullYear(),
          date.getMonth(),
          date.getDate(),
        )
      },
      adjustCurrentDate: (days) => this.adjustCurrentDate(days),
      reloadTasksAndRestore: (options) => this.reloadTasksAndRestore(options),
      showAddTaskModal: () => {
        void this.taskCreationController.showAddTaskModal()
      },
      plugin: this.plugin,
      app: this.app,
      registerManagedDomEvent: (target, event, handler) =>
        this.registerManagedDomEvent(target, event, handler),
      toggleNavigation: () => this.navigationController.toggleNavigation(),
      registerDisposer: (cleanup) => this.registerManagedDisposer(cleanup),
      isAiTaskFeatureEnabled: () => this.isAiTaskFeatureEnabled(),
      getAiTaskBoardView: () => this.getAiTaskBoardView(),
      setAiTaskBoardView: (boardView) => this.setAiTaskBoardView(boardView),
    })
    this.routineController = new RoutineController({
      app: this.app,
      plugin: this.plugin,
      tv: (key, fallback, vars) => this.tv(key, fallback, vars),
      getWeekdayNames: () => this.getWeekdayNames(),
      reloadTasksAndRestore: (options) => this.reloadTasksAndRestore(options),
      getCurrentDate: () => new Date(this.currentDate),
    })
    this.taskExecutionService = new TaskExecutionService(this)
    this.aiTaskObsidianLinkCoordinator = new AiTaskObsidianLinkCoordinator({
      getTaskInstances: () => [
        ...this.taskInstances,
        ...this.linkedAiTaskCandidates,
      ],
      startLinkedAiTask: async (target, source) => {
        const started = await this.startLinkedAiTask(target, undefined, source)
        return started === 'held-by-another-note' ? null : started
      },
      stopLinkedAiTask: (target) => this.stopLinkedAiTask(target, 'user'),
    })
    this.aiTaskLinkSync = new AiTaskLinkSync({
      getTaskInstances: () => [
        ...this.taskInstances,
        ...this.linkedAiTaskCandidates,
      ],
      startInstance: (inst) => this.startInstance(inst),
      stopInstance: (inst) => this.stopInstance(inst),
      resetToIdle: (inst) => this.resetTaskToIdle(inst),
      deleteInstance: (inst) => this.deleteTask(inst),
      moveToDate: (inst, dateStr) =>
        this.taskScheduleController.moveTaskToDate(inst, dateStr, { quiet: true }),
      getAiManager: () => this.plugin.aiTaskManager,
    })
    this.aiTaskStarter = new TaskActionAiTaskStarter({
      findTaskFileByTaskId: (taskId) =>
        findTaskFileByTaskId(
          this.app,
          peekTaskFolder(this.plugin.pathManager) ?? undefined,
          taskId,
        ),
      getVisibleInstances: () => this.taskInstances,
      getCandidateInstances: () => this.linkedAiTaskCandidates,
      isAiRunActive: (taskPath) =>
        this.plugin.aiTaskManager?.hasTaskRunLifecycle(taskPath) ?? false,
      // Optional: a manager from before the update lacks it.
      isHeldByAnotherNote: (taskId, taskPath) =>
        this.plugin.aiTaskManager?.isHeldByAnotherNote?.({ taskPath, taskId }) ?? false,
      loadCandidate: (file) =>
        loadTaskCandidateForDate(this, file, this.getCurrentDateString()),
      hasExecutionHistory: (taskPath) => this.hasExecutionHistory(taskPath),
      moveCandidateToDay: (candidate, current) => this.moveTaskActionCandidateToDay(candidate, current),
      dropCandidate: (candidate) => this.dropTaskCandidate(candidate),
      startAiTask: (target, choice) => this.startLinkedAiTask(target, choice),
    })
    this.requestedTaskChange = this.createRequestedTaskChange()
    this.taskActionRunner = createTaskActionRunner({
      app: this.app,
      leaf,
      canRunAiTasks: () =>
        this.isAiTaskFeatureEnabled() && this.plugin.aiTaskManager !== undefined,
      starter: this.aiTaskStarter,
    })
    this.taskViewLayout = new TaskViewLayout({
      renderHeader: (container) => this.taskHeaderController.render(container),
      createNavigation: (contentContainer) =>
        this.navigationController.createNavigationUI(contentContainer),
      registerTaskListElement: (element) => {
        this.taskListElement = element
      },
    })
    this.dayStateManager = new DayStateStoreService({
      dayStateService: this.plugin.dayStateService,
      cache: this.dayStateCache,
      getLogDataPath: () => this.plugin.pathManager.getLogDataPath(),
      getCurrentDateString: () => this.getCurrentDateString(),
      parseDateString: (key: string) => this.parseDateString(key),
      logFolderSaving: () => this.plugin.pathManager.folderChoiceSaving?.("log") ?? null,
      onFolderMoved: (dateKey, unsaved, stale) => {
        if (stale) void this.reloadTasksAndRestore({ runBoundaryCheck: true, clearDayStateCache: "all" })
        this.commentsController?.takeBack(dateKey, unsaved)
      },
    })
    this.taskOrderManager = new TaskOrderManager({
      dayStateManager: this.dayStateManager,
      getCurrentDateString: () => this.getCurrentDateString(),
      ensureDayStateForCurrentDate: () => this.ensureDayStateForCurrentDate(),
      getCurrentDayState: () => this.getCurrentDayState(),
      persistDayState: (dateKey: string) => this.persistDayState(dateKey),
      getTimeSlotKeys: () => this.getTimeSlotKeys(),
      getOrderKey: (inst) => this.getOrderKey(inst),
      useOrderBasedSort: () => this.useOrderBasedSort,
      normalizeState: (state) => this.normalizeState(state),
      getStatePriority: (state) => this.getStatePriority(state),
      isListWhole: () => this.isListWhole(),
      handleOrderSaveError: (error) => {
        console.error("[TaskChuteView] Failed to save task orders", error)
        new Notice(
          this.tv("notices.taskOrderSaveFailed", "Failed to save task order"),
        )
      },
    })
  }

  private createTaskListRendererHost(): TaskListRendererHost {
    // Using this-alias to capture view reference for use in object literal getters below
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- required for object literal getters that need consistent 'this' reference
    const view = this
    return {
      get taskList() {
        return view.getTaskListElement()
      },
      get taskInstances() {
        return view.taskInstances
      },
      get currentDate() {
        return view.currentDate
      },
      tv: (key, fallback, vars) => view.tv(key, fallback, vars),
      app: view.app,
      sortTaskInstancesByTimeOrder: () => view.sortTaskInstancesByTimeOrder(),
      getTimeSlotKeys: () => view.getTimeSlotKeys(),
      sortByOrder: (instances) => view.sortByOrder(instances),
      selectTaskForKeyboard: (inst, element) =>
        view.taskSelectionController.select(inst, element),
      registerManagedDomEvent: (target, event, handler) =>
        view.registerManagedDomEvent(target, event, handler),
      handleDragOver: (event, taskItem, inst) =>
        view.handleDragOver(event, taskItem, inst),
      handleDrop: (event, taskItem, inst, payload) =>
        view.taskDragController.handleDrop(event, taskItem, inst, payload),
      handleSlotDrop: (event, slot, payload) => view.handleSlotDrop(event, slot, payload),
      startInstance: (inst) => view.startInstance(inst),
      stopInstance: (inst) => view.stopDisplayedRow(inst),
      duplicateAndStartInstance: (inst) => {
        if (!view.tellToWait("waitDuplicate")) void view.duplicateAndStartInstance(inst)
      },
      showTaskCompletionModal: (inst) =>
        view.taskCompletionController.showTaskCompletionModal(inst),
      hasCommentData: (inst) =>
        view.taskCompletionController.hasCommentData(inst),
      showRoutineEditModal: (row, element) =>
        view.showRoutineEditModal(row.task, element, row),
      toggleRoutine: (row, element) => {
        void view.toggleRoutine(row, element)
      },
      showTaskSettingsTooltip: (inst, element) =>
        view.taskSettingsTooltipController.show(inst, element),
      showTaskContextMenu: (event, inst) =>
        view.showTaskContextMenu(event, inst),
      calculateCrossDayDuration: (start, stop) =>
        view.calculateCrossDayDuration(start, stop),
      showStartTimePopup: (inst, anchor) => view.showStartTimePopup(inst, anchor),
      showStopTimePopup: (inst, anchor) => view.showStopTimePopup(inst, anchor),
      showReminderSettingsModal: (inst) => view.showReminderSettingsModal(inst),
      getRecipeProgressSummary: (inst) => view.getRecipeProgressSummary(inst),
      showRecipeRunPopover: (inst, anchor) => view.showRecipeRunPopover(inst, anchor),
      isRecipeFeatureEnabled: () => view.isRecipeFeatureEnabled(),
      isCollapsibleEnabled: () => view.plugin.settings.collapsibleTimeSlots ?? false,
      updateTotalTasksCount: () => view.updateTotalTasksCount(),
      showProjectModal: (inst) => view.projectController.showProjectModal(inst),
      showUnifiedProjectModal: (inst) =>
        view.projectController.showUnifiedProjectModal(inst),
      openProjectInSplit: (projectPath) =>
        view.projectController.openProjectInSplit(projectPath),
      isAiTaskFeatureEnabled: () => view.isAiTaskFeatureEnabled(),
      editAiTask: (inst) => {
        void view.taskCreationController.showEditAiTaskModal(inst)
      },
      getAiTaskBoardView: () => view.getAiTaskBoardView(),
      getRunningComments: (inst) => view.commentsController?.commentButton(inst) ?? null,
      toggleRunningComments: (inst) => view.commentsController?.togglePanel(inst),
      renderRowComments: (inst) => view.commentsController?.renderPanel(inst) ?? null,
      resolveTaskTitleById: (taskId) => view.resolveTaskTitleById(taskId),
      showTaskActions: (inst) => view.showTaskActionsModal(inst),
      describeTaskGoal: (inst) => view.taskGoalController.describe(inst),
      showTaskGoalPicker: (inst) => view.taskGoalController.showPicker(inst),
      editEstimate: (inst, anchor) => view.dayForecastController.edit(inst, anchor),
      isEstimateEnabled: () => view.plugin.settings.estimateEnabled === true,
      renderDayForecast: (bar, ordered) => view.dayForecastController.render(bar, ordered),
      get listReading() {
        return view.listReading
      },
      retryReading: () => view.readAgain(),
      unreadRunningSince: (inst) =>
        view.unreadTimers.get(inst.instanceId) ?? (inst.isDuplicate ? undefined : view.unreadTimers.get(inst.task.path)),
      isReorderHeld: () => view.isListHeld(),
      tellReorderHeld: () => void view.tellToWait("waitReorder"),
    }
  }

  private getTaskListElement(): HTMLElement {
    if (!this.taskListElement) {
      throw new Error("Task list element not initialised")
    }
    return this.taskListElement
  }

  public get taskList(): HTMLElement {
    return this.getTaskListElement()
  }

  public set taskList(element: HTMLElement) {
    this.taskListElement = element
  }

  public getViewDate(): Date {
    return new Date(this.currentDate)
  }

  public getCurrentInstance(): TaskInstance | null {
    return this.currentInstance
  }

  public setCurrentInstance(inst: TaskInstance | null): void {
    this.currentInstance = inst
  }

  public restartTimerService(): void {
    this.timerService?.restart()
  }

  public stopTimers(): void {
    this.timerService?.stop()
  }

  public hasRunningInstances(): boolean {
    return this.taskInstances.some((inst) => inst.state === "running")
  }

  public getInstanceDisplayTitle(inst: TaskInstance): string {
    const candidates = [
      inst.task.displayTitle,
      inst.executedTitle,
      inst.task.name,
    ]
    for (const candidate of candidates) {
      if (typeof candidate === "string") {
        const trimmed = candidate.trim()
        if (trimmed.length > 0) {
          return trimmed
        }
      }
    }
    return this.tv("status.unassignedTask", "Unassigned task")
  }

  getViewType(): string {
    return "taskchute-view"
  }

  getDisplayText(): string {
    return TASKCHUTE_NAME
  }

  getIcon(): string {
    return viewIconId('today')
  }

  // ===========================================
  // Core Lifecycle Methods
  // ===========================================

  async onOpen(): Promise<void> {
    this.isClosingOrClosed = false
    const container = this.getContentContainer()
    container.empty()

    this.setupUI(container)
    if (this.app.workspace?.layoutReady === false) {
      // Don't block layout restoration on the layout-ready callback.
      let active = true
      this.registerManagedDisposer(() => { active = false })
      this.app.workspace.onLayoutReady(() => {
        if (active) void this.loadInitialTasks(true)
      })
    } else {
      await this.loadInitialTasks(false)
    }
    if (this.isClosingOrClosed) return

    // Styles are now provided via styles.css (no dynamic CSS injection)
    // Initialize timer service (ticks update timer displays)
    this.ensureTimerService()
    this.setupAccentContrast()
    this.navigationController.initializeNavigationEventListeners()

    // Settle entitlement against the server now that the view is up. Opening
    // the task list is the most common way into the plugin, and this is the
    // screen the AI task affordances appear on — so it is where a seat released
    // from another machine would otherwise stay invisible until a restart.
    // Deliberately not awaited: the list must not wait on the license server,
    // and a change re-renders through the license listener in main.ts.
    void checkSeatRegistration(this.plugin)
  }

  private async loadInitialTasks(restored: boolean): Promise<void> {
    const paths: Partial<PathService> = this.plugin.pathManager
    let closed = false
    this.registerManagedDisposer(() => { closed = true })
    const established = !restored && paths.captureEstablishedRead?.(['task', 'log'])
    const active = () => !closed && !this.isClosingOrClosed && (paths.canVerify?.() !== false || (!!established && established()))
    if (!active()) {
      // Layout readiness is delivered only once, even if leaving is cancelled.
      const resume = paths.onWindowRestored?.(() => {
        resume?.()
        if (active()) void this.loadInitialTasks(false)
      })
      if (resume) this.registerManagedDisposer(resume)
      return
    }
    const pending = () => (['task', 'log'] as const).filter(kind =>
      paths.peekGroupFolderPath?.(kind) === null && !paths.hasConflictingFolders?.(kind))
    const reload = () => this.reloadTasksAndRestore({ runBoundaryCheck: true, clearDayStateCache: 'all' })
    if (paths.onFolderVerified && paths.verifyGroupFolderPath && pending().length) {
      const verify = paths.verifyGroupFolderPath.bind(paths)
      let retrying = false
      const stop = () => {
        unsubscribe()
        resume?.()
        this.retryInitialFolders = undefined
      }
      const resume = paths.onWindowRestored?.(() => {
        if (active()) void reload()
      })
      const unsubscribe = paths.onFolderVerified(kind => {
        if (retrying || (kind !== 'task' && kind !== 'log') || !active() || pending().length) return
        stop()
        void reload()
      })
      this.registerManagedDisposer(stop)
      this.retryInitialFolders = async () => {
        if (!active() || retrying) return false
        retrying = true
        try {
          await Promise.all(pending().map(kind => verify(kind, active)))
          if (!active() || pending().length) return false
          stop()
          return true
        } finally {
          retrying = false
        }
      }
    }
    // The initial load can finish between beforeunload and a cancelled exit.
    const initial = { active, needsRender: false }
    this.initialWatch = initial
    let loaded = false
    const startWatching = () => {
      if (!loaded || !active()) return
      resumeWatch?.()
      this.initialWatch = undefined
      this.setupEventListeners()
      if (initial.needsRender) this.renderTaskList()
    }
    const resumeWatch = paths.onWindowRestored?.(startWatching)
    if (resumeWatch) this.registerManagedDisposer(resumeWatch)
    // During restoration bootstrap already checks both folders. A later open is itself a retry.
    if (!restored || !this.retryInitialFolders) await reload()
    loaded = true
    startWatching()
  }

  private getContentContainer(): HTMLElement {
    const content = this.containerEl.children.item(1)
    if (!content?.instanceOf(HTMLElement)) {
      throw new Error("[TaskChuteView] content container not initialised")
    }
    return content
  }

  async onClose(): Promise<void> {
    this.isClosingOrClosed = true
    this.abandonOldLoad()
    this.parts.stop()
    this.recipeRunPopover.close()
    this.unwatchLinkedAiRunExits()
    this.disposeManagedEvents()
    // Clean up autocomplete instances
    this.cleanupAutocompleteInstances()

    // Clean up timers
    this.cleanupTimers()
    await Promise.resolve()
  }

  // ===========================================
  // UI Setup Methods
  // ===========================================

  private setupUI(container: HTMLElement): void {
    const { taskListElement, taskListArea } = this.taskViewLayout.render(container)
    this.taskListElement = taskListElement
    for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel"]) {
      this.registerManagedDomEvent(container, type, (event) => this.parts.onPointer(event as PointerEvent))
    }
    this.mountComments(container, taskListArea)
    this.watchLinkedAiRunExits()
  }

  // ===========================================
  // AI Task Integration
  // ===========================================

  private isAiTaskFeatureEnabled(): boolean {
    return isAiTaskFeatureAvailable(this.plugin)
  }

  /**
   * Effective board view for rendering: while the AI Task feature is
   * disabled (toggle OFF or mobile) the board shows every task ('mixed'),
   * regardless of what an earlier session stored.
   */
  public getAiTaskBoardView(): AiTaskBoardView {
    return this.isAiTaskFeatureEnabled() ? this.aiTaskBoardView : 'mixed'
  }

  /** Select a board view, persist it per device, and re-render immediately */
  public setAiTaskBoardView(view: AiTaskBoardView): void {
    this.aiTaskBoardView = view
    // A keyboard selection hidden by the new filter must not stay
    // hotkey-actionable (duplicate/delete/reset would hit an invisible row);
    // a selection that stays visible survives the switch.
    const selected = this.taskSelectionController.getSelectedInstance()
    if (selected && !matchesAiTaskBoardView(selected, this.getAiTaskBoardView())) {
      this.taskSelectionController.clear()
    }
    // Duck-typed: App#saveLocalStorage exists at runtime, but test doubles
    // (and older typings) may lack it.
    const app = this.app as unknown as {
      saveLocalStorage?: (key: string, data: unknown) => void
    }
    if (typeof app.saveLocalStorage === 'function') {
      app.saveLocalStorage(AI_TASK_BOARD_VIEW_STORAGE_KEY, view)
    }
    this.taskHeaderController.refreshBoardViewActiveState()
    this.renderTaskList()
  }

  /** Read the stored board view; 'mixed' was one until 3.2.0 */
  private loadAiTaskBoardView(): AiTaskBoardView {
    const app = this.app as unknown as {
      loadLocalStorage?: (key: string) => unknown
    }
    const stored: unknown =
      typeof app.loadLocalStorage === 'function'
        ? app.loadLocalStorage(AI_TASK_BOARD_VIEW_STORAGE_KEY)
        : null
    return stored === 'ai' ? 'ai' : 'human'
  }

  /** Goes to the list the task is on: one just made or changed is not to vanish. */
  private showBoardOf(path: string): void {
    if (!this.isAiTaskFeatureEnabled()) return
    const frontmatter = this.app.metadataCache.getCache(path)?.frontmatter
    const boardView = frontmatter?.['ai_task'] === true ? 'ai' : 'human'
    if (boardView !== this.aiTaskBoardView) this.setAiTaskBoardView(boardView)
  }

  private async startAiRun(
    inst: TaskInstance,
    options: { suppressAlreadyActive?: boolean } = {},
  ): Promise<boolean> {
    const manager = this.plugin.aiTaskManager
    if (!manager) return false
    return Boolean(await this.startAiRunWithManager(inst, manager, options))
  }

  private async startAiRunWithManager(
    inst: TaskInstance,
    manager: AiTaskManager,
    /** `show`: the user started it, wherever this list is. */
    options: { suppressAlreadyActive?: boolean; show?: boolean; recoveringTimer?: boolean } = {},
    prepared?: PreparedAiRun,
    reservation?: AiTaskStartReservation,
  ): Promise<AiRunRecord | null> {
    // The next copy of the plugin takes the AI over. Started from here it can fail and leave its timer behind.
    if (this.plugin.aiTaskLifecycleActive === false) return null
    const file = inst.task.file
    if (!file) {
      this.notifyAiRunError(new Error(inst.task.path))
      return null
    }
    try {
      const bindTimer = prepared?.resumeSessionId ? undefined : captureThreadTimer(inst)
      // instanceId retains the originating task instance for timer/run ownership.
      const record = prepared
        ? await manager.startPreparedRun(prepared, { instanceId: inst.instanceId, recoveringTimer: options.recoveringTimer }, reservation)
        : await manager.startRun(file, {
            mode: 'chat',
            allowSkipPermissions: isSkipPermissionsAllowedOnThisDevice(this.app),
            instanceId: inst.instanceId,
          })
      bindTimer?.(record)
      // One that starts by itself in a background view leaves the screen as it is.
      if (options.show || this.app.workspace.getMostRecentLeaf?.() === this.leaf) void showAiChatRun(this.app, record.id)
      this.renderTaskList()
      return record
    } catch (error) {
      // A copy of the note holding the taskId is a refusal the user must see.
      if (options.suppressAlreadyActive && error instanceof AiRunAlreadyActiveError && !isHeldByAnotherNote(error)) {
        return manager.getActiveRunForTask(inst.task.path) ?? null
      }
      this.notifyAiRunError(error)
      return null
    }
  }

  private async prepareAiRunForInstance(
    inst: TaskInstance,
    manager: AiTaskManager,
    trigger: AiRunTrigger,
    choice?: AiLaunchChoice,
    guard?: { current: () => boolean; dateRevision?: { mtime: number | undefined } },
  ): Promise<
    | { kind: 'not-needed' }
    | { kind: 'ready'; prepared: PreparedAiRun; beforeTimer?: () => boolean }
    | { kind: 'failed'; heldByAnotherNote?: boolean; blockedByPastChat?: boolean }
  > {
    if (!readAiTaskConfig(inst.task.frontmatter)) return { kind: 'not-needed' }
    if (!inst.task.file || !inst.task.path) return { kind: 'not-needed' }
    const active = manager.getActiveRunForTask(inst.task.path)
    const earlier = active && await this.isRunOfEarlierDay(active)
    const play = trigger === 'manual' && !choice && !!manager.canPlayWithPastChats &&
      this.getCurrentDateString() <= this.formatDateKey(new Date())
    if (active && !earlier && !(play && manager.isResumedChat(active.id))) return { kind: 'not-needed' }
    const canPlay = (close = false) => manager.canPlayWithPastChats(
      this.app, inst.task.path, this.getInstanceDisplayTitle(inst), { close, earlier: earlier ? active?.id : undefined },
    )
    if (play && !canPlay()) return { kind: 'failed', blockedByPastChat: true }
    if (active && !play && !(await this.endEarlierChat(inst, active, trigger))) return { kind: 'failed' }

    // Older injected test doubles intentionally implement only startRun.
    // Production managers always expose prepareRun; keep the legacy fallback
    // so unrelated host tests do not gain a new mock requirement.
    const session = choice && isSessionChoice(choice) ? choice : undefined
    if (session && typeof manager.prepareSessionRun !== 'function') {
      notifyPickUnavailable()
      return { kind: 'failed' }
    }
    if (choice && typeof manager.preparePickedRun !== 'function') {
      notifyPickUnavailable()
      return { kind: 'failed' }
    }
    if (!choice && typeof manager.prepareRun !== 'function') return { kind: 'not-needed' }
    const file = inst.task.file
    try {
      // LEV-386: the note only asks for skip-permissions; this device decides.
      const prepare = async (allowSkipPermissions: boolean) => {
        const options = { mode: 'chat' as const, allowSkipPermissions }
        if (!choice) return play && active ? manager.prepareRun(file, options, active) : manager.prepareRun(file, options)
        if (!checkPickedEffort(choice, manager)) return null
        const run = session
          ? await manager.prepareSessionRun(file, session, guard)
          : await manager.preparePickedRun(file, choice, { ...options, ...guard })
        if (run?.host === choice.host) return run
        notifyPickUnavailable()
        return null
      }
      let prepared = await prepare(isSkipPermissionsAllowedOnThisDevice(this.app))
      if (!prepared) return { kind: 'failed' }
      // LEV-390: first where it runs. A working folder (or its trust) this
      // device has not approved is asked about on ▶, and held otherwise.
      const folder = prepared.session ? null : folderConsentNeeded(this.app, {
        cwd: prepared.cwd,
        cwdIsVault: prepared.cwdIsVault === true,
        trust: prepared.trustFolder === true,
      })
      if (folder) {
        if (trigger !== 'manual') {
          this.notifyFolderNotApproved(prepared, folder)
          return { kind: 'failed' }
        }
        const allowed = await showConfirmModal(
          this.app,
          this.folderConsentConfirmOptions(prepared, folder),
        )
        if (!allowed) return { kind: 'failed' }
        approveFolderOnThisDevice(this.app, folder.folder, folder.trust)
      }
      // Then how it runs: skip-permissions is asked about only for a run
      // that would otherwise fall back to auto mode.
      if (prepared.skipPermissionsDowngraded === true && trigger === 'manual') {
        const allowSkipPermissions = await resolveSkipPermissionsForRun({
          storage: this.app,
          // A different agent always starts in auto mode and cannot inherit
          // a saved request to skip permissions from the note's agent.
          frontmatter: choice && readAiTaskConfig(inst.task.frontmatter)?.host !== choice.host
            ? undefined : inst.task.frontmatter,
          trigger,
          confirm: () =>
            showConfirmModal(this.app, this.skipPermissionsConfirmOptions(inst)),
        })
        if (allowSkipPermissions) {
          // The note may have changed meanwhile: the manager checks the
          // folder of this one again before it spawns.
          prepared = await prepare(allowSkipPermissions)
          if (!prepared) return { kind: 'failed' }
        }
      }
      // A timer saved now would have the next copy of the plugin take the task for started.
      if (this.plugin.aiTaskLifecycleActive === false) return { kind: 'failed' }
      // Check drafts again immediately before the first timer changes, including after consent dialogs.
      if (play && active) {
        if (guard) await this.taskReloadCoordinator.settled()
        let blockedByPastChat = false
        const ended = await this.endEarlierChat(inst, active, trigger, !earlier, () => {
          blockedByPastChat = guard?.current() === false || !canPlay(true)
          return !blockedByPastChat
        })
        // Today's active chat reaches here only when resumed, including a linked timer hold.
        if (!ended) return { kind: 'failed', blockedByPastChat: !earlier || blockedByPastChat }
      }
      this.notifyAiRunArgs(prepared, trigger)
      if (play && !active) return { kind: 'ready', prepared, beforeTimer: () => canPlay(true) }
      return { kind: 'ready', prepared }
    } catch (error) {
      this.notifyAiRunError(error)
      return { kind: 'failed', heldByAnotherNote: isHeldByAnotherNote(error) }
    }
  }

  /** Rows of one day share the AI of their note. One left open since an earlier day is not today's. */
  private async isRunOfEarlierDay(run: AiRunRecord): Promise<boolean> {
    const today = this.formatDateKey(new Date())
    // A start from the list of a later day is refused for that.
    if (this.getCurrentDateString() > today) return false
    // Two days can hold one id: the later one decides.
    const days = (await this.runningTasksService.loadAll())
      .filter((timer) => isTimerOfRun(timer, run, []))
      .map((timer) => timer.date)
      .sort()
    return (days.pop() ?? this.formatDateKey(new Date(run.startedAt))) < today
  }

  /** For the AI of today to start; false, and says why, when that chat is still needed. */
  private async endEarlierChat(
    inst: TaskInstance, run: AiRunRecord, trigger: AiRunTrigger, resumedToday = false, beforeEnd?: () => boolean,
  ): Promise<boolean> {
    const outcome = await endEarlierDayRun(this.plugin, run, { evenIfUsedToday: true, resumedToday, beforeEnd })
    if (outcome === 'ended') return true
    if (outcome !== 'failed' && outcome.notified) return false
    const { reason, human = '' }: Omit<EarlierChatHold, 'runId'> = outcome === 'failed' ? { reason: 'open' } : outcome
    new Notice(
      this.tv(
        resumedToday ? `aiTask.notices.pastChatNeeded.${reason}` :
          reason === 'open' ? "aiTask.notices.earlierChatOpen" : `aiTask.notices.earlierChatNeeded.${reason}`,
        '"{name}" was not started. Its chat is still open.',
        { name: this.getInstanceDisplayTitle(inst), human },
      ),
      10_000,
    )
    // Where the AI of today would have come up.
    if (trigger === 'manual' || this.app.workspace.getMostRecentLeaf?.() === this.leaf) void showAiChatRun(this.app, run.id)
    return false
  }

  private reservePreparedAiRun(
    manager: AiTaskManager,
    prepared: PreparedAiRun,
    inst?: TaskInstance,
  ): AiTaskStartReservation | undefined {
    // A few isolated host tests inject the pre-reservation manager contract.
    // The production manager always exposes this method.
    if (typeof manager.reserveTaskStart !== 'function') return undefined
    return manager.reserveTaskStart(prepared.taskPath, prepared.taskId, inst?.instanceId)
  }

  private releasePreparedAiRunReservation(
    manager: AiTaskManager,
    reservation: AiTaskStartReservation | undefined,
  ): void {
    if (!reservation) return
    manager.releaseTaskStartReservation(reservation)
  }

  /**
   * Resolve the authoritative row after TaskExecutionService may have
   * switched dates and reloaded the task list. restoreForDate preserves the
   * running record's instanceId, so prefer that stable identity; use path
   * only when there is a single unambiguous running generation.
   */
  private resolveCurrentAiStartInstance(
    original: TaskInstance,
    originalWasKnownToView: boolean,
    launched?: AiRunRecord,
  ): TaskInstance | undefined {
    const candidates = [
      ...this.taskInstances,
      ...this.linkedAiTaskCandidates,
    ].filter(
      (candidate, index, all) => all.indexOf(candidate) === index,
    )
    const exact = original.instanceId
      ? candidates.find(
          (candidate) => candidate.instanceId === original.instanceId,
        )
      : undefined
    const matchesDate = (candidate: TaskInstance) =>
      !original.date || !candidate.date || original.date === candidate.date
    const matchesStart = (candidate: TaskInstance) =>
      matchesDate(candidate) &&
      (!original.startTime || candidate.startTime?.getTime() === original.startTime.getTime())
    // Stopping a timer also stops the run launched for it, so a run nobody
    // stopped still belongs to this timer: only its start was edited.
    const startEdited = launched && launched.status !== 'stopping' && launched.status !== 'stopped'
    if (exact) return exact.state === 'running' && (startEdited ? matchesDate : matchesStart)(exact) ? exact : undefined

    const samePath = candidates.filter(
      (candidate) =>
        candidate.task?.path.length > 0 &&
        candidate.task.path === original.task?.path,
    )
    if (samePath.length > 0) {
      const running = samePath.filter(candidate => candidate.state === 'running' && matchesStart(candidate))
      return running.length === 1 ? running[0] : undefined
    }

    // Lightweight unit hosts do not mount their instance collection. Only
    // those callers may keep using the original object; a real mounted row
    // disappearing during reload is cancellation, not permission to launch.
    return !originalWasKnownToView && original.state === 'running'
      ? original
      : undefined
  }

  /**
   * The row to go on with once a start is prepared. Preparing takes seconds at
   * times (on Windows, the first check for a terminal), and a reload meanwhile
   * replaces the rows: a start of the old one would be taken for cancelled.
   * Null when the task was started or finished meanwhile.
   */
  private async currentRowForAiStart(inst: TaskInstance): Promise<TaskInstance | null> {
    await this.taskReloadCoordinator.settled()
    const row = this.rowAfterReload(inst)
    return row.state === inst.state ? row : null
  }

  /** The row a reload put in place of this one; the same one when there is none. */
  private rowAfterReload(inst: TaskInstance): TaskInstance {
    const rows = [...this.taskInstances, ...this.linkedAiTaskCandidates]
    if (!inst.instanceId || rows.includes(inst)) return inst
    const path = inst.task.file?.path ?? inst.task.path
    return (
      rows.find((row) => row.instanceId === inst.instanceId) ??
      // A task's first row of the day is named after its note, which may have been renamed.
      rows.find((row) =>
        row.task.path === path && row.date === inst.date && !row.isDuplicate && !inst.isDuplicate) ??
      inst
    )
  }

  private beginAiStartAttempt(inst: TaskInstance): number {
    this.aiTaskLinkSync?.forgetPair(inst)
    const generation = (this.aiStartGenerations.get(inst) ?? 0) + 1
    this.aiStartGenerations.set(inst, generation)
    return generation
  }

  private invalidateAiStartAttempt(inst: TaskInstance): void {
    this.aiStartGenerations.set(
      inst,
      (this.aiStartGenerations.get(inst) ?? 0) + 1,
    )
  }

  private isCurrentAiStartAttempt(
    inst: TaskInstance,
    generation: number,
  ): boolean {
    return this.aiStartGenerations.get(inst) === generation
  }

  /**
   * Play/stop coupling: a successful human start of an ai_task instance also
   * fires the AI run (same path as the row 🤖 button, pane tab included).
   * An already-active run is skipped silently. Prepared-run failures roll the
   * just-started timer back so the UI cannot claim Running without a process;
   * the legacy non-preflight fallback remains additive for injected mocks.
   */
  private maybeStartAiRunForInstance(inst: TaskInstance): void {
    const manager = this.plugin.aiTaskManager
    if (!manager) return
    // Defense in depth: the caller gates on the service's success flag, and
    // a successful start always leaves the instance running.
    if (inst.state !== 'running') return
    if (!readAiTaskConfig(inst.task.frontmatter)) return
    const taskPath = inst.task.path
    if (!taskPath) return
    if (manager.getActiveRunForTask(taskPath)) return
    void this.startAiRun(inst, { suppressAlreadyActive: true })
  }

  private async rollbackAiTimerStart(
    inst: TaskInstance,
    snapshot: TimerStartSnapshot,
  ): Promise<boolean> {
    const key = timerKey(inst)
    if (snapshot.dispatchedTimer && snapshot.dispatchedTimer !== key) return false
    const timer = timerSelector(inst, this.getCurrentDateString())
    try {
      if (await this.removeRunningTaskRecord(timer) === 0) return false
      if (inst.state !== 'running' || timerKey(inst) !== key) return false
    } catch (error) {
      console.warn('[TaskChuteView] AI timer rollback failed', error)
      new Notice(this.tv('notices.taskStopFailed', 'Failed to stop task'))
      return false
    }
    inst.state = snapshot.state
    inst.startTime = snapshot.startTime
    inst.stopTime = snapshot.stopTime
    inst.slotKey = snapshot.slotKey ?? 'none'
    inst.originalSlotKey = snapshot.originalSlotKey

    if (this.currentInstance === inst) {
      this.currentInstance =
        snapshot.currentInstance?.state === 'running'
          ? snapshot.currentInstance
          : null
    }

    this.renderTaskList()
    return true
  }

  /**
   * Execute due Ambient AI routines through the same timer/process path as a
   * play-button start. The plugin-owned scheduler passes paths discovered from
   * vault metadata; a dedicated background view reloads today's persisted task
   * state before it decides whether each candidate still needs a launch.
   *
   * Returned satisfied paths are safe for the scheduler to persist for the day
   * (newly launched, already running/completed, intentionally hidden, or
   * refused, with a notice, for another note with the same taskId). A
   * candidate in `waiting` is neither done for the day nor failed.
   * Newly launched runs also carry the exact timer snapshot for visible-view
   * mirroring. Transient failures and candidates that became linked/ineligible
   * are omitted so a later tick may retry or re-evaluate them.
   */
  public async runDueAmbientAiTasks(
    candidatePaths: readonly string[],
    now: Date = new Date(),
  ): Promise<AmbientAiTaskRunResult> {
    const emptyResult = (): AmbientAiTaskRunResult => ({
      satisfiedPaths: [],
      startedRuns: [],
    })
    if (this.isClosingOrClosed || !this.plugin.aiTaskManager) {
      return emptyResult()
    }

    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const todayKey = this.formatDateKey(today)
    // Runtime composition always supplies a transient view initialized to
    // today. Refuse a borrowed/user-visible view instead of changing its date.
    if (this.getCurrentDateString() !== todayKey) return emptyResult()
    const uniquePaths = [
      ...new Set(candidatePaths.filter((path) => path.trim().length > 0)),
    ]

    this.currentDayState = null
    this.currentDayStateKey = null
    await this.reloadTasksAndRestore({
      runBoundaryCheck: false,
      clearDayStateCache: 'current',
      queueIfInProgress: true,
    })
    if (this.getCurrentDateString() !== todayKey) return emptyResult()

    const satisfied: string[] = []
    const startedRuns: AmbientAiTaskStartedRun[] = []
    const waiting: NonNullable<AmbientAiTaskRunResult['waiting']> = []
    for (const path of uniquePaths) {
      const pathInstances = this.taskInstances.filter(
        (instance) => instance.task?.path === path,
      )

      if (pathInstances.length === 0) {
        // Empty results also occur when vault/day-state loading fails. Only an
        // explicit day-state tombstone is safe to persist as satisfied.
        if (this.isAmbientAiPathSuppressed(path, todayKey)) {
          satisfied.push(path)
        }
        continue
      }

      const representative = pathInstances[0]
      if (!this.isDueAmbientAiInstance(representative, now, todayKey)) {
        continue
      }

      const manager = this.plugin.aiTaskManager
      if (!manager || this.plugin.aiTaskLifecycleActive === false) break

      const active = manager.getActiveRunForTask(path)
      const isSession = isSessionTaskNote(representative.task.frontmatter)
      const alreadySatisfied = pathInstances.some(
        (instance) => instance.state !== 'idle',
      ) || (active !== undefined && (isSession || !(await this.isRunOfEarlierDay(active))))
      if (alreadySatisfied) {
        satisfied.push(path)
        continue
      }

      const target = pathInstances.find(
        (instance) =>
          instance.state === 'idle' && instance.isDuplicate !== true,
      )
      if (!target) {
        satisfied.push(path)
        continue
      }

      const earlier = isSession ? 'ended' : await endEarlierDayRuns(this.plugin, path, active)
      if (earlier !== 'ended') {
        if (earlier !== 'failed') waiting.push({ ...earlier, path, name: this.getInstanceDisplayTitle(target) })
        continue
      }

      const startedRun = await whileStarting(() => this.startAmbientAiInstance(target, manager))
      if (startedRun) satisfied.push(path)
      if (startedRun && startedRun !== 'held-by-another-note') startedRuns.push(startedRun)
    }
    return { satisfiedPaths: satisfied, startedRuns, ...(waiting.length > 0 ? { waiting } : {}) }
  }

  /** Mirror newly auto-started timers into an already-open visible view. */
  public syncAmbientAiTaskRuns(
    startedRuns: readonly AmbientAiTaskStartedRun[],
    dateKey: string,
  ): void {
    if (
      this.isClosingOrClosed ||
      this.getCurrentDateString() !== dateKey ||
      !this.plugin.aiTaskManager
    ) {
      return
    }

    let changed = false
    const uniqueRuns = new Map<string, AmbientAiTaskStartedRun>()
    for (const run of startedRuns) {
      uniqueRuns.set(`${run.instanceId}\u0000${run.path}`, run)
    }
    for (const run of uniqueRuns.values()) {
      if (!Number.isFinite(run.startTime)) continue
      const matchingInstance = this.taskInstances.find(
        (candidate) => candidate.instanceId === run.instanceId,
      )
      const instance = matchingInstance ?? this.taskInstances.find(
        (candidate) =>
          candidate.task?.path === run.path &&
          candidate.state === 'idle' &&
          candidate.isDuplicate !== true,
      )
      if (!instance || instance.state !== 'idle' || instance.task.path !== run.path) continue

      instance.instanceId = run.instanceId
      instance.date = dateKey
      instance.state = 'running'
      instance.startTime = new Date(run.startTime)
      instance.slotKey = run.slotKey
      instance.originalSlotKey = run.originalSlotKey
      this.currentInstance = instance
      changed = true
    }

    if (!changed) return
    // The background view handed over its own rows, which nobody starts from here on.
    this.buildReminderSchedules()
    this.startGlobalTimer()
    this.restartTimerService()
    this.renderTaskList()
  }

  private isAmbientAiPathSuppressed(path: string, dateKey: string): boolean {
    try {
      if (this.dayStateManager.isHidden({ path, dateKey })) return true

      const file = this.app.vault.getAbstractFileByPath(path)
      const frontmatter =
        file instanceof TFile
          ? this.app.metadataCache.getFileCache(file)?.frontmatter
          : undefined
      const taskId = extractTaskIdFromFrontmatter(frontmatter)
      return this.dayStateManager.isDeleted({
        path,
        dateKey,
        ...(taskId ? { taskId } : {}),
      })
    } catch {
      // A state/cache read failure must retry on the next scheduler tick.
      return false
    }
  }

  private isDueAmbientAiInstance(
    inst: TaskInstance,
    now: Date,
    dateKey: string,
  ): boolean {
    const frontmatter = inst.task?.frontmatter
    if (!frontmatter || readAiTaskConfig(frontmatter) === null) return false
    if (readObsidianTaskLinkConfig(frontmatter) !== null) return false
    // A task that is not a routine is in today's list only on its own day
    // (LEV-395), so its start time alone decides.
    if (inst.task.isRoutine === true || frontmatter['isRoutine'] === true) {
      const rule = RoutineService.parseFrontmatter(frontmatter)
      const targetDate =
        typeof frontmatter['target_date'] === 'string' &&
        frontmatter['target_date'] !== frontmatter['routine_start']
          ? frontmatter['target_date']
          : undefined
      if (!RoutineService.isDue(dateKey, rule, targetDate)) return false
    }

    const scheduledTime = normalizeReminderTime(
      getScheduledTime(frontmatter) ?? inst.task.scheduledTime,
    )
    if (!scheduledTime) return false
    const [hours, minutes] = scheduledTime.split(':').map(Number)
    const scheduledAt = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      hours,
      minutes,
      0,
      0,
    )
    return now.getTime() >= scheduledAt.getTime()
  }

  private async startLinkedAiTask(
    target: TaskInstance,
    choice?: AiLaunchChoice,
    source?: TaskInstance,
  ): Promise<TaskInstance | 'held-by-another-note' | null> {
    // The link must never mutate timer state when the AI subsystem is not
    // available. maybeStartAiRunForInstance is intentionally a no-op in that
    // case, so gate before TaskExecutionService changes the target.
    const managerAtDispatch = this.plugin.aiTaskManager
    if (!managerAtDispatch) return null
    const sourceWasRunning = source?.state === 'running'

    const { file, path, taskId } = target.task
    const id = taskId ?? extractTaskIdFromFrontmatter(target.task.frontmatter)
    const dateRevision = { mtime: file?.stat?.mtime }
    const current = (row: TaskInstance = target) => !choice || (
      !!file && !!id && file.stat?.mtime === dateRevision.mtime && row.task.file === file && row.task.path === path &&
      (row.task.taskId ?? extractTaskIdFromFrontmatter(row.task.frontmatter)) === id &&
      this.plugin.aiTaskManager === managerAtDispatch && this.isPickedTaskCurrent(file, path, id, choice)
    )
    if (!current()) return null
    let targetGeneration = this.beginAiStartAttempt(target)
    const preflight = await this.prepareAiRunForInstance(
      target,
      managerAtDispatch,
      'automatic',
      choice,
      choice ? { current, dateRevision } : undefined,
    )
    if (preflight.kind === 'failed' && preflight.heldByAnotherNote) return 'held-by-another-note'
    // A picked run must never fall through to the note-based startRun path.
    if (preflight.kind === 'failed' || (choice && preflight.kind !== 'ready')) return null
    if (!current() || (choice && !checkPickedEffort(choice, managerAtDispatch))) return null

    let reservation: AiTaskStartReservation | undefined
    if (preflight.kind === 'ready') {
      try {
        reservation = this.reservePreparedAiRun(
          managerAtDispatch,
          preflight.prepared,
        )
      } catch (error) {
        this.notifyAiRunError(error)
        return isHeldByAnotherNote(error) ? 'held-by-another-note' : null
      }
    }

    let materializedTarget: TaskInstance | null = null
    const rollbackMaterializedTarget = async (): Promise<void> => {
      if (!materializedTarget) return
      const { instanceId } = materializedTarget
      // A reload replaces the row. One still in use is no longer this failed start.
      const row = this.taskInstances.find(candidate => candidate.instanceId === instanceId)
      if (row && row.state !== 'idle') return
      await this.taskMutationService.rollbackDuplicateInstance(
        row ?? materializedTarget,
      )
    }

    try {
      const row = await this.currentRowForAiStart(target)
      if (!row || !this.isCurrentAiStartAttempt(target, targetGeneration)) return null
      // The human task it goes with may have been stopped on its new row.
      if (sourceWasRunning && source && this.rowAfterReload(source).state !== 'running') return null
      if (row !== target) {
        target = row
        targetGeneration = this.beginAiStartAttempt(row)
      }

      let startedTarget = target
      const mustMaterialize =
        target.state === 'done' ||
        this.linkedAiTaskCandidates.includes(target)
      if (mustMaterialize) {
        const duplicate = await this.duplicateInstance(
          target,
          true,
          undefined,
          { suppressNotice: true },
        )
        if (!duplicate) return null
        startedTarget = duplicate
        materializedTarget = duplicate
      }

      if (!this.isCurrentAiStartAttempt(target, targetGeneration)) {
        await rollbackMaterializedTarget()
        return null
      }
      const startedTargetGeneration = startedTarget === target
        ? targetGeneration
        : this.beginAiStartAttempt(startedTarget)
      const startedTargetWasKnownToView =
        this.taskInstances.includes(startedTarget) ||
        this.linkedAiTaskCandidates.includes(startedTarget)

      if (this.plugin.aiTaskManager !== managerAtDispatch || !current(startedTarget)) {
        await rollbackMaterializedTarget()
        return null
      }

      const preStartSnapshot: TimerStartSnapshot = {
        state: startedTarget.state,
        startTime: startedTarget.startTime,
        stopTime: startedTarget.stopTime,
        slotKey: startedTarget.slotKey,
        originalSlotKey: startedTarget.originalSlotKey,
        currentInstance: this.currentInstance,
      }

      let started = false
      try {
        if (choice && file) {
          started = await this.taskExecutionService.startInstance(startedTarget, async todayKey => {
            const valid = () => current(startedTarget) && this.isCurrentAiStartAttempt(startedTarget, startedTargetGeneration)
              && checkPickedEffort(choice, managerAtDispatch)
            // Accept only our own date write, not later edits during the row reload.
            dateRevision.mtime = await this.writeTaskDate(file, id, todayKey, valid)
          })
        } else {
          started = await this.taskExecutionService.startInstance(startedTarget)
        }
      } catch (error) {
        // TaskExecutionService normally reports failure with false, but an
        // injected/alternate implementation must not leave a materialized
        // linked routine behind either.
        console.error('[TaskChuteView] linked AI task start failed', error)
      }
      if (!started) {
        await rollbackMaterializedTarget()
        return null
      }

      let currentTarget = this.resolveCurrentAiStartInstance(
        startedTarget,
        startedTargetWasKnownToView,
      )
      if (
        this.plugin.aiTaskManager !== managerAtDispatch ||
        !this.isCurrentAiStartAttempt(
          startedTarget,
          startedTargetGeneration,
        ) ||
        !currentTarget || !current(currentTarget)
      ) {
        const rollbackTarget =
          (choice && currentTarget?.task.file !== file ? undefined : currentTarget) ??
          (startedTarget.state === 'running' ? startedTarget : undefined)
        if (rollbackTarget?.state === 'running') {
          await this.rollbackAiTimerStart(
            rollbackTarget,
            preStartSnapshot,
          )
        }
        await rollbackMaterializedTarget()
        return null
      }

      if (preflight.kind === 'ready') {
        // Model discovery may finish during the asynchronous start. Use the
        // existing rollback path if this effort is no longer accepted.
        preStartSnapshot.dispatchedTimer = timerKey(currentTarget)
        const record = choice && !checkPickedEffort(choice, managerAtDispatch)
          ? null
          : await this.startAiRunWithManager(
            currentTarget,
            managerAtDispatch,
            {},
            preflight.prepared,
            reservation,
          )
        if (!record) {
          await this.rollbackAiTimerStart(currentTarget, preStartSnapshot)
          await rollbackMaterializedTarget()
          return null
        }

        const currentTargetWasKnownToView =
          this.taskInstances.includes(currentTarget) ||
          this.linkedAiTaskCandidates.includes(currentTarget)
        currentTarget = this.resolveCurrentAiStartInstance(
          currentTarget,
          currentTargetWasKnownToView,
          record,
        )
        if (
          this.plugin.aiTaskManager !== managerAtDispatch ||
          !this.isCurrentAiStartAttempt(
            startedTarget,
            startedTargetGeneration,
          ) ||
          !currentTarget
        ) {
          managerAtDispatch.requestStopForTask(startedTarget.task.path)
          const rollbackTarget =
            currentTarget ??
            (startedTarget.state === 'running' ? startedTarget : undefined)
          if (rollbackTarget?.state === 'running') {
            await this.rollbackAiTimerStart(
              rollbackTarget,
              preStartSnapshot,
            )
          }
          await rollbackMaterializedTarget()
          return null
        }
        if (choice && isSessionChoice(choice) && choice.session.resumeSessionId) {
          resumedTimers.set(record, { before: { ...preStartSnapshot, currentInstance: null }, duplicate: !!materializedTarget })
        }
      } else {
        this.maybeStartAiRunForInstance(currentTarget)
      }
      return currentTarget
    } finally {
      this.releasePreparedAiRunReservation(
        managerAtDispatch,
        reservation,
      )
    }
  }

  private async startAmbientAiInstance(
    inst: TaskInstance,
    manager: AiTaskManager,
  ): Promise<AmbientAiTaskStartedRun | 'held-by-another-note' | null> {
    let startGeneration = this.beginAiStartAttempt(inst)
    const preflight = await this.prepareAiRunForInstance(inst, manager, 'automatic')
    if (preflight.kind === 'failed') {
      return preflight.heldByAnotherNote ? 'held-by-another-note' : null
    }
    let reservation: AiTaskStartReservation | undefined
    if (preflight.kind === 'ready') {
      try {
        reservation = this.reservePreparedAiRun(manager, preflight.prepared, inst)
      } catch (error) {
        this.notifyAiRunError(error)
        return isHeldByAnotherNote(error) ? 'held-by-another-note' : null
      }
    }

    try {
      const row = await this.currentRowForAiStart(inst)
      if (!row || !this.isCurrentAiStartAttempt(inst, startGeneration)) return null
      if (row !== inst) {
        inst = row
        startGeneration = this.beginAiStartAttempt(row)
      }
      const originalWasKnownToView =
        this.taskInstances.includes(inst) ||
        this.linkedAiTaskCandidates.includes(inst)

      const snapshot: TimerStartSnapshot = {
        state: inst.state,
        startTime: inst.startTime,
        stopTime: inst.stopTime,
        slotKey: inst.slotKey,
        originalSlotKey: inst.originalSlotKey,
        currentInstance: this.currentInstance,
      }
      const started = await this.taskExecutionService.startInstance(inst)
      if (!started) return null

      let startedInstance = this.resolveCurrentAiStartInstance(
        inst,
        originalWasKnownToView,
      )
      if (
        !this.isCurrentAiStartAttempt(inst, startGeneration) ||
        !startedInstance
      ) {
        const rollbackTarget =
          startedInstance ?? (inst.state === 'running' ? inst : undefined)
        if (rollbackTarget?.state === 'running') {
          await this.rollbackAiTimerStart(rollbackTarget, snapshot)
        }
        return null
      }

      if (this.plugin.aiTaskManager !== manager) {
        await this.rollbackAiTimerStart(startedInstance, snapshot)
        return null
      }

      snapshot.dispatchedTimer = timerKey(startedInstance)
      const record = await this.startAiRunWithManager(
        startedInstance,
        manager,
        {},
        preflight.kind === 'ready' ? preflight.prepared : undefined,
        reservation,
      )
      if (!record) {
        await this.rollbackAiTimerStart(startedInstance, snapshot)
        return null
      }

      const startedInstanceWasKnownToView =
        this.taskInstances.includes(startedInstance) ||
        this.linkedAiTaskCandidates.includes(startedInstance)
      startedInstance = this.resolveCurrentAiStartInstance(
        startedInstance,
        startedInstanceWasKnownToView,
        record,
      )
      if (
        this.plugin.aiTaskManager !== manager ||
        !this.isCurrentAiStartAttempt(inst, startGeneration) ||
        !startedInstance
      ) {
        manager.requestStopForTask(inst.task.path)
        const rollbackTarget =
          startedInstance ?? (inst.state === 'running' ? inst : undefined)
        if (rollbackTarget?.state === 'running') {
          await this.rollbackAiTimerStart(rollbackTarget, snapshot)
        }
        return null
      }
      const startTime = startedInstance.startTime?.getTime()
      if (startTime === undefined || !Number.isFinite(startTime)) {
        manager.requestStopForTask(inst.task.path)
        await this.rollbackAiTimerStart(startedInstance, snapshot)
        return null
      }
      return {
        runId: record.id,
        path: startedInstance.task.path,
        instanceId: startedInstance.instanceId,
        startTime,
        slotKey: startedInstance.slotKey,
        originalSlotKey: startedInstance.originalSlotKey,
      }
    } finally {
      this.releasePreparedAiRunReservation(manager, reservation)
    }
  }

  private formatDateKey(date: Date): string {
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
  }

  private async stopLinkedAiTask(target: TaskInstance, cause: TimerStopCause): Promise<boolean> {
    this.invalidateAiStartAttempt(target)
    const stopAi = this.captureAiStop(target, cause)
    const stopped = await this.taskExecutionService.stopInstance(target, undefined)
    if (stopped) await stopAi()
    return stopped
  }

  /** Play/stop coupling: a human stop also stops the AI run this row started or shares */
  private captureAiStop(inst: TaskInstance, cause: TimerStopCause = 'user'): () => Promise<void> {
    const runId = this.plugin.aiTaskManager?.getActiveRunForTask(inst.task.path)?.id
    // A reset clears the row before its AI is stopped.
    const { instanceId } = inst
    const date = inst.date ?? this.getCurrentDateString()
    const startMs = inst.startTime?.getTime() ?? NaN
    return async () => {
      if (!this.plugin.aiTaskManager) return
      // Every day and view saves its timers here, so a row this view does not show counts too.
      const timers = await this.runningTasksService.loadAll()
      const manager = this.plugin.aiTaskManager
      if (!manager) return
      const taskPath = inst.task.path
      if (!taskPath) return
      // A run that replaced this one during the timer write is a later start.
      if (runId && manager.getActiveRunForTask(taskPath)?.id !== runId) return
      // Duplicated instances share one task note and therefore one AI run.
      // Keep the run alive while any sibling instance is still running.
      const siblingStillRunning = this.taskInstances.some(
        (other) =>
          other !== inst &&
          other.instanceId !== instanceId &&
          other.task?.path === taskPath &&
          other.state === 'running',
      )
      if (siblingStillRunning) return
      // The run of another row goes on while that row is timed. Once its timer
      // is gone, the last row sharing the run stops it.
      const belongsToOtherRow = (owner: { instanceId?: string; startedAt?: number }): boolean => {
        const { startedAt } = owner
        if (!owner.instanceId) return false
        // The timer of a run still starting may not be saved yet.
        if (startedAt === undefined) return owner.instanceId !== instanceId
        return timers.some((timer) => {
          if (timer.instanceId !== owner.instanceId) return false
          if (timer.instanceId !== instanceId) return true
          // Two days can hold one id: the run is of the later timer it started after.
          const start = Date.parse(timer.startTime)
          return timer.date !== date && start <= startedAt && (start > startMs || startMs > startedAt)
        })
      }
      // requestStopForTask also queues the stop when the coupled AI start is
      // still in its async window (before the run record registers), so a
      // stop/reset/delete during that window is never silently lost.
      manager.requestStopForTask(taskPath, { evenIfRenamed: cause === 'user', belongsToOtherRow })
    }
  }

  /** Stops the timer a chat was started with, also one of another day; with `endedAt`, that one alone, as of then. */
  async stopTaskOfRun(record: AiRunRecord, endedAt?: Date, cancelStart?: boolean): Promise<void> {
    const own = await this.timerOfRun(record)
    if (cancelStart) {
      const start = resumedTimers.get(record)
      if (!own || !start || !record.instanceId || own.instanceId !== record.instanceId ||
          own.state !== 'running' || start.before.dispatchedTimer !== timerKey(own)) return
      const removed = await this.rollbackAiTimerStart(own, start.before)
      if (removed && start.duplicate && this.rowAfterReload(own).state === 'idle') {
        await this.taskMutationService.rollbackDuplicateInstance(own)
      }
      return
    }
    if (own) await (endedAt ? this.stopInstanceFor('cli-ended', own, endedAt) : this.stopInstance(own))
    if (own || endedAt || !holdsTask(record)) return
    const visibleTarget = this.findRunningInstanceForAiRun(record)
    if (visibleTarget) {
      await this.stopInstance(visibleTarget)
      return
    }
    const persisted = await this.runningTasksService.findByInstanceOrPathStrict({
      instanceId: record.instanceId,
      taskPath: record.taskPath,
    })
    // The run may have ended meanwhile; another timer of its note is then a later run's.
    if (persisted && (holdsTask(record) || (record.instanceId !== undefined && persisted.instanceId === record.instanceId))) {
      await this.stopInstance(await this.createRunningInstanceFromRecord(persisted))
    }
  }

  /** The timer a run was started with, of any day. Any other timer of the note is not its own. */
  private async timerOfRun(record: AiRunRecord): Promise<TaskInstance | undefined> {
    const { instanceId } = record
    const timers = await this.runningTasksService.loadAll()
    const runs = this.plugin.aiTaskManager?.getRuns() ?? []
    const timer = timers.find((saved) => isTimerOfRun(saved, record, runs))
    if (!timer) return undefined
    return this.taskInstances.find((instance) =>
      instance.state === 'running' && instance.instanceId === instanceId &&
      (instance.date ?? this.getCurrentDateString()) === timer.date,
    ) ?? await this.createRunningInstanceFromRecord(timer)
  }

  private findRunningInstanceForAiRun(record: AiRunRecord): TaskInstance | undefined {
    if (record.host === 'shell') return undefined
    const byInstanceId = record.instanceId
      ? this.taskInstances.find(
          (instance) =>
            instance.instanceId === record.instanceId &&
            instance.state === 'running',
        )
      : undefined
    return (
      byInstanceId ??
      this.taskInstances.find(
        (instance) =>
          instance.state === 'running' &&
          record.taskPath.length > 0 &&
          instance.task?.path === record.taskPath,
      )
    )
  }

  /**
   * A linked AI run whose process exits on its own completes its timer through the normal stop, which writes
   * the completion log and finishes the linked human task as well (#183).
   */
  private async completeLinkedAiRunTimers(
    instances: readonly TaskInstance[],
  ): Promise<void> {
    let unsettled = false
    for (const instance of new Set(instances)) {
      if (instance.state !== 'running') continue
      this.invalidateAiStartAttempt(instance)
      await this.stopInstanceFor('settling', instance)
      // A stop also changes nothing when another view already removed the
      // timer. That one is settled; only a timer still saved needs a retry.
      if (instance.state === 'running' && await this.isTimerSaved(instance)) unsettled = true
    }
    if (unsettled) throw new Error('A linked AI timer could not be stopped')
  }

  private async isTimerSaved(inst: TaskInstance): Promise<boolean> {
    try {
      // loadForDate reports an unreadable file as no timers.
      await this.runningTasksService.findByInstanceOrPathStrict({ instanceId: inst.instanceId })
    } catch {
      return true
    }
    const timers = await this.runningTasksService.loadForDate(inst.date ?? this.getCurrentDateString())
    return timers.some(timer =>
      timer.instanceId ? timer.instanceId === inst.instanceId : timer.taskPath === inst.task.path,
    )
  }

  /** Asked when the user starts a skip-permissions task this device has not allowed. */
  private skipPermissionsConfirmOptions(inst: TaskInstance): ConfirmModalOptions {
    const name = inst.task.file?.basename ?? inst.task.name
    return skipPermissionsConfirmOptions({
      name,
      tv: (key, fallback, vars) => this.tv(key, fallback, vars),
    })
  }

  /** Asked when the user starts a task in a folder this device has not approved. */
  private folderConsentConfirmOptions(
    prepared: PreparedAiRun,
    folder: FolderConsentRequest,
  ): ConfirmModalOptions {
    const lines = [displayFolder(folder.folder)]
    if (folder.trust) {
      lines.push(
        this.tv(
          "aiTask.folderConsent.trust",
          "The task also trusts this folder: its settings and scripts run too.",
        ),
      )
    }
    return {
      title: this.tv(
        "aiTask.folderConsent.title",
        'Allow the working folder of "{name}" on this device?',
        { name: displayName(prepared.taskName) },
      ),
      message: lines.join("\n"),
      description: this.tv(
        "aiTask.folderConsent.description",
        "This device has not allowed AI tasks in this folder yet. Allowing it is kept on this device only (not synced). If you do not know this folder, cancel.",
      ),
      confirmText: this.tv("aiTask.folderConsent.allow", "Allow this folder"),
      cancelText: this.tv("aiTask.folderConsent.cancel", "Cancel"),
      destructive: true,
    }
  }

  /** Once per task and folder: an automatic start held for its folder. */
  private notifyFolderNotApproved(
    prepared: PreparedAiRun,
    folder: FolderConsentRequest,
  ): void {
    // Scheduled starts retry every minute, from every open view.
    const key = [prepared.taskPath, folderKey(folder.folder), String(folder.trust)].join("\u0000")
    if (folderNotApprovedNotified.has(key)) return
    folderNotApprovedNotified.add(key)
    const vars = { name: displayName(prepared.taskName), folder: displayFolder(folder.folder) }
    new Notice(
      folder.trust
        ? this.tv(
            "aiTask.notices.folderTrustNotApproved",
            '"{name}" did not start automatically: trusting its working folder {folder} is not allowed on this device yet. Start it with ▶ to allow it.',
            vars,
          )
        : this.tv(
            "aiTask.notices.folderNotApproved",
            '"{name}" did not start automatically: its working folder {folder} is not allowed on this device yet. Start it with ▶ to allow it.',
            vars,
          ),
    )
  }

  /** What the run left out of the note, or ran differently (LEV-386). */
  private notifyAiRunArgs(prepared: PreparedAiRun, trigger: AiRunTrigger): void {
    const ignored = (prepared.ignoredArgs ?? []).join(" ")
    if (ignored.length > 0) {
      new Notice(
        this.tv(
          "aiTask.notices.argsIgnored",
          '"{name}": arguments the task settings cannot set were not used: {args}',
          {
            name: prepared.taskName,
            args: ignored.length > 200 ? `${ignored.slice(0, 200)}…` : ignored,
          },
        ),
      )
    }
    if (prepared.skipPermissionsDowngraded === true && trigger === "automatic") {
      new Notice(
        this.tv(
          "aiTask.notices.skipPermissionsDowngraded",
          '"{name}" asks for skip permissions, which this device has not allowed, so it runs in auto mode. You can allow it in the AI task settings.',
          { name: prepared.taskName },
        ),
      )
    }
  }

  private notifyAiRunError(error: unknown): void {
    if (error instanceof AiBinaryNotFoundError) {
      new Notice(
        this.tv(
          "aiTask.notices.binaryNotFound",
          "AI CLI was not found: {host}. Install it or check PATH; use the advanced path fallback only for a custom location.",
          { host: error.host },
        ),
      )
      return
    }
    if (error instanceof AiPromptNotFoundError) {
      new Notice(
        this.tv(
          "aiTask.notices.noPrompt",
          'No prompt section found. Add a "## prompt" heading to the task note.',
        ),
      )
      return
    }
    if (error instanceof AiRunAlreadyActiveError) {
      new Notice(
        this.tv(
          "aiTask.notices.alreadyRunning",
          "An AI run is already in progress for this task.",
        ),
      )
      return
    }
    if (error instanceof AiWorkingFolderNotAllowedError) {
      const vars = { name: displayName(error.taskName), folder: displayFolder(error.folder) }
      new Notice(
        error.trust
          ? this.tv(
              "aiTask.notices.folderTrustNotAllowed",
              '"{name}" did not start: trusting its working folder {folder} is not allowed on this device. Start the task with ▶ to be asked.',
              vars,
            )
          : this.tv(
              "aiTask.notices.folderNotAllowed",
              '"{name}" did not start: its working folder {folder} is not allowed on this device. Start the task with ▶ to be asked.',
              vars,
            ),
      )
      return
    }
    const message = error instanceof Error ? error.message : String(error)
    new Notice(
      this.tv("aiTask.notices.startFailed", "Failed to start AI run: {message}", {
        message,
      }),
    )
  }

  /**
   * When the process of a linked AI run ends on its own (succeeded or
   * failed), finish its timer and the linked human task (#183). Unlinked
   * runs are left alone: their timer keeps running until the user stops it.
   * Subscribed apart from the AI Runs pane, which may be hidden.
   */
  private watchLinkedAiRunExits(): void {
    const manager = this.plugin.aiTaskManager
    watchSessionTaskEnds(this.plugin)
    if (this.linkedAiRunExitWatch?.manager === manager) return
    this.unwatchLinkedAiRunExits()
    if (!manager) return
    const lastStatus = new Map<string, AiRunStatus>(
      manager.getRuns().map((record) => [record.id, record.status]),
    )
    const dispose = manager.onChange((record, changeType) => {
      if (changeType === 'persisted') return
      const previous = lastStatus.get(record.id)
      lastStatus.set(record.id, record.status)
      if (record.host === 'shell') return
      if (record.status !== 'succeeded' && record.status !== 'failed') return
      if (previous !== 'starting' && previous !== 'running') return
      void this.completeLinkedAiRunOnExit(record).catch((error: unknown) => {
        console.error('[TaskChuteView] Failed to finish a linked AI run', error)
      })
    })
    this.linkedAiRunExitWatch = { manager, dispose }
  }

  private unwatchLinkedAiRunExits(): void {
    this.linkedAiRunExitWatch?.dispose()
    this.linkedAiRunExitWatch = null
  }

  private async completeLinkedAiRunOnExit(record: AiRunRecord): Promise<void> {
    const waited = this.beforeTimers && record.instanceId
    if (waited) await this.waitForRows()
    const target = this.findRunningInstanceForAiRun(record)
    // Another row of the note may have started its own run during the wait.
    if (waited && target?.instanceId !== record.instanceId) return
    if (!target || !this.aiTaskLinkSync.partnerOf(target)) return
    // Every mounted leaf hears the same exit; the first that sees each timer
    // finishes it (two leaves on the same day share instanceId; two leaves on
    // different days own distinct linked pairs).
    const exitKey = `${record.id}:${record.endedAt ?? ''}:${target.instanceId}`
    if (claimedLinkedAiRunExits.has(exitKey)) return
    claimedLinkedAiRunExits.add(exitKey)
    await this.completeLinkedAiRunTimers([target])
  }

  /** Mirror of onRecipeFeatureSettingsChanged for the AI Task feature toggle */
  public onAiTaskSettingsChanged(): void {
    this.watchLinkedAiRunExits()
    // The board view switch renders only while the feature is enabled.
    this.taskHeaderController.refreshAiTaskBoardSwitch()
    this.renderTaskList()
  }

  // Utility: reload tasks and immediately restore running-state from persistence
  public async reloadTasksAndRestore(
    options: { runBoundaryCheck?: boolean; clearDayStateCache?: DayStateCacheClearMode; queueIfInProgress?: boolean } = {},
  ): Promise<void> {
    const paths: Partial<PathService> = this.plugin.pathManager
    if (this.retryInitialFolders) {
      if (!(await this.retryInitialFolders())) return
    } else if (paths.verifyGroupFolderPath && paths.peekGroupFolderPath?.('task') === null &&
      !paths.hasConflictingFolders?.('task')) {
      // A rename or sync can make a previously settled path need checking again.
      const path = await paths.verifyGroupFolderPath('task', () => !this.isClosingOrClosed)
      if (path === null || this.isClosingOrClosed || paths.canVerify?.() === false) return
    }
    await this.taskReloadCoordinator.reloadTasksAndRestore(options)
  }

  // ===========================================
  // Date Management Methods
  // ===========================================

  public getCurrentDateString(): string {
    const y = this.currentDate.getFullYear()
    const m = (this.currentDate.getMonth() + 1).toString().padStart(2, "0")
    const d = this.currentDate.getDate().toString().padStart(2, "0")
    return `${y}-${m}-${d}`
  }

  private parseDateString(dateStr: string): Date {
    const [y, m, d] = dateStr.split("-").map((value) => parseInt(value, 10))
    return new Date(y, (m || 1) - 1, d || 1)
  }

  private async ensureDayStateForDate(dateStr: string): Promise<DayState> {
    const state = await this.dayStateManager.ensure(dateStr)
    if (dateStr === this.getCurrentDateString()) {
      this.currentDayState = state
      this.currentDayStateKey = dateStr
    }
    return state
  }

  async getDayState(dateStr: string): Promise<DayState> {
    return this.ensureDayStateForDate(dateStr)
  }

  getDayStateSnapshot(dateStr: string): DayState | null {
    return this.dayStateManager.snapshot(dateStr)
  }

  public async ensureDayStateForCurrentDate(): Promise<DayState> {
    const state = await this.dayStateManager.ensure()
    this.currentDayState = state
    this.currentDayStateKey = this.dayStateManager.getCurrentKey()
    return state
  }

  public getCurrentDayState(): DayState {
    const state = this.dayStateManager.getCurrent()
    this.currentDayState = state
    this.currentDayStateKey = this.dayStateManager.getCurrentKey()
    return state
  }

  public async persistDayState(dateStr: string): Promise<void> {
    await this.dayStateManager.persist(dateStr)
  }

  public async removeRunningTaskRecord(params: RunningTaskDeletion): Promise<number> {
    return this.runningTasksService.deleteByInstanceOrPathStrict(params)
  }

  public confirmStopNextDay(): Promise<boolean> {
    return showConfirmModal(this.app, {
      title: this.tv('forms.confirmStopNextDayTitle', 'Treat stop time as next day?'),
      message: this.tv(
        'forms.confirmStopNextDayMessage',
        'The stop time you entered is earlier than the start time. Save it as next day?',
      ),
      confirmText: t('common.yes', 'Yes'),
      cancelText: t('common.no', 'No'),
    })
  }

  public disambiguateStopTimeDate(
    sameDayDate: Date,
    nextDayDate: Date,
  ): Promise<'same-day' | 'next-day' | 'cancel'> {
    return showDisambiguateStopTimeDateModal(this.app, {
      sameDayDate,
      nextDayDate,
      tv: (key, fallback, vars) => this.tv(key, fallback, vars),
    })
  }

  public getOrderKey(inst: TaskInstance): string | null {
    const slot = inst.slotKey || "none"
    const dayState = this.getCurrentDayState()
    const isDuplicate = dayState.duplicatedInstances.some(
      (dup) => dup?.instanceId && dup.instanceId === inst.instanceId,
    )
    if (isDuplicate || (!inst.task?.taskId && !inst.task?.path)) {
      return inst.instanceId ? `${inst.instanceId}::${slot}` : null
    }
    if (inst.task?.taskId) {
      return `${inst.task.taskId}::${slot}`
    }
    if (inst.task?.path) {
      return `${inst.task.path}::${slot}`
    }
    return inst.instanceId ? `${inst.instanceId}::${slot}` : null
  }

  public normalizeState(
    state: TaskInstance["state"],
  ): "done" | "running" | "idle" {
    if (state === "done") return "done"
    if (state === "running" || state === "paused") return "running"
    return "idle"
  }

  public getStatePriority(state: TaskInstance["state"]): number {
    const normalized = this.normalizeState(state)
    if (normalized === "done") return 0
    if (normalized === "running") return 1
    return 2
  }

  // ===========================================
  // Task Loading and Rendering Methods
  // ===========================================

  async loadTasks(options: { clearDayStateCache?: DayStateCacheClearMode } = {}): Promise<void> {
    const reading = this.listReading
    reading.begin(this.getCurrentDateString())
    this.unreadTimers.clear()
    this.parts.begin()
    try {
      await this.loadTasksOfDay(options)
    } catch (error) {
      this.parts.stop()
      throw error
    }
    this.parts.end()
  }

  private async loadTasksOfDay(options: { clearDayStateCache?: DayStateCacheClearMode }): Promise<void> {
    await this.listReading.until(this.executionLogService.ensureReconciled())
    const clearMode = options.clearDayStateCache ?? 'current'
    if (clearMode === 'all') {
      this.dayStateManager.clear()
    } else if (clearMode === 'current') {
      this.dayStateManager.clear(this.getCurrentDateString())
    }

    // Write barrier: suppress disk writes during task loading to prevent
    // overwriting synced state with stale cache data (cross-device sync fix)
    this.dayStateManager.beginWriteBarrier()
    const load: NonNullable<typeof this.loadUnderWay> = {}
    this.loadUnderWay = load
    try {
      await this.listReading.until(this.ensureDayStateForCurrentDate())
      this.readText = this.dayText(this.getCurrentDateString())
      this.boardDate = null
      this.beforeTimers = true
      await loadTasksRefactored.call(this)
    } catch (error) {
      if (error instanceof LoadAbandonedError) error.hasCleared = true
      throw error
    } finally {
      this.loadUnderWay = null
      await this.lowerBarrier(load)
    }

    // Not before: a save within the barrier only looks done.
    const day = this.getCurrentDateString()
    void this.recipeService.progressWriter.follow(this.dayStateManager, day)

    // Process any external changes that arrived during the barrier
    await this.processBarrierPendingExternalChanges()

    // Build reminder schedules after loading tasks
    this.buildReminderSchedules()
  }

  /**
   * Waits for the changes being saved to the day on the list, and for those made
   * meanwhile, so that a load finds them in the file. Writes nothing itself.
   * Undefined when the day is as it was read.
   */
  public changesSaved(): Promise<void> | undefined {
    const day = this.getCurrentDateString()
    if (this.dayText(day) === this.readText || !this.canWaitForSaves(day)) return
    return this.waitForSaves(day)
  }

  /** Not while a day from another device is taken in: a save that ends first would write over it. */
  private canWaitForSaves(day: string): boolean {
    return this.drawnDate === day && this.getCurrentDateString() === day && !this.saveHangs &&
      this.stateFileModifyDebounceTimer === null && this.syncsTakenIn === 0 &&
      this.dayStateManager.snapshot(day) !== null && !this.dayStateManager.isFolderHeld()
  }

  private dayText(day: string): string {
    return JSON.stringify(this.dayStateManager.snapshot(day))
  }

  private async waitForSaves(day: string): Promise<void> {
    let timer = 0
    const late = new Promise<boolean>((resolve) => {
      timer = window.setTimeout(() => resolve(true), MOST_SAVE_WAIT_MS)
      this.stopWaiting = () => resolve(false)
    })
    for (let seen = ''; this.canWaitForSaves(day) && this.dayText(day) !== seen;) {
      seen = this.dayText(day)
      const saved = this.dayStateManager.mutateSnapshot(day, () => undefined).then(() => false, () => false)
      this.saveHangs = await Promise.race([saved, late])
      if (this.saveHangs) void saved.then(() => { this.saveHangs = false })
    }
    window.clearTimeout(timer)
    this.stopWaiting = undefined
  }

  /** Once per load: before the first rows it shows, or else at its end. From then on a change is saved as on any list. */
  private lowerBarrier(load: NonNullable<typeof this.loadUnderWay>): Promise<void> {
    return load.lowered ??= this.dayStateManager.endWriteBarrier().catch((error: unknown) => {
      console.warn('[TaskChuteView] endWriteBarrier failed during loadTasks:', error)
    })
  }

  /** Called by the loader: one more note is read. */
  public onNoteRead(moves: boolean): void {
    this.parts.arrived(moves)
  }

  private get parts(): ListInParts {
    return this.listInParts ??= new ListInParts({
      reading: this.listReading,
      isShown: () => !this.isClosingOrClosed && this.taskListElement !== undefined && this.taskListElement !== null,
      draw: () => this.drawReadRows(),
      drawDone: () => this.renderTaskList(),
      // Reminders do not wait for a note that may never come.
      onSlow: () => this.buildReminderSchedules(),
      restartIfAsked: () => {
        if (this.taskReloadCoordinator.isAsked) this.listReading.startOver()
      },
    })
  }

  /** Draws the rows read so far with their timers. False when it has to wait. */
  private async drawReadRows(): Promise<boolean> {
    if (this.taskListRenderer.dragging) return false
    if (!this.listReading.knowsTasks) {
      // The rows of an earlier load stay until there is something to put in their place.
      const hasRows = this.drawnDate === this.getCurrentDateString() && this.taskList.querySelector('.task-item') !== null
      if (!hasRows) this.renderTaskList()
      return true
    }
    const load = this.loadUnderWay
    if (load && !load.lowered) {
      await this.lowerBarrier(load)
      const isOutdated = this.pendingReloadAfterBarrier
      await this.processBarrierPendingExternalChanges()
      if (isOutdated || this.loadUnderWay !== load) return true
    }
    await this.restoreRunningTaskState(true)
    if (!this.listReading.isReading) return true
    this.taskReloadCoordinator.letRowsStand()
    this.renderTaskList()
    return true
  }

  /** "Read again": asks anew for what failed, and joins what is still on its way. */
  private readAgain(): void {
    const isReading = this.listReading.isReading
    void this.reloadTasksAndRestore({ clearDayStateCache: 'none' })
    if (isReading) this.listReading.giveUp()
  }

  /** While notes come in, what would save or copy by the whole list waits. */
  private isListHeld(): boolean {
    const stage = this.listReading.stage(this.getCurrentDateString())
    return this.listReading.isReading && (stage === 'reading' || (stage === 'slow' && !this.taskReloadCoordinator.rowsStay))
  }

  private tellToWait(what: 'waitReorder' | 'waitDuplicate' | 'waitMove' | 'waitRemove', waits = this.isListHeld()): boolean {
    if (!waits) return false
    const { count } = this.listReading
    const left = count > 0 ? this.tv('reading.waitCount', ' ({count} left)', { count: String(count) }) : ''
    new Notice(this.tv(`reading.${what}`, 'Still reading. Wait a moment') + left)
    return true
  }

  /**
   * Process external changes that were queued during a write barrier.
   * Executes merge for pending month keys and triggers a reload if needed.
   */
  private async processBarrierPendingExternalChanges(): Promise<void> {
    const pendingMonthKeys = Array.from(this.pendingExternalMergeMonthKeys)
    const needsReload = this.pendingReloadAfterBarrier
    const requiresFullReload = this.pendingFullReloadAfterBarrier
    this.pendingExternalMergeMonthKeys.clear()
    this.pendingReloadAfterBarrier = false
    this.pendingFullReloadAfterBarrier = false

    if (this.isClosingOrClosed) return
    if (!needsReload) return
    if (requiresFullReload || pendingMonthKeys.length === 0) {
      this.queueReloadAfterBarrier('all')
      return
    }

    const dayStateService = this.plugin.dayStateService as {
      mergeExternalChange?: (monthKey: string) => Promise<{
        merged: unknown
        affectedDateKeys: string[]
      } | null>
    }

    if (typeof dayStateService.mergeExternalChange !== 'function') {
      this.queueReloadAfterBarrier('all')
      return
    }

    const affectedDates = new Set<string>()
    let mergeFailed = false

    for (const key of pendingMonthKeys) {
      try {
        const result = await dayStateService.mergeExternalChange(key)
        if (result && Array.isArray(result.affectedDateKeys)) {
          for (const dateKey of result.affectedDateKeys) {
            affectedDates.add(dateKey)
          }
        }
      } catch (error) {
        mergeFailed = true
        console.warn('[TaskChuteView] barrier pending mergeExternalChange failed:', key, error)
      }
    }

    if (mergeFailed) {
      this.queueReloadAfterBarrier('all')
      return
    }

    if (affectedDates.size === 0) {
      this.dayStateManager.clear()
    } else {
      for (const dateKey of affectedDates) {
        this.dayStateManager.clear(dateKey)
      }
    }
    this.queueReloadAfterBarrier('none')
  }

  /** Notes still awaited do not keep a day that came in from elsewhere waiting. */
  private reloadSyncedDay(options: Parameters<TaskChuteView['reloadTasksAndRestore']>[0]): Promise<void> {
    const reloaded = this.reloadTasksAndRestore(options)
    if (this.loadUnderWay?.lowered) this.listReading.startOver()
    return reloaded
  }

  private queueReloadAfterBarrier(clearDayStateCache: DayStateCacheClearMode): void {
    void this.reloadSyncedDay({
      runBoundaryCheck: false,
      clearDayStateCache,
      queueIfInProgress: true,
    }).catch((error) => {
      console.warn('[TaskChuteView] queued barrier reload failed:', error)
    })
  }

  /**
   * Schedule processing of an external state file change.
   * Handles write barrier queueing and debouncing.
   */
  private scheduleExternalStateChangeProcessing(
    filePath: string,
    dayStateService: {
      getMonthKeyFromPath?: (path: string) => string | null
      mergeExternalChange?: (monthKey: string) => Promise<{
        merged: unknown
        affectedDateKeys: string[]
      } | null>
    },
  ): void {
    if (this.isClosingOrClosed) {
      return
    }
    const monthKey = dayStateService.getMonthKeyFromPath?.(filePath)

    // If write barrier is active, queue the external change for processing after barrier ends
    if (this.dayStateManager.isBarrierActive()) {
      if (monthKey) {
        this.pendingExternalMergeMonthKeys.add(monthKey)
      } else {
        this.pendingFullReloadAfterBarrier = true
      }
      this.pendingReloadAfterBarrier = true
      return
    }

    if (monthKey) {
      this.stateFileModifyPendingMonthKeys.add(monthKey)
    } else {
      this.stateFileModifyRequiresFullReload = true
    }

    // Debounce to avoid excessive reloads during rapid changes
    if (this.stateFileModifyDebounceTimer) {
      const timeout = this.stateFileModifyDebounceTimer
      const timeoutWindow = this.stateFileModifyDebounceWindow ?? activeWindow
      this.stateFileModifyDebounceTimer = null
      this.stateFileModifyDebounceWindow = null
      timeoutWindow.clearTimeout(timeout)
    }
    const timeoutWindow = activeWindow
    this.stateFileModifyDebounceWindow = timeoutWindow
    this.stateFileModifyDebounceTimer = timeoutWindow.setTimeout(() => {
      this.stateFileModifyDebounceTimer = null
      this.stateFileModifyDebounceWindow = null
      if (this.isClosingOrClosed) {
        this.stateFileModifyPendingMonthKeys.clear()
        this.stateFileModifyRequiresFullReload = false
        return
      }

      const pendingMonthKeys = Array.from(this.stateFileModifyPendingMonthKeys)
      const requiresFullReload = this.stateFileModifyRequiresFullReload
      this.stateFileModifyPendingMonthKeys.clear()
      this.stateFileModifyRequiresFullReload = false

      if (!pendingMonthKeys.length && !requiresFullReload) {
        return
      }

      if (this.dayStateManager.isBarrierActive()) {
        for (const key of pendingMonthKeys) {
          this.pendingExternalMergeMonthKeys.add(key)
        }
        if (requiresFullReload) {
          this.pendingFullReloadAfterBarrier = true
        }
        this.pendingReloadAfterBarrier = true
        return
      }

      if (requiresFullReload || typeof dayStateService.mergeExternalChange !== 'function') {
        void this.reloadSyncedDay({
          runBoundaryCheck: false,
          clearDayStateCache: 'all',
        })
        return
      }

      void (async () => {
        const affectedDates = new Set<string>()
        let mergeFailed = false
        this.syncsTakenIn += 1

        for (const key of pendingMonthKeys) {
          try {
            const result = await dayStateService.mergeExternalChange?.(key)
            if (result && Array.isArray(result.affectedDateKeys)) {
              for (const dateKey of result.affectedDateKeys) {
                affectedDates.add(dateKey)
              }
            }
          } catch (error) {
            mergeFailed = true
            console.warn('[TaskChuteView] mergeExternalChange failed for month', key, error)
          }
        }
        this.syncsTakenIn -= 1

        if (mergeFailed) {
          await this.reloadSyncedDay({
            runBoundaryCheck: false,
            clearDayStateCache: 'all',
          })
          return
        }

        for (const dateKey of affectedDates) {
          this.dayStateManager.clear(dateKey)
        }

        await this.reloadSyncedDay({
          runBoundaryCheck: false,
          clearDayStateCache: 'none',
        })
      })()
    }, 500) // 500ms debounce
  }

  private isPathWithinDirectory(path: string, directoryPath: string): boolean {
    const normalizedDirectoryPath = directoryPath.replace(/\/+$/, '')
    if (!normalizedDirectoryPath) {
      return false
    }
    return path === normalizedDirectoryPath || path.startsWith(`${normalizedDirectoryPath}/`)
  }

  /**
   * Build reminder schedules from loaded task instances.
   * Called after loadTasks to populate the reminder system with today's schedules.
   * Only builds schedules when viewing today's date to avoid scheduling
   * reminders from past/future dates to fire today.
   */
  private buildReminderSchedules(): void {
    const reminderManager = this.plugin.reminderManager
    if (!reminderManager) {
      return
    }

    // Only build schedules when viewing today's date
    const viewingDate = this.getCurrentDateString()
    const todayDate = this.getActualTodayString()
    if (viewingDate !== todayDate) {
      return
    }
    // The manager forgets what is not named here. A list that broke off names too little.
    if (this.listReading.hasFailed) return

    // Prepare task data for reminder system
    const tasksForReminder = this.taskInstances
      .map((inst) => {
        const normalized = normalizeReminderTime(inst.task.reminder_time)
        const isDuplicate = inst.isDuplicate === true || this.isDuplicateInstance(inst)
        const duplicateEntry = isDuplicate
          ? this.findDuplicateEntryForDate(inst, viewingDate)
          : undefined
        return {
          filePath: inst.task.path,
          ...(isDuplicate && inst.instanceId ? { instanceId: inst.instanceId } : {}),
          ...(isDuplicate ? { inheritsBaseReminder: duplicateEntry?.reminderTime === undefined } : {}),
          row: inst,
          task: {
            name: inst.task.name || inst.task.displayTitle || 'Task',
            scheduledTime: inst.task.scheduledTime || '',
            ...(normalized ? { reminder_time: normalized } : {}),
            isRoutine: inst.task.isRoutine,
          },
        }
      })

    const unread = [...this.listReading.unreadNotes()].map(([path, { frontmatter }]) => ({
      filePath: path,
      task: {
        name: path.replace(/^.*\//u, '').replace(/\.md$/u, ''),
        scheduledTime: getScheduledTime(frontmatter) || '',
        reminder_time: normalizeReminderTime(frontmatter?.reminder_time) ?? undefined,
        isRoutine: frontmatter?.isRoutine === true,
      },
    }))
    reminderManager.buildTodaySchedules([...tasksForReminder, ...unread])
  }

  /**
   * Get the actual today's date as YYYY-MM-DD string.
   * Unlike getCurrentDateString(), this always returns today regardless of navigation.
   */
  private getActualTodayString(): string {
    const now = new Date()
    const y = now.getFullYear()
    const m = (now.getMonth() + 1).toString().padStart(2, '0')
    const d = now.getDate().toString().padStart(2, '0')
    return `${y}-${m}-${d}`
  }

  public async restoreDeletedTask(
    entry: DeletedInstance,
    dateKey?: string,
  ): Promise<boolean> {
    const targetDate = dateKey ?? this.getCurrentDateString()
    const exact = Boolean(
      entry.deletionType === 'temporary' && entry.path && entry.taskId && entry.instanceId &&
      this.taskMutationService.hasDetachedSibling(entry.path),
    )
    await this.ensureDayStateForDate(targetDate)
    if (exact && entry.path && this.removedBase(entry.path, targetDate)?.taskId !== entry.taskId) return false
    const now = Date.now()
    const matchesTarget = (candidate: DeletedInstance) =>
      exact
        ? candidate.path === entry.path &&
          candidate.taskId === entry.taskId &&
          candidate.instanceId === entry.instanceId &&
          candidate.deletionType === 'temporary' &&
          (isDeletedEntry(candidate) || isLegacyDeletionEntry(candidate))
        : candidate.deletionType === entry.deletionType && this.isSameDeletedEntry(candidate, entry)
    const restoreDeletedEntries = (entries: DeletedInstance[]) => {
      let matched = false
      const updated = entries.map((candidate) => {
        if (!matchesTarget(candidate)) return candidate
        matched = true
        const deletedAt = getEffectiveDeletedAt(candidate)
        const minRestoredAt = deletedAt > 0 ? deletedAt + 1 : now
        return {
          ...candidate,
          restoredAt: Math.max(candidate.restoredAt ?? 0, now, minRestoredAt),
        }
      })
      return { updated, matched }
    }
    const restoreHiddenEntries = (hiddenEntries: DayState['hiddenRoutines']) => {
      let hiddenChanged = false
      const restoredHidden = hiddenEntries.map((h) => {
        if (!h || typeof h === 'string') return h
        // 同じパスのパスレベル非表示エントリを復元
        if (h.path === entry.path && !h.instanceId) {
          const hHiddenAt = h.hiddenAt ?? 0
          const hPrevRestoredAt = h.restoredAt ?? 0
          const hMinRestoredAt = hHiddenAt > 0 ? hHiddenAt + 1 : now
          const hRestoredAt = Math.max(hPrevRestoredAt, now, hMinRestoredAt)
          if (hRestoredAt !== hPrevRestoredAt) {
            hiddenChanged = true
            return { ...h, restoredAt: hRestoredAt }
          }
        }
        return h
      })
      return { restoredHidden, hiddenChanged }
    }

    // Set restoredAt instead of removing the entry (for sync propagation)
    if (typeof this.dayStateManager.mutateSnapshot === 'function') {
      let matched = false
      try {
        await this.dayStateManager.mutateSnapshot(targetDate, (state) => {
          const result = restoreDeletedEntries([...(state.deletedInstances ?? [])])
          if (!result.matched) return
          matched = true
          state.deletedInstances = result.updated
          if (!exact && entry.path) {
            const { restoredHidden, hiddenChanged } = restoreHiddenEntries([...(state.hiddenRoutines ?? [])])
            if (hiddenChanged) state.hiddenRoutines = restoredHidden
          }
        })
      } catch (error) {
        this.invalidateDayStateCache(targetDate)
        throw error
      }
      if (!matched) return false
    } else {
      const result = restoreDeletedEntries([...this.dayStateManager.getDeleted(targetDate)])
      if (!result.matched) {
        return false
      }
      this.dayStateManager.setDeleted(result.updated, targetDate)
      // hiddenRoutines のパスレベルエントリも同時に復元する
      // deleteRoutineTask() は hiddenRoutines と deletedInstances の両方に記録するが、
      // 復元時に hiddenRoutines を戻さないと isVisibleInstance() がブロックする
      if (!exact && entry.path) {
        const { restoredHidden, hiddenChanged } = restoreHiddenEntries([...(this.dayStateManager.getHidden(targetDate) ?? [])])
        if (hiddenChanged) {
          this.dayStateManager.setHidden(restoredHidden, targetDate)
        }
      }
      await this.persistDayState(targetDate)
    }
    const title = this.resolveDeletedTaskTitle(entry)
    if (typeof this.plugin._log === "function") {
      this.plugin._log("info", "Deleted task restored", {
        taskId: entry.taskId,
        path: entry.path,
        date: targetDate,
      })
    }
    new Notice(
      this.tv("notices.deletedTaskRestored", 'Restored "{title}" for {date}.', {
        title,
        date: targetDate,
      }),
    )
    await this.reloadTasksAndRestore({ runBoundaryCheck: false })
    return true
  }

  public generateInstanceId(task: TaskData, dateStr: string): string {
    // Generate a unique ID for this task instance
    return `${task.path}_${dateStr}_${Date.now()}_${Math.random()
      .toString(36)
      .slice(2, 11)}`
  }

  public isDuplicateInstance(inst: TaskInstance): boolean {
    return this.taskMutationService.isDuplicatedTask(inst)
  }

  public updateDateLabel(_element: Element): void {
    this.taskHeaderController.refreshDateLabel()
  }

  // ===========================================
  // Task Rendering Methods
  // ===========================================

  /** The chats of the tasks on the list. */
  chatScope(): ChatScope {
    const paths = new Set(this.taskInstances.map(({ task }) => task.path))
    const { currentDate } = this
    const title =
      currentDate.toDateString() === new Date().toDateString()
        ? t("aiChat.screenToday", "Today's tasks")
        : t("aiChat.screenDay", "Tasks of {date}", { date: `${currentDate.getMonth() + 1}/${currentDate.getDate()}` })
    return { title, has: ({ task }) => task !== undefined && paths.has(task) }
  }

  renderTaskList(): void {
    if (this.initialWatch) {
      this.initialWatch.needsRender = !this.initialWatch.active()
      if (this.initialWatch.needsRender) return
    }
    chatScreenChanged(this.app)
    this.drawnDate = this.getCurrentDateString()
    // Rebuilding replaces the comment inputs; keep the one being typed in.
    preserveCommentFocus(this.taskListElement?.closest<HTMLElement>(".taskchute-view-root"), () => {
      this.taskListRenderer.render()
      this.commentsController?.renderDay()
    })
  }

  private mountComments(root: HTMLElement, taskListArea: HTMLElement): void {
    this.commentsController = new CommentsController({
      app: this.app,
      tv: (key, fallback, vars) => this.tv(key, fallback, vars),
      store: this.dayStateManager,
      beginCommentEdit: (dateKey) => {
        const folder = this.dayStateManager.folderOf(dateKey)
        return (original, text) => this.dayStateManager.saveCommentEdit(dateKey, folder, original, text)
      },
      getDateKey: () => this.getCurrentDateString(),
      isViewingToday: () => {
        const today = new Date()
        return (
          today.getFullYear() === this.currentDate.getFullYear() &&
          today.getMonth() === this.currentDate.getMonth() &&
          today.getDate() === this.currentDate.getDate()
        )
      },
      getRoot: () => root,
      getDayLabel: () => {
        const date = this.currentDate
        const localeCode = getCurrentLocale() === "ja" ? "ja-JP" : "en-US"
        return `${date.getMonth() + 1}/${date.getDate()} ${date.toLocaleDateString(localeCode, { weekday: "short" })}`
      },
      rerender: () => this.renderTaskList(),
      getInstanceTitle: (instanceId) => {
        const inst = this.taskInstances.find((candidate) => candidate.instanceId === instanceId)
        return inst ? this.getInstanceDisplayTitle(inst) : ""
      },
      getCommandTargetInstanceId: () => this.getCommentTargetInstanceId(),
      getRunningInstanceIds: () => this.getRunningCommentInstanceIds(),
      settled: () => this.taskReloadCoordinator.settled(),
      isBeforeTimers: () => this.beforeTimers,
      isDayCommentsEnabled: () => this.plugin.settings.dayCommentsEnabled === true,
      isRowCommentsEnabled: () => this.plugin.settings.rowCommentsEnabled === true,
      editCompletionComment: (inst) => {
        void this.taskCompletionController.showTaskCompletionModal(inst)
      },
      // The same width the prototype switched at: a phone, or a pane that narrow.
      isNarrow: () => root.getBoundingClientRect().width <= COMMENTS_NARROW_WIDTH_PX,
      isPhone: () => Platform.isPhone,
      getCommentInstance: (id) => this.taskInstances.find(inst => inst.instanceId === id),
      onRunningCommentChanged: (change, instance) => this.syncRunningCommentToProject(change, instance),
      registerCleanup: (cleanup) => this.registerManagedDisposer(cleanup),
    })
    this.commentsController.mountDay(taskListArea)
    this.registerManagedDisposer(this.dayStateManager.watchComments((key) => {
      if (key === this.getCurrentDateString()) {
        preserveCommentFocus(root, () => this.commentsController?.renderDay())
      }
    }))
  }

  private async syncRunningCommentToProject(change: RunningCommentChange, instance?: TaskInstance): Promise<void> {
    const instanceId = change.comment.instanceId
    if (!instanceId) return
    const inst = instance ?? this.taskInstances.find((candidate) => candidate.instanceId === instanceId)
    if (!inst || inst.instanceId !== instanceId) return
    try {
      const syncService = new ProjectNoteSyncService(this.app, this.plugin.pathManager)
      await syncService.syncRunningTaskComment(inst, change)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      new Notice(
        this.tv("project.noteSyncFailed", "Failed to update project note: {message}", {
          message,
        }),
      )
    }
  }

  /** For "leave a comment": the selected running task, else the one started last. */
  private getCommentTargetInstanceId(): string | null {
    const selected = this.taskSelectionController.getSelectedInstance()
    if (selected && canCommentWhileRunning(selected)) return selected.instanceId
    const running = this.taskInstances.filter(canCommentWhileRunning)
    running.sort((a, b) => (b.startTime?.getTime() ?? 0) - (a.startTime?.getTime() ?? 0))
    return running[0]?.instanceId ?? null
  }

  /** Running human tasks, the one started last first (LEV-415). */
  private getRunningCommentInstanceIds(): string[] {
    return this.taskInstances
      .filter(canCommentWhileRunning)
      .sort((a, b) => (b.startTime?.getTime() ?? 0) - (a.startTime?.getTime() ?? 0))
      .map((inst) => inst.instanceId)
  }

  /** The "leave a comment" command. */
  public leaveComment(): void {
    this.commentsController?.leaveComment()
  }

  /** The "leave a comment on the running task" command (LEV-415). */
  public leaveRunningComment(): void {
    this.commentsController?.leaveRunningComment()
  }

  private isRecipeFeatureEnabled(): boolean {
    return this.plugin.settings.recipeFeatureEnabled === true
  }

  // ===========================================
  // Missing Method Placeholders
  // ===========================================

  /**
   * Starting a goal or project session's task (LEV-607), from its row, its
   * menu or anywhere else, reopens its last conversation, which starts the
   * task's timer itself, and shows it in the pane; its note holds only the
   * session's name, so it never runs as an ordinary AI task. True when the
   * task is one.
   */
  private reopenSessionTask(inst: TaskInstance): boolean {
    const file = inst.task.file
    if (!(file instanceof TFile) || !isSessionTaskNote(inst.task.frontmatter)) return false
    void this.reopenSessionOf(file)
    return true
  }

  /** Opens the last conversation of a session's task again; false when it did not start. */
  private async reopenSessionOf(file: TFile): Promise<boolean> {
    try {
      const runId = await whileStarting(() => resumeSessionOfTask(this.plugin, file, VIEW_TYPE_TASKCHUTE))
      if (runId) void showAiChatRun(this.app, runId)
      return runId !== null
    } catch (error: unknown) {
      console.error('[TaskChuteView] Could not reopen the session of the task', error)
      return false
    }
  }

  private async duplicateAndStartInstance(inst: TaskInstance): Promise<void> {
    // ☑️ on a session's task reopens its conversation, which makes the row it needs.
    if (this.reopenSessionTask(inst)) return
    if (this.plugin.aiTaskManager && readAiTaskConfig(inst.task.frontmatter)) {
      const started = await whileStarting(() => this.startInstanceCore(inst, true))
      if (started) await this.runTaskActions(started)
      this.renderTaskList()
      return
    }
    const newInst = await this.duplicateInstance(inst, true)
    if (!newInst) return
    this.renderTaskList()
    await this.startInstance(newInst)
    this.renderTaskList()
  }

  private async duplicateInstance(
    inst: TaskInstance,
    returnOnly: boolean = false,
    slotKey?: string,
    options: Omit<DuplicateInstanceOptions, 'returnInstance' | 'slotKey'> = {},
  ): Promise<TaskInstance | void> {
    return this.taskMutationService.duplicateInstance(inst, {
      returnInstance: returnOnly,
      slotKey,
      ...options,
    })
  }

  private hasInstanceForPathToday(path: string): boolean {
    if (!path) return false
    return this.taskInstances.some((inst) => inst.task?.path === path)
  }

  private removedBase(path: string, date: string, deletedOnly = true): DeletedInstance | undefined {
    if (!this.taskMutationService.hasDetachedSibling(path)) return
    const base = baseInstanceId(path, date)
    const groups = new Map<
      string,
      {
        latestActive?: DeletedInstance
        latestRestored?: DeletedInstance
        maxDeletedAt: number
        maxRestoredAt: number
      }
    >()
    for (const entry of this.dayStateManager.getDeleted(date)) {
      if (
        entry.path !== path ||
        entry.deletionType !== 'temporary' ||
        !entry.instanceId?.startsWith(base) ||
        !/^2*$/.test(entry.instanceId.slice(base.length)) ||
        !entry.taskId ||
        !belongs(this.app, path, entry.taskId)
      ) {
        continue
      }
      const key = `${entry.taskId}\0${entry.instanceId}`
      const group = groups.get(key) ?? { maxDeletedAt: 0, maxRestoredAt: 0 }
      const deletedAt = getEffectiveDeletedAt(entry)
      const restoredAt = entry.restoredAt ?? 0
      group.maxDeletedAt = Math.max(group.maxDeletedAt, deletedAt)
      group.maxRestoredAt = Math.max(group.maxRestoredAt, restoredAt)
      if (isDeletedEntry(entry) || isLegacyDeletionEntry(entry)) {
        if (!group.latestActive || deletedAt >= getEffectiveDeletedAt(group.latestActive)) {
          group.latestActive = entry
        }
      } else if (deletedAt > 0 && (!group.latestRestored || restoredAt >= (group.latestRestored.restoredAt ?? 0))) {
        group.latestRestored = entry
      }
      groups.set(key, group)
    }
    const matches: DeletedInstance[] = []
    for (const group of groups.values()) {
      if (deletedOnly) {
        if (group.latestActive) matches.push(group.latestActive)
      } else if (
        !group.latestActive &&
        group.latestRestored &&
        group.maxDeletedAt > 0 &&
        group.maxRestoredAt > group.maxDeletedAt
      ) {
        matches.push(group.latestRestored)
      }
    }
    return matches.length === 1 ? matches[0] : undefined
  }

  private async duplicateInstanceForPath(
    path: string,
    options?: Omit<DuplicateInstanceOptions, 'returnInstance' | 'slotKey'>,
    selected?: () => TFile | undefined,
  ): Promise<CreatedTaskTarget | null> {
    if (!path) return null
    const split = this.taskMutationService.hasDetachedSibling(path)
    const existing = this.taskInstances.find((inst) => inst.task?.path === path &&
      (!split || (inst.task.file && inst.task.file === this.app.vault.getAbstractFileByPath(path) &&
        rowBelongs(this.plugin, inst))))
    if (split && !existing) {
      if (selected && !selected()) throw new Error("Cannot add the selected note")
      const date = this.getCurrentDateString()
      await this.ensureDayStateForDate(date)
      const entry = this.removedBase(path, date)
      const scheduled = Boolean(options?.scheduledTime || options?.reminderTime)
      if (!entry && !scheduled) {
        const restored = this.removedBase(path, date, false)
        if (restored?.instanceId) {
          await this.reloadTasksAndRestore({ runBoundaryCheck: false })
          if (this.taskInstances.some((inst) => inst.instanceId === restored.instanceId &&
              inst.task.file && inst.task.file === this.app.vault.getAbstractFileByPath(path) &&
              rowBelongs(this.plugin, inst))) {
            new Notice(
              this.tv("notices.deletedTaskRestored", 'Restored "{title}" for {date}.', {
                title: this.resolveDeletedTaskTitle(restored),
                date,
              }),
            )
            return { path, instanceId: restored.instanceId }
          }
        }
      }
      // Only a confirmed selection can add the current note beside an unowned completion.
      const file = selected?.()
      const base = baseInstanceId(path, date)
      const past = date < this.formatDateKey(new Date())
      const folder = this.plugin.pathManager.peekGroupFolderPath?.("log")
      if ((!entry || scheduled) && file && folder && (entry || this.taskInstances.some(row => row.state === "done" &&
          !row.task.file && row.task.path === path && unverifiedRun(this.app, row.task.taskId) &&
          (row.instanceId === base || (past && occupiesPastBase(row.instanceId, date, !!row.isDuplicate)))))) {
        const metadata = await readTaskFrontmatter(this.app, file)
        const task = taskDataFromNote(this, file, metadata, true)
        const current = () => selected?.() === file && file.path === path && !!task.taskId &&
          this.plugin.pathManager.peekGroupFolderPath?.("log") === folder &&
          extractTaskIdFromFrontmatter(this.app.metadataCache.getFileCache(file)?.frontmatter) === task.taskId &&
          belongs(this.app, path, task.taskId)
        if ((entry ? task.taskId === entry.taskId : past || !task.isRoutine) && current()) {
          const copy = await this.duplicateInstance({ task, date, instanceId: "", state: "idle", slotKey: "none" },
            true, undefined, { ...options, current })
          if (copy) return { path, instanceId: copy.instanceId }
        }
        throw new Error("Cannot add the selected note")
      }
      if (!entry || scheduled || !await this.restoreDeletedTask(entry, date)) {
        throw new Error('Cannot safely reuse detached task')
      }
      return { path, instanceId: entry.instanceId }
    }
    if (!existing) return null
    const slotKey = options?.scheduledTime ? undefined : 'none'
    const duplicated = await this.duplicateInstance(existing, true, slotKey, options)
    if (!duplicated) return null
    return {
      path: duplicated.task.path,
      instanceId: duplicated.instanceId,
    }
  }

  private async openGoogleCalendarExportForCreatedTask(target: CreatedTaskTarget): Promise<void> {
    if (this.plugin.settings.googleCalendar?.enabled !== true) {
      new Notice(
        this.tv(
          "calendar.export.disabled",
          "Enable Google Calendar integration in settings",
        ),
      )
      return
    }

    const created = this.findCreatedTaskForCalendarExport(target)
    if (!created) {
      console.warn("[TaskChuteView] Created task was not found for calendar export", target)
      return
    }
    try {
      const settings = this.plugin.settings.googleCalendar ?? {}
      const event = await this.googleCalendarService.buildEventFromTask(
        created,
        settings,
        {
          viewDate: this.getViewDate(),
          defaultDurationMinutes: settings.defaultDurationMinutes ?? 60,
        },
      )
      const url = this.googleCalendarService.buildEventUrl(event)
      this.googleCalendarService.open(url)
      new Notice(this.tv("calendar.export.opened", "Opened Google Calendar in your browser"))
    } catch (error) {
      console.error("[TaskChuteView] Failed to open calendar export for created task", error)
      new Notice(
        this.tv(
          "calendar.export.cannotOpen",
          "Cannot create preview. Check start time and duration.",
        ),
      )
    }
  }

  private findCreatedTaskForCalendarExport(target: CreatedTaskTarget): TaskInstance | null {
    if (target.instanceId) {
      const byInstanceId = this.taskInstances.find((inst) => inst.instanceId === target.instanceId)
      if (byInstanceId) {
        return byInstanceId
      }
    }
    const matchingPath = this.taskInstances.filter((inst) => inst.task?.path === target.path)
    if (matchingPath.length === 0) {
      return null
    }
    return matchingPath.reduce((latest, candidate) => {
      const latestMillis = latest.createdMillis ?? 0
      const candidateMillis = candidate.createdMillis ?? 0
      return candidateMillis >= latestMillis ? candidate : latest
    }, matchingPath[0])
  }

  private invalidateDayStateCache(dateKey: string): void {
    try {
      this.dayStateManager.clear(dateKey)
    } catch (error) {
      console.warn('[TaskChuteView] Failed to invalidate day state cache', error)
    }
  }

  private async removeDuplicateInstanceFromCurrentDate(inst: TaskInstance): Promise<void> {
    try {
      await this.ensureDayStateForCurrentDate()
      const dayState = this.getCurrentDayState()
      const duplicates = Array.isArray(dayState.duplicatedInstances)
        ? dayState.duplicatedInstances
        : []
      if (!duplicates.length) {
        return
      }
      const dateKey = this.getCurrentDateString()
      const instanceId = inst.instanceId
      const taskPath = typeof inst.task?.path === 'string' ? inst.task.path : undefined
      const removedEntries: typeof duplicates = []
      const filtered = duplicates.filter((entry) => {
        if (!entry) return true
        if (instanceId && entry.instanceId === instanceId) {
          removedEntries.push(entry)
          return false
        }
        if (!instanceId && taskPath && entry.originalPath === taskPath) {
          removedEntries.push(entry)
          return false
        }
        return true
      })
      if (filtered.length !== duplicates.length) {
        dayState.duplicatedInstances = filtered
        const deletedEntries = Array.isArray(dayState.deletedInstances)
          ? [...dayState.deletedInstances]
          : []
        const now = Date.now()
        const resolvedTaskId = inst.task?.taskId
        const deletedKey = instanceId ?? taskPath
        const hasActiveDeletion = deletedEntries.some((entry) => {
          if (!entry || entry.deletionType !== 'temporary') return false
          if (instanceId && entry.instanceId === instanceId) {
            return isDeletedEntry(entry)
          }
          if (!instanceId && taskPath && entry.path === taskPath) {
            return isDeletedEntry(entry)
          }
          return false
        })
        if (!hasActiveDeletion && deletedKey) {
          const removed = removedEntries[0]
          deletedEntries.push({
            instanceId: removed?.instanceId ?? instanceId,
            path: removed?.originalPath ?? taskPath,
            deletionType: 'temporary',
            timestamp: now,
            deletedAt: now,
            taskId: resolvedTaskId,
          })
        }
        dayState.deletedInstances = deletedEntries
        await this.persistDayState(dateKey)
      }
    } catch (error) {
      console.warn('[TaskChuteView] Failed to remove duplicate entry for moved task', error)
      throw error
    }
  }

  private async hideRoutineInstanceForDate(inst: TaskInstance, dateKey: string): Promise<void> {
    try {
      const path = typeof inst.task?.path === 'string' ? inst.task.path : undefined
      const taskId = inst.task?.taskId
      if (!path && !taskId) {
        return
      }
      await this.ensureDayStateForDate(dateKey)
      const dayState = this.dayStateManager.getStateFor(dateKey)
      const deletedEntries = Array.isArray(dayState.deletedInstances)
        ? [...dayState.deletedInstances]
        : []

      const alreadyHidden = deletedEntries.some((entry) => {
        if (!entry) return false
        if (entry.deletionType !== 'permanent') {
          return false
        }
        const matches = (taskId && entry.taskId === taskId) || (!taskId && path && entry.path === path)
        if (!matches) {
          return false
        }
        if (isDeletedEntry(entry)) {
          return true
        }
        return isLegacyDeletionEntry(entry)
      })
      if (alreadyHidden) {
        return
      }

      const now = Date.now()
      deletedEntries.push({
        path,
        deletionType: 'permanent',
        timestamp: now,
        deletedAt: now,
        taskId,
      })
      this.dayStateManager.setDeleted(deletedEntries, dateKey)
      await this.persistDayState(dateKey)
    } catch (error) {
      console.warn('[TaskChuteView] Failed to hide routine instance for current date', error)
      throw error
    }
  }

  /**
   * Move a duplicate instance to a different date by adding it to the target date's dayState.
   * This does NOT modify the original task file's frontmatter.
   */
  private async moveDuplicateInstanceToDate(
    inst: TaskInstance,
    dateStr: string,
  ): Promise<void> {
    try {
      if (
        inst.state === 'running' &&
        dateStr === this.getCurrentDateString()
      ) {
        return
      }
      // Ensure dayState for target date exists
      await this.ensureDayStateForDate(dateStr)
      const targetDayState = this.dayStateManager.getStateFor(dateStr)
      const sourceEntry = this.findDuplicateEntryForDate(inst, this.getCurrentDateString())
      const scheduleOverrides = this.getDuplicateScheduleOverrides(inst, sourceEntry)

      // Create a new duplicate entry for the target date
      const newEntry: DayState['duplicatedInstances'][number] = {
        // A live AI run and running-task.json own the current instanceId.
        // Preserve it while the duplicate moves so the target row restores
        // to the same timer/run generation; idle duplicates may keep using a
        // freshly generated date-scoped identity.
        instanceId:
          inst.state === 'running' && inst.instanceId
            ? inst.instanceId
            : this.generateInstanceId(inst.task, dateStr),
        originalPath: inst.task.path,
        slotKey: inst.slotKey ?? 'none',
        originalSlotKey: inst.originalSlotKey ?? inst.slotKey ?? 'none',
        timestamp: Date.now(),
        createdMillis: Date.now(),
        originalTaskId: inst.task.taskId,
        ...scheduleOverrides,
      }

      // Add to target date's duplicatedInstances
      if (!Array.isArray(targetDayState.duplicatedInstances)) {
        targetDayState.duplicatedInstances = []
      }
      targetDayState.duplicatedInstances.push(newEntry)

      // Persist the target date's dayState
      await this.persistDayState(dateStr)
    } catch (error) {
      console.warn('[TaskChuteView] Failed to move duplicate instance to date', error)
      throw error
    }
  }

  private findDuplicateEntryForDate(
    inst: TaskInstance,
    dateKey: string,
  ): DayState['duplicatedInstances'][number] | undefined {
    const state = this.dayStateManager.getStateFor(dateKey)
    const entries = Array.isArray(state.duplicatedInstances)
      ? state.duplicatedInstances
      : []
    const instanceId = inst.instanceId
    const taskPath = typeof inst.task?.path === 'string' ? inst.task.path : undefined

    return entries.find((entry) => {
      if (!entry) return false
      if (instanceId && entry.instanceId === instanceId) {
        return true
      }
      return !instanceId && !!taskPath && entry.originalPath === taskPath
    })
  }

  private getDuplicateScheduleOverrides(
    inst: TaskInstance,
    sourceEntry?: DayState['duplicatedInstances'][number],
  ): { scheduledTime?: string | null; reminderTime?: string | null } {
    const overrides: { scheduledTime?: string | null; reminderTime?: string | null } = {}

    if (sourceEntry?.scheduledTime !== undefined) {
      overrides.scheduledTime = sourceEntry.scheduledTime
    } else if (!sourceEntry && typeof inst.task?.scheduledTime === 'string' && inst.task.scheduledTime.length > 0) {
      overrides.scheduledTime = inst.task.scheduledTime
    }

    if (sourceEntry?.reminderTime !== undefined) {
      overrides.reminderTime = sourceEntry.reminderTime
    } else if (!sourceEntry) {
      const normalized = normalizeReminderTime(inst.task?.reminder_time)
      if (normalized !== undefined) {
        overrides.reminderTime = normalized
      }
    }

    return overrides
  }

  private async moveNonRoutineSlotOverrideToDate(
    inst: TaskInstance,
    dateStr: string,
  ): Promise<void> {
    try {
      if (!inst?.task || inst.task.isRoutine === true) {
        return
      }
      const sourceDateKey = this.getCurrentDateString()
      if (!sourceDateKey || sourceDateKey === dateStr) {
        return
      }

      const taskPath = typeof inst.task.path === 'string' && !ambiguousSlot(this.app, inst.task.path) &&
        !keepPathSlot(this.app, inst.task.taskId) ? inst.task.path : ''
      const taskId = typeof inst.task.taskId === 'string' && inst.task.taskId.trim().length > 0
        ? inst.task.taskId
        : undefined
      const overrideKey = taskId ?? taskPath
      if (!overrideKey) {
        return
      }

      await this.ensureDayStateForDate(sourceDateKey)
      const sourceState = this.dayStateManager.getStateFor(sourceDateKey)
      const sourceSlot = sourceState.slotOverrides[overrideKey]
        ?? (taskId && taskPath ? sourceState.slotOverrides[taskPath] : undefined)
      if (typeof sourceSlot !== 'string') {
        return
      }

      const updatedAt = Date.now()
      delete sourceState.slotOverrides[overrideKey]
      if (taskId && taskPath && overrideKey !== taskPath) {
        delete sourceState.slotOverrides[taskPath]
      }
      if (!sourceState.slotOverridesMeta) {
        sourceState.slotOverridesMeta = {}
      }
      sourceState.slotOverridesMeta[overrideKey] = { slotKey: sourceSlot, updatedAt }
      if (taskId && taskPath && overrideKey !== taskPath) {
        sourceState.slotOverridesMeta[taskPath] = { slotKey: sourceSlot, updatedAt }
      }

      await this.ensureDayStateForDate(dateStr)
      const targetState = this.dayStateManager.getStateFor(dateStr)
      targetState.slotOverrides[overrideKey] = sourceSlot
      if (taskId && taskPath && overrideKey !== taskPath) {
        delete targetState.slotOverrides[taskPath]
      }
      if (!targetState.slotOverridesMeta) {
        targetState.slotOverridesMeta = {}
      }
      targetState.slotOverridesMeta[overrideKey] = { slotKey: sourceSlot, updatedAt }
      if (taskId && taskPath && overrideKey !== taskPath) {
        delete targetState.slotOverridesMeta[taskPath]
      }

      await this.persistDayState(sourceDateKey)
      await this.persistDayState(dateStr)
    } catch (error) {
      console.warn('[TaskChuteView] Failed to move non-routine slot override to date', error)
      throw error
    }
  }

  private async moveDuplicateEntryToDate(
    inst: TaskInstance,
    fromDateKey: string,
    toDateKey: string,
  ): Promise<boolean> {
    if (!inst || fromDateKey === toDateKey) {
      return false
    }
    const instanceId = inst.instanceId
    const taskPath = typeof inst.task?.path === 'string' ? inst.task.path : undefined

    await this.ensureDayStateForDate(fromDateKey)
    const sourceState = this.dayStateManager.getStateFor(fromDateKey)
    const sourceEntries = Array.isArray(sourceState.duplicatedInstances)
      ? sourceState.duplicatedInstances
      : []
    const sourceIndex = sourceEntries.findIndex((entry) => {
      if (!entry) return false
      if (instanceId && entry.instanceId === instanceId) {
        return true
      }
      if (!instanceId && taskPath && entry.originalPath === taskPath) {
        return true
      }
      return false
    })
    if (sourceIndex < 0) {
      return false
    }

    const [sourceEntry] = sourceEntries.splice(sourceIndex, 1)
    sourceState.duplicatedInstances = sourceEntries
    const sourceDeleted = Array.isArray(sourceState.deletedInstances)
      ? [...sourceState.deletedInstances]
      : []
    const sourceInstanceId = sourceEntry.instanceId ?? instanceId
    const sourcePath = sourceEntry.originalPath ?? taskPath
    const hasActiveDeletion = sourceDeleted.some((entry) => {
      if (!entry || entry.deletionType !== 'temporary') return false
      if (sourceInstanceId && entry.instanceId === sourceInstanceId) {
        return isDeletedEntry(entry)
      }
      if (!sourceInstanceId && sourcePath && entry.path === sourcePath) {
        return isDeletedEntry(entry)
      }
      return false
    })
    if ((sourceInstanceId || sourcePath) && !hasActiveDeletion) {
      const now = Date.now()
      sourceDeleted.push({
        instanceId: sourceInstanceId,
        path: sourcePath,
        deletionType: 'temporary',
        timestamp: now,
        deletedAt: now,
        taskId: sourceEntry.originalTaskId ?? inst.task?.taskId,
      })
      sourceState.deletedInstances = sourceDeleted
    }
    await this.persistDayState(fromDateKey)

    const resolvedInstanceId = sourceEntry.instanceId ?? instanceId
    const resolvedPath = sourceEntry.originalPath ?? taskPath
    if (!resolvedInstanceId || !resolvedPath) {
      return true
    }

    await this.ensureDayStateForDate(toDateKey)
    const targetState = this.dayStateManager.getStateFor(toDateKey)
    if (!Array.isArray(targetState.duplicatedInstances)) {
      targetState.duplicatedInstances = []
    }
    const alreadyExists = targetState.duplicatedInstances.some(
      (entry) => entry?.instanceId === resolvedInstanceId,
    )
    if (alreadyExists) {
      return true
    }

    const now = Date.now()
    const scheduleOverrides = this.getDuplicateScheduleOverrides(inst, sourceEntry)
    targetState.duplicatedInstances.push({
      instanceId: resolvedInstanceId,
      originalPath: resolvedPath,
      slotKey: inst.slotKey ?? sourceEntry.slotKey ?? 'none',
      originalSlotKey: inst.originalSlotKey ?? sourceEntry.originalSlotKey ?? inst.slotKey ?? 'none',
      timestamp: sourceEntry.timestamp ?? now,
      createdMillis: sourceEntry.createdMillis ?? now,
      originalTaskId: sourceEntry.originalTaskId ?? inst.task?.taskId,
      ...scheduleOverrides,
    })
    await this.persistDayState(toDateKey)
    return true
  }

  private async clearTaskDeletionForDate(inst: TaskInstance, dateKey: string): Promise<void> {
    try {
      const taskPath = typeof inst.task?.path === 'string' ? inst.task.path : undefined
      const taskId = inst.task?.taskId
      const instanceId = inst.instanceId
      if (!taskPath && !taskId && !instanceId) {
        return
      }

      await this.ensureDayStateForDate(dateKey)
      const dayState = this.dayStateManager.getStateFor(dateKey)
      const deletedEntries = Array.isArray(dayState.deletedInstances)
        ? dayState.deletedInstances
        : []
      const now = Date.now()
      let changed = false
      const updated = deletedEntries.reduce<DeletedInstance[]>((acc, entry) => {
        if (!entry) {
          changed = true
          return acc
        }

        let shouldRestore = false
        if (instanceId && entry.instanceId === instanceId) {
          shouldRestore = true
        }
        if (!shouldRestore && entry.deletionType === 'permanent') {
          if (taskId && entry.taskId === taskId) {
            shouldRestore = true
          } else if (taskPath && entry.path === taskPath) {
            shouldRestore = true
          }
        }

        if (shouldRestore) {
          const prevRestoredAt = entry.restoredAt ?? 0
          const deletedAt = getEffectiveDeletedAt(entry)
          const minRestoredAt = deletedAt > 0 ? deletedAt + 1 : now
          const nextRestoredAt = Math.max(prevRestoredAt, now, minRestoredAt)
          if (nextRestoredAt !== prevRestoredAt) {
            changed = true
            acc.push({
              ...entry,
              restoredAt: nextRestoredAt,
            })
            return acc
          }
        }

        acc.push(entry)
        return acc
      }, [])

      if (changed) {
        dayState.deletedInstances = updated
        await this.persistDayState(dateKey)
      }
    } catch (error) {
      console.warn('[TaskChuteView] Failed to clear task deletion for date', error)
    }
  }

  public calculateSimpleOrder(
    targetIndex: number,
    sameTasks: TaskInstance[],
  ): number {
    return this.taskOrderManager.calculateSimpleOrder(targetIndex, sameTasks)
  }

  // Mirrors RoutineController's parameter rather than narrowing it to TaskData:
  // this is a pass-through, and the navigation hosts hand it routine shapes
  // whose `file` may be absent. TaskData still satisfies RoutineTaskShape, so
  // the task-list callers are unaffected.
  public showRoutineEditModal(task: RoutineTaskShape, button?: HTMLElement, row?: TaskInstance): void {
    this.routineController.showRoutineEditModal(task, button, row)
  }

  private async toggleRoutine(
    row: TaskInstance,
    button?: HTMLElement,
  ): Promise<void> {
    await this.routineController.toggleRoutine(row.task, button, row)
  }

  // ===========================================
  // Task State Management Methods
  // ===========================================

  async startInstance(inst: TaskInstance): Promise<void> {
    if (isDetachedTimer(inst)) {
      if (inst.state !== 'idle' || !this.isDisplayedTimer(inst)) return
      const today = this.formatDateKey(new Date())
      if (inst.date === today || (inst.date && inst.date < today && isNewDetachedCopy(inst) && this.isDuplicateInstance(inst))) {
        await this.taskExecutionService.startInstance(inst)
      }
      return
    }
    if (this.reopenSessionTask(inst)) return
    // A start mirrored from a linked AI routine (AiTaskLinkSync) is not the
    // user's own start, so it does not run the task's actions (LEV-338).
    const isMirroredStart = this.aiTaskLinkSync.isSyncing(inst)
    const startedInstance = await whileStarting(() => this.startInstanceCore(inst, false, isMirroredStart))
    if (startedInstance && !isMirroredStart) {
      await this.runTaskActions(startedInstance)
    }
  }

  /**
   * Runs a user-started task's `task_actions` (LEV-338), after the start and
   * its `obsidian_sync` link have both happened. Nothing here can undo the
   * start.
   */
  private async runTaskActions(inst: TaskInstance): Promise<void> {
    const actions = readTaskActions(inst.task.frontmatter)
    if (actions.length === 0) return
    await this.taskActionRunner.run(actions)
  }

  /**
   * Starts the AI task with this taskId as today's run, the way a ⚡
   * `run_ai_task` action does (a task from another day moves to today
   * first). The goal tree's "AI ▾ → Advance" on a task uses it.
   */
  async startAiTaskById(taskId: string): Promise<void> {
    await this.taskActionRunner.run([{ type: 'run_ai_task', taskId }])
  }

  private isPickedTaskCurrent(file: TFile, path: string, taskId: string, choice: AiLaunchChoice): boolean {
    if (file.path !== path || this.app.vault.getAbstractFileByPath(path) !== file || choice.referencesCurrent?.() === false) return false
    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter
    return extractTaskIdFromFrontmatter(fm) === taskId && !!readAiTaskConfig(fm)
      && this.isAiTaskFeatureEnabled() && getEnabledAiHosts(this.plugin.settings).includes(choice.host)
  }

  /** File-bound entry point. Older views can only resolve the first matching ID. */
  async startPickedAiTask(file: TFile, path: string, taskId: string, choice: AiLaunchChoice): Promise<AiTaskStartOutcome> {
    const manager = this.plugin.aiTaskManager
    if (!canUsePickedLaunch(manager)) return 'not-started'
    const current = () => this.plugin.aiTaskManager === manager && this.isPickedTaskCurrent(file, path, taskId, choice)
      && checkPickedEffort(choice, manager)
    const sessionId = isSessionChoice(choice) ? choice.session.resumeSessionId : undefined
    const runs = this.plugin.aiTaskManager?.getRuns() ?? []
    const cutOff = runs.find((record) =>
      record.status === 'interrupted' && record.taskPath === path && record.host === choice.host &&
      (sessionId === undefined ? record.id === choice.cutOffRunId : record.sessionId === sessionId) && !isTimerTakenOver(record, runs))
    const own = cutOff && await this.timerOfRun(cutOff)
    if (!own) return this.aiTaskStarter.start(taskId, choice, { file, path, current })
    // Obsidian closing left this timer without its AI. A timer of another day comes without its note.
    const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter ?? {}
    const row = { ...own, task: { ...own.task, file, frontmatter } }
    const preflight = await this.prepareAiRunForInstance(row, manager, 'automatic', choice, {
      current, dateRevision: { mtime: file.stat?.mtime },
    })
    // ■ may have been pressed meanwhile.
    if (preflight.kind !== 'ready' || !await this.isTimerSaved(row)) return 'not-started'
    const record = await this.startAiRunWithManager(row, manager, { show: true, recoveringTimer: true }, preflight.prepared)
    if (record) record.replyEndedAt ??= cutOff.replyEndedAt
    if (record && cutOff.linkedInstanceId) manager.linkTimer?.(record.id, cutOff.linkedInstanceId)
    return record ? 'started' : 'not-started'
  }

  /**
   * `start-ai` of obsidian://taskchute (LEV-459): startAiTaskById, telling
   * the caller what happened. A taskId no AI task has throws
   * TaskActionTargetNotFoundError.
   */
  async startAiTaskForRequest(taskId: string): Promise<AiTaskStartOutcome> {
    return this.aiTaskStarter.start(taskId)
  }

  /**
   * `stop-timer` of obsidian://taskchute (LEV-459): ■ on every running timer
   * of the note, the rows this view shows and the timers of another day.
   * With `endedAt` (a session whose AI CLI ended then, LEV-607), only the
   * timers started by then, stopped at it. With `only`, that one timer.
   */
  async stopTaskTimersForRequest(taskPath: string, endedAt?: Date, only?: OnlyTimer): Promise<void> {
    const startedBy = (start: number | undefined) =>
      endedAt === undefined || (start !== undefined && start <= endedAt.getTime())
    // Freeze both sets before the first stop. A later start during a log
    // write is outside this request, even if it reuses the same id.
    const onScreen = this.taskInstances.filter(
      inst => inst.state === 'running' && inst.task?.path === taskPath && !isDetachedTimer(inst) &&
        rowBelongs(this.plugin, inst) && startedBy(inst.startTime?.getTime()),
    ).map(inst => ({
      inst, date: inst.date ?? this.getCurrentDateString(), id: inst.instanceId, start: inst.startTime?.getTime(),
    }))
    const pending = new Set(await timersOfNotes(this.plugin, (await this.runningTasksService.loadAll()).filter(record =>
      record.taskPath === taskPath && startedBy(Date.parse(record.startTime)) &&
      (!only || (record.date === only.timer.date && record.instanceId === only.timer.instanceId &&
        record.startTime === only.timer.startTime)),
    )))
    const stop = async (inst: TaskInstance): Promise<void> => {
      if (only && !only.atWork()) return
      // One failing must not leave the note's other timers running.
      // `only` stops its own AI: the coupling of ■ goes by the note.
      const stopped = !only && endedAt === undefined ? this.stopInstance(inst) : this.stopInstanceFor('cli-ended', inst, endedAt)
      await stopped.catch((error: unknown) => {
        console.error('[TaskChuteView] Failed to stop a timer for an outside request', error)
      })
      if (inst.state === 'done') only?.stopped()
    }
    for (const { inst, date, id, start } of onScreen) {
      if (inst.state !== 'running' || inst.instanceId !== id || inst.task.path !== taskPath ||
        (inst.date ?? this.getCurrentDateString()) !== date || inst.startTime?.getTime() !== start) continue
      const saved = [...pending].find(record => record.date === date && record.instanceId === id)
      if (saved) {
        if (saved.taskId && saved.taskId !== inst.task.taskId) continue
        const savedStart = Date.parse(saved.startTime)
        if (!Number.isFinite(savedStart)) continue
        if (savedStart !== start) inst.startTime = new Date(savedStart)
      }
      if (only && !saved) continue
      const match = saved ?? [...pending].find(record =>
        record.date === date && !record.instanceId && Date.parse(record.startTime) === start,
      )
      if (match) pending.delete(match)
      await stop(inst)
    }
    for (const record of pending) await stop(await this.createRunningInstanceFromRecord(record))
    // A row that still shows another note's timer under this name is left running.
    if (!only && !endedAt && this.taskInstances.some(inst => inst.state === 'running' &&
      inst.task?.path === taskPath && !isDetachedTimer(inst) && !rowBelongs(this.plugin, inst))) {
      new Notice(this.tv('notices.taskStopFailed', 'Failed to stop task'))
      await this.reloadTasksAndRestore({ runBoundaryCheck: true })
    }
  }

  /**
   * Starts, stops, resets or completes the note's task as its row here would,
   * for a screen other than today's list (LEV-424). This view must be on today.
   */
  async changeTaskTimerForRequest(file: TFile, change: TaskTimerChange): Promise<TaskTimerChangeOutcome> {
    return this.requestedTaskChange.apply(file, change)
  }

  private createRequestedTaskChange(): RequestedTaskChange {
    return new RequestedTaskChange({
      getRows: () => this.taskInstances.filter(row => !isDetachedTimer(row) &&
        rowBelongs(this.plugin, row)),
      // A paused routine can still be done once by hand.
      loadCandidate: (file) =>
        loadTaskCandidateForDate(this, file, this.getCurrentDateString(), { paused: true }),
      dropCandidate: (candidate) => this.dropTaskCandidate(candidate),
      moveCandidateToToday: async (candidate) => {
        await this.moveTaskActionCandidateToDay(candidate)
      },
      addExtraRow: async (candidate) =>
        (await this.duplicateInstance(candidate, true, undefined, { suppressNotice: true })) ?? null,
      canStart: async (row) => {
        const manager = this.plugin.aiTaskManager
        return !manager || (await this.prepareAiRunForInstance(row, manager, 'manual')).kind !== 'failed'
      },
      start: (row) => this.startInstance(row),
      hasComment: (row) => this.taskCompletionController.hasCommentData(row),
      resume: (row) => this.taskTimeController.resumeDone(row),
      complete: async (row, start, stop) => {
        await this.taskTimeController.completeWithTimes(row, start, stop)
        await this.taskExecutionService.afterCompleted(row)
      },
      reset: (row) => this.taskTimeController.resetTaskToIdle(row, { quiet: true }),
      remember: (row) => this.rememberRun(row),
      restoreFinished: async (run, file) => {
        if (!run.entry) return false
        await this.executionLogService.restoreEntry({ ...run.entry, taskPath: file.path }, run.startTime)
        await this.reloadTasksAndRestore({ runBoundaryCheck: false, queueIfInProgress: true })
        return this.taskInstances.some((inst) => inst.instanceId === run.instanceId && inst.state === 'done')
      },
      restoreTimer: async (row, run) => {
        // What was written while it ran is kept by this id.
        row.instanceId = run.instanceId
        await this.taskTimeController.restoreTimer(row, run.startTime)
      },
      stopTimers: (taskPath) => this.stopTaskTimersForRequest(taskPath),
      loadTimersOffList: async (taskPath) => {
        const today = this.getCurrentDateString()
        const onList = new Set(this.taskInstances.map((inst) => inst.instanceId))
        const records = await timersOfNotes(this.plugin, (await this.runningTasksService.loadAll()).filter(
          (record) =>
            record.taskPath === taskPath &&
            record.date !== today &&
            !(record.instanceId && onList.has(record.instanceId)),
        ))
        return Promise.all(records.map((record) => this.createRunningInstanceFromRecord(record)))
      },
      resetTimerOffList: async (timer) => {
        // Saving this day's rows does not touch the timers of another day.
        await this.runningTasksService.deleteByInstanceOrPathStrict({
          instanceId: timer.instanceId,
          taskPath: timer.task.path,
          legacyPathFallback: true,
        })
        return this.taskTimeController.resetTaskToIdle(timer, { quiet: true })
      },
      isSession: (file) => isSessionTaskNote(this.app.metadataCache.getFileCache(file)?.frontmatter),
      reopenSession: (file) => this.reopenSessionOf(file),
    })
  }

  private async rememberRun(row: TaskInstance): Promise<UndoneRun | null> {
    const { instanceId, startTime, state } = row
    // A stopped AI does not go on, and the other row of a linked pair goes back with this one.
    if (!startTime || this.aiTaskLinkSync.partnerOf(row)) return null
    if (state === 'running') {
      const note = row.task.file instanceof TFile ? this.app.metadataCache.getFileCache(row.task.file)?.frontmatter : undefined
      return readAiTaskConfig(note ?? {}) || isSessionTaskNote(note) ? null : { instanceId, startTime, entry: null }
    }
    const entry = await this.executionLogService.loggedEntry(instanceId, startTime).catch(() => null)
    return entry ? { instanceId, startTime, entry } : null
  }

  private dropTaskCandidate(candidate: TaskInstance): void {
    this.linkedAiTaskCandidates = this.linkedAiTaskCandidates.filter((inst) => inst !== candidate)
  }

  /** Whether a row of this note runs on screen here (LEV-459 `stop-timer` stops it in this view). */
  hasRunningTimerOnScreen(taskPath: string): boolean {
    return this.taskInstances.some(
      (inst) => inst.state === 'running' && inst.task?.path === taskPath && !isDetachedTimer(inst),
    )
  }

  /** The display title of the task with this taskId (LEV-338 ⚡ tooltip). */
  private resolveTaskTitleById(taskId: string): string | undefined {
    const task = [
      ...this.taskInstances.map((inst) => inst.task),
      ...this.linkedAiTaskCandidates.map((inst) => inst.task),
      ...this.tasks,
    ].find((candidate) => candidate.taskId === taskId)
    if (task) return task.displayTitle ?? task.name
    const file = findTaskFileByTaskId(
      this.app,
      peekTaskFolder(this.plugin.pathManager) ?? undefined,
      taskId,
    )
    return file?.basename
  }

  /** The task menu's "⚡ Actions" dialog (LEV-338). */
  private showTaskActionsModal(inst: TaskInstance): void {
    const file = inst.task.file
    if (!file || this.app.vault.getAbstractFileByPath(file.path) !== file) {
      new Notice(this.tv('notices.taskFileMissing', 'Task file not found'))
      return
    }
    new TaskActionsModal({
      app: this.app,
      file,
      checkNote: fields => {
        if (timerNoteReplaced(inst, this.plugin.pathManager, 'settings')) throw new TaskNoteChanged()
        requireTaskNote(this.app, inst.task, fields, inst, file)
      },
      taskTitle: inst.task.displayTitle ?? inst.task.name,
      aiAvailability: evaluateAiTaskAvailability(this.plugin),
      taskFolderPath: peekTaskFolder(this.plugin.pathManager) ?? undefined,
      proUpgrade: shouldOfferProUpgrade(this.plugin)
        ? { app: this.app, pluginId: this.plugin.manifest.id }
        : null,
      onSaved: () => this.reloadTasksAndRestore(),
    }).openWithFocus()
  }

  private async writeTaskDate(
    file: TFile, id: string | null | undefined, dateKey: string, current?: () => boolean,
  ): Promise<number | undefined> {
    const version = file.stat?.mtime
    await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
      if (current && (file.stat?.mtime !== version || !current() || extractTaskIdFromFrontmatter(frontmatter) !== id)) {
        throw new Error('The selected task changed before the date could be saved')
      }
      frontmatter.target_date = dateKey
    })
    return file.stat?.mtime
  }

  /** Gives a non-routine task from another day today's date (LEV-338). */
  private async moveTaskActionCandidateToDay(candidate: TaskInstance, current?: () => boolean): Promise<number | undefined> {
    const file = candidate.task.file
    if (!(file instanceof TFile)) return undefined
    const dateKey = this.getCurrentDateString()
    const id = candidate.task.taskId ?? extractTaskIdFromFrontmatter(candidate.task.frontmatter)
    const timers = await this.runningTasksService.loadAll()
    const written = await this.writeTaskDate(file, id, dateKey, current)
    if (current && !current()) return written
    candidate.task.frontmatter = { ...candidate.task.frontmatter, target_date: dateKey }
    this.linkedAiTaskCandidates = this.linkedAiTaskCandidates.filter(
      (inst) => inst !== candidate,
    )
    if (!this.tasks.includes(candidate.task)) this.tasks.push(candidate.task)
    this.runningTasksService.giveFreeIds([candidate], this.taskInstances, timers)
    this.taskInstances.push(candidate)
    this.renderTaskList()
    return written
  }

  /** ☑️ can use a reloaded completion, but never a different run of the same note. */
  private remeasurementSource(inst: TaskInstance, manager: AiTaskManager | undefined) {
    const { instanceId, date, task: { file, path, taskId } } = inst
    return () => {
      if (!instanceId || this.isClosingOrClosed || date !== this.getCurrentDateString() ||
        this.plugin.aiTaskManager !== manager) return undefined
      const rows = this.taskInstances.filter((row) => row.instanceId === instanceId)
      const [row] = rows
      if (rows.length !== 1 || row.state !== 'done' || row.date !== date ||
        row.task.path !== path || row.task.taskId !== taskId || row.task.file !== file) return undefined
      return row
    }
  }

  /** Resolves the running instance the start produced, or null when it did not start. */
  private async startInstanceCore(
    inst: TaskInstance,
    remeasure = false,
    isMirroredStart = false,
  ): Promise<TaskInstance | null> {
    // Capture the board row before the first await. A menu can outlive its row.
    const matchesHumanRow = inst.date && !readAiTaskConfig(inst.task.frontmatter) ? this.isSameBoardRow(inst) : undefined
    const findHumanRow = matchesHumanRow
      ? () => [...this.taskInstances, ...this.linkedAiTaskCandidates].find(matchesHumanRow)
      : undefined
    const initialState = inst.state
    const initialStart = startSecond(inst)
    if (findHumanRow) {
      if (initialState === 'running') return null
      let current = findHumanRow()
      // The loader clears the array while the old buttons are still visible.
      // Only the completed reload can confirm that this row has disappeared.
      if (!current && this.beforeTimers && inst.task.file &&
        this.app.vault.getAbstractFileByPath(inst.task.file.path) === inst.task.file &&
        !this.taskInstances.some(row => row.instanceId === inst.instanceId)) {
        current = inst
      }
      if (!current || current.state !== initialState || startSecond(current) !== initialStart ||
        current.date !== this.getCurrentDateString() || this.isClosingOrClosed ||
        isDetachedTimer(current) || readAiTaskConfig(current.task.frontmatter)) {
        new Notice(this.tv('notices.taskStartFailed', 'Failed to start task'))
        return null
      }
      inst = current
    }
    let startGeneration = remeasure ? undefined : this.beginAiStartAttempt(inst)
    const manager = this.plugin.aiTaskManager
    const source = remeasure ? this.remeasurementSource(inst, manager) : undefined
    const preflight = manager && !findHumanRow
      ? await this.prepareAiRunForInstance(inst, manager, 'manual', undefined, source && { current: () => !!source() })
      : { kind: 'not-needed' as const }
    if (source) {
      await this.taskReloadCoordinator.settled()
      const done = source()
      if (!done) return null
      inst = done
    }
    // A broken/missing recipe must fail closed before timer persistence.
    if (preflight.kind === 'failed') {
      if (remeasure && !preflight.blockedByPastChat) await this.duplicateInstance(inst, true)
      return null
    }
    let reservation: AiTaskStartReservation | undefined
    if (preflight.kind === 'ready' && manager) {
      try {
        reservation = this.reservePreparedAiRun(manager, preflight.prepared, remeasure ? undefined : inst)
      } catch (error) {
        if (remeasure) await this.duplicateInstance(inst, true)
        this.notifyAiRunError(error)
        return null
      }
    }

    let activeStart: ActiveHumanStart | undefined
    try {
      // ☑️ commits the copy only after the last chat check. Once visible, it could
      // already have been edited or started elsewhere, so it is never rolled back.
      if (remeasure) {
        if (preflight.kind === 'ready' && preflight.beforeTimer?.() === false) return null
        const copy = await this.duplicateInstance(inst, true)
        if (!copy || copy.state !== 'idle' || this.aiStartGenerations.has(copy)) return null
        inst = copy
        startGeneration = this.beginAiStartAttempt(copy)
      }
      // A stop or a newer play action that happened during preflight wins.
      const row = manager && readAiTaskConfig(inst.task.frontmatter) ? await this.currentRowForAiStart(inst) : inst
      if (!row || startGeneration === undefined || !this.isCurrentAiStartAttempt(inst, startGeneration)) return null
      if (row !== inst) {
        inst = row
        startGeneration = this.beginAiStartAttempt(row)
      }
      const originalWasKnownToView =
        this.taskInstances.includes(inst) ||
        this.linkedAiTaskCandidates.includes(inst)

      const snapshot: TimerStartSnapshot = {
        state: inst.state,
        startTime: inst.startTime,
        stopTime: inst.stopTime,
        slotKey: inst.slotKey,
        originalSlotKey: inst.originalSlotKey,
        currentInstance: this.currentInstance,
      }
      if (!remeasure && preflight.kind === 'ready' && preflight.beforeTimer?.() === false) return null
      let message: string | undefined
      const sameDay = findHumanRow && inst.date === this.formatDateKey(new Date())
      const start = findHumanRow
        ? this.taskExecutionService.startInstance(inst, undefined, text => { message = text })
        : this.taskExecutionService.startInstance(inst)
      if (sameDay && matchesHumanRow) {
        snapshot.dispatchedTimer = timerKey(inst)
        activeStart = {
          matchesRow: row => row === inst || matchesHumanRow(row),
          dispatchedTimer: snapshot.dispatchedTimer,
          cancelled: false,
        }
        ;(this.activeHumanStarts ??= new Set()).add(activeStart)
      }
      // Fire the coupled AI run only when the human start actually happened
      // (the service resolves false on refusals like the future-date guard).
      if (!await start) return null

      let startedInstance: TaskInstance | undefined
      if (findHumanRow && sameDay && activeStart) {
        // A reload can read the timers before this write lands. Read it back
        // once on the same idle row, without starting or saving a second time.
        const ready = await this.waitForRows(async () => {
          const displayed = findHumanRow()
          if (!activeStart?.cancelled && displayed?.state === initialState && startSecond(displayed) === initialStart &&
            inst.state === 'running' && timerKey(inst) === activeStart?.dispatchedTimer) {
            await this.reloadTasksAndRestore()
          }
        })
        snapshot.dispatchedTimer = activeStart.dispatchedTimer
        const current = findHumanRow()
        // A new row has no generation until somebody presses play or stop on it.
        if (activeStart.cancelled || !this.isCurrentAiStartAttempt(inst, startGeneration) ||
          (current && current !== inst && this.aiStartGenerations.has(current))) return null
        const boardLoaded = ready && !this.beforeTimers && !this.isClosingOrClosed &&
          this.getCurrentDateString() === inst.date &&
          (this.boardDate === undefined || this.boardDate === inst.date)
        // A slow or failed read, a closed view, or another day's list cannot invalidate an already confirmed write.
        if (!boardLoaded || activeStart.movedRow) {
          startedInstance = [current, activeStart.movedRow, inst].find(
            (candidate): candidate is TaskInstance =>
              candidate?.state === 'running' && timerKey(candidate) === snapshot.dispatchedTimer,
          )
        } else if (current?.state === 'running' && timerKey(current) === snapshot.dispatchedTimer) {
          startedInstance = current
        } else if (current?.state === 'running' && activeStart.edit?.replaced.includes(timerKey(current))) {
          // The list read the timers before the edit was saved.
          current.startTime = activeStart.edit.row.startTime
          current.slotKey = activeStart.edit.row.slotKey
          this.renderTaskList()
          startedInstance = current
        } else if (
          current?.state === initialState &&
          startSecond(current) === initialStart &&
          inst.state === 'running' &&
          timerKey(inst) === snapshot.dispatchedTimer
        ) {
          const persisted = await this.runningTasksService
            .findByInstanceOrPathStrict({ instanceId: inst.instanceId })
            .catch(() => 'unreadable' as const)
          snapshot.dispatchedTimer = activeStart.dispatchedTimer
          if (activeStart.cancelled || (current !== inst && this.aiStartGenerations.has(current))) return null
          if (
            persisted === 'unreadable' ||
            (persisted &&
              JSON.stringify([persisted.date, persisted.instanceId, Date.parse(persisted.startTime)]) ===
                snapshot.dispatchedTimer)
          ) {
            current.state = 'running'
            current.startTime = inst.startTime
            current.stopTime = undefined
            current.slotKey = inst.slotKey
            current.originalSlotKey = inst.originalSlotKey
            this.setCurrentInstance(current)
            this.startGlobalTimer()
            this.restartTimerService()
            this.renderTaskList()
            startedInstance = current
          }
        }
      } else {
        startedInstance = this.resolveCurrentAiStartInstance(inst, originalWasKnownToView)
      }
      if (
        !this.isCurrentAiStartAttempt(inst, startGeneration) ||
        !startedInstance
      ) {
        const rollbackTarget =
          startedInstance ?? (inst.state === 'running' ? inst : undefined)
        if (rollbackTarget?.state === 'running') {
          await this.rollbackAiTimerStart(rollbackTarget, snapshot)
        }
        if (findHumanRow) new Notice(this.tv('notices.taskStartFailed', 'Failed to start task'))
        return null
      }

      if (message) new Notice(message)
      if (preflight.kind === 'ready' && manager) {
        if (this.plugin.aiTaskManager !== manager) {
          await this.rollbackAiTimerStart(startedInstance, snapshot)
          return null
        }
        snapshot.dispatchedTimer = timerKey(startedInstance)
        const record = await this.startAiRunWithManager(
          startedInstance,
          manager,
          { show: true },
          preflight.prepared,
          reservation,
        )
        if (!record) {
          await this.rollbackAiTimerStart(startedInstance, snapshot)
          return null
        }
        const startedInstanceWasKnownToView =
          this.taskInstances.includes(startedInstance) ||
          this.linkedAiTaskCandidates.includes(startedInstance)
        startedInstance = this.resolveCurrentAiStartInstance(
          startedInstance,
          startedInstanceWasKnownToView,
          record,
        )
        if (
          this.plugin.aiTaskManager !== manager ||
          !this.isCurrentAiStartAttempt(inst, startGeneration) ||
          !startedInstance
        ) {
          // The old manager may already have spawned while settings reload
          // replaced it, or stop may have won startPreparedRun's async edge.
          manager.requestStopForTask(inst.task.path)
          const rollbackTarget =
            startedInstance ?? (inst.state === 'running' ? inst : undefined)
          if (rollbackTarget?.state === 'running') {
            await this.rollbackAiTimerStart(rollbackTarget, snapshot)
          }
          return null
        }
      } else {
        this.maybeStartAiRunForInstance(startedInstance)
      }
      if (!isMirroredStart) {
        await this.aiTaskObsidianLinkCoordinator.handleSourceStarted(
          startedInstance,
        )
      }
      await this.aiTaskLinkSync.afterStarted(startedInstance)
      return startedInstance
    } finally {
      if (activeStart) this.activeHumanStarts?.delete(activeStart)
      if (manager) {
        this.releasePreparedAiRunReservation(manager, reservation)
      }
    }
  }

  private isDisplayedTimer(inst: TaskInstance): boolean {
    return !this.isClosingOrClosed && this.taskInstances.includes(inst) && inst.date === this.getCurrentDateString()
  }

  private async stopDisplayedRow(inst: TaskInstance, stopTime?: Date): Promise<void> {
    if (!isDetachedTimer(inst)) return this.stopInstance(inst, stopTime)
    // This stop belongs to the displayed timer only, including a manually entered end.
    await this.taskExecutionService.stopInstance(inst, stopTime, () => this.isDisplayedTimer(inst))
  }

  async stopInstance(inst: TaskInstance, stopTime?: Date): Promise<void> {
    await this.stopInstanceFor('user', inst, stopTime)
  }

  /**
   * 'cli-ended': the timer of a session whose AI CLI ended then
   * (LEV-607). That run is over; a run of the note now is the task started
   * again, and keeps going. Its linked tasks stop as on ■.
   */
  private async stopInstanceFor(
    cause: TimerStopCause | 'cli-ended',
    inst: TaskInstance,
    stopTime?: Date,
  ): Promise<void> {
    // Invalidate even when TaskExecutionService later reports a no-op: an
    // idle instance can still have an asynchronous AI preflight in progress.
    this.invalidateAiStartAttempt(inst)
    const stopAi = cause === 'cli-ended' ? undefined : this.captureAiStop(inst, cause)
    const stopped = await this.taskExecutionService.stopInstance(inst, stopTime)
    // Kill the coupled AI run only when the instance actually transitioned
    // running -> done (a no-op stop must not touch the AI run).
    if (stopped) {
      this.cancelActiveHumanStart(inst)
      const linkedCause = cause === 'cli-ended' ? 'user' : cause
      if (stopAi) await stopAi()
      await this.aiTaskObsidianLinkCoordinator.handleSourceStopped(inst, (target) =>
        this.stopLinkedAiTask(target, linkedCause),
      )
      // The title-based partner search is scoped to the displayed day.
      if (!inst.date || inst.date === this.getCurrentDateString()) {
        await this.aiTaskLinkSync.afterStopped(inst, (partner) =>
          this.stopInstanceFor(linkedCause, partner),
        )
      }
    } else if (cause === 'user' && inst.state === 'running' && this.taskInstances.includes(inst)) {
      // The row on screen may be stale: another view or device can have changed
      // its timer. An unreadable file would only take the row away.
      const readable = await this.runningTasksService.findByInstanceOrPathStrict({ instanceId: inst.instanceId })
        .then(() => true, () => false)
      // On a double click the first stop is still at work, or has marked the row by now.
      if (readable && inst.state === 'running' && !this.taskExecutionService.isStopping(inst)) {
        await this.reloadTasksAndRestore({ runBoundaryCheck: true })
      }
    }
    // A reload during the stop can read the log before this run is in it, and lists the task as not started.
    const ofShownDay = !inst.date || inst.date === this.getCurrentDateString()
    if (stopped && ofShownDay && !this.isClosingOrClosed && !this.taskInstances.includes(inst)) {
      await this.taskReloadCoordinator.reloadTasksAndRestore({
        runBoundaryCheck: false, clearDayStateCache: 'none', queueIfInProgress: true,
      })
    }
    const viewDate = this.getViewDate()
    const today = new Date()
    const isTodayView =
      viewDate.getFullYear() === today.getFullYear() &&
      viewDate.getMonth() === today.getMonth() &&
      viewDate.getDate() === today.getDate()
    if (isTodayView && this.hasRunningInstances()) {
      this.timerService?.restart()
    }
  }

  public async handleCrossDayStart(payload: CrossDayStartPayload): Promise<void> {
    const { today, todayKey, instance } = payload
    const previousDateKey = this.getCurrentDateString()
    const movedDuplicate = await this.moveDuplicateEntryToDate(instance, previousDateKey, todayKey)
    // 重複インスタンスは duplicatedInstances / deletedInstances で日跨ぎ移動する。
    // ベース routine のみ、前日を非表示化して二重表示を防ぐ。
    if (instance.task?.isRoutine && !movedDuplicate) {
      await this.hideRoutineInstanceForDate(instance, previousDateKey)
    }
    await this.clearTaskDeletionForDate(instance, todayKey)
    const next = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate(),
    )
    this.currentDate = next
    await this.reloadTasksAndRestore({ runBoundaryCheck: true })
    this.taskHeaderController.refreshDateLabel()
  }

  public calculateCrossDayDuration(startTime?: Date, stopTime?: Date): number {
    return calculateCrossDayDuration(startTime, stopTime)
  }

  // ===========================================
  // Running Task Persistence Methods
  // ===========================================

  async saveRunningTasksState(started?: TaskInstance, previous?: TaskInstance): Promise<void> {
    if (previous) {
      const board = previous.date ?? this.getCurrentDateString()
      const detached = isDetachedTimer(previous)
      if (detached && !this.isDisplayedTimer(previous)) {
        throw new Error('Timer row is no longer displayed')
      }
      if (previous.state === 'running') {
        if (started?.state === 'running') {
          const previousKey = timerKey({ ...previous, date: board })
          await this.runningTasksService.updateTimer(previous, board, {
            startTime: started.startTime?.toISOString(), slotKey: started.slotKey,
          })
          if (this.activeHumanStarts) {
            const nextKey = timerKey({ ...started, date: started.date ?? board })
            for (const active of this.activeHumanStarts) {
              if (active.dispatchedTimer === previousKey && active.matchesRow(previous)) {
                active.dispatchedTimer = nextKey
                active.edit = { row: started, replaced: [...active.edit?.replaced ?? [], previousKey] }
              }
            }
          }
          followThreadTimerEdit(this.plugin, previous, started)
        } else {
          const selector = timerSelector(previous, board)
          if (detached) selector.resetRow = previous
          if (!await this.removeRunningTaskRecord(selector)) throw new Error('Timer changed before reset')
          followThreadTimerEdit(this.plugin, previous)
        }
      } else if (started?.state === 'running') {
        if (detached) await this.runningTasksService.save([started], board, 'start', previous)
        else await this.runningTasksService.save([started], board, 'start')
      }
      return
    }
    try {
      const viewDateString = this.getCurrentDateString()
      if (started) {
        await this.runningTasksService.save([started], started.date ?? viewDateString, 'start')
        return
      }
      const runningInstances = this.taskInstances.filter(
        (inst) => inst.state === "running",
      )
      await this.runningTasksService.save(runningInstances, viewDateString)
    } catch (e) {
      // AI tasks can still start in memory when the existing list is malformed.
      if (started) {
        if (!(e instanceof InvalidRunningTasksDataError && readAiTaskConfig(started.task.frontmatter))) throw e
        this.runningTasksService.rememberUnsavedStart(started, this.getCurrentDateString())
      }
      console.error(
        this.tv(
          "notices.runningTaskSaveFailed",
          "[TaskChute] Failed to save running task:",
        ),
        e,
      )
    }
  }

  /** `onlyRead`: of a list still being read, the timers of the rows that are there. */
  async restoreRunningTaskState(onlyRead = false): Promise<void> {
    try {
      const dateKey = this.getCurrentDateString()
      const deletedInstances = this.dayStateManager.getDeleted(dateKey)
      const hiddenRoutines = this.dayStateManager.getHidden(dateKey)
      const deletedPaths = deletedInstances
        .filter(
          (inst) =>
            inst.deletionType === "permanent" &&
            (isDeletedEntry(inst) || isLegacyDeletionEntry(inst)),
        )
        .map((inst) => inst.path)
        .filter((path): path is string => typeof path === "string")

      const restoredInstances = await this.listReading.until(this.runningTasksService.restoreForDate({
        dateString: dateKey,
        instances: this.taskInstances,
        deletedPaths,
        hiddenRoutines,
        deletedInstances,
        findTaskByPath: (path) => this.tasks.find((task) => task.path === path),
        generateInstanceId: (task) => this.generateInstanceId(task, dateKey),
        leaveOut: onlyRead ? (record) => {
          const started = new Date(record.startTime)
          if (record.instanceId) this.unreadTimers.set(record.instanceId, started)
          else this.unreadTimers.set(record.taskPath, started)
        } : undefined,
      })).finally(() => {
        this.beforeTimers = false
      })

      // The detached timer or execution can take the base ID during restore.
      const removed = new Set(deletedInstances.filter(e =>
        e.deletionType === 'temporary' && e.taskId && isDeletedEntry(e)).map(e => e.instanceId))
      if (removed.size) {
        for (const row of [...this.taskInstances]) {
          if (!removed.has(row.instanceId) || row.state !== 'idle' || row.isDuplicate || row.task.isRoutine || !row.task.taskId ||
              !row.task.file || row.task.file !== this.app.vault.getAbstractFileByPath(row.task.path)) continue
          const entry = this.removedBase(row.task.path, dateKey)
          if (entry?.instanceId === row.instanceId && entry.taskId === row.task.taskId) {
            this.taskInstances.splice(this.taskInstances.indexOf(row), 1)
          }
        }
      }
      for (const timer of restoredInstances) {
        const path = timer.task.path
        if (!path || timer.task.taskId || !isDetachedTimer(timer)) continue
        const note = this.app.vault.getAbstractFileByPath(path)
        if (note instanceof TFile && this.app.metadataCache.getFileCache(note)?.frontmatter?.ai_task === true) {
          showLegacyTimerOnAiBoard(timer)
        }
        if (timer.instanceId !== baseInstanceId(path, dateKey)) continue
        const separate = this.taskInstances.find(row => row.state === 'idle' && !row.isDuplicate &&
          !row.task.isRoutine && row.task.path === path && row.instanceId === timer.instanceId + '2')
        if (separate) rememberSeparateRow(this.app, this.plugin.pathManager, separate)
      }
      const lastRestored =
        restoredInstances.length > 0
          ? restoredInstances[restoredInstances.length - 1]
          : undefined
      const activeInstance =
        lastRestored ??
        this.taskInstances.find((inst) => inst.state === "running") ??
        null

      this.setCurrentInstance(activeInstance)

      if (activeInstance) {
        this.startGlobalTimer()
        if (!onlyRead) this.renderTaskList()
      }
      if (this.isListWhole() && this.getCurrentDateString() === dateKey) {
        this.boardDate = dateKey
      }
    } catch (e) {
      this.boardDate = null
      if (e instanceof LoadAbandonedError) throw e
      console.error(
        this.tv(
          "notices.runningTaskRestoreFailed",
          "[TaskChute] Failed to restore running task:",
        ),
        e,
      )
    }
  }

  // saveTaskLog moved to ExecutionLogService

  /**
   * Remove an execution log entry for the given instance on the current view date
   * and recalculate the daily summary. This is used when a completed task is
   * reverted back to idle ("未実行に戻す").
   */
  private async removeTaskLogForInstanceOnCurrentDate(
    instanceId: string,
    taskId?: string,
    start?: Date,
  ): Promise<void> {
    try {
      if (!instanceId) return
      const dateStr = start ? this.formatDateKey(start) : this.getCurrentDateString()
      await this.removeTaskLogForInstanceOnDate(instanceId, dateStr, taskId)
    } catch (e) {
      console.error(
        "[TaskChute] removeTaskLogForInstanceOnCurrentDate failed:",
        e,
      )
    }
  }

  public async removeTaskLogForInstanceOnDate(
    instanceId: string,
    dateKey: string,
    taskId?: string,
    taskPath?: string,
  ): Promise<void> {
    const resolvedTaskId =
      taskId ??
      this.taskInstances.find((inst) => inst.instanceId === instanceId)?.task?.taskId ??
      this.currentInstance?.task?.taskId
    const resolvedPath =
      taskPath ??
      this.taskInstances.find((inst) => inst.instanceId === instanceId)?.task?.path ??
      this.currentInstance?.task?.path
    await this.executionLogService.removeTaskLogForInstanceOnDate(
      instanceId,
      dateKey,
      resolvedTaskId,
      resolvedPath,
    )
  }

  private async createRunningInstanceFromRecord(record: RunningTaskRecord): Promise<TaskInstance> {
    const task = taskFromRunningRecord(record)
    // Only the project belongs on this persisted timer. Importing the AI
    // routine's current linkage can stop a different day's human task.
    await refreshTaskProject(this, task)
    // The estimate it is finished with is the note's, as for a row on the list.
    const note = this.app.vault.getAbstractFileByPath(record.taskPath)
    const estimate = note instanceof TFile
      ? normalizeEstimate(this.app.metadataCache.getFileCache(note)?.frontmatter?.[ESTIMATE_FIELD])
      : null
    if (estimate !== null) task.frontmatter = { ...task.frontmatter, [ESTIMATE_FIELD]: estimate }
    const instanceId =
      record.instanceId ??
      this.generateInstanceId(task, record.date ?? this.getCurrentDateString())
    return {
      task,
      instanceId,
      state: "running",
      slotKey: record.slotKey ?? "none",
      originalSlotKey: record.originalSlotKey,
      startTime: record.startTime ? new Date(record.startTime) : undefined,
      date: record.date,
    }
  }

  public async persistCrossDayRunningTasks(
    todayKey: string,
    instance: TaskInstance,
  ): Promise<void> {
    await this.runningTasksService.save([instance], todayKey, 'start')
  }

  // ===========================================
  // Timer Management Methods
  // ===========================================

  public startGlobalTimer(): void {
    this.ensureTimerService()
    this.timerService?.start()
  }

  // ===========================================
  // Time Edit Modal (開始/終了時刻の編集)
  // ===========================================

  private showScheduledTimeEditModal(inst: TaskInstance): void {
    this.taskTimeController.showScheduledTimeEditModal(inst)
  }

  private showStartTimePopup(inst: TaskInstance, anchor: HTMLElement): void {
    this.taskTimeController.showStartTimePopup(inst, anchor)
  }

  private showStopTimePopup(inst: TaskInstance, anchor: HTMLElement): void {
    this.taskTimeController.showStopTimePopup(inst, anchor)
  }

  private showReminderSettingsModal(inst: TaskInstance): void {
    this.showReminderSettingsDialog(inst)
  }

  private showReminderSettingsDialog(inst: TaskInstance): void {
    const file = inst.task.file
    const currentTime = normalizeReminderTime(inst.task.reminder_time)
    const scheduledTime = inst.task.scheduledTime
    const defaultMinutesBefore = this.plugin.settings.defaultReminderMinutes ?? 5

    const modal = new ReminderSettingsModal(this.app, {
      currentTime: currentTime || undefined,
      scheduledTime: scheduledTime || undefined,
      defaultMinutesBefore,
      onSave: time => this.updateTaskReminderTime(inst, time, file),
      onClear: () => this.updateTaskReminderTime(inst, null, file),
    })
    modal.open()
  }

  private showRecipeSelectModal(inst: TaskInstance): void {
    if (!this.isRecipeFeatureEnabled()) return
    const recipePath = inst.task.recipePath
    if (recipePath && this.recipeService.hasRecipe(recipePath)) {
      // "Change or remove recipe": the same dialog as the recipe popover's ✏,
      // with "Remove recipe" at the bottom (LEV-345).
      const reload = () => this.reloadTasksAndRestore({ runBoundaryCheck: true })
      new RecipeManagerModal(this.app, this.plugin, {
        initialRecipePath: recipePath,
        onRecipesChanged: reload,
        unassignFromTask: { instance: inst, onUnassigned: reload },
      }).open()
      return
    }
    new RecipeSelectModal(this.app, {
      service: this.recipeService,
      instance: inst,
      onAssigned: () => this.reloadTasksAndRestore({ runBoundaryCheck: true }),
    }).open()
  }

  private showRecipeRunPopover(inst: TaskInstance, anchor: HTMLElement): void {
    if (!this.isRecipeFeatureEnabled()) return
    this.recipeNote = inst.task.file
    const logFolder = peekLogFolder(this.plugin.pathManager)
    this.recipeLogFolder = !logFolder || this.dayStateManager.isFolderHeld() ? undefined : logFolder
    void this.recipeRunPopover.show(inst, anchor)
  }

  private recipeProgressOf(file: TFile | null | undefined, key: string, dateKey: string) {
    const kept = this.dayStateManager.getRecipeProgress(dateKey)
    const pending = file && this.recipeService.progressWriter.pending(dateKey, file, key)
    const saved = pending ?? kept[lateKey(this.app, key, file)] ?? kept[key]
    if (saved || !file) return saved
    const pathKey = `task:${file.path}${key.slice(key.indexOf('::'))}`
    return lateKey(this.app, pathKey, file) === key ? kept[pathKey] : undefined
  }

  private async getRecipeProgressSummary(inst: TaskInstance): Promise<{ total: number; checked: number } | null> {
    if (!this.isRecipeFeatureEnabled()) return null
    const recipePath = inst.task.recipePath
    if (!recipePath) return null
    const recipe = await this.recipeService.loadRecipe(recipePath)
    const date = this.getCurrentDateString()
    const target = this.recipeService.progressTarget(inst, date, recipe.path, this.dayStateManager.getRecipeProgress(date))
    const progress = target.hold ? undefined : this.recipeProgressOf(inst.task.file, target.key, date)
    const validStepIds = new Set(recipe.steps.map((step) => step.id))
    const checked = (progress?.checkedStepIds ?? []).filter((stepId) => validStepIds.has(stepId)).length
    return {
      total: recipe.steps.length,
      checked,
    }
  }

  private async updateTaskScheduledTime(
    inst: TaskInstance,
    time: string | undefined,
  ): Promise<boolean> {
    await this.ensureDayStateForCurrentDate()
    const dateKey = this.getCurrentDateString()
    const duplicateEntry = this.findDuplicateEntryForDate(inst, dateKey)
    if (!duplicateEntry) {
      return false
    }

    this.detachTaskDataForDuplicateOverride(inst)
    duplicateEntry.scheduledTime = time ?? null
    duplicateEntry.changedAt = { ...duplicateEntry.changedAt, scheduledTime: Date.now() }
    this.applyScheduledTimeToInstance(inst, time)
    await this.persistDayState(dateKey)
    return true
  }

  private async updateTaskReminderTime(inst: TaskInstance, time: string | null, file = inst.task.file): Promise<void | 'unconfirmed'> {
    try {
      await this.ensureDayStateForCurrentDate()
      const dateKey = this.getCurrentDateString()
      const duplicateEntry = this.findDuplicateEntryForDate(inst, dateKey)
      const reminderInstanceId = duplicateEntry && inst.instanceId ? inst.instanceId : undefined

      if (duplicateEntry) {
        this.detachTaskDataForDuplicateOverride(inst)
        duplicateEntry.reminderTime = time
        duplicateEntry.changedAt = { ...duplicateEntry.changedAt, reminderTime: Date.now() }
        await this.persistDayState(dateKey)
      } else {
        if (!file) {
          new Notice(this.tv('notices.taskFileMissing', 'Task file not found'))
          return
        }

        if (this.app.vault.getAbstractFileByPath(file.path) !== file) throw new TaskNoteChanged()
        await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
          if (timerNoteReplaced(inst, this.plugin.pathManager, 'settings')) throw new TaskNoteChanged()
          requireTaskNote(this.app, inst.task, frontmatter, inst, file)
          if (time === null) {
            delete frontmatter.reminder_time
          } else {
            frontmatter.reminder_time = time
          }
        })
      }

      this.applyReminderTimeToInstance(inst, time)
      if (!duplicateEntry) {
        this.applyReminderTimeToInheritedDuplicateInstances(inst, time, dateKey)
      }

      // Update the reminder schedule only when viewing today
      // (editing reminders for other dates should not schedule them for today)
      const viewingDate = this.getCurrentDateString()
      const todayDate = this.getActualTodayString()
      if (viewingDate === todayDate) {
        this.plugin.reminderManager?.onTaskReminderTimeChanged(
          inst.task.path,
          time,
          inst.task.name || inst.task.displayTitle || 'Task',
          inst.task.scheduledTime || '',
          reminderInstanceId,
        )
      }

      // Re-render to show the reminder icon
      this.renderTaskList()

      const message = time === null
        ? this.tv('messages.reminderCleared', 'Reminder cleared')
        : this.tv('messages.reminderSet', 'Reminder set for {time}', { time })
      new Notice(message)
    } catch (error) {
      if (notifyNoteChanged(error)) return 'unconfirmed'
      console.error('[TaskChute] Failed to update reminder:', error)
      new Notice(this.tv('errors.reminderUpdateFailed', 'Failed to update reminder'))
      throw error
    }
  }

  private applyReminderTimeToInheritedDuplicateInstances(
    baseInst: TaskInstance,
    time: string | null,
    dateKey: string,
  ): void {
    const basePath = baseInst.task?.path
    if (!basePath) {
      return
    }

    for (const candidate of this.taskInstances) {
      if (candidate === baseInst || candidate.task?.path !== basePath) {
        continue
      }

      const duplicateEntry = this.findDuplicateEntryForDate(candidate, dateKey)
      if (!duplicateEntry || duplicateEntry.reminderTime !== undefined) {
        continue
      }

      this.applyReminderTimeToInstance(candidate, time)
    }
  }

  private detachTaskDataForDuplicateOverride(inst: TaskInstance): void {
    inst.task = {
      ...inst.task,
      frontmatter: {
        ...(inst.task.frontmatter ?? {}),
      },
    }
  }

  private applyScheduledTimeToInstance(
    inst: TaskInstance,
    time: string | undefined,
  ): void {
    if (time === undefined) {
      delete inst.task.scheduledTime
      if (inst.task.frontmatter) {
        delete inst.task.frontmatter.scheduled_time
        delete inst.task.frontmatter['開始時刻']
      }
      return
    }

    inst.task.scheduledTime = time
    if (!inst.task.frontmatter) {
      inst.task.frontmatter = {}
    }
    inst.task.frontmatter.scheduled_time = time
    delete inst.task.frontmatter['開始時刻']
  }

  private applyReminderTimeToInstance(inst: TaskInstance, time: string | null): void {
    if (time === null) {
      delete inst.task.reminder_time
      if (inst.task.frontmatter) {
        delete inst.task.frontmatter.reminder_time
      }
      return
    }

    inst.task.reminder_time = time
    if (!inst.task.frontmatter) {
      inst.task.frontmatter = {}
    }
    inst.task.frontmatter.reminder_time = time
  }

  private stopGlobalTimer(): void {}

  // ===========================================
  // Event Handler Methods
  // ===========================================

  private setupEventListeners(): void {
    this.taskKeyboardController.initialize()

    // File rename event listener
    const renameRef = this.app.vault.on("rename", async (file, oldPath) => {
      await this.handleFileRename(file, oldPath)
    })
    this.registerManagedEvent(renameRef)

    // State file modification/creation listener for cross-device sync support
    // When the state file is modified externally (e.g., via Obsidian Sync),
    // merge changes using OR-Set + Tombstone conflict resolution
    const handleExternalStateChange = (file: TAbstractFile) => {
      if (this.isClosingOrClosed) return
      if (!(file instanceof TFile)) return
      if (!file.path.endsWith("-state.json")) return

      // Check if this is our state file (under logDataPath)
      const logDataPath = this.plugin.pathManager.peekGroupFolderPath
        ? this.plugin.pathManager.peekGroupFolderPath("log")
        : this.plugin.pathManager.getLogDataPath()
      if (!logDataPath || !this.isPathWithinDirectory(file.path, logDataPath)) return

      const dayStateService = this.plugin.dayStateService as {
        consumeLocalStateWrite?: (path: string, content?: string, maxRecordedAt?: number) => boolean
        getMonthKeyFromPath?: (path: string) => string | null
        mergeExternalChange?: (monthKey: string) => Promise<{
          merged: unknown
          affectedDateKeys: string[]
        } | null>
      }
      const eventTimestamp = Date.now()

      // Read file content asynchronously for hash-based self-write detection
      void (async () => {
        let fileContent: string | undefined
        try {
          fileContent = await this.app.vault.read(file)
        } catch {
          // If read fails, treat as external change (safe side)
        }
        if (this.isClosingOrClosed) {
          return
        }
        if (dayStateService.consumeLocalStateWrite?.(file.path, fileContent, eventTimestamp)) {
          return
        }
        this.scheduleExternalStateChangeProcessing(file.path, dayStateService)
      })()
    }

    // Listen for both modify and create events
    // Obsidian Sync may delete and recreate files during sync
    const stateModifyRef = this.app.vault.on("modify", handleExternalStateChange)
    const stateCreateRef = this.app.vault.on("create", handleExternalStateChange)
    this.registerManagedEvent(stateModifyRef)
    this.registerManagedEvent(stateCreateRef)

    // Handle state file deletion (Obsidian Sync may delete files during sync)
    const handleStateFileDelete = (file: TAbstractFile) => {
      if (!(file instanceof TFile)) return
      if (!file.path.endsWith("-state.json")) return
      const logDataPath = this.plugin.pathManager.peekGroupFolderPath
        ? this.plugin.pathManager.peekGroupFolderPath("log")
        : this.plugin.pathManager.getLogDataPath()
      if (!logDataPath || !this.isPathWithinDirectory(file.path, logDataPath)) return

      if (this.dayStateManager.isBarrierActive()) {
        this.pendingReloadAfterBarrier = true
        this.pendingFullReloadAfterBarrier = true
        return
      }

      // State file deleted — clear cache for the affected month and reload
      this.dayStateManager.clear()
      void this.reloadTasksAndRestore({
        runBoundaryCheck: false,
        clearDayStateCache: 'all',
      })
    }

    // Handle state file rename
    const handleStateFileRename = (file: TAbstractFile, oldPath: string) => {
      if (!(file instanceof TFile)) return
      if (!oldPath.endsWith("-state.json") && !file.path.endsWith("-state.json")) return
      const logDataPath = this.plugin.pathManager.peekGroupFolderPath
        ? this.plugin.pathManager.peekGroupFolderPath("log")
        : this.plugin.pathManager.getLogDataPath()
      if (
        !logDataPath
        || (!this.isPathWithinDirectory(oldPath, logDataPath)
          && !this.isPathWithinDirectory(file.path, logDataPath))
      ) return

      if (this.dayStateManager.isBarrierActive()) {
        this.pendingReloadAfterBarrier = true
        this.pendingFullReloadAfterBarrier = true
        return
      }

      // State file renamed — clear all caches and reload
      this.dayStateManager.clear()
      void this.reloadTasksAndRestore({
        runBoundaryCheck: false,
        clearDayStateCache: 'all',
      })
    }

    const stateDeleteRef = this.app.vault.on("delete", handleStateFileDelete)
    const stateRenameRef = this.app.vault.on("rename", handleStateFileRename)
    this.registerManagedEvent(stateDeleteRef)
    this.registerManagedEvent(stateRenameRef)

    const noteWatcher = new TaskNoteWatcher({
      app: this.app,
      getTaskFolderPath: () =>
        this.plugin.pathManager.peekGroupFolderPath
          ? this.plugin.pathManager.peekGroupFolderPath("task")
          : this.plugin.pathManager.getTaskFolderPath(),
      getPendingTaskFolders: () => {
        const paths = this.plugin.pathManager
        if (paths.hasConflictingFolders?.('task')) return []
        const pair = paths.getCandidateFolderPaths?.('task')
        return pair ? [pair.singularPath, pair.pluralPath] : []
      },
      registerEvent: (ref) => this.registerManagedEvent(ref),
      isDragging: () => this.taskListRenderer.dragging,
      onTaskNotesChanged: () => {
        if (this.isClosingOrClosed) return
        // Notes say nothing about the day state, and clearing it here would drop
        // what this device holds before a synced state file is merged into it.
        void this.reloadTasksAndRestore({ runBoundaryCheck: true, clearDayStateCache: 'none' })
      },
    })
    noteWatcher.start()
    this.registerManagedDisposer(() => noteWatcher.stop())
    if (this.plugin.pathManager.onFolderChosen) {
      const unsubscribe = this.plugin.pathManager.onFolderChosen((kind) => {
        if (this.isClosingOrClosed || (kind !== "task" && kind !== "log")) return
        if (kind === "log") this.dayStateManager.forgetForChosenFolder()
        else this.dayStateManager.clear()
        void this.reloadTasksAndRestore({ runBoundaryCheck: true, clearDayStateCache: "all" })
      })
      this.registerManagedDisposer(unsubscribe)
    }
  }

  // ===========================================
  // TimerService integration
  // ===========================================

  private ensureTimerService(): void {
    if (this.timerService) return
    this.timerService = new TimerService({
      getRunningInstances: () =>
        this.taskInstances.filter((inst) => inst.state === "running"),
      onTick: (inst) => this.onTimerTick(inst),
      intervalMs: 1000,
    })
  }

  private onTimerTick(inst: TaskInstance): void {
    const selector = `[data-instance-id="${inst.instanceId}"] .task-timer-display`
    const container = this.getTaskListElement()
    const timerEl = container.querySelector(selector)
    if (timerEl?.instanceOf(HTMLElement)) {
      this.taskListRenderer.updateTimerDisplay(timerEl, inst)
    }
  }

  // ===========================================
  // Command Methods (for external commands)
  // ===========================================

  async duplicateSelectedTask(): Promise<void> {
    await this.taskSelectionController.duplicateSelectedTask()
  }

  deleteSelectedTask(): void {
    void this.taskSelectionController.deleteSelectedTask()
  }

  async resetSelectedTask(): Promise<void> {
    await this.taskSelectionController.resetSelectedTask()
  }

  private adjustCurrentDate(days: number): void {
    this.currentDate.setDate(this.currentDate.getDate() + days)
  }

  showTodayTasks(): void {
    const today = new Date()
    this.currentDate = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate(),
    )

    // DayStateのキャッシュをクリアして、今日の日付で確実に再読み込みされるようにする
    this.currentDayStateKey = null
    this.currentDayState = null

    // カレンダー表示（日付ラベル）を更新
    this.taskHeaderController.refreshDateLabel()

    // タスクリストを再読み込みし、実行中タスクも復元
    void this.reloadTasksAndRestore({ runBoundaryCheck: true }).then(() => {
      new Notice(this.tv("notices.showToday", "Showing today's tasks"))
    })
  }

  reorganizeIdleTasks(): void {
    this.moveIdleTasksToCurrentTime()
    new Notice(this.tv("notices.idleReorganized", "Reorganized idle tasks"))
  }

  // ===========================================
  // Utility Methods
  // ===========================================

  public getTimeSlotKeys(): string[] {
    return this.sectionConfig.getSlotKeys()
  }

  public getSectionConfig(): SectionConfigService {
    return this.sectionConfig
  }

  async onSectionSettingsChanged(): Promise<void> {
    this.sectionConfig.updateBoundaries(this.plugin.settings.customSections)
    await this.reloadTasksAndRestore({ runBoundaryCheck: true })
  }

  /** LEV-420/421: goal entry points come and go with the setting. */
  public onGoalFeatureSettingsChanged(): void {
    this.navigationController.refreshNavigationItems()
    this.taskHeaderController.refreshScreenButtons()
    this.renderTaskList()
  }

  public onRecipeFeatureSettingsChanged(): void {
    this.recipeRunPopover.close()
    this.navigationController.refreshNavigationItems()
    this.renderTaskList()
  }

  public sortTaskInstancesByTimeOrder(): void {
    // The tasks still to be read are numbered with the others, so that they come in at their place.
    const reading = this.listReading
    const unread = reading.stage(this.getCurrentDateString()) === 'nothing' ? [] : reading.unreadRows()
    this.taskOrderManager.sortTaskInstancesByTimeOrder([...this.taskInstances, ...unread])
  }

  public async saveTaskOrders(): Promise<void> {
    await this.taskOrderManager.saveTaskOrders(this.taskInstances)
    rememberKeys(this.app, Object.keys(this.getCurrentDayState().orders))
  }

  public registerManagedDomEvent(
    target: Document | HTMLElement,
    event: string,
    handler: EventListener,
  ): void {
    if (typeof this.registerDomEvent === "function") {
      if (target instanceof Document) {
        this.registerDomEvent(target, event as keyof DocumentEventMap, handler)
      } else {
        this.registerDomEvent(
          target,
          event as keyof HTMLElementEventMap,
          handler,
        )
      }
    } else {
      target.addEventListener(event, handler)
    }
    this.registerManagedDisposer(() => {
      target.removeEventListener(event, handler)
    })
  }

  private registerManagedEvent(ref: EventRef & { detach?: () => void }): void {
    if (typeof this.registerEvent === "function") {
      this.registerEvent(ref)
    }

    if (typeof ref.detach === "function") {
      this.registerManagedDisposer(() => {
        try {
          ref.detach?.()
        } catch (error) {
          console.warn("[TaskChuteView] Failed to detach event", error)
        }
      })
    }
  }

  public registerManagedDisposer(cleanup: () => void): () => void {
    let active = true
    const managedCleanup = (): void => {
      if (!active) return
      active = false
      cleanup()
    }
    this.managedDisposers.push(managedCleanup)
    return () => {
      if (!active) return
      active = false
      const index = this.managedDisposers.indexOf(managedCleanup)
      if (index >= 0) this.managedDisposers.splice(index, 1)
    }
  }

  private disposeManagedEvents(): void {
    if (!this.managedDisposers.length) return
    while (this.managedDisposers.length > 0) {
      const disposer = this.managedDisposers.pop()
      try {
        disposer?.()
      } catch (error) {
        console.warn("[TaskChuteView] Error disposing managed listener", error)
      }
    }
  }

  private sortByOrder(instances: TaskInstance[]): TaskInstance[] {
    return this.taskOrderManager.sortByOrder(instances)
  }

  /**
   * Keep the task name accent readable against the theme background, and
   * recompute whenever the user switches theme or edits a snippet.
   */
  private setupAccentContrast(): void {
    this.accentContrastController.apply()

    const workspace = this.app?.workspace
    if (typeof workspace?.on !== "function") return

    this.registerManagedEvent(
      workspace.on("css-change", () => {
        this.accentContrastController.apply()
      }),
    )
  }

  /** What the list misses of its day. */
  public get listReading(): DayListReading {
    return this.reading ??= new DayListReading()
  }

  /** Whether the list holds every task of the day on screen. */
  public isListWhole(): boolean {
    return this.listReading.isWhole(this.getCurrentDateString())
  }

  /** Whether the list may lack a row of this note, because something of the day could not be read. */
  public mayMissRow(path: string): boolean {
    return this.listReading.misses(this.getCurrentDateString(), path)
  }

  public abandonOldLoad(): void {
    const reading = this.listReading
    if (this.isClosingOrClosed || this.drawnDate !== this.getCurrentDateString()) this.stopWaiting?.()
    reading.abandonUnless(this.isClosingOrClosed ? null : this.getCurrentDateString())
    if (reading.isStalled) reading.startOver()
  }

  private updateTotalTasksCount(): void {
    if (!this.isListWhole()) return
    const total = this.taskInstances.length
    const dateStr = this.getCurrentDateString()
    void this.executionLogService
      .updateDailySummaryTotals(dateStr, total)
      .catch((error) => {
        console.warn("[TaskChuteView] Failed to update total task count", error)
      })
  }

  private cleanupAutocompleteInstances(): void {
    if (this.autocompleteInstances) {
      this.autocompleteInstances.forEach((instance) => {
        if (instance && instance.cleanup) {
          instance.cleanup()
        }
      })
      this.autocompleteInstances = []
    }
  }

  private registerAutocompleteCleanup(cleanup: () => void): void {
    this.autocompleteInstances.push({ cleanup })
  }

  private cleanupTimers(): void {
    // Legacy interval cleanup (no-op after TimerService)
    if (this.globalTimerInterval) {
      window.clearInterval(this.globalTimerInterval)
      this.globalTimerInterval = null
    }

    if (this.boundaryCheckTimeout) {
      const timeout = this.boundaryCheckTimeout
      const timeoutWindow = this.boundaryCheckWindow ?? activeWindow
      this.boundaryCheckTimeout = null
      this.boundaryCheckWindow = null
      timeoutWindow.clearTimeout(timeout)
    }

    if (this.renderDebounceTimer) {
      window.clearTimeout(this.renderDebounceTimer)
      this.renderDebounceTimer = null
    }

    if (this.stateFileModifyDebounceTimer) {
      const timeout = this.stateFileModifyDebounceTimer
      const timeoutWindow = this.stateFileModifyDebounceWindow ?? activeWindow
      this.stateFileModifyDebounceTimer = null
      this.stateFileModifyDebounceWindow = null
      timeoutWindow.clearTimeout(timeout)
    }
    this.stateFileModifyPendingMonthKeys.clear()
    this.stateFileModifyRequiresFullReload = false

    // TimerService dispose
    this.timerService?.dispose()
    this.timerService = null
  }

  // Styles are provided by styles.css; dynamic CSS injection removed

  private async deleteTask(inst: TaskInstance, choice: DeleteChoice = {}): Promise<void> {
    const wasRunning = inst.state === 'running'
    const stopAi = wasRunning ? this.captureAiStop(inst) : undefined
    // Found before the deletion takes `inst` out of the view.
    // The answer is about the row the dialog named, not one that took its place since.
    const { linked } = choice
    const partner = linked
      ? this.taskInstances.find((row) => row.instanceId === linked.instanceId)
      : this.aiTaskLinkSync.partnerOf(inst)
    const deleted = await this.taskMutationService.deleteTask(inst)
    if (deleted) this.cancelActiveHumanStart(inst)
    // Deleting a running instance never goes through stopInstance, so stop
    // the coupled AI run here (otherwise it would keep running orphaned).
    if (wasRunning && deleted) {
      if (stopAi) await stopAi()
      // An AI that is kept goes on running, no longer tied to the deleted row.
      await this.aiTaskObsidianLinkCoordinator.handleSourceStopped(
        inst,
        linked?.take === false ? () => Promise.resolve(true) : undefined,
      )
    }
    if (deleted) await this.aiTaskLinkSync.afterDeleted(inst, partner, linked?.take)
  }

  private async showDeleteConfirmDialog(inst: TaskInstance): Promise<DeleteChoice | null> {
    if (this.tellToWait("waitRemove")) return null
    const trashesNote = this.taskMutationService.deletionTrashesNote(inst)
    const choice: DeleteChoice = {}
    const checkbox = this.linkedDeletionCheckbox(inst, choice)
    const message = [
      this.tv("forms.deleteConfirmBody", 'Delete "{task}"?', {
        task: this.getInstanceDisplayTitle(inst),
      }),
    ]
    if (trashesNote) {
      message.push(
        permanentDeleteWarning(this.app) ??
          this.tv("forms.deleteConfirmNote", "Its note also goes to the trash."),
      )
    }
    const confirmed = await showConfirmModal(this.app, {
      title: this.tv("forms.deleteConfirmTitle", "Confirm task deletion"),
      message: message.join("\n"),
      checkbox,
      confirmText: t("common.delete", "Delete"),
      cancelText: t("common.cancel", "Cancel"),
      destructive: true,
    })
    return confirmed ? choice : null
  }

  /** Asks about the linked row too, when it is on screen and this deletion can take it. */
  private linkedDeletionCheckbox(
    inst: TaskInstance,
    choice: DeleteChoice,
  ): ConfirmModalOptions["checkbox"] {
    const partner = this.aiTaskLinkSync.partnerOf(inst)
    if (!partner || !this.taskInstances.includes(partner)) return undefined
    const checked = this.aiTaskLinkSync.deletionTakesPartner(inst, partner)
    if (checked === undefined) return undefined
    choice.linked = { instanceId: partner.instanceId, take: checked }
    const vars = { task: this.getInstanceDisplayTitle(partner) }
    let label: string
    if (!this.taskMutationService.deletionTrashesNote(partner)) {
      label = this.tv("forms.deleteLinkedRow", 'Also delete the linked "{task}" (this day only)', vars)
    } else if (trashIsRecoverable(this.app)) {
      label = this.tv("forms.deleteLinkedNote", 'Also delete the linked "{task}" (its note goes to the trash)', vars)
    } else {
      label = this.tv("forms.deleteLinkedNoteForever", 'Also delete the linked "{task}" (its note is deleted permanently)', vars)
    }
    return {
      label,
      checked,
      onChange: (take) => {
        choice.linked = { instanceId: partner.instanceId, take }
      },
    }
  }

  private async deleteNonRoutineTask(inst: TaskInstance, choice?: DeleteChoice): Promise<void> {
    await this.deleteTask(inst, choice)
  }

  private async deleteRoutineTask(inst: TaskInstance, choice?: DeleteChoice): Promise<void> {
    await this.deleteTask(inst, choice)
  }

  private showTaskContextMenu(event: MouseEvent, inst: TaskInstance): void {
    this.taskContextMenuController.show(event, inst)
  }

  private openGoogleCalendarExport(inst: TaskInstance): void {
    if (this.plugin.settings.googleCalendar?.enabled !== true) {
      new Notice(
        this.tv(
          "calendar.export.disabled",
          "Enable Google Calendar integration in settings",
        ),
      )
      return
    }

    const modal = new CalendarExportModal({
      app: this.app,
      service: this.googleCalendarService,
      instance: inst,
      viewDate: this.getViewDate(),
      settings: this.plugin.settings.googleCalendar ?? {},
      tv: (key, fallback, vars) => this.tv(key, fallback, vars),
      getDisplayTitle: (instance) => this.getInstanceDisplayTitle(instance),
      isRoutine: inst.task.isRoutine === true,
      onMoveNonRoutineDate: async (dateKey) => {
        const moved = await this.taskScheduleController.moveTaskToDate(inst, dateKey)
        if (!moved) return
        this.currentDate = this.parseDateString(dateKey)
        this.currentDayState = null
        this.currentDayStateKey = null
        this.taskHeaderController.refreshDateLabel()
        await this.reloadTasksAndRestore({ runBoundaryCheck: true })
      },
    })
    modal.open()
  }

  private handleDragOver(
    e: DragPointer,
    taskItem: HTMLElement,
    inst: TaskInstance,
  ): void {
    this.taskDragController.handleDragOver(e, taskItem, inst)
  }

  private handleSlotDrop(e: DragPointer, slot: string, payload?: string): void {
    this.taskDragController.handleSlotDrop(e, slot, payload)
  }

  private async deleteInstance(inst: TaskInstance): Promise<void> {
    const wasRunning = inst.state === 'running'
    const stopAi = wasRunning ? this.captureAiStop(inst) : undefined
    const partner = this.aiTaskLinkSync.partnerOf(inst)
    const deleted = await this.taskMutationService.deleteInstance(inst)
    if (deleted) this.cancelActiveHumanStart(inst)
    // Same reasoning as deleteTask: a deleted running instance must not
    // leave its coupled AI run orphaned.
    if (wasRunning && deleted) {
      if (stopAi) await stopAi()
      await this.aiTaskObsidianLinkCoordinator.handleSourceStopped(inst)
    }
    if (deleted) await this.aiTaskLinkSync.afterDeleted(inst, partner)
  }

  private cancelActiveHumanStart(inst: TaskInstance): void {
    if (!this.activeHumanStarts) return
    for (const active of this.activeHumanStarts) {
      if (active.matchesRow(inst)) active.cancelled = true
    }
  }

  private isSameBoardRow(inst: TaskInstance): (candidate: TaskInstance) => boolean {
    const { instanceId, date } = inst
    const { file, path, taskId } = inst.task
    return candidate => {
      if (!instanceId || candidate.instanceId !== instanceId || candidate.date !== date) return false
      if (candidate.task.file !== file || (!file && candidate.task.path !== path)) return false
      // Starting the timer can give this very file its first ID before the reload.
      const assignedHere = !taskId && file && lateIds.get(file) === candidate.task.taskId
      return candidate.task.taskId === taskId || Boolean(assignedHere)
    }
  }

  /** Locate this board row after a reload. Another row of the note is never a substitute. */
  private boardRow(inst: TaskInstance) {
    const matches = this.isSameBoardRow(inst)
    return () => [...this.taskInstances, ...this.linkedAiTaskCandidates].find(matches)
  }

  private async waitForRows(afterReload?: () => Promise<void>): Promise<boolean> {
    const timerWindow = activeWindow
    let timer: number | undefined
    const timeout = new Promise<false>(resolve => {
      timer = timerWindow.setTimeout(() => resolve(false), 5000)
    })
    try {
      const settled = this.taskReloadCoordinator.settled()
      // A late reload can still need the timer that was saved while it was reading.
      return await Promise.race([afterReload ? settled.then(afterReload) : settled, timeout]) !== false
    } catch {
      return false
    } finally {
      timerWindow.clearTimeout(timer)
    }
  }

  private async resetTaskToIdle(inst: TaskInstance): Promise<void> {
    if (!inst.instanceId) return
    const current = this.boardRow(inst)
    const { state } = inst
    const started = startSecond(inst)
    if (!await this.waitForRows()) {
      new Notice(this.tv('notices.taskResetFailed', 'Failed to reset task'))
      return
    }

    const row = current()
    if (!row || row.state !== state || startSecond(row) !== started) return

    // AI stop coupling happens via the TaskTimeController host callback
    // (onInstanceResetToIdle), which also covers the controller-internal
    // reset paths (start-time popup clear, TimeEditModal).
    await this.taskTimeController.resetTaskToIdle(row)
  }

  private moveIdleTasksToCurrentTime(): void {
    new Notice(
      this.tv(
        "status.idleFeatureWip",
        "Idle task reordering is under construction",
      ),
    )
  }

  public persistSlotAssignment(inst: TaskInstance): void {
    this.taskMutationService.persistSlotAssignment(inst)
  }

  private async hasExecutionHistory(taskPath: string): Promise<boolean> {
    try {
      return await this.executionLogService.hasExecutionHistory(taskPath)
    } catch (error) {
      console.warn("[TaskChuteView] hasExecutionHistory failed", error)
      return false
    }
  }

  private resolveDeletedTaskTitle(entry: DeletedInstance): string {
    if (entry.taskId) {
      const match = this.tasks.find((task) => task?.taskId === entry.taskId)
      if (match) {
        return (
          match.displayTitle ??
          match.name ??
          this.extractNameFromPath(match.path)
        )
      }
    }
    if (entry.path) {
      return this.extractNameFromPath(entry.path)
    }
    if (entry.instanceId) {
      return entry.instanceId
    }
    if (entry.taskId) {
      return entry.taskId
    }
    return this.tv("restoreModal.unknownTask", "Unknown task")
  }

  private extractNameFromPath(path?: string): string {
    if (!path) {
      return this.tv("restoreModal.unknownTask", "Unknown task")
    }
    const filename = path.split("/").pop() ?? path
    return filename.replace(/\.md$/i, "")
  }

  private buildTaskPathFromName(taskName: string): string | null {
    const trimmed = taskName.trim()
    if (!trimmed) {
      return null
    }
    const validation = this.getTaskNameValidator().validate(trimmed)
    if (!validation.isValid) {
      return null
    }
    const folder = this.plugin.pathManager.peekGroupFolderPath
      ? this.plugin.pathManager.peekGroupFolderPath("task")
      : (this.plugin.pathManager.getTaskFolderPath?.() ?? "TaskChute/Task")
    if (!folder) return null
    const normalizedFolder = folder.endsWith("/") ? folder.slice(0, -1) : folder
    return `${normalizedFolder}/${trimmed}.md`
  }

  private findDeletedTaskRestoreCandidate(taskName: string): DeletedTaskRestoreCandidate | null {
    const path = this.buildTaskPathFromName(taskName)
    if (!path) {
      return null
    }
    const dateKey = this.getCurrentDateString()
    const deletedEntries = this.dayStateManager.getDeleted(dateKey)
    const match = deletedEntries.find(
      (entry) =>
        entry?.deletionType === "permanent" &&
        entry.path === path &&
        (isDeletedEntry(entry) || isLegacyDeletionEntry(entry)),
    )
    if (!match) {
      return null
    }
    const fileExists = Boolean(this.app.vault.getAbstractFileByPath(path))
    return {
      entry: match,
      displayTitle: this.extractNameFromPath(path),
      fileExists,
    }
  }

  private async restoreDeletedTaskCandidate(candidate: DeletedTaskRestoreCandidate): Promise<boolean> {
    await this.ensureDayStateForCurrentDate()
    const dateKey = this.getCurrentDateString()
    const restored = await this.restoreDeletedTask(candidate.entry, dateKey)
    if (!restored) {
      return false
    }
    const path = candidate.entry.path
    if (path) {
      const existing = this.app.vault.getAbstractFileByPath(path)
      if (!existing || !(existing instanceof TFile)) {
        const taskName = this.extractNameFromPath(path)
        const basename = this.extractNameFromPath(path)
        try {
          await this.taskCreationService.createTaskFile(taskName, dateKey, undefined, {
            taskId: candidate.entry.taskId,
            basename,
          })
        } catch (error) {
          console.warn("[TaskChuteView] Failed to recreate task file during restore", error)
          return false
        }
      }
    }
    return true
  }

  private isSameDeletedEntry(a: DeletedInstance, b: DeletedInstance): boolean {
    if (a.taskId && b.taskId && a.taskId === b.taskId) return true
    if (a.instanceId && b.instanceId && a.instanceId === b.instanceId) return true
    if (a.path && b.path && a.path === b.path) {
      const aTime = getEffectiveDeletedAt(a)
      const bTime = getEffectiveDeletedAt(b)
      if (aTime > 0 && bTime > 0) {
        return aTime === bTime
      }
      return true
    }
    return false
  }

  private async handleFileRename(
    file: TAbstractFile,
    oldPath: string,
  ): Promise<void> {
    if (!(file instanceof TFile)) {
      // Obsidian may name the folder only: take the timers under it along.
      const running = this.taskInstances.filter((inst) => inst.state === 'running').map((inst) => inst.task.path)
      await Promise.all(running.filter((path) => path.startsWith(`${oldPath}/`)).map(async (path) => {
        const note = this.app.vault.getAbstractFileByPath(file.path + path.slice(oldPath.length))
        if (note) await this.handleFileRename(note, path)
      }))
      return
    }
    if (file.extension !== 'md') {
      return
    }

    const oldPathNormalized = typeof oldPath === 'string' ? oldPath.trim() : ''
    const newPathNormalized = typeof file.path === 'string' ? file.path.trim() : ''

    if (!oldPathNormalized || !newPathNormalized || oldPathNormalized === newPathNormalized) {
      return
    }

    try {
      const metadata = this.app.metadataCache.getFileCache(file)?.frontmatter ?? {}
      const frontmatterTitle = typeof metadata.title === 'string' ? metadata.title.trim() : ''
      const displayTitle = frontmatterTitle.length > 0 ? frontmatterTitle : file.basename

      const id = extractTaskIdFromFrontmatter(metadata)
      const follows = (task: TaskData) => task.path === oldPathNormalized &&
        (!task.file || task.file === file) && (!task.taskId || !id || task.taskId === id) &&
        (!protectedPath(this.app, oldPathNormalized) || task.file === file)
      // Update in-memory task references
      this.taskInstances.filter((inst) => follows(inst.task) && !isDetachedTimer(inst))
        .forEach((inst) => this.aiTaskLinkSync.rememberPair(inst))
      this.tasks.forEach((task) => {
        if (!follows(task)) return
        task.path = newPathNormalized
        task.file = file
        task.name = file.basename
        task.displayTitle = displayTitle
        task.frontmatter = metadata
      })

      this.taskInstances.forEach((inst) => {
        if (!inst.task || isDetachedTimer(inst) || !follows(inst.task)) return
        inst.task.path = newPathNormalized
        inst.task.file = file
        inst.task.name = file.basename
        if (!inst.task.displayTitle || inst.state !== 'done') {
          inst.task.displayTitle = displayTitle
        }
      })

      if (this.currentInstance && !isDetachedTimer(this.currentInstance) && follows(this.currentInstance.task)) {
        this.currentInstance.task.path = newPathNormalized
        this.currentInstance.task.file = file
        this.currentInstance.task.name = file.basename
        if (!this.currentInstance.task.displayTitle || this.currentInstance.state !== 'done') {
          this.currentInstance.task.displayTitle = displayTitle
        }
      }

      let settingsChanged = false
      const paths: Partial<PathService> = this.plugin.pathManager
      const held = paths.peekGroupFolderPath?.('log') === null
      // Renaming the past runs takes a while, and another note may take the name and change its day meanwhile.
      const leftAt = Date.now()
      const shared = ambiguousSlot(this.app, oldPathNormalized, file)
      const had = takenSince(this.app, oldPathNormalized, file)
      const logs = this.executionLogService
      const timers = this.runningTasksService
      await trackRename(this.plugin, file, oldPathNormalized, id, this.dayStateManager, async (to, matches) => {
        await Promise.allSettled([
          logs.renameTaskPath(oldPathNormalized, to, matches),
          timers.renameTaskPath(oldPathNormalized, to, { newTitle: frontmatterTitle || file.basename, matches, file }),
        ])
        if (held && this.plugin.pathManager === paths && paths.canVerify?.()) await logs.ensureReconciled()
      })
      const separate = !held && !!id && separateSlot(this.app, this.getCurrentDayState(), oldPathNormalized, id)
      const detached = protectedPath(this.app, oldPathNormalized) && this.taskMutationService.hasDetachedSibling(oldPathNormalized)
      const moveSlots = !held && !separate && !detached &&
        paths.canVerify?.() !== false && paths.peekGroupFolderPath?.('log') !== null &&
        !ambiguousSlot(this.app, oldPathNormalized, file) && !ambiguousSlot(this.app, newPathNormalized, file)
      if (moveSlots && this.plugin.settings.slotKeys && this.plugin.settings.slotKeys[oldPathNormalized]) {
        const slot = this.plugin.settings.slotKeys[oldPathNormalized]
        delete this.plugin.settings.slotKeys[oldPathNormalized]
        this.plugin.settings.slotKeys[newPathNormalized] = slot
        settingsChanged = true
      }

      const until = usedAgain(this.app, oldPathNormalized, file) ? [leftAt] : []
      if (moveSlots) {
        await this.dayStateManager.renameTaskPath(oldPathNormalized, newPathNormalized, ...(until.length ? [undefined, leftAt] : []))
        moveSlotOwner(this.app, oldPathNormalized, newPathNormalized)
      } else if (!held && paths.canVerify?.()) {
        // Only the time slots are kept apart. The rest of the day goes with the note, from when it had the name.
        const since = detached || shared ? had : 0
        if (since !== undefined) await this.dayStateManager.renameTaskPath(oldPathNormalized, newPathNormalized, since, ...until)
        if (!ambiguousSlot(this.app, newPathNormalized, file)) {
          await moveAssignedSlots(this.plugin, this.dayStateManager, file, oldPathNormalized, newPathNormalized)
        }
      }

      if (settingsChanged) {
        await this.plugin.saveSettings()
      }

      await this.reloadTasksAndRestore({ runBoundaryCheck: true })
    } catch (error) {
      console.error('[TaskChuteView] handleFileRename failed', error)
    }
  }
}
