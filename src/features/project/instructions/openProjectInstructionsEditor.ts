import { Notice, TFile, normalizePath, type App, type Scope } from 'obsidian'
import { t } from '@/i18n'
import type { TaskChutePluginLike } from '@/types'
import { resolveTaskProjectFile } from './ProjectInstructionsProvider'
import { PROJECT_INSTRUCTIONS_LINK_KEY, readProjectInstructionsLink, stripFrontmatter } from './ProjectInstructionsConfig'
import { ProjectInstructionsStore, aiRoomsRoot } from './ProjectInstructionsStore'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { ProjectEditModal, type ProjectEditValue } from './ui/ProjectEditModal'
import type { LinkCandidate } from '@/ui/task/AiTaskLinkRows'
import { EditorRenameLinks } from './EditorRenameLinks'
import { followDraftLinks } from './linkRewrites'
import { projectGoalFieldOptions, saveProjectGoal } from './projectGoalField'
import { ProjectRenameError, moveProjectNote, planProjectRename } from './renameProject'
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
import { canUsePickedLaunch, checkPickedEffort, notifyPickChanged } from '@/features/goal/pickedLaunchSupport'
import { capturePickedReferences, noteRevision } from '@/features/goal/pickedReferences'
import { startProjectSession } from '@/features/goal/goalSession'
import { markProjectInProgress } from '../markProjectInProgress'
import { TaskCreationService } from '@/features/core/services/TaskCreationService'
import { formatDate } from '@/utils/date'

class StaleProjectTaskError extends Error {}
class StaleGoalError extends Error {}

interface PreviousProject {
  fields: Record<string, unknown>
  target: TFile | null
}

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
  const store = new ProjectInstructionsStore(plugin.app, aiRoomsRoot(plugin.pathManager))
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
  const app: App = plugin.app
  const store = new ProjectInstructionsStore(app, aiRoomsRoot(plugin.pathManager))
  const snapshot = (file: TFile) => noteRevision(app, file)
  // A draft belongs to what was read, including the absence of a link.
  // Reopening the picker must never adopt a different target.
  let project = snapshot(projectFile)
  let loadedNote: ReturnType<typeof snapshot> | null = null
  const cachedLink = () => readProjectInstructionsLink(app.metadataCache.getFileCache(projectFile)?.frontmatter)
  let diskLink = cachedLink()
  // A first save followed by a rename can land in the index in two steps.
  // Accept only the initial link and the links this dialog actually wrote.
  const expectedLinks = new Set([diskLink])
  let awaitingIndex = false
  // Without Pro there is no field, so the AGENTS.md is neither shown nor written.
  let instructions: string | undefined
  if (isAiTaskLicensed(plugin)) {
    const linked = store.findNote(projectFile)
    if (linked) loadedNote = snapshot(linked)
    instructions = ''
    try {
      instructions = await store.read(projectFile)
    } catch (error) {
      console.error('[ProjectInstructions] Failed to read project instructions', error)
    }
  }
  let pendingRename: {
    oldBasename: string
    note: TFile | null
    instructions: string | null
    updateTitle?: Awaited<ReturnType<typeof moveProjectNote>>
  } | null = null
  // Only a failed final rename can leave this dialog open after tasks were saved.
  const createdTasks = new Map<string, TFile>()
  // The dialog keeps its original row paths even after a successful task move.
  // A null request means the move succeeded but its title still needs writing.
  const savedNames = new Map<string, { file: TFile; path: string; original: string; requested: string | null }>()
  const progress: TaskChangeProgress = { linked: new Set(), removed: new Set(), renamed: new Set() }
  const current = () => {
    if (!project.current() || (loadedNote && !loadedNote.current())) return false
    if (instructions === undefined) return true
    const linked = store.findNote(projectFile)
    if (linked) {
      if (linked !== loadedNote?.file) return false
      if (cachedLink() === diskLink && diskLink === loadedNote.path.replace(/\.md$/, '')) awaitingIndex = false
      return true
    }
    // After our own move or creation the index may still point to the old path.
    if (awaitingIndex && !app.metadataCache.getFileCache(projectFile)) return true
    return (!loadedNote || awaitingIndex) && expectedLinks.has(cachedLink())
  }
  const checkCurrent = (frontmatter?: Record<string, unknown>) => {
    if (!current() || (frontmatter && readProjectInstructionsLink(frontmatter) !== diskLink)) {
      throw new Error('Project or instructions changed')
    }
  }
  const projectWritten = () => {
    if (projectFile.path !== project.path || app.vault.getAbstractFileByPath(project.path) !== projectFile) {
      throw new Error('Project changed')
    }
    project = snapshot(projectFile)
  }
  let currentName = options.projectName ?? projectDisplayName(plugin, projectFile)
  const tasks = readProjectTasks(app, plugin.pathManager, projectFile.path, new Date())
  const addableTasks = listAddableTasks(plugin, projectFile)
  // Keep even a failed rename tied to the row that was actually shown.
  const shownTasks = new Map<string, ReturnType<typeof snapshot>>()
  const addedLinks = new Map<string, { value: string; projectPath: string; previous: PreviousProject }>()
  const renamedLinks = new EditorRenameLinks(app)
  const remember = (path: string) => {
    const file = app.vault.getAbstractFileByPath(path)
    if (file instanceof TFile) shownTasks.set(path, snapshot(file))
  }
  const rememberRows = (rows: readonly TreeTaskNode[]) => {
    for (const row of rows) {
      remember(row.path)
      rememberRows(row.subtasks)
    }
  }
  rememberRows(tasks)
  const members = [...shownTasks.keys()]
  for (const task of addableTasks) remember(task.id)
  const goalField = projectGoalFieldOptions(app, plugin.settings, projectFile)
  const shownGoals = new Map<string, ReturnType<typeof snapshot>>()
  for (const { path } of goalField.goals ?? []) {
    const file = app.vault.getAbstractFileByPath(path)
    if (file instanceof TFile) shownGoals.set(path, snapshot(file))
  }
  // Keep the displayed goal identity across retries. Only a proven backlink
  // rewrite from this dialog can advance the version held by an active pick.
  async function acceptGoalUpdate(path?: string | null) {
    const before = path && shownGoals.get(path)
    if (!before || before.current() || before.file.path !== path) return
    const after = snapshot(before.file)
    if (after.current() && await renamedLinks.verify(before.file) && after.current()) shownGoals.set(path, after)
  }
  async function chooseAi(button: HTMLElement, scope: Scope, goalPath?: string | null) {
    if (!current()) await acceptEditorUpdates()
    const goal = goalPath ? shownGoals.get(goalPath)?.file : savedGoal(plugin, projectFile, goalPath)
    const path = goal?.path
    if (goal && goalPath === undefined && !shownGoals.has(goal.path)) shownGoals.set(goal.path, snapshot(goal))
    await acceptGoalUpdate(path)
    if (!button.isConnected) return null
    const parentsCurrent = goal ? capturePickedReferences(app, plugin.settings, 'goal', goal) : undefined
    const referencesCurrent = () => (goalPath !== undefined || savedGoal(plugin, projectFile, undefined) === goal)
      && (!path || (shownGoals.get(path)?.file === goal && shownGoals.get(path)?.current() === true))
      && parentsCurrent?.() !== false
    const choice = await pickAiLaunch(button, plugin, 'project', true, { scope, current })
    return choice && { ...choice, referencesCurrent }
  }
  const modal = new ProjectEditModal({
    app,
    mode: 'edit',
    projectName: currentName,
    instructions,
    tasks,
    addableTasks,
    ...goalField,
    onSubmit: async (value) => {
      if (!current()) await acceptEditorUpdates(value)
      await save(value)
    },
    // Pro: "Brainstorm with AI" saves, closes, and talks the project through in the goal tree's terminal.
    ...(offersCreateWithAi(plugin)
      ? {
          withAiUnavailableReason: projectSessionUnavailableReason(plugin),
          chooseAi,
          onSubmitWithAi: async (value: ProjectEditValue, choice?: AiLaunchChoice, signal?: AbortSignal) => {
            if (!current() || choice?.referencesCurrent?.() === false) {
              notifyPickChanged()
              throw new Error('Project changed')
            }
            if (!choice || !canUsePickedLaunch(plugin.aiTaskManager) || !checkPickedEffort(choice, plugin.aiTaskManager)) {
              throw new Error('AI selection unavailable')
            }
            const saved = await save(value, true, choice.referencesCurrent)
            if (signal?.aborted || saved.tasksFailed || !current()) return
            // What was just saved, not the metadata cache, which may not have caught up
            // yet: only the task changes that went through, under the names they were saved as.
            const existingTasks = savedTaskNames(tasks, saved.applied, addableTasks)
            const selected = value.goalPath ? shownGoals.get(value.goalPath) : undefined
            if (value.goalPath && !selected?.current()) {
              notifyPickChanged()
              throw new StaleGoalError()
            }
            let expired = false
            await startProjectBrainstorm(plugin, projectFile, {
              choice,
              goal: selected?.file ?? savedGoal(plugin, projectFile, value.goalPath),
              goalCurrent: () => {
                expired = !!signal?.aborted || !current() || selected?.current() === false || choice.referencesCurrent?.() === false
                  || [...addedLinks.keys(), ...savedNames.keys()].some(shown => !shownTasks.get(shown)?.current())
                return !expired
              },
              existingTasks,
              instructionsNote: saved.note,
            })
            if (expired && !signal?.aborted) throw new StaleGoalError()
          },
        }
      : {}),
  })
  modal.openWithFocus()

  // Task or project moves may rewrite wikilinks in the project and its
  // instructions. Follow only the references verified on both sides of the move.
  async function acceptEditorUpdates(submitted?: ProjectEditValue): Promise<void> {
    for (const previous of [project, loadedNote]) {
      if (!previous || previous.current() || previous.file.path !== previous.path) continue
      const after = snapshot(previous.file)
      if (!after.current()) continue
      const change = await renamedLinks.verify(previous.file)
      if (!change || !after.current()) continue
      if (previous === project) project = after
      else {
        const before = stripFrontmatter(change.before).trim()
        const body = stripFrontmatter(change.after).trim()
        const follow = (draft: string) => followDraftLinks(draft, before, body)
        modal.followInstructionLinks(follow)
        if (submitted?.instructions) submitted.instructions = follow(submitted.instructions)
        if (pendingRename?.instructions?.trim() === before) pendingRename.instructions = body
        loadedNote = after
      }
    }
  }

  async function acceptLinkUpdates(): Promise<void> {
    if (!current()) await acceptEditorUpdates()
    if (!current()) return
    for (const shown of [...members, ...addedLinks.keys()]) {
      const previous = shownTasks.get(shown)
      if (!previous || previous.current() || previous.path !== previous.file.path) continue
      const after = snapshot(previous.file)
      if (!after.current()) continue
      const change = await renamedLinks.verify(after.file)
      // Each caller checks the project again: a link that followed there meanwhile must not undo this one.
      if (!change || !after.current()) continue
      shownTasks.set(shown, after)
      const added = addedLinks.get(shown)
      if (change.project && added) addedLinks.set(shown, { ...added, ...change.project })
    }
  }

  // A failed project rename leaves the dialog open after additions were
  // written. Undo only our own exact link, never someone else's later edit.
  async function undoAddition(shown: string): Promise<void> {
    const task = shownTasks.get(shown)
    const link = addedLinks.get(shown)
    if (!task || !link) return
    if (task.current()) {
      const changed = new StaleProjectTaskError()
      try {
        await app.fileManager.processFrontMatter(task.file, (fm: Record<string, unknown>) => {
          checkCurrent()
          const { fields, target } = link.previous
          if (!task.current() || fm.project !== link.value || fm.project_path !== undefined
            || resolveTaskProjectFile(app, task.path, fields) !== target) throw changed
          applyProjectLink(fm, null)
          Object.assign(fm, fields)
        })
        shownTasks.set(shown, snapshot(task.file))
      } catch (error) {
        if (error !== changed) throw error
      }
    }
    addedLinks.delete(shown)
    renamedLinks.forget(task.file)
    progress.linked.delete(shown)
    savedNames.delete(shown)
  }

  // When automatic link updates were declined the old name can already
  // belong to another project. Repair only the exact link we wrote ourselves.
  async function repairAddedLinks(): Promise<void> {
    for (const [shown, link] of addedLinks) {
      const task = shownTasks.get(shown)
      if (!task?.current()) throw new StaleProjectTaskError('Added task changed')
      if (link.projectPath === project.path) continue
      const destination = app.metadataCache.fileToLinktext(projectFile, task.path, true)
      await app.fileManager.processFrontMatter(task.file, (fm: Record<string, unknown>) => {
        checkCurrent()
        if (!task.current() || fm.project !== link.value || fm.project_path !== undefined
          || app.metadataCache.getFirstLinkpathDest(destination, task.path) !== projectFile) {
          throw new StaleProjectTaskError('Project link changed')
        }
        applyProjectLink(fm, destination)
      })
      const after = snapshot(task.file)
      if (after.path !== task.path || !after.current()) throw new StaleProjectTaskError('Added task moved')
      shownTasks.set(shown, after)
      renamedLinks.forget(task.file)
      addedLinks.set(shown, { ...link, value: '[[' + destination + ']]', projectPath: project.path })
    }
  }

  async function finishRename(): Promise<void> {
    const pending = pendingRename
    if (!pending) return
    if (!current()) await acceptEditorUpdates()
    checkCurrent()
    if (pending.updateTitle) {
      await pending.updateTitle(checkCurrent)
      renamedLinks.wrote(projectFile, { title: projectFile.basename })
      pending.updateTitle = undefined
      projectWritten()
      checkCurrent()
    }
    await store.followProjectRename(projectFile, pending.oldBasename, pending.note, {
      check: checkCurrent,
      moved(path) {
        const note = pending.note
        if (!note || note.path !== path || app.vault.getAbstractFileByPath(path) !== note) {
          throw new Error('Instructions changed')
        }
        // Record the move even when writing its new link fails. A retry must
        // check this version before repairing the link or editing the body.
        loadedNote = snapshot(note)
        awaitingIndex = true
      },
      linked(path) {
        projectWritten()
        diskLink = path.replace(/\.md$/, '')
        renamedLinks.wrote(projectFile, { [PROJECT_INSTRUCTIONS_LINK_KEY]: '[[' + diskLink + ']]' })
      },
    })
    checkCurrent()
    await acceptLinkUpdates()
    await repairAddedLinks()
    pendingRename = null
  }

  /**
   * Saves the dialog. Resolves to the project's AGENTS.md (if it has one),
   * whether every task change went through, and the names the renamed tasks
   * were saved under (a name a file cannot carry is cleaned up).
   */
  async function save(value: ProjectEditValue, forBrainstorm = false, referencesCurrent?: () => boolean): Promise<SavedProject> {
    const { title, instructions: next, goalPath, renamedTasks, removedTaskPaths, addedTaskPaths, newTaskNames } = value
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
    const selectedPath = goalPath === undefined ? savedGoal(plugin, projectFile, undefined)?.path : goalPath
    const active = new Set(addedTaskPaths)
    for (const name of newTaskNames) {
      const created = createdTasks.get(name)
      if (created) active.add(created.path)
    }
    const cancelled = new Set([...addedLinks.keys()].filter(path => !active.has(path)))
    const assertTask = (path: string) => {
      if (!shownTasks.get(path)?.current()) throw new StaleProjectTaskError('Task changed')
    }
    const checkSelection = (frontmatter?: Record<string, unknown>) => {
      checkCurrent(frontmatter)
      if (referencesCurrent?.() === false || (goalPath && !shownGoals.get(goalPath)?.current())) throw new StaleGoalError()
      for (const shown of savedNames.keys()) if (!cancelled.has(shown)) assertTask(shown)
      for (const shown of active) assertTask(shown)
      for (const task of renamedTasks) assertTask(task.path)
      for (const path of removedTaskPaths) assertTask(path)
      return loadedNote?.file ?? null
    }
    try {
      await acceptLinkUpdates()
      await acceptGoalUpdate(selectedPath)
      checkSelection()
    } catch (error) {
      notifyPickChanged()
      throw error
    }
    const requested = new Map(renamedTasks.map(task => [task.path, task.name]))
    for (const [shown, saved] of savedNames) {
      if (cancelled.has(shown)) continue
      // Returning to the original display name removes the row from renamedTasks.
      if (!requested.has(shown) && !removedTaskPaths.includes(shown)) requested.set(shown, saved.original)
      if (requested.get(shown) === saved.requested) requested.delete(shown)
    }
    const pending = [...requested].map(([shown, name]) => {
      const saved = savedNames.get(shown)
      return { shown, name, path: saved?.path ?? shown, pendingTitle: saved?.requested === null }
    })
    const taskRenames = planTaskRenames(app, pending)
    const planned = taskRenames.map(({ file }) => {
      const { shown, name } = pending.find(task => task.path === file.path)!
      const title: unknown = app.metadataCache.getFileCache(file)?.frontmatter?.title
      const original = savedNames.get(shown)?.original ?? (typeof title === 'string' && title.trim() ? title.trim() : file.basename)
      return { shown, file, path: file.path, original, requested: name }
    })
    // Obsidian can rewrite a link to the moved note in any of these, the moved note included.
    const rememberMove = async (file: TFile, destination: string) => {
      if (!current()) throw new StaleProjectTaskError('Project changed')
      await renamedLinks.remember(projectFile, file, destination)
      if (loadedNote?.current()) await renamedLinks.remember(loadedNote.file, file, destination)
      const goal = selectedPath && shownGoals.get(selectedPath)
      if (goal && goal.current()) await renamedLinks.remember(goal.file, file, destination)
      for (const shown of [...members, ...addedLinks.keys()]) {
        const task = shownTasks.get(shown)
        if (!task?.current() || removedTaskPaths.includes(shown)) continue
        await renamedLinks.remember(task.file, file, destination)
      }
    }
    let note: TFile | null
    try {
      for (const shown of cancelled) await undoAddition(shown)
      const retry = pendingRename
      if (retry) await finishRename()
      const previousNote = checkSelection()
      note = retry && retry.instructions === next ? retry.note
        : next === null ? store.findNote(projectFile)
          : await store.save(projectFile, next, checkSelection)
      if (note && next !== null && (!retry || retry.instructions !== next)) {
        if (app.vault.getAbstractFileByPath(note.path) !== note) throw new Error('Instructions changed')
        if (note !== previousNote) {
          // A newly created room (including a legacy migration) wrote the project link.
          projectWritten()
          diskLink = note.path.replace(/\.md$/, '')
          awaitingIndex = true
        } else if (note.path !== loadedNote?.path) {
          throw new Error('Instructions moved')
        }
        loadedNote = snapshot(note)
      }
      checkSelection()
      await saveProjectGoal(app, plugin.settings, projectFile, goalPath, projectWritten, checkSelection)
      checkSelection()
    } catch (error) {
      if (error instanceof StaleGoalError) {
        notifyPickChanged()
        throw error
      }
      console.error('[ProjectInstructions] Failed to save project instructions', error)
      new Notice(t('projectInstructions.saveFailed', 'Could not save the AI instructions.'))
      throw error
    }
    // A partial save can leave the dialog pointing to paths that already moved.
    const onLinked = (file: TFile, link: string, previous: PreviousProject) => {
      shownTasks.set(file.path, snapshot(file))
      addedLinks.set(file.path, { value: '[[' + link + ']]', projectPath: project.path, previous })
    }
    let tasksFailed = false
    progress.renamed.clear()
    try {
      const remove = removedTaskPaths.map(path => savedNames.get(path)?.path ?? path).filter(path => !progress.removed.has(path))
      const add = addedTaskPaths.filter(path => !progress.linked.has(path))
      const checkTask = (file: TFile, writtenPath?: string) => {
        if (!writtenPath && !current()) throw new StaleProjectTaskError('Project changed')
        const plan = planned.find(item => item.file === file)
        const shown = plan?.shown
          ?? [...savedNames].find(([, saved]) => saved.file === file)?.[0] ?? file.path
        if (shownTasks.get(shown)?.file !== file) throw new StaleProjectTaskError('Task replaced')
        if (!writtenPath) return assertTask(shown)
        if (file.path !== writtenPath || app.vault.getAbstractFileByPath(writtenPath) !== file) {
          throw new StaleProjectTaskError('Task replaced during save')
        }
        // Moving the file and writing its title can fail independently. Keep
        // the new path even when a late parent link rewrite interrupts the title.
        shownTasks.set(shown, snapshot(file))
        if (plan && writtenPath !== plan.path) {
          // Recheck the project after verifying automatic link changes.
          savedNames.set(shown, { ...plan, path: writtenPath, requested: null })
        } else if (!current()) throw new StaleProjectTaskError('Project changed')
      }
      const beforeRename = async (file: TFile, target: string | null) => {
        await acceptLinkUpdates()
        await acceptGoalUpdate(selectedPath)
        if (target) await rememberMove(file, target)
      }
      await saveTaskChanges(app, taskRenames, remove, {
        project: projectFile, addedPaths: add, onLinked,
      }, progress, checkTask, beforeRename, acceptEditorUpdates, file => renamedLinks.wrote(file, { title: file.basename }))
    } catch (error) {
      if (error instanceof StaleProjectTaskError) {
        if (!current()) await acceptEditorUpdates()
        notifyPickChanged()
        throw error
      }
      console.error('[ProjectInstructions] Failed to change the tasks', error)
      // Before the first task change we can safely retry without creating
      // any pending new tasks twice. A rename can move a file before its title fails.
      if (forBrainstorm && !progress.linked.size && !progress.removed.size && !progress.renamed.size
        && planned.every(plan => plan.path === plan.file.path)) {
        new Notice(t('projectInstructions.tasksFailed', 'Saved the project, but could not change all of its tasks.'))
        throw error
      }
      tasksFailed = true
    } finally {
      // A stale child must not make a completed parent move disappear on retry.
      for (const plan of planned) {
        if (progress.renamed.has(plan.path)) {
          savedNames.set(plan.shown, { ...plan, path: plan.file.path })
        }
      }
    }
    // New tasks are made after the planned renames, so none takes a name a rename was
    // checked against, and each one on its own: one that fails leaves the others linked.
    // Made for today, like the goal tree's "+".
    const createdNames: string[] = []
    for (const name of newTaskNames) {
      try {
        let created = createdTasks.get(name)
        if (!created || !addedLinks.has(created.path)) {
          created ??= await new TaskCreationService(plugin).createTaskFile(name, formatDate(new Date()))
          const made = snapshot(created)
          await saveTaskChanges(app, [], [], { project: projectFile, addedPaths: [created.path], onLinked }, undefined, (file, written) => {
            if (file !== made.file || (!written && !made.current()) || file.path !== made.path
              || app.vault.getAbstractFileByPath(made.path) !== file) throw new StaleProjectTaskError('Created task changed')
          })
          createdTasks.set(name, created)
        } else if (app.vault.getAbstractFileByPath(created.path) !== created) {
          throw new Error('Created task changed')
        }
        createdNames.push(created.basename)
      } catch (error) {
        console.error('[ProjectInstructions] Failed to make a task', error)
        tasksFailed = true
      }
    }
    // Renamed last, then the AI room is given the new name too.
    if (target) {
      try {
        await acceptLinkUpdates()
        await acceptGoalUpdate(selectedPath)
        checkCurrent()
        await rememberMove(projectFile, target)
        if (!tasksFailed) checkSelection()
        expectedLinks.add(diskLink)
        await store.renameFromEditor(projectFile, async () => {
          const oldBasename = projectFile.basename
          const updateTitle = await moveProjectNote(app, projectFile, target)
          if (projectFile.path !== target || app.vault.getAbstractFileByPath(target) !== projectFile) {
            throw new Error('Project changed')
          }
          project = snapshot(projectFile)
          awaitingIndex = true
          currentName = title
          pendingRename = { oldBasename, note, instructions: next, updateTitle }
          await finishRename()
        })
      } catch (error) {
        console.error('[ProjectInstructions] Failed to rename the project', error)
        new Notice(t('projectInstructions.renameFailed', 'Could not rename the project.'))
        throw error
      }
    }
    if (!tasksFailed) {
      await acceptLinkUpdates()
      await acceptGoalUpdate(selectedPath)
      const unchanged = [...savedNames.keys(), ...addedLinks.keys()].every(shown => shownTasks.get(shown)?.current())
      if (!unchanged || !current() || (goalPath && !shownGoals.get(goalPath)?.current()) || (note && app.vault.getAbstractFileByPath(note.path) !== note)) {
        notifyPickChanged()
        throw new Error('Project changed during save')
      }
    }
    if (tasksFailed) {
      new Notice(t('projectInstructions.tasksFailed', 'Saved the project, but could not change all of its tasks.'))
    } else {
      new Notice(t('projectInstructions.saved', 'Saved.'), 1500)
    }
    options.onSaved?.()
    const applied: AppliedTaskChanges = {
      renamedTasks: [...savedNames].map(([path, saved]) => ({ path, name: saved.file.basename })),
      removedTaskPaths: removedTaskPaths.filter(path => progress.removed.has(savedNames.get(path)?.path ?? path)),
      addedTaskPaths: addedTaskPaths.filter((path) => progress.linked.has(path)),
      newTaskNames: createdNames,
    }
    return { note, applied, tasksFailed }
  }
}

interface SavedProject {
  tasksFailed: boolean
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
 */
async function startProjectBrainstorm(
  plugin: EditorPlugin,
  projectFile: TFile,
  context: { choice: AiLaunchChoice; goal: TFile | null; goalCurrent?: () => boolean; existingTasks: string[]; instructionsNote: TFile | null },
): Promise<string | undefined> {
  const path = projectFile.path
  const version = projectFile.stat?.mtime
  const runId = await startProjectSession(plugin, projectFile, { mode: 'brainstorm', ...context })
  if (runId && projectFile.path === path && projectFile.stat?.mtime === version
    && plugin.app.vault.getAbstractFileByPath(path) === projectFile) {
    return markProjectInProgress(plugin.app, projectFile)
  }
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
  const store = new ProjectInstructionsStore(plugin.app, aiRoomsRoot(plugin.pathManager))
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
  return startProjectBrainstorm(plugin, project, {
    choice, goal, instructionsNote, goalCurrent: linksCurrent,
    existingTasks: currentProjectTaskNames(plugin, project.path),
  })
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
  /** A previous move left a title write pending, even if the new path is not yet indexed. */
  pendingTitle?: boolean
}

/**
 * Where each renamed task's note goes. A task is renamed like a project
 * note (no prefix): the note itself, and its `title` when it has one, so
 * TaskChute follows it as it does any rename. Throws, after saying which,
 * when a name is empty or taken (by a note, or by another rename here),
 * before anything is saved.
 */
export function planTaskRenames(
  app: App, renamed: readonly { path: string; name: string; pendingTitle?: boolean }[],
): TaskRenamePlan[] {
  const plans: TaskRenamePlan[] = []
  const targets = new Set<string>()
  for (const { path, name, pendingTitle } of renamed) {
    const file = app.vault.getAbstractFileByPath(path)
    if (!(file instanceof TFile)) continue
    try {
      const target = planProjectRename(app, '', file, name)
      if (target) {
        if (targets.has(target.toLowerCase())) throw new ProjectRenameError('taken')
        targets.add(target.toLowerCase())
        plans.push({ file, target, pendingTitle })
      } else if (pendingTitle || typeof app.metadataCache.getFileCache(file)?.frontmatter?.title === 'string') {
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
  added?: { project: TFile; addedPaths: readonly string[]; onLinked?: (file: TFile, link: string, previous: PreviousProject) => void },
  progress?: TaskChangeProgress,
  checkTask?: (file: TFile, writtenPath?: string) => void,
  beforeRename?: (file: TFile, target: string | null) => Promise<void>,
  afterMove?: () => Promise<void>,
  afterTitle?: (file: TFile) => void,
): Promise<void> {
  // Added first, before a rename here moves a note the link is written to.
  for (const path of added?.addedPaths ?? []) {
    const file = app.vault.getAbstractFileByPath(path)
    if (!(file instanceof TFile)) continue
    // Linked from the task, as Obsidian would: a task named like the project would take a bare name.
    const link = app.metadataCache.fileToLinktext(added!.project, file.path, true)
    let previous: PreviousProject | undefined
    await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      checkTask?.(file)
      if (added?.onLinked) {
        const fields: Record<string, unknown> = {}
        for (const key of ['project', 'project_path']) if (key in fm) fields[key] = fm[key]
        previous = { fields, target: resolveTaskProjectFile(app, path, fields) }
      }
      applyProjectLink(fm, link)
    })
    checkTask?.(file, path)
    progress?.linked.add(path)
    if (previous) added?.onLinked?.(file, link, previous)
  }
  const removed = new Set(removedPaths)
  for (const path of removedPaths) {
    const file = app.vault.getAbstractFileByPath(path)
    if (!(file instanceof TFile)) continue
    const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter
    const parent = readParentTaskPath(app, path, frontmatter)
    const keepsParent = parent !== null && removed.has(parent)
    await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      checkTask?.(file)
      applyProjectLink(fm, null)
      if (!keepsParent) delete fm[PARENT_TASK_KEY]
    })
    checkTask?.(file, path)
    progress?.removed.add(path)
  }
  for (const { file, target, pendingTitle } of renames) {
    const shownPath = file.path
    if (beforeRename) await beforeRename(file, target)
    checkTask?.(file)
    const updateTitle = target ? await moveProjectNote(app, file, target) : undefined
    if (target) {
      checkTask?.(file, target)
      if (afterMove) {
        await afterMove()
        checkTask?.(file)
      }
    }
    if (updateTitle) {
      await updateTitle(() => checkTask?.(file))
      afterTitle?.(file)
    } else if (!target || pendingTitle) {
      await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
        checkTask?.(file)
        fm.title = file.basename
      })
      afterTitle?.(file)
    }
    checkTask?.(file, target ?? shownPath)
    progress?.renamed.add(shownPath)
  }
}
