import type { Command, Plugin } from "obsidian"
import { TFile } from "obsidian"
import type { PathService } from "../services/PathService"
import type { FolderNameChoices } from "../services/folderNames"
import type { AiTaskManager } from "../features/ai-task/services/AiTaskManager"
import type { AiAgentDefaults } from "../features/ai-task/config/aiLaunchChoice"
import type { AiTaskHost } from "../features/ai-task/types"
import type { SharedChatStore } from "../features/ai-task/chat/SharedChatStore"
import type { BotService } from "../features/bot/BotService"
import type { LicenseManager } from "../features/license/services/LicenseManager"
import type { GoalTreeFilter } from "../features/goal/GoalTreeFilter"
import type { IssueScreenFilter } from "../features/issue/IssueScreenFilter"

// Re-export new typed fields
export * from "./TaskFields"
export * from "./projectBoard"

export type LocationMode = "vaultRoot" | "specifiedFolder"

export interface SectionBoundary {
  hour: number    // 0-23
  minute: number  // 0-59
}

export interface TaskChuteSettings {
  // New storage model (all optional for backward-compat)
  locationMode?: LocationMode // default: 'vaultRoot'
  specifiedFolder?: string // used when locationMode==='specifiedFolder'
  projectsFolder?: string | null // independent; can be unset
  projectTemplatePath?: string | null
  projectTitlePrefix?: string
  /** How "Projects" opens: TaskChute's own board (default) or a Bases kanban (Obsidian 1.14+). */
  projectBoardView?: 'board' | 'bases'
  /** LEV-816: project note paths pinned to the top of Command center's project list. */
  pinnedProjects?: string[]
  /** LEV-420: goals (one note per goal, nested by `parent_goal`). Off by default. */
  goalFeatureEnabled?: boolean
  /** Folder holding the goal notes; can be unset. */
  goalsFolder?: string | null
  /** Put in front of a new goal note's name (" Goal - " by default); shown without it. */
  goalTitlePrefix?: string
  /** LEV-495: the goal tree's filter, kept in the settings so every device opens with it. */
  goalTreeFilter?: GoalTreeFilter
  /** LEV-756: issues and hypotheses (one note each, nested by `parent_issue`). Off by default. */
  issueFeatureEnabled?: boolean
  /** Folder holding the issue and hypothesis notes; can be unset. */
  issuesFolder?: string | null
  /** LEV-757: the issue screen's filter, kept as the goal tree's is. */
  issueTreeFilter?: IssueScreenFilter
  /** LEV-458: which spelling (Task / Tasks, …) this vault uses, once decided. */
  folderNames?: FolderNameChoices

  // Legacy (kept for migration/compat; UI should not expose)
  taskFolderPath?: string
  projectFolderPath?: string
  logDataPath?: string
  reviewDataPath?: string
  reviewTemplatePath?: string | null
  reviewFileNamePattern?: string

  // General
  useOrderBasedSort: boolean
  slotKeys: Record<string, string>

  // UI/Features
  aiRobotButtonEnabled?: boolean // default false; show robot button if true
  recipeFeatureEnabled?: boolean // default false; show recipe UI entry points if true
  showTaskCreationAdvancedSettings?: boolean // default false; show advanced controls in task creation modal
  // Field migration settings
  preferNewFieldFormat?: boolean // Use scheduled_time for new tasks
  autoMigrateOnLoad?: boolean // Auto-migrate old fields when loading

  // Execution log backups
  backupIntervalHours?: number
  backupRetentionDays?: number

  // Reminder settings
  defaultReminderMinutes?: number // default: 5 (used for initial value calculation)

  // Device identity (legacy, migrated to localStorage)
  deviceId?: string

  // Google Calendar export (URL scheme, push-only)
  googleCalendar?: GoogleCalendarSettings

  // Section customization (undefined = default boundaries [0:00, 8:00, 12:00, 16:00])
  customSections?: SectionBoundary[]

  /** LEV-500: the estimates on today's list, and when today ends; default false */
  estimateEnabled?: boolean

  /**
   * LEV-500: the time the day should end by, per weekday (index 0 = Sunday,
   * `HH:MM`, `25:00` = 1:00 the next morning, empty = not set). The forecast at
   * the top of today's list says how far past it the estimates run.
   */
  desiredEndTimes?: string[]

  // Collapsible time slots (click header to collapse/expand)
  collapsibleTimeSlots?: boolean

  // The box of the day's comments above the task list (#181); default false
  dayCommentsEnabled?: boolean
  projectCommentsEnabled?: boolean

  // A task's comments (while running and after completion), listed under its row (LEV-412, LEV-463); default false
  rowCommentsEnabled?: boolean

  // AI Task (manual CLI runs; desktop only)
  aiTaskEnabled?: boolean // default false; enables the AI Task feature
  /**
   * Not a setting (removed from the settings tab, and dropped when settings
   * load): runs use the terminal where it can run, else conversation mode.
   * Only the E2E suite sets 'headless' at runtime, for deterministic runs.
   */
  aiTaskRunMode?: 'terminal' | 'headless'
  aiTaskClaudePath?: string // advanced fallback only (empty = cross-platform auto detect)
  aiTaskCodexPath?: string // advanced fallback only (empty = cross-platform auto detect)
  aiTaskCursorPath?: string // advanced fallback only (empty = cross-platform auto detect)
  aiTaskAntigravityPath?: string // advanced fallback only (empty = cross-platform auto detect)
  aiTaskEnabledHosts?: AiTaskHost[] // undefined = all hosts enabled; minimum 1 enforced in UI
  aiTaskLogRetentionDays?: number // default 30; run log notes older than this are pruned
  aiTaskAgentDefaults?: Partial<Record<AiTaskHost, AiAgentDefaults>>
  aiTaskDefaultHost?: AiTaskHost // default 'claude'; default AI for new AI tasks and goal-tree AI starts
  /** The one computer the Bots work on (its device id), and its name for the others to show. */
  activeRunnerMachineId?: string | null
  activeRunnerMachineName?: string
  aiProjectTemplatePath?: string | null // the note a project made with AI starts from (null: the usual project template)
  aiGoalTemplatePath?: string | null // the note a goal made with AI starts from (null: the usual goal sections)

  // License: only read, from settings an older version saved. The activation
  // code now lives on the device beside the token, and is moved there on load
  // (LEV-389): a synced vault must not carry it to everyone who opens it.
  licenseCode?: string
}

export interface GoogleCalendarSettings {
  enabled?: boolean
  defaultDurationMinutes?: number
  includeNoteContent?: boolean
}

export const VIEW_TYPE_TASKCHUTE = "taskchute-view" as const
export const VIEW_TYPE_PROJECT_BOARD = "taskchute-project-board" as const
/** LEV-426: the goal tree. */
export const VIEW_TYPE_GOAL_TREE = "taskchute-goal-tree" as const
/** LEV-504: the goal screen (☰ → 🎯 Goals), the goals themselves apart from the tree. */
export const VIEW_TYPE_GOALS = "taskchute-goals" as const
/** LEV-757: issues and hypotheses (☰ → ❓ Issues). */
export const VIEW_TYPE_ISSUES = "taskchute-issues" as const
/** LEV-424: one project's screen, opened from its card on the project board. */
export const VIEW_TYPE_PROJECT = "taskchute-project" as const
/** LEV-508: the chats with the AIs, in the right sidebar. */
export const VIEW_TYPE_AI_CHAT = "taskchute-ai-chat" as const
/** The Bots (LEV-505). */
export const VIEW_TYPE_BOT = "taskchute-bot" as const

/**
 * Calling convention for `plugin._log?.(...)`.
 *
 * Every host interface that accepts the plugin needs this member, and hand
 * copying it is what let the declarations drift apart: under strictFunctionTypes
 * a host whose parameter is wider than the implementation's makes the plugin
 * itself unassignable to that host. One alias keeps them in step.
 */
export type PluginLogFn = (level?: string, ...args: unknown[]) => void

/**
 * Obsidian 1.13 added `settings?: unknown` to Plugin and tells subclasses to
 * declare a concrete type for it, which is what TaskChutePluginAugment does.
 * Intersecting instead of replacing would leave both declarations visible, and
 * every read of `.settings` would resolve to the 1.13 base member — which
 * obsidianmd/no-unsupported-api then reports against minAppVersion.
 */
export type TaskChutePlugin = Omit<Plugin, "settings"> & TaskChutePluginAugment

type TaskChutePluginAugment = {
  settings: TaskChuteSettings
  pathManager: PathManagerLike
  routineAliasService: RoutineAliasServiceLike
  dayStateService: DayStateServiceAPI
  /** Present only when the AI task feature is enabled on desktop */
  aiTaskManager?: AiTaskManager
  /** Entitlement state. Always created; gates the AI task feature. */
  licenseManager?: LicenseManager
  /** The Bots; what they need to work is checked where they are used (hasBots). */
  bots?: BotService
  /** The chats of the vault's projects; whether they are shown is asked with chatsToShow. */
  sharedChats?: SharedChatStore
  /** False as soon as plugin unload begins; fences async settings callbacks. */
  aiTaskLifecycleActive?: boolean
  /** Changes on every load/unload transition to reject stale callbacks. */
  aiTaskLifecycleGeneration?: number
  /** Ownership token for the renderer-local AI runtime lease. */
  aiTaskRuntimeLeaseGeneration?: number
  saveSettings(): Promise<void>
  showSettingsModal(): void
  addRibbonIcon(
    iconId: string,
    title: string,
    callback: () => void | Promise<void>,
  ): HTMLElement
  addCommand(command: Command): Command
  _log?: PluginLogFn
  _notify?(message: string, timeout?: number): void
}

export type TaskChutePluginLike = Pick<
  TaskChutePlugin,
  | "app"
  | "settings"
  | "pathManager"
  | "routineAliasService"
  | "dayStateService"
  | "aiTaskManager"
  | "aiTaskLifecycleActive"
  | "sharedChats"
  | "licenseManager"
  | "saveSettings"
  | "_log"
  | "_notify"
  | "manifest"
> & {
  /** Optional reminder manager for notification scheduling */
  reminderManager?: ReminderManagerLike
}

export interface TaskData {
  file: TFile | null
  frontmatter: Record<string, unknown>
  path: string
  name: string
  displayTitle?: string
  taskId?: string
  startTime?: string
  endTime?: string
  actualMinutes?: number
  status?: "pending" | "in_progress" | "completed"
  project?: string
  projectPath?: string
  projectTitle?: string
  recipePath?: string
  isRoutine?: boolean
  createdMillis?: number
  routine_type?: "daily" | "weekly" | "monthly" | "monthly_date" | "weekdays" | "weekends"
  routine_start?: string
  routine_end?: string
  weekdays?: number[]
  weekday?: number
  monthly_week?: number | "last"
  monthly_weekday?: number
  // New normalized routine fields
  routine_interval?: number // >=1, default 1
  routine_enabled?: boolean // default true
  // Weekly: single weekday for now (0=Sun)
  routine_weekday?: number
  // Monthly: week index (1..5 or 'last') + weekday
  routine_week?: number | "last"
  routine_weeks?: (number | "last")[]
  routine_weekdays?: number[]
  routine_monthday?: number | "last"
  routine_monthdays?: Array<number | "last">
  routine_day?: string
  flexible_schedule?: boolean
  scheduledTime?: string
  title?: string
  // Reminder field (time in HH:mm format when notification should fire)
  reminder_time?: string
  [key: string]: unknown
}

export interface TaskInstance {
  task: TaskData
  instanceId: string
  state: "idle" | "running" | "done" | "paused"
  slotKey: string
  createdMillis?: number
  // Optional: record keeping and display helpers
  executedTitle?: string
  originalSlotKey?: string
  order?: number | null // For order-based sorting; null marks "not yet ordered"
  positionInSlot?: number // Deprecated - kept for backward compatibility
  startTime?: Date
  stopTime?: Date
  pausedDuration?: number
  actualMinutes?: number
  actualTime?: number
  comment?: string
  focusLevel?: number
  energyLevel?: number
  /** The estimate when this run was completed, from its log entry. Later edits to the note's estimate do not change it. */
  estimatedMinutes?: number
  date?: string
  projectName?: string
  /** True when this instance comes from dayState.duplicatedInstances. */
  isDuplicate?: boolean
}

export interface DeletedInstance {
  instanceId?: string
  path?: string
  deletionType?: "temporary" | "permanent"
  /** @deprecated Use deletedAt instead. Kept for backwards compatibility. */
  timestamp?: number
  /** Timestamp when the deletion occurred */
  deletedAt?: number
  /** Timestamp when the deletion was restored (undone). If restoredAt > deletedAt, task is visible. */
  restoredAt?: number
  taskId?: string
}

export interface HiddenRoutine {
  path: string
  instanceId?: string | null
  /** Timestamp when the routine was hidden */
  hiddenAt?: number
  /** Timestamp when the routine was restored (unhidden). If restoredAt > hiddenAt, routine is visible. */
  restoredAt?: number
}

export interface DuplicatedInstance {
  instanceId: string
  originalPath: string
  timestamp?: number
  createdMillis?: number
  originalTaskId?: string
  /** Per-duplicate scheduled time override. null explicitly clears inherited scheduled_time. */
  scheduledTime?: string | null
  /** Per-duplicate reminder override. null explicitly clears inherited reminder_time. */
  reminderTime?: string | null
  /** When each of these was last changed here (epoch ms). The newer one wins on merge, as for an original's slot. */
  changedAt?: { slotKey?: number; scheduledTime?: number; reminderTime?: number }
  /** Timestamp when the duplicate was removed. If restoredAt > createdMillis, duplicate is removed. */
  restoredAt?: number
}

export interface SlotOverrideEntry {
  slotKey: string
  updatedAt: number
}

export interface RecipeProgressEntry {
  recipePath: string
  checkedStepIds: string[]
  /** Last write affecting procedure checks or their display order. */
  stepsUpdatedAt?: number
  /** Per-day, per-task display order for recipe steps. Source recipe order is unchanged. */
  stepOrder?: string[]
  completedAtByStepId?: Record<string, string>
  /** Checked quality criteria are tracked separately from procedure steps. */
  checkedQualityCheckIds?: string[]
  /** Last write affecting quality checks or their display order. */
  qualityChecksUpdatedAt?: number
  /** Per-day, per-task display order for quality criteria. */
  qualityCheckOrder?: string[]
  completedAtByQualityCheckId?: Record<string, string>
  updatedAt: number
}

/**
 * A comment written while working: on the day itself, or on a running task
 * instance. Kept one per entry with its time, any number per day.
 */
export interface DayComment {
  /** Unique across devices. */
  id: string
  /** When it was written (epoch ms); the time shown beside it. */
  at: number
  text: string
  /** Set for a comment on a task instance; absent for a comment on the day. */
  instanceId?: string
  /** Last add, rewrite, delete or restore (epoch ms). The newer one wins on merge. */
  updatedAt: number
  /** Set while deleted. Kept as a tombstone so the deletion reaches other devices. */
  deletedAt?: number
}

export interface DayState {
  hiddenRoutines: HiddenRoutine[]
  deletedInstances: DeletedInstance[]
  duplicatedInstances: Array<
    DuplicatedInstance & {
      slotKey?: string
      originalSlotKey?: string
    }
  >
  slotOverrides: Record<string, string>
  /** Metadata for slot overrides with per-key update timestamps for conflict resolution */
  slotOverridesMeta?: Record<string, SlotOverrideEntry>
  orders: Record<string, number>
  /** Metadata for orders with per-key update timestamps for conflict resolution */
  ordersMeta?: Record<string, { order: number; updatedAt: number }>
  /** Per-day recipe execution progress, keyed by instanceId::recipePath */
  recipeProgress?: Record<string, RecipeProgressEntry>
  /** Comments on the day and on its task instances. Absent in older files. */
  comments?: DayComment[]
}

export interface MonthlyDayStateFile {
  days: Record<string, DayState>
  metadata: {
    version: string
    lastUpdated: string
  }
}

export type PathManagerLike = Pick<
  PathService,
  | "getTaskFolderPath"
  | "getProjectFolderPath"
  | "getLogDataPath"
  | "getReviewDataPath"
  | "ensureFolderExists"
  | "getLogYearPath"
  | "ensureYearFolder"
  | "validatePath"
> & {
  getRecipeFolderPath?: () => string
  getChosenProjectFolderPath?: () => string | null
  notifyProjectFolderSaved?: PathService["notifyProjectFolderSaved"]
  getGroupFolderPath?: PathService["getGroupFolderPath"]
  peekGroupFolderPath?: PathService["peekGroupFolderPath"]
  verifyGroupFolderPath?: PathService["verifyGroupFolderPath"]
  resolveGroupFolderPath?: PathService["resolveGroupFolderPath"]
  requireGroupFolderPath?: PathService["requireGroupFolderPath"]
  chooseFolderName?: PathService["chooseFolderName"]
  folderChoiceSaving?: PathService["folderChoiceSaving"]
  noteFolderNamesSaved?: PathService["noteFolderNamesSaved"]
  noteFolderNamesSaving?: PathService["noteFolderNamesSaving"]
  onFolderChosen?: PathService["onFolderChosen"]
  hasConflictingFolders?: PathService["hasConflictingFolders"]
  getCandidateFolderPaths?: PathService["getCandidateFolderPaths"]
  // Optional so lightweight test stubs keep compiling; the real PathService
  // implements both and createAiTaskManager checks for them at runtime.
  getAiLogsPath?: () => string
  getAiLogsMonthPath?: (yearMonth: string) => string
  getAiProjectsPath?: () => string
  getAiPath?: () => string
}

export interface DayStateServiceAPI {
  loadDay(date: Date): Promise<DayState>
  saveDay(date: Date, state: DayState): Promise<void>
  isFolderHeld?: () => boolean
  requireFolder?: () => Promise<void>
  updateDay?(
    date: Date,
    mutator: (state: DayState) => DayState | void,
  ): Promise<DayState>
  mergeDayState(date: Date, partial: Partial<DayState>): Promise<void>
  clearCache(): void | Promise<void>
  clearCacheForDate?(dateKey: string): void | Promise<void>
  isCurrent?(monthKey: string): Promise<boolean>
  getDateFromKey(dateKey: string): Date
  renameTaskPath(oldPath: string, newPath: string, since?: number, until?: number): Promise<void>
  consumeLocalStateWrite?(path: string, content?: string, maxRecordedAt?: number): boolean
  /** Merge local DayState changes with on-disk data and save atomically per month */
  mergeAndSaveMonth?(monthKey: string, localDayStates: Map<string, DayState>): Promise<void>
  /** Replace a month's day state with a backup's contents (restoring a backup set) */
  restoreMonth?(monthKey: string, raw: string): Promise<void>
}

export interface RoutineAliasServiceLike {
  getAllPossibleNames?(title: string): string[]
  loadAliases(): Promise<Record<string, string[]>>
  getAliases?(taskName: string): string[]
  saveAliases?(aliases: Record<string, string[]>): Promise<void>
}

export interface RunningTask {
  taskId: string
  taskName: string
  startTime: string
  elapsedTime: number
  pausedTime?: number
  isPaused?: boolean
  actualMinutes?: number
}

export type LogEntry = Record<string, Record<string, unknown>>

export interface HeatmapData {
  [date: string]: {
    totalMinutes: number
    totalTasks: number
    procrastination?: number
  }
}

// New heatmap structures (aligned with main.js LogView)
export interface HeatmapDayStats {
  totalTasks: number
  completedTasks: number
  procrastinatedTasks: number
  completionRate: number // 0..1
}

export interface HeatmapYearData {
  year: number
  days: Record<string, HeatmapDayStats>
  metadata?: {
    version: string
    lastUpdated?: string
  }
}

export interface HeatmapExecutionDetail {
  id: string
  title: string
  taskPath?: string
  startTime?: string
  stopTime?: string
  durationSec?: number
  focusLevel?: number
  energyLevel?: number
  executionComment?: string
  /** The run's instance, which its comments from while it ran are kept under (LEV-412). */
  instanceId?: string
  project?: string
  projectPath?: string
  isCompleted: boolean
}

export interface HeatmapDayDetail {
  date: string
  satisfaction: number | null
  summary: {
    totalTasks: number
    completedTasks: number
    totalMinutes: number
    procrastinatedTasks: number
    completionRate: number
    avgFocusLevel: number | null
    avgEnergyLevel: number | null
  }
  executions: HeatmapExecutionDetail[]
}

export interface NavigationState {
  selectedSection: "routine" | "recipes" | "review" | "log" | "settings" | null
  isOpen: boolean
}

export interface TaskNameValidator {
  INVALID_CHARS_PATTERN: RegExp
  validate(taskName: string): { isValid: boolean; invalidChars: string[] }
  getErrorMessage(invalidChars: string[]): string
}

export interface AutocompleteInstance {
  cleanup?: () => void
  [key: string]: unknown
}

// Routine types are now exported from TaskFields.ts via export *

// Phase 3: Use properly typed frontmatter
// Import from TaskFields module
import type { TaskFrontmatter, RoutineType, RoutineMonthday } from "./TaskFields"

export interface RoutineFrontmatter extends TaskFrontmatter {
  // Legacy compatibility - keep the original shape but extend from TaskFrontmatter
  weekday?: number
  /** Legacy field: 0-based week index (0..4) or 'last' */
  monthly_week?: number | 'last'
  monthly_weekday?: number
}

export interface RoutineRule {
  type: RoutineType
  interval: number // >= 1
  start?: string // YYYY-MM-DD
  end?: string // YYYY-MM-DD
  enabled: boolean // default true
  // weekly
  weekday?: number // 0..6
  weekdaySet?: number[]
  // monthly
  week?: number | "last" // 1..5 | 'last'
  monthWeekday?: number // 0..6
  weekSet?: (number | 'last')[]
  monthWeekdaySet?: number[]
  // monthly date
  monthDay?: RoutineMonthday
  monthDaySet?: RoutineMonthday[]
}

/**
 * Interface for ReminderSystemManager that can be used in TaskChuteView
 * to avoid circular dependencies with the full ReminderSystemManager class.
 */
export interface ReminderManagerLike {
  /**
   * Build reminder schedules for today's tasks.
   * Should be called after loading tasks.
   */
  buildTodaySchedules(tasks: unknown[]): void

  /**
   * Called when a task's reminder time is changed via UI.
   * @param taskPath The file path of the task
   * @param newReminderTime The new reminder time in HH:mm format, or null to clear
   * @param taskName Optional task name for creating new schedules
   * @param scheduledTime Optional scheduled time for creating new schedules
   * @param instanceId Optional display instance id for duplicate task rows
   */
  onTaskReminderTimeChanged(
    taskPath: string,
    newReminderTime: string | null,
    taskName?: string,
    scheduledTime?: string,
    instanceId?: string
  ): void

  /**
   * Called when a task is completed or deleted.
   * Removes the reminder schedule for the task.
   */
  onTaskComplete(taskPath: string, instanceId?: string): void

  /** Called when a row of today's list is copied, which does not load the list again. */
  onTaskDuplicated(copy: TaskInstance, inheritsBaseReminder: boolean): void
}
