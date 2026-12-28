import { ChangedElsewhereError, noticeChangedElsewhere } from '@/utils/changedElsewhere'
import { Notice, TFile, type Plugin } from 'obsidian'
import { t } from '@/i18n'
import { VIEW_TYPE_GOAL_TREE, VIEW_TYPE_GOALS, type TaskChutePluginLike } from '@/types'
import { revealView } from '@/utils/showLeaf'
import { getGoalFolderPath, goalName, isGoalFeatureEnabled } from './GoalConfig'
import { GoalRepository, type GoalNote } from './GoalRepository'
import { GoalFormModal, type GoalFormProject, type GoalFormValue } from './ui/GoalFormModal'
import { aiTemplateFile, offersCreateWithAi, readAiTemplate } from './createWithAi'
import { goalSessionUnavailableReason, startGoalCreateSession } from './goalSession'
import { setNoteGoal } from './GoalLinks'
import { listProjectNotes } from './GoalTreeData'
import { projectName } from '@/features/project/projectName'
import { ProjectBoardService } from '@/services/projects'

type GoalHost = Pick<TaskChutePluginLike, 'app' | 'settings' | 'manifest' | 'pathManager'> & {
  licenseManager?: { isActive: () => boolean }
  aiTaskManager?: unknown
}
type GoalPlugin = GoalHost & Pick<Plugin, 'addCommand'>

/**
 * "Create goal" and "Change parent goal" (LEV-420). Both exist only while the
 * goal feature is on: checkCallback keeps them out of the palette otherwise.
 * The ids are stable once released.
 */
export function registerGoalCommands(plugin: GoalPlugin): void {
  plugin.addCommand({
    id: 'create-goal',
    name: t('commands.createGoal', 'Create goal'),
    checkCallback: (checking) => {
      if (!isGoalFeatureEnabled(plugin.settings)) return false
      if (!checking) openCreateGoal(plugin)
      return true
    },
  })
  plugin.addCommand({
    id: 'open-goal-tree',
    name: t('commands.openGoalTree', 'Open tree'),
    checkCallback: (checking) => {
      if (!isGoalFeatureEnabled(plugin.settings)) return false
      if (!checking) void openGoalTree(plugin)
      return true
    },
  })
  plugin.addCommand({
    id: 'open-goals',
    name: t('commands.openGoals', 'Open goals'),
    checkCallback: (checking) => {
      if (!isGoalFeatureEnabled(plugin.settings)) return false
      if (!checking) void openGoalScreen(plugin)
      return true
    },
  })
  plugin.addCommand({
    id: 'change-goal-parent',
    name: t('commands.changeGoalParent', 'Change parent goal'),
    checkCallback: (checking) => {
      if (!isGoalFeatureEnabled(plugin.settings)) return false
      const folder = getGoalFolderPath(plugin.settings)
      const file = plugin.app.workspace.getActiveFile()
      if (!folder || !(file instanceof TFile)) return false
      const repository = new GoalRepository(plugin.app, folder)
      if (!repository.isGoal(file)) return false
      if (!checking) openChangeParent(plugin, repository, file)
      return true
    },
  })
}

/** Opens (or brings forward) the goal tree (LEV-426), opened down to `goalPath` when given. */
export async function openGoalTree(plugin: Pick<TaskChutePluginLike, 'app'>, goalPath?: string): Promise<void> {
  const leaf = await revealView(plugin.app.workspace, VIEW_TYPE_GOAL_TREE)
  if (goalPath) (leaf.view as { revealGoal?: (path: string) => void }).revealGoal?.(goalPath)
}

/** Opens (or brings forward) the goal screen (LEV-504), showing `goalPath` when given. */
export async function openGoalScreen(plugin: Pick<TaskChutePluginLike, 'app'>, goalPath?: string): Promise<void> {
  const leaf = await revealView(plugin.app.workspace, VIEW_TYPE_GOALS)
  if (goalPath) (leaf.view as { select?: (path: string) => void }).select?.(goalPath)
}

/**
 * "Create goal". `parentPath` starts the dialog with that parent chosen: the
 * goal tree's "＋" on a row creates a goal right under it. For Pro, "Create
 * with AI" makes the note (from the AI goal template when one is set) and
 * starts a brainstorm that hands back its purpose and success line.
 */
export function openCreateGoal(
  plugin: GoalHost,
  onCreated?: (file: TFile) => void,
  options: { parentPath?: string } = {},
): void {
  const folder = getGoalFolderPath(plugin.settings)
  if (!folder) {
    new Notice(
      t('goals.notices.folderUnset', 'Choose a folder for goal notes in the settings first.'),
    )
    openSettings(plugin)
    return
  }
  const repository = new GoalRepository(plugin.app, folder)
  const create = async (value: GoalFormValue, body?: string): Promise<TFile> => {
    try {
      const file = await repository.create({
        name: value.name,
        parent: resolveGoal(plugin, value.parentPath),
        due: value.due,
        headings: goalTemplateHeadings(),
        body,
      })
      new Notice(t('goals.notices.created', 'Created the goal "{name}".', { name: goalName(file.basename) }), 2000)
      return file
    } catch (error) {
      console.error('[Goals] Failed to create a goal', error)
      new Notice(t('goals.notices.createFailed', 'Could not create the goal.'))
      throw error
    }
  }
  new GoalFormModal({
    app: plugin.app,
    mode: 'create',
    parents: repository.list(),
    initialParentPath: options.parentPath ?? '',
    onSubmit: async (value) => {
      const file = await create(value)
      if (onCreated) {
        onCreated(file)
      } else {
        await plugin.app.workspace.getLeaf(false).openFile(file)
      }
    },
    onSubmitWithAi: offersCreateWithAi(plugin)
      ? async (value) => {
          // Said before anything is made, so the dialog stays open.
          const reason = goalSessionUnavailableReason(plugin)
          if (reason) {
            new Notice(reason)
            throw new Error(reason)
          }
          const template = aiTemplateFile(plugin.app, plugin.settings.aiGoalTemplatePath)
          const file = await create(value, (await readAiTemplate(plugin.app, template)) ?? undefined)
          onCreated?.(file)
          // The session opens the goal tree, where the new goal is.
          void startGoalCreateSession(plugin, file, { templatePath: template?.path ?? null })
        }
      : undefined,
  }).openWithFocus()
}

/**
 * The goal tree's pencil (LEV-426): edit a goal's parent, status and due
 * date on screen. "Change parent goal" stays as the palette's shortcut.
 */
export function openEditGoal(plugin: TaskChutePluginLike, goal: TFile, onSaved?: () => void): void {
  const folder = getGoalFolderPath(plugin.settings)
  if (!folder) return
  const repository = new GoalRepository(plugin.app, folder)
  const goals = repository.list()
  const current = goals.find((note) => note.file === goal) ?? repository.read(goal)
  const { projects, linkedPaths } = readGoalProjects(plugin, goal, folder)
  // Projects made by an earlier Save that failed later on: the dialog stays
  // open with the same names, so Save again links these instead of making copies.
  const madeProjects = new Map<string, TFile>()
  let shown: Pick<GoalNote, 'parent' | 'status' | 'due'> = current
  new GoalFormModal({
    app: plugin.app,
    mode: 'edit',
    goalName: goalName(goal.basename),
    parents: repository.selectableParents(goal, goals),
    initialParentPath: current.parent?.path ?? '',
    initialStatus: current.status,
    initialDue: current.due,
    projects,
    initialProjectPaths: linkedPaths,
    onSubmit: async (value) => {
      const entered = { parent: resolveGoal(plugin, value.parentPath), status: value.status, due: value.due }
      try {
        if (value.projectPaths) assertProjectsAsShown(plugin, goal, folder, projects, linkedPaths, value.projectPaths)
        await repository.update(goal, entered, shown)
        // Projects that fail below keep the dialog open: its next save starts from here.
        shown = entered
      } catch (error) {
        if (error instanceof ChangedElsewhereError) {
          noticeChangedElsewhere()
          throw error
        }
        console.error('[Goals] Failed to save the goal', error)
        new Notice(t('goals.notices.editFailed', 'Could not save the goal.'))
        throw error
      }
      if (value.projectPaths) {
        // The goal itself is saved by now; say so if only the projects failed.
        try {
          // New projects first ("+ Create … as a new project"), linked to this goal.
          for (const title of value.newProjectNames ?? []) {
            const made = madeProjects.get(title)
            const file =
              made && plugin.app.vault.getAbstractFileByPath(made.path) === made
                ? made
                : (await new ProjectBoardService(plugin).createProject({ title, status: 'todo' })).file
            madeProjects.set(title, file)
            await setNoteGoal(plugin.app, file, goal)
          }
          const chosen = new Set(value.projectPaths)
          for (const project of projects) {
            const was = linkedPaths.includes(project.path)
            const now = chosen.has(project.path)
            if (was === now) continue
            const file = plugin.app.vault.getAbstractFileByPath(project.path)
            // The project keeps one goal: its own `goal`, written from this side.
            if (file instanceof TFile) await setNoteGoal(plugin.app, file, now ? goal : null)
          }
        } catch (error) {
          console.error('[Goals] Failed to link the projects', error)
          new Notice(
            t('goals.notices.projectsFailed', 'Saved the goal, but could not change all of its projects.'),
          )
          onSaved?.()
          throw error
        }
      }
      new Notice(t('goals.notices.saved', 'Saved.'), 1500)
      onSaved?.()
    },
  }).openWithFocus()
}

/** Throws when a project added or taken off in the dialog was moved to another goal since the dialog opened. */
function assertProjectsAsShown(
  plugin: GoalHost,
  goal: TFile,
  goalFolder: string,
  shown: readonly GoalFormProject[],
  shownLinked: readonly string[],
  chosen: readonly string[],
): void {
  const { projects: now, linkedPaths: nowLinked } = readGoalProjects(plugin, goal, goalFolder)
  for (const { path, otherGoalName } of shown) {
    const wanted = chosen.includes(path)
    if (wanted === shownLinked.includes(path) || wanted === nowLinked.includes(path)) continue
    const project = now.find((candidate) => candidate.path === path)
    if (project && project.otherGoalName !== otherGoalName) throw new ChangedElsewhereError()
  }
}

/** Every project note, with the ones linked to `goal` now and the other goal of the rest. */
function readGoalProjects(
  plugin: GoalHost,
  goal: TFile,
  goalFolder: string,
): { projects: GoalFormProject[]; linkedPaths: string[] } {
  const projects: GoalFormProject[] = []
  const linkedPaths: string[] = []
  for (const { file, frontmatter, goal: linked } of listProjectNotes(plugin.app, plugin.pathManager, goalFolder)) {
    if (linked?.path === goal.path) linkedPaths.push(file.path)
    projects.push({
      path: file.path,
      name: projectName(file.basename, frontmatter, plugin.settings.projectTitlePrefix ?? ''),
      otherGoalName: linked && linked.path !== goal.path ? goalName(linked.basename) : null,
    })
  }
  projects.sort((a, b) => a.name.localeCompare(b.name, 'ja'))
  return { projects, linkedPaths }
}

function openChangeParent(plugin: GoalHost, repository: GoalRepository, goal: TFile): void {
  const goals = repository.list()
  const current = goals.find((note) => note.file === goal)
  new GoalFormModal({
    app: plugin.app,
    mode: 'parent',
    goalName: goalName(goal.basename),
    parents: repository.selectableParents(goal, goals),
    initialParentPath: current?.parent?.path ?? '',
    onSubmit: async (value) => {
      try {
        await repository.setParent(goal, resolveGoal(plugin, value.parentPath), { parent: current?.parent ?? null })
      } catch (error) {
        if (error instanceof ChangedElsewhereError) {
          noticeChangedElsewhere()
          throw error
        }
        console.error('[Goals] Failed to change the parent goal', error)
        new Notice(t('goals.notices.parentFailed', 'Could not change the parent goal.'))
        throw error
      }
    },
  }).openWithFocus()
}

/** The headings a new goal note starts with, in the UI language. */
export function goalTemplateHeadings(): { purpose: string; successLine: string; notes: string } {
  return {
    purpose: t('goals.template.purpose', 'Purpose'),
    successLine: t('goals.template.successLine', 'Success line'),
    notes: t('goals.template.notes', 'Notes'),
  }
}

function resolveGoal(plugin: GoalHost, path: string): TFile | null {
  if (!path) return null
  const file = plugin.app.vault.getAbstractFileByPath(path)
  return file instanceof TFile ? file : null
}

function openSettings(plugin: GoalHost): void {
  const setting = (plugin.app as unknown as {
    setting?: { open(): void; openTabById(id: string): void }
  }).setting
  try {
    setting?.open()
    setting?.openTabById(plugin.manifest.id)
  } catch (error) {
    console.warn('[Goals] Could not open the settings', error)
  }
}
