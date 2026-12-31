import { ChangedElsewhereError, noticeChangedElsewhere } from '@/utils/changedElsewhere'
import { Notice, TFile, normalizePath, type App } from 'obsidian'
import { t } from '@/i18n'
import type { TaskChutePluginLike } from '@/types'
import { resolveTaskProjectFile } from './ProjectInstructionsProvider'
import {
  InstructionsChangedError,
  ProjectInstructionsStore,
  aiRoomsRoot,
  projectsFolderOf,
  type ShownInstructions,
  type UnlinkedRoomInstructions,
} from './ProjectInstructionsStore'
import { parentPath } from './roomFiles'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { ProjectEditModal, type ProjectEditValue } from './ui/ProjectEditModal'
import type { LinkCandidate } from '@/ui/task/AiTaskLinkRows'
import { assertProjectGoalAsShown, projectGoalFieldOptions, saveProjectGoal } from './projectGoalField'
import { ProjectRenameError, planProjectRename, renameProject } from './renameProject'
import { applyProjectLink } from '../projectLink'
import { projectName } from '../projectName'
import { isAiTaskLicensed } from '@/features/ai-task/availability'
import { readParentTaskPath, readProjectTasks } from '@/features/goal/GoalTreeData'
import type { TreeTaskNode } from '@/features/goal/GoalTreeModel'
import { PARENT_TASK_KEY, getGoalFolderPath } from '@/features/goal/GoalConfig'
import { readLinkedGoal } from '@/features/goal/EffectiveGoal'
import { offersCreateWithAi, projectSessionUnavailableReason } from '@/features/goal/createWithAi'
import type { AiLaunchChoice } from '@/features/ai-task/config/aiLaunchChoice'
import { pickAiLaunch } from '@/features/goal/ui/AiLaunchPicker'
import { notifyPickChanged } from '@/features/goal/pickedLaunchSupport'
import { capturePickedReferences, noteRevision } from '@/features/goal/pickedReferences'
import { startProjectSession } from '@/features/goal/goalSession'
import { markProjectInProgress } from '../markProjectInProgress'
import { TaskCreationService } from '@/features/core/services/TaskCreationService'
import { formatDate } from '@/utils/date'

type EditorPlugin = Pick<TaskChutePluginLike, 'app' | 'pathManager' | 'settings' | 'manifest'> & {
  licenseManager?: { isActive: () => boolean }
  /** For "Brainstorm with AI" (Pro). */
  aiTaskManager?: unknown
}

/**
 * The project a note belongs to, for editing its AI instructions (LEV-419):
 * a project note itself, or the project an instructions note points back to.
 * Null for anything else, so the command stays out of the way there.
 */
export function resolveProjectForInstructions(
  plugin: Pick<TaskChutePluginLike, 'app' | 'pathManager'>,
  file: TFile | null | undefined,
): TFile | null {
  if (!(file instanceof TFile) || file.extension !== 'md') return null
  const folder = plugin.pathManager.getProjectFolderPath()?.trim()
  if (!folder) return null
  const root = normalizePath(folder)
  const store = new ProjectInstructionsStore(plugin.app, aiRoomsRoot(plugin.pathManager), projectsFolderOf(plugin.pathManager))
  if (store.isRoomNote(file)) {
    // A room's AGENTS.md: edit the project whose link points at it.
    return (
      listFilesInFolder(plugin.app, root, { markdownOnly: true }).find(
        (project) => store.findNote(project)?.path === file.path,
      ) ?? null
    )
  }
  if (!file.path.startsWith(`${root}/`)) return null
  if (!store.isInstructionsNote(file)) return file
  // An instructions note: edit the project it was written for.
  const frontmatter = plugin.app.metadataCache.getFileCache(file)?.frontmatter
  const project = resolveTaskProjectFile(plugin.app, file.path, frontmatter)
  return project && !store.isInstructionsNote(project) ? project : null
}

/** The name people see for a project: its title, without the configured prefix. */
export function projectDisplayName(plugin: EditorPlugin, file: TFile): string {
  const frontmatter = plugin.app.metadataCache.getFileCache(file)?.frontmatter
  return projectName(file.basename, frontmatter, plugin.settings.projectTitlePrefix ?? '')
}

/**
 * Opens a project's "Edit" dialog: its name, its AI instructions (LEV-419,
 * Pro only), its goal while goals are on (LEV-421), and its tasks, each of
 * which can be renamed or taken out of the project. The project board's
 * pencil, the goal tree's "Edit" and the "Edit project AI instructions"
 * command all come here, so the dialog is the same wherever it is opened from.
 */
export async function openProjectInstructionsEditor(
  plugin: EditorPlugin,
  projectFile: TFile,
  options: { projectName?: string; onSaved?: () => void } = {},
): Promise<void> {
  if (await plugin.pathManager.resolveGroupFolderPath?.('task') === null) return
  const app: App = plugin.app
  const store = new ProjectInstructionsStore(app, aiRoomsRoot(plugin.pathManager), projectsFolderOf(plugin.pathManager))
  // Without Pro there is no field, so the AGENTS.md is neither shown nor written.
  let instructions: string | undefined
  let instructionsHint: string | undefined
  let unlinked: UnlinkedRoomInstructions | null = null
  if (isAiTaskLicensed(plugin)) {
    instructions = ''
    try {
      instructions = await store.read(projectFile)
      if (!instructions && !store.findNote(projectFile)) {
        unlinked = await store.findUnlinkedRoomInstructions(projectFile)
        if (unlinked) {
          instructions = unlinked.text
          instructionsHint = unlinked.fromBrokenLink
            ? t(
                'projectInstructions.existingLinkedFolderHint',
                'Found in {path}. Saving links it to this project.',
                { path: unlinked.folder },
              )
            : t(
                'projectInstructions.existingFolderHint',
                'Found in a folder with the same name. Saving links it to this project.',
              )
        }
      }
    } catch (error) {
      console.error('[ProjectInstructions] Failed to read project instructions', error)
      // No field: an empty one would look like a project without instructions, and could be saved over them.
      instructions = undefined
      instructionsHint = t(
        'projectInstructions.readFailed',
        'Could not read the AI instructions. Saving here leaves them as they are. To try again, open this again.',
      )
    }
  }
  const shown: ShownInstructions = { text: instructions ?? '', linksMoved: false }
  const currentName = options.projectName ?? projectDisplayName(plugin, projectFile)
  const goalOptions = projectGoalFieldOptions(app, plugin.settings, projectFile)
  let shownGoal = goalOptions.currentGoalPath ? app.vault.getFileByPath(goalOptions.currentGoalPath) : null
  const tasks = readProjectTasks(app, plugin.pathManager, projectFile.path, new Date())
  const addableTasks = listAddableTasks(plugin, projectFile)
  new ProjectEditModal({
    app,
    mode: 'edit',
    projectName: currentName,
    instructions,
    instructionsHint,
    tasks,
    addableTasks,
    ...goalOptions,
    onSubmit: async (value) => {
      await save(value)
    },
    // Pro: "Brainstorm with AI" asks which AI, saves, closes, and talks the project through in the goal tree's terminal.
    ...(offersCreateWithAi(plugin)
      ? {
          withAiUnavailableReason: projectSessionUnavailableReason(plugin),
          chooseAi: (button: HTMLElement) => pickAiLaunch(button, plugin, 'project', true),
          onSubmitWithAi: async (value: ProjectEditValue, choice?: AiLaunchChoice) => {
            const isGoalEdited = value.goalPath !== (shownGoal?.path ?? null)
            const saved = await save(value)
            // What was just saved, not the metadata cache, which may not have caught up
            // yet: only the task changes that went through, under the names they were saved as.
            const existingTasks = savedTaskNames(tasks, saved.applied, addableTasks)
            void startProjectBrainstorm(plugin, projectFile, {
              choice,
              goal: savedGoal(plugin, projectFile, isGoalEdited ? value.goalPath : undefined),
              existingTasks,
              instructionsNote: saved.note,
            })
          },
        }
      : {}),
  }).openWithFocus()

  /**
   * Saves the dialog. Resolves to the project's AGENTS.md (if it has one),
   * whether every task change went through, and the names the renamed tasks
   * were saved under (a name a file cannot carry is cleaned up).
   */
  async function save({ title, instructions: next, goalPath, renamedTasks, removedTaskPaths, addedTaskPaths, newTaskNames }: ProjectEditValue): Promise<SavedProject> {
    let target: string | null
    try {
      target =
        title.trim() === currentName.trim()
          ? null
          : planProjectRename(app, plugin.settings.projectTitlePrefix ?? '', projectFile, title)
    } catch (error) {
      if (error instanceof ProjectRenameError && error.reason === 'taken') {
        new Notice(t('projectInstructions.renameTaken', 'A project named "{name}" already exists.', { name: title }))
      } else if (error instanceof ProjectRenameError && error.reason === 'empty') {
        // Only characters a file name cannot carry, such as "///".
        new Notice(t('projectInstructions.renameEmpty', 'That name cannot be used for a project note.'))
      }
      throw error
    }
    const taskRenames = planTaskRenames(app, renamedTasks)
    const hadNote = store.findNote(projectFile) !== null
    let note: TFile | null
    let madeFolder: string | null = null
    try {
      assertProjectGoalAsShown(app, plugin.settings, projectFile, goalPath, shownGoal)
      if (unlinked && next !== null && next.trim() === '') {
        // Emptied the text found in a same-name folder: the user does not want
        // it. Leave that AGENTS.md and the folder alone, and link nothing.
        note = null
      } else if (unlinked && next !== null) {
        const adopted = unlinked
        note = await store.adoptRoomFromEditor(projectFile, adopted, next)
        madeFolder = adopted.folder
        unlinked = null
      } else {
        note = next === null ? store.findNote(projectFile) : await store.save(projectFile, next, shown)
        if (!hadNote && note && store.isRoomNote(note)) madeFolder = parentPath(note.path)
      }
      // A failure below keeps the dialog open: its next save starts from what this one wrote.
      if (next !== null && !unlinked) shown.text = next
      await saveProjectGoal(app, plugin.settings, projectFile, goalPath, shownGoal)
      if (goalPath !== undefined) shownGoal = goalPath ? app.vault.getFileByPath(goalPath) : null
      if (target || taskRenames.length > 0) shown.linksMoved = true
    } catch (error) {
      if (error instanceof ChangedElsewhereError) {
        noticeChangedElsewhere()
        throw error
      }
      if (error instanceof InstructionsChangedError) {
        new Notice(
          t(
            'projectInstructions.changedExternally',
            'AGENTS.md was changed outside this dialog, so nothing was saved. What you wrote is still here. Copy it, then open this again to see the latest text.',
          ),
        )
        throw error
      }
      console.error('[ProjectInstructions] Failed to save project instructions', error)
      new Notice(t('projectInstructions.saveFailed', 'Could not save the AI instructions.'))
      throw error
    }
    // Keyed by the paths the dialog showed: a rename below moves the files.
    const savedNames = new Map<string, string>()
    for (const plan of taskRenames) {
      const entered = renamedTasks.find((task) => task.path === plan.file.path)?.name
      const name = plan.target ? plan.target.slice(plan.target.lastIndexOf('/') + 1).replace(/\.md$/, '') : entered
      if (name) savedNames.set(plan.file.path, name)
    }
    // A failure here still closes the dialog: its rows would name paths a rename already moved.
    let tasksFailed = false
    const progress: TaskChangeProgress = { linked: new Set(), removed: new Set(), renamed: new Set() }
    try {
      await saveTaskChanges(app, taskRenames, removedTaskPaths, { project: projectFile, addedPaths: addedTaskPaths }, progress)
    } catch (error) {
      console.error('[ProjectInstructions] Failed to change the tasks', error)
      tasksFailed = true
    }
    // New tasks are made after the planned renames, so none takes a name a rename was
    // checked against, and each one on its own: one that fails leaves the others linked.
    // Made for today, like the goal tree's "+".
    const createdNames: string[] = []
    for (const name of newTaskNames) {
      try {
        const created = await new TaskCreationService(plugin).createTaskFile(name, formatDate(new Date()))
        await saveTaskChanges(app, [], [], { project: projectFile, addedPaths: [created.path] })
        createdNames.push(created.basename)
      } catch (error) {
        console.error('[ProjectInstructions] Failed to make a task', error)
        tasksFailed = true
      }
    }
    // Renamed last, then the AI room is given the new name too.
    if (target) {
      try {
        const oldBasename = projectFile.basename
        await renameProject(app, projectFile, target)
        await store.followProjectRename(projectFile, oldBasename, note)
      } catch (error) {
        console.error('[ProjectInstructions] Failed to rename the project', error)
        new Notice(t('projectInstructions.renameFailed', 'Could not rename the project.'))
        throw error
      }
    }
    if (tasksFailed) {
      new Notice(t('projectInstructions.tasksFailed', 'Saved the project, but could not change all of its tasks.'))
    } else if (madeFolder) {
      const shownFolder = note && store.isRoomNote(note) ? parentPath(note.path) : madeFolder
      new Notice(t('projectInstructions.roomMade', 'Prepared the project AI folder: {path}', { path: shownFolder }))
    } else {
      new Notice(t('projectInstructions.saved', 'Saved.'), 1500)
    }
    options.onSaved?.()
    const applied: AppliedTaskChanges = {
      renamedTasks: renamedTasks
        .filter((task) => progress.renamed.has(task.path))
        .map((task) => ({ path: task.path, name: savedNames.get(task.path) ?? task.name })),
      removedTaskPaths: removedTaskPaths.filter((path) => progress.removed.has(path)),
      addedTaskPaths: addedTaskPaths.filter((path) => progress.linked.has(path)),
      newTaskNames: createdNames,
    }
    return { note, applied }
  }
}

interface SavedProject {
  note: TFile | null
  /** The task changes that went through, keyed by the paths the dialog showed. */
  applied: AppliedTaskChanges
}

type AppliedTaskChanges = Pick<ProjectEditValue, 'renamedTasks' | 'removedTaskPaths' | 'addedTaskPaths'> & {
  newTaskNames: string[]
}

/** The paths, as the dialog showed them, whose change {@link saveTaskChanges} has made. */
export interface TaskChangeProgress {
  linked: Set<string>
  removed: Set<string>
  renamed: Set<string>
}

/**
 * The project's brainstorm, as its row's AI ▾ → "Brainstorm" starts it in the
 * goal tree: a project not started yet is marked in progress once it begins.
 * The dialog has just saved the notes, so it starts on them as they are.
 */
async function startProjectBrainstorm(
  plugin: EditorPlugin,
  projectFile: TFile,
  context: { choice?: AiLaunchChoice; goal: TFile | null; existingTasks: string[]; instructionsNote: TFile | null },
): Promise<void> {
  const runId = await startProjectSession(plugin, projectFile, { mode: 'brainstorm', anyRevision: true, ...context })
  if (runId) await markProjectInProgress(plugin.app, projectFile)
}

/** Read membership on confirmation, including subtasks hidden by the current tree filter. */
export function currentProjectTaskNames(plugin: EditorPlugin, path: string): string[] {
  const tasks = readProjectTasks(plugin.app, plugin.pathManager, path, new Date())
  return savedTaskNames(tasks, { renamedTasks: [], removedTaskPaths: [], addedTaskPaths: [] }, [])
}

export async function brainstormProjectFromBoard(
  plugin: EditorPlugin, project: TFile, anchor: HTMLElement, cardCurrent?: () => boolean,
): Promise<string | undefined> {
  const revision = noteRevision(plugin.app, project)
  const store = new ProjectInstructionsStore(plugin.app, aiRoomsRoot(plugin.pathManager), projectsFolderOf(plugin.pathManager))
  const goal = savedGoal(plugin, project, undefined)
  const instructionsNote = store.findNote(project)
  const linksCurrent = capturePickedReferences(plugin.app, plugin.settings, 'project', project)
  const current = () => anchor.isConnected && revision.current() && (!cardCurrent || cardCurrent())
    && !projectSessionUnavailableReason(plugin)
  const choice = await pickAiLaunch(anchor, plugin, 'project', true, { current })
  if (!choice) return
  if (!current() || !linksCurrent()) {
    notifyPickChanged()
    return
  }
  const runId = await startProjectSession(plugin, project, {
    mode: 'brainstorm', choice, goal, instructionsNote, goalCurrent: linksCurrent, revision,
    existingTasks: currentProjectTaskNames(plugin, project.path),
  })
  if (runId && revision.current()) return markProjectInProgress(plugin.app, project)
}

/** The project's goal after saving: the one chosen in the dialog, or the one it already had. */
function savedGoal(plugin: EditorPlugin, projectFile: TFile, goalPath: string | null | undefined): TFile | null {
  const { app } = plugin
  if (goalPath === null) return null
  if (goalPath !== undefined) {
    const chosen = app.vault.getAbstractFileByPath(goalPath)
    return chosen instanceof TFile ? chosen : null
  }
  const folder = getGoalFolderPath(plugin.settings)
  return folder ? readLinkedGoal(app, projectFile.path, app.metadataCache.getFileCache(projectFile)?.frontmatter, folder) : null
}

/**
 * The names of the project's tasks once the dialog is saved: the ones it
 * showed, renamed, without the removed ones, with the ones added from
 * outside or made in the dialog.
 */
export function savedTaskNames(
  shown: readonly TreeTaskNode[],
  value: Pick<ProjectEditValue, 'renamedTasks' | 'removedTaskPaths' | 'addedTaskPaths'> & { newTaskNames?: string[] },
  addable: readonly LinkCandidate[],
): string[] {
  const removed = new Set(value.removedTaskPaths)
  const renamed = new Map(value.renamedTasks.map((task) => [task.path, task.name]))
  const names: string[] = []
  // Every task by itself, subtasks too: the dialog lists a removed task's subtasks
  // as removed, so a subtask whose own removal failed is still the project's.
  const collect = (tasks: readonly TreeTaskNode[]) => {
    for (const task of tasks) {
      if (!removed.has(task.path)) names.push(renamed.get(task.path) ?? task.name)
      collect(task.subtasks)
    }
  }
  collect(shown)
  const addableNames = new Map(addable.map((candidate) => [candidate.id, candidate.name]))
  for (const path of value.addedTaskPaths) {
    const name = renamed.get(path) ?? addableNames.get(path)
    if (name) names.push(name)
  }
  names.push(...(value.newTaskNames ?? []))
  return names
}

/**
 * The tasks a project's "Edit" dialog can add: every task note not linked to
 * it yet, by name, with the project it is in now as context (adding moves it,
 * since a task has one project).
 */
export function listAddableTasks(plugin: EditorPlugin, projectFile: TFile): LinkCandidate[] {
  const { app } = plugin
  const candidates: LinkCandidate[] = []
  for (const file of listFilesInFolder(app, plugin.pathManager.getTaskFolderPath(), { markdownOnly: true })) {
    const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter
    const current = resolveTaskProjectFile(app, file.path, frontmatter)
    if (current?.path === projectFile.path) continue
    const title: unknown = frontmatter?.title
    candidates.push({
      id: file.path,
      name: typeof title === 'string' && title.trim() ? title.trim() : file.basename,
      ...(current ? { context: projectDisplayName(plugin, current) } : {}),
    })
  }
  return candidates.sort((a, b) => a.name.localeCompare(b.name, 'ja'))
}

/** A task's rename: a new note path, or null when only its `title` changes. */
export interface TaskRenamePlan {
  file: TFile
  target: string | null
}

/**
 * Where each renamed task's note goes. A task is renamed like a project
 * note (no prefix): the note itself, and its `title` when it has one, so
 * TaskChute follows it as it does any rename. Throws, after saying which,
 * when a name is empty or taken (by a note, or by another rename here),
 * before anything is saved.
 */
export function planTaskRenames(app: App, renamed: readonly { path: string; name: string }[]): TaskRenamePlan[] {
  const plans: TaskRenamePlan[] = []
  const targets = new Set<string>()
  for (const { path, name } of renamed) {
    const file = app.vault.getAbstractFileByPath(path)
    if (!(file instanceof TFile)) continue
    try {
      const target = planProjectRename(app, '', file, name)
      if (target) {
        if (targets.has(target.toLowerCase())) throw new ProjectRenameError('taken')
        targets.add(target.toLowerCase())
        plans.push({ file, target })
      } else if (typeof app.metadataCache.getFileCache(file)?.frontmatter?.title === 'string') {
        // The note keeps its name; the title shown in place of it follows.
        plans.push({ file, target: null })
      }
    } catch (error) {
      if (error instanceof ProjectRenameError) {
        new Notice(
          error.reason === 'taken'
            ? t('projectInstructions.taskRenameTaken', 'A note named "{name}" already exists.', { name })
            : t('projectInstructions.taskRenameEmpty', 'That name cannot be used for a task note.'),
        )
      }
      throw error
    }
  }
  return plans
}

/**
 * Takes tasks out of the project (their notes stay), then renames the others.
 * A removed task whose parent task stays loses that parent too, or the tree
 * would still show it under a task of the project.
 */
export async function saveTaskChanges(
  app: App,
  renames: readonly TaskRenamePlan[],
  removedPaths: readonly string[],
  added?: { project: TFile; addedPaths: readonly string[] },
  progress?: TaskChangeProgress,
): Promise<void> {
  // Added first, before a rename here moves a note the link is written to.
  for (const path of added?.addedPaths ?? []) {
    const file = app.vault.getAbstractFileByPath(path)
    if (!(file instanceof TFile)) continue
    // Linked from the task, as Obsidian would: a task named like the project would take a bare name.
    const link = app.metadataCache.fileToLinktext(added!.project, file.path, true)
    await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      applyProjectLink(fm, link)
    })
    progress?.linked.add(path)
  }
  const removed = new Set(removedPaths)
  for (const path of removedPaths) {
    const file = app.vault.getAbstractFileByPath(path)
    if (!(file instanceof TFile)) continue
    const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter
    const parent = readParentTaskPath(app, path, frontmatter)
    const keepsParent = parent !== null && removed.has(parent)
    await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      applyProjectLink(fm, null)
      if (!keepsParent) delete fm[PARENT_TASK_KEY]
    })
    progress?.removed.add(path)
  }
  for (const { file, target } of renames) {
    const shownPath = file.path
    if (target) {
      await renameProject(app, file, target)
    } else {
      await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
        fm.title = file.basename
      })
    }
    progress?.renamed.add(shownPath)
  }
}
