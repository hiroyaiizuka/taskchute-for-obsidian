import { Notice, TFile, TAbstractFile, getFrontMatterInfo, parseYaml } from 'obsidian'
import type { App, CachedMetadata } from 'obsidian'
import RoutineService from '@/features/routine/services/RoutineService'
import { getScheduledTime } from '@/utils/fieldMigration'
import { normalizeReminderTime } from '@/features/reminder/services/ReminderFrontmatterService'
import {
  DayState,
  DeletedInstance,
  DuplicatedInstance,
  PathManagerLike,
  RoutineFrontmatter,
  TaskData,
  TaskInstance,
} from '@/types'
import type { RoutineWeek, RoutineMonthday } from '@/types/TaskFields'
import DayStateStoreService from '@/services/DayStateStoreService'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import { isDeleted as isDeletedEntry, isHidden as isHiddenEntry, isLegacyDeletionEntry, getEffectiveDeletedAt } from '@/services/dayState/conflictResolver'
import type { SectionConfigService } from '@/services/SectionConfigService'
import { normalizeRecipeReference } from '@/features/recipe/services/RecipeService'
import { t } from '@/i18n'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { resolveTaskDisplayTitle } from '@/utils/taskDisplayTitle'
import { readAiTaskConfig } from '@/features/ai-task/services/AiTaskFrontmatterReader'
import { readObsidianTaskLinkConfig } from '@/features/ai-task/services/ObsidianTaskLinkConfig'

interface TaskFrontmatterWithLegacy extends RoutineFrontmatter {
  estimatedMinutes?: number
  target_date?: string
  taskId?: string
  taskchuteId?: string
  tags?: string | string[]
  reminder_time?: string
}

interface TaskExecutionEntry {
  taskTitle?: string
  taskName?: string
  taskPath?: string
  instanceId?: string
  slotKey?: string
  startTime?: string
  stopTime?: string
  executionComment?: string
  comment?: string
  focusLevel?: number
  energyLevel?: number
  [key: string]: unknown
}

interface NormalizedExecution {
  taskTitle: string
  taskPath: string
  slotKey: string
  startTime?: string
  stopTime?: string
  instanceId?: string
  executionComment?: string
  focusLevel?: number
  energyLevel?: number
}

interface DuplicatedRecord extends DuplicatedInstance {
  slotKey?: string
  originalSlotKey?: string
  scheduledTime?: string | null
  reminderTime?: string | null
}

interface VaultStat {
  ctime?: number | Date
  mtime?: number | Date
}

export interface TaskLoaderHost {
  app: Pick<App, 'vault' | 'metadataCache'> & {
    vault: App['vault'] & {
      getAbstractFileByPath: (path: string) => TAbstractFile | null
      getMarkdownFiles?: () => TFile[]
      adapter: {
        stat: (path: string) => Promise<VaultStat | null | undefined>
      }
    }
    metadataCache: App['metadataCache'] & {
      getFileCache: (file: TFile) => CachedMetadata | null | undefined
    }
  }
  plugin: {
    settings: { slotKeys?: Record<string, string> }
    pathManager: PathManagerLike
    saveSettings?: () => Promise<void>
  }
  dayStateManager: DayStateStoreService
  tasks: TaskData[]
  taskInstances: TaskInstance[]
  /** Non-due linked AI routines kept out of the visible daily list. */
  linkedAiTaskCandidates?: TaskInstance[]
  renderTaskList: () => void
  getCurrentDateString: () => string
  generateInstanceId: (task: TaskData, dateKey: string) => string
  isInstanceHidden?: (instanceId?: string, path?: string, dateKey?: string) => boolean
  isInstanceDeleted?: (instanceId?: string, path?: string, dateKey?: string, taskId?: string) => boolean
  getSectionConfig: () => SectionConfigService
}

const DEFAULT_SLOT_KEY = 'none'

function resolveTaskId(metadata?: TaskFrontmatterWithLegacy): string | undefined {
  return extractTaskIdFromFrontmatter(metadata)
}

function promoteDeletedEntriesToTaskId(
  entries: DeletedInstance[],
  taskId: string,
  path: string,
): DeletedInstance[] | null {
  if (!taskId || !path) {
    return null
  }
  let mutated = false
  const promoted = entries.map((entry) => {
    if (!entry) return entry
    if (entry.taskId || entry.path !== path || entry.deletionType !== 'permanent') {
      return entry
    }
    mutated = true
    return { ...entry, taskId }
  })

  if (!mutated) {
    return null
  }

  const seen = new Set<string>()
  const deduped: DeletedInstance[] = []
  for (const entry of promoted) {
    if (!entry) continue
    if (entry.taskId && entry.deletionType === 'permanent') {
      if (seen.has(entry.taskId)) {
        continue
      }
      seen.add(entry.taskId)
    }
    deduped.push(entry)
  }
  return deduped
}

function getSlotOverrideValue(
  overrides: Record<string, string> | undefined,
  taskId: string | undefined,
  path: string,
): { value?: string; migrated: boolean } {
  if (!overrides) {
    return { migrated: false }
  }
  if (taskId && typeof overrides[taskId] === 'string') {
    return { value: overrides[taskId], migrated: false }
  }
  const legacy = overrides[path]
  if (legacy === undefined) {
    return { migrated: false }
  }
  if (taskId) {
    overrides[taskId] = legacy
    delete overrides[path]
    return { value: overrides[taskId], migrated: true }
  }
  return { value: legacy, migrated: false }
}

function migrateSlotOverrideMetaKey(
  dayState: DayState,
  taskId: string | undefined,
  path: string,
  slotKey: string | undefined,
): void {
  if (!taskId || !slotKey) {
    return
  }

  const legacyUpdatedAt = dayState.slotOverridesMeta?.[path]?.updatedAt
  const existingTaskUpdatedAt = dayState.slotOverridesMeta?.[taskId]?.updatedAt
  const migratedUpdatedAt = typeof legacyUpdatedAt === 'number' && Number.isFinite(legacyUpdatedAt)
    ? legacyUpdatedAt
    : (typeof existingTaskUpdatedAt === 'number' && Number.isFinite(existingTaskUpdatedAt) ? existingTaskUpdatedAt : 0)

  if (!dayState.slotOverridesMeta) {
    dayState.slotOverridesMeta = {}
  }
  dayState.slotOverridesMeta[taskId] = {
    slotKey,
    updatedAt: migratedUpdatedAt,
  }

  if (taskId !== path) {
    delete dayState.slotOverridesMeta[path]
  }
}

function consumeStoredSlotKey(
  slotKeys: Record<string, string> | undefined,
  taskId: string | undefined,
  path: string,
) : { value?: string; mutated: boolean } {
  if (!slotKeys) return { mutated: false }

  if (taskId && typeof slotKeys[taskId] === 'string') {
    const value = slotKeys[taskId]
    delete slotKeys[taskId]
    if (taskId !== path && typeof slotKeys[path] === 'string') {
      delete slotKeys[path]
    }
    return { value, mutated: true }
  }

  if (typeof slotKeys[path] === 'string') {
    const value = slotKeys[path]
    delete slotKeys[path]
    return { value, mutated: true }
  }

  return { mutated: false }
}

function resolveCreatedMillis(file: TFile | null | undefined, fallback?: number): number | undefined {
  if (!file) {
    return fallback
  }
  const { ctime, mtime } = file.stat ?? {}
  if (typeof ctime === 'number' && Number.isFinite(ctime)) {
    return ctime
  }
  if (typeof mtime === 'number' && Number.isFinite(mtime)) {
    return mtime
  }
  return fallback
}

function resolveExecutionCreatedMillis(executions: NormalizedExecution[], dateKey: string): number | undefined {
  for (const execution of executions) {
    const start = parseDateTime(execution.startTime, dateKey)
    if (start) {
      return start.getTime()
    }
    const stop = parseDateTime(execution.stopTime, dateKey)
    if (stop) {
      return stop.getTime()
    }
  }
  return undefined
}

export class TaskLoaderService {
  async load(context: TaskLoaderHost): Promise<void> {
    await loadTasksForContext(context)
  }
}

export async function loadTasksForContext(context: TaskLoaderHost): Promise<void> {
  context.tasks = []
  context.taskInstances = []
  context.linkedAiTaskCandidates = []

  const dateKey = context.getCurrentDateString()

  try {
    const executions = await loadTodayExecutions(context, dateKey)
    const taskFiles = getTaskFiles(context)

    const processedTitles = new Set<string>()
    const processedPaths = new Set<string>()

    for (const execution of executions) {
      if (processedTitles.has(execution.taskTitle)) continue
      processedTitles.add(execution.taskTitle)

      const matchedFile = taskFiles.find(
        (file) => (execution.taskPath && file.path === execution.taskPath) || file.basename === execution.taskTitle,
      ) ?? null

      const groupedExecutions = executions.filter((entry) => entry.taskTitle === execution.taskTitle)
      const hadVisibleInstance = createTaskFromExecutions(context, groupedExecutions, matchedFile, dateKey)
      if (hadVisibleInstance && matchedFile) {
        processedPaths.add(matchedFile.path)
      }
    }

    for (const file of taskFiles) {
      if (processedPaths.has(file.path)) continue

      const content = await context.app.vault.read(file)
      const frontmatter = getFrontmatter(context, file) ?? parseFrontmatterFromContent(content)
      if (!isTaskFile(content, frontmatter)) continue

      const isActiveRoutine = frontmatter?.isRoutine === true &&
        (frontmatter as Record<string, unknown>).routine_enabled !== false

      if (isActiveRoutine) {
        if (shouldShowRoutineTask(frontmatter, dateKey)) {
          await createRoutineTask(context, file, frontmatter, dateKey)
        } else if (isObsidianLinkedAiRoutine(frontmatter)) {
          await createRoutineTask(context, file, frontmatter, dateKey, {
            candidateOnly: true,
          })
        }
      } else {
        let shouldShow: boolean
        if (frontmatter?.isRoutine === true) {
          shouldShow = await shouldShowDisabledRoutineTask(context, file, frontmatter, dateKey)
        } else {
          shouldShow = await shouldShowNonRoutineTask(context, file, frontmatter, dateKey)
        }
        if (shouldShow) {
          await createNonRoutineTask(context, file, frontmatter, dateKey)
        }
      }
    }

    await addDuplicatedInstances(context, dateKey, executions)
    context.renderTaskList()
  } catch (error) {
    console.error('Failed to load tasks', error)
    new Notice(t('taskChuteView.notices.taskLoadFailed', 'Failed to load tasks'))
  }
}

async function loadTodayExecutions(context: TaskLoaderHost, dateKey: string): Promise<NormalizedExecution[]> {
  try {
    const logDataPath = context.plugin.pathManager.getLogDataPath()
    const [year, month] = dateKey.split('-')
    const logFilePath = `${logDataPath}/${year}-${month}-tasks.json`
    const abstract = context.app.vault.getAbstractFileByPath(logFilePath)
    if (!abstract || !(abstract instanceof TFile)) {
      return []
    }

    const raw = await context.app.vault.read(abstract)
    if (!raw) {
      return []
    }

    const parsed = JSON.parse(raw) as {
      taskExecutions?: Record<string, TaskExecutionEntry[]>
    } | null

    const entries = Array.isArray(parsed?.taskExecutions?.[dateKey])
      ? parsed.taskExecutions[dateKey]
      : []
    const sectionConfig = context.getSectionConfig()

    return entries.map((entry): NormalizedExecution => {
      const instanceId = toStringField(entry.instanceId)
      const taskPath = toStringField(entry.taskPath) ?? derivePathFromInstanceId(instanceId)
      const taskTitle =
        toStringField(entry.taskTitle ?? entry.taskName) ??
        deriveTitleFromPath(taskPath) ??
        'Untitled task'
      const rawSlotKey = toStringField(entry.slotKey)
      const slotKey = (rawSlotKey && sectionConfig.isValidSlotKey(rawSlotKey))
        ? rawSlotKey
        : sectionConfig.calculateSlotKeyFromTime(toStringField(entry.startTime)) ?? DEFAULT_SLOT_KEY
      const executionComment = entry.executionComment !== undefined
        ? toStringField(entry.executionComment)
        : toStringField(entry.comment)
      const focusLevel = typeof entry.focusLevel === 'number' && Number.isFinite(entry.focusLevel)
        ? entry.focusLevel
        : undefined
      const energyLevel = typeof entry.energyLevel === 'number' && Number.isFinite(entry.energyLevel)
        ? entry.energyLevel
        : undefined
      return {
        taskTitle,
        taskPath: taskPath ?? '',
        slotKey,
        startTime: toStringField(entry.startTime),
        stopTime: toStringField(entry.stopTime),
        instanceId,
        executionComment,
        focusLevel,
        energyLevel,
      }
    })
  } catch (error) {
    console.warn('Failed to load today executions', error)
    return []
  }
}

function createTaskFromExecutions(
  context: TaskLoaderHost,
  executions: NormalizedExecution[],
  file: TFile | null,
  dateKey: string,
): boolean {
  if (executions.length === 0) {
    return false
  }

  const metadata = file ? getFrontmatter(context, file) : undefined
  const isRoutineTask = metadata?.isRoutine === true
  const projectInfo = resolveProjectInfo(context, metadata)
  const templateName = file?.basename ?? executions[0].taskTitle
  const derivedPath = file?.path ?? (executions[0].taskPath || `${templateName}.md`)
  const createdMillis = resolveCreatedMillis(file, resolveExecutionCreatedMillis(executions, dateKey))
  const taskId = resolveTaskId(metadata)

  const taskData: TaskData = {
    file,
    frontmatter: metadata ?? {},
    path: derivedPath,
    name: templateName,
    displayTitle: deriveDisplayTitle(file, metadata, executions[0]?.taskTitle),
    project: toStringField(metadata?.project),
    projectPath: projectInfo?.path,
    projectTitle: projectInfo?.title,
    recipePath: normalizeRecipeReference(metadata?.recipe),
    isRoutine: isRoutineTask,
    createdMillis,
    routine_type: isRoutineTask ? metadata?.routine_type : undefined,
    routine_interval: isRoutineTask && typeof metadata?.routine_interval === 'number'
      ? metadata.routine_interval
      : undefined,
    routine_enabled: metadata?.routine_enabled,
    scheduledTime: getScheduledTime(metadata) || undefined,
    reminder_time: normalizeReminderTime(metadata?.reminder_time),
    taskId,
  }

  let created = 0
  for (const execution of executions) {
    const instance: TaskInstance = {
      task: taskData,
      instanceId: execution.instanceId ?? context.generateInstanceId(taskData, dateKey),
      state: 'done',
      slotKey: execution.slotKey,
      date: dateKey,
      startTime: parseDateTime(execution.startTime, dateKey),
      stopTime: parseDateTime(execution.stopTime, dateKey),
      executedTitle: execution.taskTitle,
      createdMillis,
      ...(execution.executionComment !== undefined ? { comment: execution.executionComment } : {}),
      ...(execution.focusLevel !== undefined ? { focusLevel: execution.focusLevel } : {}),
      ...(execution.energyLevel !== undefined ? { energyLevel: execution.energyLevel } : {}),
    }

    if (isVisibleInstance(context, instance.instanceId, taskData.path, dateKey, taskData.taskId)) {
      context.taskInstances.push(instance)
      created += 1
    }
  }

  if (created > 0) {
    context.tasks.push(taskData)
  }

  return created > 0
}

async function createNonRoutineTask(
  context: TaskLoaderHost,
  file: TFile,
  metadata: TaskFrontmatterWithLegacy | undefined,
  dateKey: string,
  options: { candidateOnly?: boolean } = {},
): Promise<void> {
  const isRoutineTask = metadata?.isRoutine === true
  const projectInfo = resolveProjectInfo(context, metadata)
  const createdMillis = resolveCreatedMillis(file, Date.now())
  const taskId = resolveTaskId(metadata)
  const taskData: TaskData = {
    file,
    frontmatter: metadata ?? {},
    path: file.path,
    name: file.basename,
    displayTitle: deriveDisplayTitle(file, metadata, file.basename),
    project: toStringField(metadata?.project),
    projectPath: projectInfo?.path,
    projectTitle: projectInfo?.title,
    recipePath: normalizeRecipeReference(metadata?.recipe),
    isRoutine: isRoutineTask,
    createdMillis,
    routine_type: isRoutineTask ? metadata?.routine_type : undefined,
    routine_interval: isRoutineTask && typeof metadata?.routine_interval === 'number'
      ? metadata.routine_interval
      : undefined,
    routine_enabled: isRoutineTask ? metadata?.routine_enabled : undefined,
    scheduledTime: getScheduledTime(metadata) || undefined,
    reminder_time: normalizeReminderTime(metadata?.reminder_time),
    taskId,
  }

  if (!options.candidateOnly) context.tasks.push(taskData)

  let rawStoredSlot: string | undefined
  if (isRoutineTask) {
    const dayState = await ensureDayState(context, dateKey)
    const { value: dayStateSlot, migrated } = getSlotOverrideValue(dayState.slotOverrides, taskId, file.path)
    rawStoredSlot = dayStateSlot
    if (migrated) {
      migrateSlotOverrideMetaKey(dayState, taskId, file.path, dayStateSlot)
      await context.dayStateManager?.persist(dateKey)
    }
  } else {
    const dayState = await ensureDayState(context, dateKey)
    const { value: dayStateSlot, migrated } = getSlotOverrideValue(dayState.slotOverrides, taskId, file.path)
    rawStoredSlot = dayStateSlot
    if (migrated) {
      migrateSlotOverrideMetaKey(dayState, taskId, file.path, dayStateSlot)
    }

    let shouldPersistDayState = migrated
    let shouldPersistSettings = false

    if (!rawStoredSlot) {
      const legacyStoredSlot = consumeStoredSlotKey(context.plugin.settings.slotKeys, taskId, file.path)
      if (legacyStoredSlot.value) {
        const sectionConfig = context.getSectionConfig()
        const normalizedLegacySlot = sectionConfig.isValidSlotKey(legacyStoredSlot.value)
          ? legacyStoredSlot.value
          : sectionConfig.migrateSlotKey(legacyStoredSlot.value)
        const overrideKey = taskId ?? file.path
        dayState.slotOverrides[overrideKey] = normalizedLegacySlot
        if (taskId && file.path && overrideKey !== file.path) {
          delete dayState.slotOverrides[file.path]
        }
        if (!dayState.slotOverridesMeta) {
          dayState.slotOverridesMeta = {}
        }
        dayState.slotOverridesMeta[overrideKey] = {
          slotKey: normalizedLegacySlot,
          updatedAt: Date.now(),
        }
        if (taskId && file.path && overrideKey !== file.path) {
          delete dayState.slotOverridesMeta[file.path]
        }
        rawStoredSlot = normalizedLegacySlot
        shouldPersistDayState = true
      }
      shouldPersistSettings = legacyStoredSlot.mutated
    }

    if (shouldPersistDayState) {
      await context.dayStateManager?.persist(dateKey)
    }
    if (shouldPersistSettings && typeof context.plugin.saveSettings === 'function') {
      await context.plugin.saveSettings()
    }
  }
  const storedSlot = rawStoredSlot && context.getSectionConfig().isValidSlotKey(rawStoredSlot) ? rawStoredSlot : undefined
  const slotKey = storedSlot ?? context.getSectionConfig().calculateSlotKeyFromTime(getScheduledTime(metadata) || undefined) ?? DEFAULT_SLOT_KEY
  const instance: TaskInstance = {
    task: taskData,
    instanceId: baseInstanceId(file.path, dateKey),
    state: 'idle',
    slotKey,
    date: dateKey,
    createdMillis,
  }

  if (isVisibleInstance(context, instance.instanceId, file.path, dateKey, taskData.taskId)) {
    if (options.candidateOnly) {
      context.linkedAiTaskCandidates?.push(instance)
    } else {
      context.taskInstances.push(instance)
    }
  }
}

/**
 * Loads one task note as a hidden candidate for `dateKey` (LEV-338): the
 * instance it would have on that date, kept in `linkedAiTaskCandidates`
 * instead of the visible list. Resolves null when the note is not a task, is
 * a disabled routine, or is deleted/hidden on that date.
 */
export async function loadTaskCandidateForDate(
  context: TaskLoaderHost,
  file: TFile,
  dateKey: string,
): Promise<TaskInstance | null> {
  const frontmatter = getFrontmatter(context, file)
  if (!frontmatter) return null
  context.linkedAiTaskCandidates ??= []
  const candidates = context.linkedAiTaskCandidates
  const before = candidates.length
  if (frontmatter.isRoutine === true) {
    await createRoutineTask(context, file, frontmatter, dateKey, { candidateOnly: true })
  } else {
    await createNonRoutineTask(context, file, frontmatter, dateKey, { candidateOnly: true })
  }
  return candidates.length > before ? candidates[candidates.length - 1] : null
}

function normalizeRoutineWeeks(metadata: TaskFrontmatterWithLegacy): RoutineWeek[] | undefined {
  const routineWeeksRaw = (metadata as Record<string, unknown>).routine_weeks
  const monthlyWeeksRaw = (metadata as Record<string, unknown>).monthly_weeks
  const seen = new Set<string>()
  const result: RoutineWeek[] = []

  const pushWeek = (week: RoutineWeek): void => {
    const key = String(week)
    if (seen.has(key)) return
    seen.add(key)
    result.push(week)
  }

  if (Array.isArray(routineWeeksRaw)) {
    routineWeeksRaw.forEach((value) => {
      if (value === 'last') {
        pushWeek('last')
      } else {
        const num = Number(value)
        if (Number.isInteger(num) && num >= 1 && num <= 5) {
          pushWeek(num as RoutineWeek)
        }
      }
    })
  } else if (Array.isArray(monthlyWeeksRaw)) {
    monthlyWeeksRaw.forEach((value) => {
      if (value === 'last') {
        pushWeek('last')
      } else {
        const num = Number(value)
        if (Number.isInteger(num)) {
          const normalized = (num + 1)
          if (normalized >= 1 && normalized <= 5) {
            pushWeek(normalized as RoutineWeek)
          }
        }
      }
    })
  }

  return result.length ? result : undefined
}

function normalizeRoutineWeekdays(metadata: TaskFrontmatterWithLegacy): number[] | undefined {
  const routineWeekdaysRaw = (metadata as Record<string, unknown>).routine_weekdays
  const monthlyWeekdaysRaw = (metadata as Record<string, unknown>).monthly_weekdays
  const raw = Array.isArray(routineWeekdaysRaw) ? routineWeekdaysRaw : Array.isArray(monthlyWeekdaysRaw) ? monthlyWeekdaysRaw : undefined
  if (!Array.isArray(raw)) return undefined
  const seen = new Set<number>()
  const result: number[] = []
  raw.forEach((value) => {
    const num = Number(value)
    if (Number.isInteger(num) && num >= 0 && num <= 6 && !seen.has(num)) {
      seen.add(num)
      result.push(num)
    }
  })
  return result.length ? result : undefined
}

function normalizeRoutineMonthday(metadata: TaskFrontmatterWithLegacy): RoutineMonthday | undefined {
  const raw = (metadata as Record<string, unknown>).routine_monthday
  if (raw === 'last') return 'last'
  const num = Number(raw)
  if (Number.isInteger(num) && num >= 1 && num <= 31) {
    return num as RoutineMonthday
  }
  return undefined
}

function normalizeRoutineMonthdays(metadata: TaskFrontmatterWithLegacy): RoutineMonthday[] | undefined {
  const raw = (metadata as Record<string, unknown>).routine_monthdays
  if (!Array.isArray(raw)) return undefined
  const seen = new Set<string>()
  const result: RoutineMonthday[] = []
  raw.forEach((value) => {
    if (value === 'last') {
      if (!seen.has('last')) {
        seen.add('last')
        result.push('last')
      }
      return
    }
    const num = Number(value)
    if (Number.isInteger(num) && num >= 1 && num <= 31) {
      const key = String(num)
      if (!seen.has(key)) {
        seen.add(key)
        result.push(num as RoutineMonthday)
      }
    }
  })
  return result.length ? result : undefined
}

async function createRoutineTask(
  context: TaskLoaderHost,
  file: TFile,
  metadata: TaskFrontmatterWithLegacy,
  dateKey: string,
  options: { candidateOnly?: boolean } = {},
): Promise<void> {
  const rule = RoutineService.parseFrontmatter(metadata)
  if (!rule || rule.enabled === false) return

  const dayState = await ensureDayState(context, dateKey)
  const projectInfo = resolveProjectInfo(context, metadata)
  const createdMillis = resolveCreatedMillis(file, Date.now())
  const taskId = resolveTaskId(metadata)

  const taskData: TaskData = {
    file,
    frontmatter: metadata,
    path: file.path,
    name: file.basename,
    displayTitle: deriveDisplayTitle(file, metadata, file.basename),
    project: toStringField(metadata.project),
    projectPath: projectInfo?.path,
    projectTitle: projectInfo?.title,
    recipePath: normalizeRecipeReference(metadata.recipe),
    isRoutine: true,
    createdMillis,
    routine_type: rule.type,
    routine_interval: rule.interval,
    routine_enabled: rule.enabled,
    routine_start: metadata.routine_start,
    routine_end: metadata.routine_end,
    routine_week: metadata.routine_week,
    routine_weekday: metadata.routine_weekday,
    routine_monthday: normalizeRoutineMonthday(metadata),
    routine_monthdays: normalizeRoutineMonthdays(metadata),
    weekdays: Array.isArray(metadata.weekdays)
      ? metadata.weekdays.filter((value): value is number => Number.isInteger(value))
      : undefined,
    routine_weeks: normalizeRoutineWeeks(metadata),
    routine_weekdays: normalizeRoutineWeekdays(metadata),
    scheduledTime: getScheduledTime(metadata) || undefined,
    reminder_time: normalizeReminderTime(metadata.reminder_time),
    taskId,
  }

  const { value: rawStoredSlot } = getSlotOverrideValue(dayState.slotOverrides, taskId, file.path)
  const storedSlot = rawStoredSlot && context.getSectionConfig().isValidSlotKey(rawStoredSlot) ? rawStoredSlot : undefined
  const slotKey = storedSlot ?? context.getSectionConfig().calculateSlotKeyFromTime(getScheduledTime(metadata) || undefined) ?? DEFAULT_SLOT_KEY
  const instance: TaskInstance = {
    task: taskData,
    instanceId: baseInstanceId(file.path, dateKey),
    state: 'idle',
    slotKey,
    date: dateKey,
    createdMillis,
  }

  if (options.candidateOnly) {
    if (isVisibleInstance(context, instance.instanceId, file.path, dateKey, taskData.taskId)) {
      context.linkedAiTaskCandidates?.push(instance)
    }
    return
  }

  context.tasks.push(taskData)

  if (isVisibleInstance(context, instance.instanceId, file.path, dateKey, taskData.taskId)) {
    context.taskInstances.push(instance)
  }
}

function shouldShowRoutineTask(
  metadata: TaskFrontmatterWithLegacy,
  dateKey: string,
): boolean {
  // target_date is deprecated but still used for backwards compatibility with existing data
  // Using record access to read legacy target_date field
  const metaRecord = metadata as Record<string, unknown>
  const targetDateValue = metaRecord['target_date'] as string | undefined
  const movedTargetDate = targetDateValue && targetDateValue !== metadata.routine_start
    ? targetDateValue
    : undefined
  const rule = RoutineService.parseFrontmatter(metadata)
  return RoutineService.isDue(dateKey, rule, movedTargetDate)
}

/**
 * A linked AI routine is an event hook as well as a scheduled task. Keep a
 * non-visible candidate addressable on non-due days so a matching human-task
 * click can materialize it without affecting daily totals or reminders.
 */
function isObsidianLinkedAiRoutine(
  metadata: TaskFrontmatterWithLegacy,
): boolean {
  const record = metadata as Record<string, unknown>
  return readAiTaskConfig(record) !== null && readObsidianTaskLinkConfig(record) !== null
}

async function shouldShowDisabledRoutineTask(
  context: TaskLoaderHost,
  file: TFile,
  metadata: TaskFrontmatterWithLegacy | undefined,
  dateKey: string,
): Promise<boolean> {
  const originalEntries = getDeletedInstancesForDate(context, dateKey)
  const taskId = resolveTaskId(metadata)
  let deletedEntries = originalEntries

  if (taskId) {
    const promoted = promoteDeletedEntriesToTaskId(originalEntries, taskId, file.path)
    if (promoted) {
      deletedEntries = promoted
      context.dayStateManager.setDeleted(promoted, dateKey)
    }
  }

  // 1a. taskId-based permanent deletion check
  if (taskId) {
    const hasTaskIdDeletion = deletedEntries.some(
      (entry) =>
        entry.deletionType === 'permanent' &&
        entry.taskId === taskId &&
        (isDeletedEntry(entry) || isLegacyDeletionEntry(entry)),
    )
    if (hasTaskIdDeletion) return false
  }

  // 1b. legacy path-based permanent deletion check (for old data without taskId)
  const legacyPathDeletions = deletedEntries.filter((entry) => {
    if (entry.deletionType !== 'permanent') return false
    if (entry.taskId) return false
    if (entry.path !== file.path) return false
    return isDeletedEntry(entry) || isLegacyDeletionEntry(entry)
  })

  if (legacyPathDeletions.length > 0) {
    let missingDeletionTimestamp = false
    let latestDeletionTimestamp: number | undefined
    for (const entry of legacyPathDeletions) {
      const ts = getEffectiveDeletedAt(entry)
      if (ts > 0) {
        latestDeletionTimestamp =
          latestDeletionTimestamp === undefined
            ? ts
            : Math.max(latestDeletionTimestamp, ts)
      } else {
        missingDeletionTimestamp = true
      }
    }

    if (missingDeletionTimestamp) return false

    try {
      const stats = await context.app.vault.adapter.stat(file.path)
      if (!stats) return false
      const raw = stats.ctime ?? stats.mtime
      if (typeof raw !== 'number' || !Number.isFinite(raw)) return false
      if (latestDeletionTimestamp === undefined || raw <= latestDeletionTimestamp) return false

      // Clean up stale legacy deletion entries
      const remainingEntries = deletedEntries.filter((entry) => {
        if (entry.deletionType !== 'permanent') return true
        if (entry.taskId) return true
        if (!isDeletedEntry(entry)) return true
        return entry.path !== file.path
      })
      if (remainingEntries.length !== deletedEntries.length) {
        context.dayStateManager.setDeleted(remainingEntries, dateKey)
        deletedEntries = remainingEntries
      }
    } catch {
      return false
    }
  }

  // 2. If target_date exists, show only on that date
  const metaRecord = metadata as Record<string, unknown> | undefined
  const targetDate = metaRecord?.['target_date'] as string | undefined
  if (targetDate) {
    return targetDate === dateKey
  }

  const disabledWithoutTargetDate =
    metaRecord?.['routine_disabled_without_target_date'] === true
  if (disabledWithoutTargetDate) {
    return false
  }

  // 3. Fallback for existing data without target_date: show on today only
  // But respect date bounds - don't show expired or not-yet-started routines
  const routineEnd = metaRecord?.['routine_end'] as string | undefined
  if (routineEnd && routineEnd < dateKey) return false
  const routineStart = metaRecord?.['routine_start'] as string | undefined
  if (routineStart && routineStart > dateKey) return false
  const todayKey = formatDate(new Date())
  if (dateKey !== todayKey) return false

  const dueRule = RoutineService.parseFrontmatter({
    ...(metaRecord ?? {}),
    isRoutine: true,
    routine_enabled: true,
  })
  if (!dueRule) return false
  return RoutineService.isDue(dateKey, dueRule)
}

async function shouldShowNonRoutineTask(
  context: TaskLoaderHost,
  file: TFile,
  metadata: TaskFrontmatterWithLegacy | undefined,
  dateKey: string,
): Promise<boolean> {
  const originalEntries = getDeletedInstancesForDate(context, dateKey)
  const taskId = resolveTaskId(metadata)

  let deletedEntries = originalEntries
  if (taskId) {
    const promoted = promoteDeletedEntriesToTaskId(originalEntries, taskId, file.path)
    if (promoted) {
      deletedEntries = promoted
      context.dayStateManager.setDeleted(promoted, dateKey)
    }

    const hasTaskIdDeletion = deletedEntries.some(
      (entry) =>
        entry.deletionType === 'permanent' &&
        entry.taskId === taskId &&
        (isDeletedEntry(entry) || isLegacyDeletionEntry(entry)),
    )

    if (hasTaskIdDeletion) {
      return false
    }
  }

  const legacyPathDeletions = deletedEntries.filter((entry) => {
    if (entry.deletionType !== 'permanent') return false
    if (entry.taskId) return false
    if (entry.path !== file.path) return false
    return isDeletedEntry(entry) || isLegacyDeletionEntry(entry)
  })

  let missingDeletionTimestamp = false
  let latestDeletionTimestamp: number | undefined
  for (const entry of legacyPathDeletions) {
    const ts = getEffectiveDeletedAt(entry)
    if (ts > 0) {
      latestDeletionTimestamp =
        latestDeletionTimestamp === undefined
          ? ts
          : Math.max(latestDeletionTimestamp, ts)
    } else {
      missingDeletionTimestamp = true
    }
  }

  let cachedCreatedMillis: number | null | undefined
  const resolveFileCreatedMillis = async (): Promise<number | null> => {
    if (cachedCreatedMillis !== undefined) {
      return cachedCreatedMillis
    }
    try {
      const stats = await context.app.vault.adapter.stat(file.path)
      if (!stats) {
        cachedCreatedMillis = null
        return cachedCreatedMillis
      }
      const raw = stats.ctime ?? stats.mtime
      if (typeof raw === 'number' && Number.isFinite(raw)) {
        cachedCreatedMillis = raw
        return cachedCreatedMillis
      }
      cachedCreatedMillis = null
      return cachedCreatedMillis
    } catch (error) {
      console.warn('Failed to determine task visibility', error)
      cachedCreatedMillis = null
      return cachedCreatedMillis
    }
  }

  if (legacyPathDeletions.length > 0) {
    if (missingDeletionTimestamp) {
      return false
    }
    const createdMillis = await resolveFileCreatedMillis()
    if (createdMillis === null) {
      return false
    }
    if (latestDeletionTimestamp === undefined || createdMillis <= latestDeletionTimestamp) {
      return false
    }
    const remainingEntries = deletedEntries.filter((entry) => {
      if (entry.deletionType !== 'permanent') {
        return true
      }
      if (entry.taskId) {
        return true
      }
      if (!isDeletedEntry(entry)) {
        return true
      }
      return entry.path !== file.path
    })
    if (remainingEntries.length !== deletedEntries.length) {
      context.dayStateManager.setDeleted(remainingEntries, dateKey)
      deletedEntries = remainingEntries
    }
  }

  // target_date is deprecated but still used for backwards compatibility with existing data
  // Using record access to read legacy target_date field
  const nonRoutineMetaRecord = metadata as Record<string, unknown> | undefined
  const nonRoutineTargetDate = nonRoutineMetaRecord?.['target_date'] as string | undefined
  if (nonRoutineTargetDate) {
    return nonRoutineTargetDate === dateKey
  }

  const createdMillis = await resolveFileCreatedMillis()
  if (createdMillis === null) {
    return false
  }
  const createdKey = formatDate(new Date(createdMillis))
  return createdKey === dateKey
}

async function addDuplicatedInstances(
  context: TaskLoaderHost,
  dateKey: string,
  executions: NormalizedExecution[] = [],
): Promise<void> {
  try {
    const dayState = await ensureDayState(context, dateKey)
    const records = Array.isArray(dayState.duplicatedInstances)
      ? (dayState.duplicatedInstances as DuplicatedRecord[])
      : []
    const originalTasksByPath = new Map<string, TaskData>(
      context.tasks.map((task) => [task.path, task]),
    )

    for (const record of records) {
      const { instanceId, originalPath, slotKey } = record
      if (!instanceId || !originalPath) continue
      const existingInstance = context.taskInstances.find((instance) => instance.instanceId === instanceId)
      if (existingInstance) {
        existingInstance.isDuplicate = true
        const duplicateTaskData = applyDuplicatedRecordOverrides(existingInstance.task, record)
        if (duplicateTaskData !== existingInstance.task) {
          existingInstance.task = duplicateTaskData
          if (!context.tasks.includes(duplicateTaskData)) {
            context.tasks.push(duplicateTaskData)
          }
        }
        if (!existingInstance.originalSlotKey && record.originalSlotKey) {
          existingInstance.originalSlotKey = record.originalSlotKey
        }
        if (!existingInstance.createdMillis && (record.createdMillis ?? record.timestamp)) {
          existingInstance.createdMillis = record.createdMillis ?? record.timestamp
        }
        if (!existingInstance.task.taskId && record.originalTaskId) {
          existingInstance.task.taskId = record.originalTaskId
        }
        continue
      }

      const createdMillis = record.createdMillis ?? record.timestamp ?? Date.now()

      let taskData = originalTasksByPath.get(originalPath)
      if (!taskData) {
        const file = context.app.vault.getAbstractFileByPath(originalPath)
        if (file instanceof TFile) {
          const metadata = getFrontmatter(context, file)
          if (metadata) {
            const projectInfo = resolveProjectInfo(context, metadata)
            taskData = {
              file,
              frontmatter: metadata,
              path: originalPath,
              name: file.basename,
              displayTitle: deriveDisplayTitle(file, metadata, file.basename),
              project: toStringField(metadata.project),
              projectPath: projectInfo?.path,
              projectTitle: projectInfo?.title,
              recipePath: normalizeRecipeReference(metadata.recipe),
              isRoutine: metadata.isRoutine === true,
              scheduledTime: getScheduledTime(metadata) || undefined,
              reminder_time: normalizeReminderTime(metadata.reminder_time),
              taskId: record.originalTaskId ?? resolveTaskId(metadata),
            }
            originalTasksByPath.set(originalPath, taskData)
          }
        }
      }

      if (!taskData) {
        const fallbackName = originalPath.split('/').pop()?.replace(/\.md$/u, '') ?? originalPath
        taskData = {
          file: null,
          frontmatter: {},
          path: originalPath,
          name: fallbackName,
          displayTitle: deriveDisplayTitle(null, undefined, fallbackName),
          isRoutine: false,
          taskId: record.originalTaskId,
        }
      }

      if (!taskData.taskId && record.originalTaskId) {
        taskData.taskId = record.originalTaskId
      }

      const duplicateTaskData = applyDuplicatedRecordOverrides(taskData, record)
      context.tasks.push(duplicateTaskData)

      const matchedExecution = executions.find((e) => e.instanceId === instanceId)
      const instance: TaskInstance = {
        task: duplicateTaskData,
        instanceId,
        state: matchedExecution ? 'done' : 'idle',
        slotKey: slotKey
          ?? (matchedExecution?.slotKey)
          ?? context.getSectionConfig().calculateSlotKeyFromTime(duplicateTaskData.scheduledTime)
          ?? DEFAULT_SLOT_KEY,
        date: dateKey,
        createdMillis,
        isDuplicate: true,
        ...(matchedExecution ? {
          startTime: parseDateTime(matchedExecution.startTime, dateKey),
          stopTime: parseDateTime(matchedExecution.stopTime, dateKey),
          executedTitle: matchedExecution.taskTitle,
          ...(matchedExecution.executionComment !== undefined ? { comment: matchedExecution.executionComment } : {}),
          ...(matchedExecution.focusLevel !== undefined ? { focusLevel: matchedExecution.focusLevel } : {}),
          ...(matchedExecution.energyLevel !== undefined ? { energyLevel: matchedExecution.energyLevel } : {}),
        } : {}),
      }

      if (
        isVisibleInstance(
          context,
          instance.instanceId,
          duplicateTaskData.path,
          dateKey,
          duplicateTaskData.taskId,
          { ignorePathHidden: true },
        )
      ) {
        context.taskInstances.push(instance)
      }
    }
  } catch (error) {
    console.error('Failed to restore duplicated instances', error)
  }
}

function applyDuplicatedRecordOverrides(taskData: TaskData, record: DuplicatedRecord): TaskData {
  const hasScheduleOverride =
    record.scheduledTime !== undefined || record.reminderTime !== undefined
  if (!hasScheduleOverride) {
    return taskData
  }

  const frontmatter = {
    ...(taskData.frontmatter ?? {}),
  }
  const cloned: TaskData = {
    ...taskData,
    frontmatter,
  }

  if (record.scheduledTime !== undefined) {
    if (record.scheduledTime === null) {
      delete cloned.scheduledTime
      delete frontmatter.scheduled_time
    } else {
      cloned.scheduledTime = record.scheduledTime
      frontmatter.scheduled_time = record.scheduledTime
    }
    delete frontmatter['開始時刻']
  }

  if (record.reminderTime !== undefined) {
    if (record.reminderTime === null) {
      delete cloned.reminder_time
      delete frontmatter.reminder_time
    } else {
      const normalized = normalizeReminderTime(record.reminderTime)
      if (normalized) {
        cloned.reminder_time = normalized
        frontmatter.reminder_time = normalized
      } else {
        delete cloned.reminder_time
        delete frontmatter.reminder_time
      }
    }
  }

  return cloned
}

async function ensureDayState(context: TaskLoaderHost, dateKey: string): Promise<DayState> {
  const manager = context.dayStateManager
  if (manager) {
    const state = await manager.ensure(dateKey)
    if (migrateDayStateSlotKeys(context, state)) {
      await manager.persist(dateKey)
    }
    return state
  }
  return createEmptyDayState()
}

function migrateDayStateSlotKeys(context: TaskLoaderHost, state: DayState): boolean {
  const config = context.getSectionConfig()
  let mutated = false

  // Migrate slotOverrides – keep manual assignments by mapping old keys to new boundaries
  if (state.slotOverrides) {
    for (const [key, val] of Object.entries(state.slotOverrides)) {
      if (val && val !== 'none' && !config.isValidSlotKey(val)) {
        const migratedSlotKey = config.migrateSlotKey(val)
        state.slotOverrides[key] = migratedSlotKey

        // Update metadata so migrated value is persisted across syncs
        if (!state.slotOverridesMeta) state.slotOverridesMeta = {}
        state.slotOverridesMeta[key] = {
          ...(state.slotOverridesMeta[key] ?? {}),
          slotKey: migratedSlotKey,
          updatedAt: Date.now()
        }
        mutated = true
      }
    }
  }

  // Migrate slotOverridesMeta – map invalid slot keys to current boundaries
  if (state.slotOverridesMeta) {
    for (const [key, entry] of Object.entries(state.slotOverridesMeta)) {
      if (entry?.slotKey && !config.isValidSlotKey(entry.slotKey)) {
        state.slotOverridesMeta[key] = {
          ...entry,
          slotKey: config.migrateSlotKey(entry.slotKey),
          updatedAt: Date.now()
        }
        mutated = true
      }
    }
  }

  // Migrate duplicatedInstances – clear invalid slotKey/originalSlotKey for downstream re-calculation
  if (Array.isArray(state.duplicatedInstances)) {
    for (const dup of state.duplicatedInstances) {
      const dupRecord = dup
      if (dupRecord.slotKey && !config.isValidSlotKey(dupRecord.slotKey)) {
        dupRecord.slotKey = undefined
        mutated = true
      }
      if (dupRecord.originalSlotKey && !config.isValidSlotKey(dupRecord.originalSlotKey)) {
        dupRecord.originalSlotKey = undefined
        mutated = true
      }
    }
  }

  // Migrate orders and ordersMeta – discard entries with invalid slot keys
  if (state.orders && Object.keys(state.orders).length > 0) {
    const newOrders = new Map<string, number>()
    const newOrdersMeta = new Map<string, { order: number; updatedAt: number }>()

    for (const [oldKey, oldOrder] of Object.entries(state.orders)) {
      const sepIdx = oldKey.indexOf('::')
      if (sepIdx >= 0) {
        const slotPart = oldKey.slice(sepIdx + 2)
        if (slotPart && slotPart !== 'none' && !config.isValidSlotKey(slotPart)) {
          mutated = true
          continue // Discard orders with invalid slot keys
        }
      }
      newOrders.set(oldKey, oldOrder)
      const incomingMeta = state.ordersMeta?.[oldKey]
      if (incomingMeta) {
        newOrdersMeta.set(oldKey, { ...incomingMeta })
      }
    }

    if (mutated) {
      state.orders = Object.fromEntries(newOrders)
      if (state.ordersMeta) {
        state.ordersMeta = Object.fromEntries(newOrdersMeta)
      }
    }
  }

  return mutated
}

function getDeletedInstancesForDate(context: TaskLoaderHost, dateKey: string): DeletedInstance[] {
  const manager = context.dayStateManager
  if (manager) {
    return manager.getDeleted(dateKey) ?? []
  }
  return []
}

function isVisibleInstance(
  context: TaskLoaderHost,
  instanceId: string,
  path: string,
  dateKey: string,
  taskId?: string,
  options: { ignorePathHidden?: boolean } = {},
): boolean {
  const manager = context.dayStateManager
  const hasManager = Boolean(manager)
  if (manager?.isDeleted({ instanceId, path, dateKey, taskId })) {
    return false
  }

  if (manager) {
    const hiddenEntries = typeof manager.getHidden === 'function' ? manager.getHidden(dateKey) : null
    if (Array.isArray(hiddenEntries)) {
      const hasInstanceHidden = hiddenEntries.some((entry) => {
        if (!entry || typeof entry === 'string') {
          return false
        }
        if (!isHiddenEntry(entry)) {
          return false
        }
        return entry.instanceId === instanceId
      })
      if (hasInstanceHidden) {
        return false
      }
      const hasPathHidden = hiddenEntries.some((entry) => {
        if (!entry) return false
        if (typeof entry === 'string') {
          return entry === path
        }
        if (!isHiddenEntry(entry)) {
          return false
        }
        return entry.instanceId === null && entry.path === path
      })
      if (hasPathHidden && !options.ignorePathHidden) {
        return false
      }
    } else if (manager.isHidden({ instanceId, path, dateKey })) {
      return false
    }
  }

  if (context.isInstanceDeleted?.(instanceId, path, dateKey, taskId)) {
    return false
  }
  if (!hasManager && !options.ignorePathHidden && context.isInstanceHidden?.(instanceId, path, dateKey)) {
    return false
  }
  return true
}

function resolveProjectInfo(
  context: TaskLoaderHost,
  metadata: TaskFrontmatterWithLegacy | undefined,
): { path?: string; title?: string } | undefined {
  if (!metadata) return undefined

  const explicitPath = toStringField(
    (metadata as Record<string, unknown>).project_path,
  )
  if (explicitPath) {
    return {
      path: explicitPath,
      title: extractProjectTitle(metadata.project),
    }
  }

  const title = extractProjectTitle(metadata.project)
  if (!title) return undefined

  const projectFolderPath = context.plugin.pathManager.getProjectFolderPath()
  const candidates = projectFolderPath
    ? listFilesInFolder(context.app, projectFolderPath, { markdownOnly: true })
    : []
  const file = candidates.find((candidate) => candidate.basename === title)
  if (!file) return { title }
  return { title, path: file.path }
}

function extractProjectTitle(projectField: unknown): string | undefined {
  const value = toStringField(projectField)
  if (!value) return undefined
  const wikilinkMatch = value.match(/\[\[([^\]]+)\]\]/u)
  if (wikilinkMatch) {
    return wikilinkMatch[1]
  }
  return value
}

function getFrontmatter(context: TaskLoaderHost, file: TFile): TaskFrontmatterWithLegacy | undefined {
  const cache = context.app.metadataCache.getFileCache(file)
  return cache?.frontmatter as TaskFrontmatterWithLegacy | undefined
}

/**
 * The note's own frontmatter, for when the metadata cache has none. Right
 * after a note is rewritten (the task IDs written at startup, an edit from
 * another device) Obsidian re-reads it, and meanwhile getFileCache() has no
 * frontmatter: a list loaded then would see no `tags: task` and leave the
 * task out until the next reload.
 */
function parseFrontmatterFromContent(content: string): TaskFrontmatterWithLegacy | undefined {
  const info = getFrontMatterInfo(content)
  if (!info.exists) return undefined
  try {
    const parsed: unknown = parseYaml(info.frontmatter)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    return parsed as TaskFrontmatterWithLegacy
  } catch {
    return undefined
  }
}

export function isTaskFile(
  content: string,
  frontmatter: Pick<TaskFrontmatterWithLegacy, 'tags' | 'estimatedMinutes'> | undefined,
): boolean {
  // Check for #task tag in content (legacy support)
  if (content.includes('#task')) return true
  // Check for 'task' in frontmatter tags (new format)
  if (frontmatter?.tags) {
    const tags = frontmatter.tags
    if (Array.isArray(tags) && tags.includes('task')) return true
    if (typeof tags === 'string' && tags === 'task') return true
  }
  // Legacy: check for estimatedMinutes
  if (frontmatter?.estimatedMinutes) return true
  return false
}

function deriveDisplayTitle(
  file: TFile | null,
  metadata: TaskFrontmatterWithLegacy | undefined,
  fallbackTitle: string | undefined,
): string {
  return resolveTaskDisplayTitle(metadata, file?.basename, fallbackTitle)
    ?? 'Untitled task'
}

function getTaskFiles(context: TaskLoaderHost): TFile[] {
  const folderPath = context.plugin.pathManager.getTaskFolderPath()
  return listFilesInFolder(context.app, folderPath, { markdownOnly: true })
}

function toStringField(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined
}

/**
 * The id of a task's own instance for a day: the one the loader makes for a
 * task that has not run that day. It is the same on every load, so anything
 * keyed by it — comments, a temporary deletion, a hidden instance — still
 * finds it after the view reloads (a random id here lost them on reload).
 * Duplicates, moves and runs keep their own stored ids. The `path_date_` shape
 * matches the ids generated elsewhere, which some readers parse.
 */
export function baseInstanceId(path: string, dateKey: string): string {
  return `${path}_${dateKey}_base`
}

function derivePathFromInstanceId(instanceId: string | undefined): string | undefined {
  if (!instanceId) {
    return undefined
  }
  const match = instanceId.match(/^(.*)_\d{4}-\d{2}-\d{2}_/)
  const candidate = match?.[1]
  return typeof candidate === 'string' && candidate.trim().length > 0 ? candidate : undefined
}

function deriveTitleFromPath(path: string | undefined): string | undefined {
  if (!path) {
    return undefined
  }
  const parts = path.split('/')
  const filename = parts[parts.length - 1]
  if (!filename) {
    return undefined
  }
  return filename.endsWith('.md') ? filename.slice(0, -3) : filename
}

function parseDateTime(time: string | undefined, dateKey: string): Date | undefined {
  if (!time) return undefined
  const [year, month, day] = dateKey.split('-').map((value) => Number.parseInt(value, 10))
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) {
    return undefined
  }
  const [hours, minutes, seconds] = time.split(':').map((value) => Number.parseInt(value, 10))
  return new Date(
    year,
    month - 1,
    day,
    Number.isFinite(hours) ? hours : 0,
    Number.isFinite(minutes) ? minutes : 0,
    Number.isFinite(seconds) ? seconds : 0,
  )
}

function formatDate(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function createEmptyDayState(): DayState {
  return {
    hiddenRoutines: [],
    deletedInstances: [],
    duplicatedInstances: [],
    slotOverrides: {},
    orders: {},
  }
}
