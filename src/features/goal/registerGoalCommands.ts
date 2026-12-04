import { Notice, TFile, type Plugin } from 'obsidian'
import { t } from '@/i18n'
import { VIEW_TYPE_GOAL_TREE, type TaskChutePluginLike } from '@/types'
import { showLeaf } from '@/utils/showLeaf'
import { getGoalFolderPath, isGoalFeatureEnabled } from './GoalConfig'
import { GoalRepository } from './GoalRepository'
import { GoalFormModal, type GoalFormProject } from './ui/GoalFormModal'
import { setNoteGoal } from './GoalLinks'
import { readLinkedGoal } from './EffectiveGoal'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { isProjectInstructionsFrontmatter } from '@/features/project/instructions/ProjectInstructionsConfig'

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
    name: t('commands.openGoalTree', 'Open goals'),
    checkCallback: (checking) => {
      if (!isGoalFeatureEnabled(plugin.settings)) return false
      if (!checking) void openGoalTree(plugin)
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

/** Opens (or brings forward) the goal tree (LEV-426). */
export async function openGoalTree(plugin: Pick<TaskChutePluginLike, 'app'>): Promise<void> {
  const workspace = plugin.app.workspace
  const existing = workspace.getLeavesOfType(VIEW_TYPE_GOAL_TREE)[0]
  const leaf = existing ?? workspace.getLeaf('tab')
  if (!existing) await leaf.setViewState({ type: VIEW_TYPE_GOAL_TREE, active: true })
  await showLeaf(workspace, leaf)
}

/**
 * "Create goal". `parentPath` starts the dialog with that parent chosen: the
 * goal tree's "＋" on a row creates a goal right under it.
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
  new GoalFormModal({
    app: plugin.app,
    mode: 'create',
    parents: repository.list(),
    initialParentPath: options.parentPath ?? '',
    onSubmit: async (value) => {
      try {
        const parent = resolveGoal(plugin, value.parentPath)
        const file = await repository.create({
          name: value.name,
          parent,
          due: value.due,
          headings: goalTemplateHeadings(),
        })
        new Notice(t('goals.notices.created', 'Created the goal "{name}".', { name: file.basename }), 2000)
        if (onCreated) {
          onCreated(file)
        } else {
          await plugin.app.workspace.getLeaf(false).openFile(file)
        }
      } catch (error) {
        console.error('[Goals] Failed to create a goal', error)
        new Notice(t('goals.notices.createFailed', 'Could not create the goal.'))
        throw error
      }
    },
  }).openWithFocus()
}

/**
 * The goal tree's pencil (LEV-426): edit a goal's parent, status and due
 * date on screen. "Change parent goal" stays as the palette's shortcut.
 */
export function openEditGoal(plugin: GoalHost, goal: TFile, onSaved?: () => void): void {
  const folder = getGoalFolderPath(plugin.settings)
  if (!folder) return
  const repository = new GoalRepository(plugin.app, folder)
  const goals = repository.list()
  const current = goals.find((note) => note.file === goal) ?? repository.read(goal)
  const { projects, linkedPaths } = readGoalProjects(plugin, goal, folder)
  new GoalFormModal({
    app: plugin.app,
    mode: 'edit',
    goalName: goal.basename,
    parents: repository.selectableParents(goal, goals),
    initialParentPath: current.parent?.path ?? '',
    initialStatus: current.status,
    initialDue: current.due,
    projects,
    initialProjectPaths: linkedPaths,
    onSubmit: async (value) => {
      try {
        await repository.update(goal, {
          parent: resolveGoal(plugin, value.parentPath),
          status: value.status,
          due: value.due,
        })
      } catch (error) {
        console.error('[Goals] Failed to save the goal', error)
        new Notice(t('goals.notices.editFailed', 'Could not save the goal.'))
        throw error
      }
      if (value.projectPaths) {
        // The goal itself is saved by now; say so if only the projects failed.
        try {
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

/** Every project note, with the ones linked to `goal` now and the other goal of the rest. */
function readGoalProjects(
  plugin: GoalHost,
  goal: TFile,
  goalFolder: string,
): { projects: GoalFormProject[]; linkedPaths: string[] } {
  const app = plugin.app
  const projectFolder = plugin.pathManager.getProjectFolderPath()
  const projects: GoalFormProject[] = []
  const linkedPaths: string[] = []
  if (!projectFolder) return { projects, linkedPaths }
  for (const file of listFilesInFolder(app, projectFolder, { markdownOnly: true })) {
    const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter
    if (isProjectInstructionsFrontmatter(frontmatter)) continue
    const linked = readLinkedGoal(app, file.path, frontmatter, goalFolder)
    if (linked === goal || linked?.path === goal.path) linkedPaths.push(file.path)
    projects.push({
      path: file.path,
      name: file.basename,
      otherGoalName: linked && linked.path !== goal.path ? linked.basename : null,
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
    goalName: goal.basename,
    parents: repository.selectableParents(goal, goals),
    initialParentPath: current?.parent?.path ?? '',
    onSubmit: async (value) => {
      try {
        await repository.setParent(goal, resolveGoal(plugin, value.parentPath))
      } catch (error) {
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
