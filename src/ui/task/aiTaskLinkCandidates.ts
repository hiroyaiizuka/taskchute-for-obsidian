import { TFile, type App } from 'obsidian'
import type { TaskChuteSettings } from '@/types'
import { GoalRepository, type GoalNote } from '@/features/goal/GoalRepository'
import { goalFolderForUi } from '@/features/goal/GoalLinks'
import { readLinkedGoal } from '@/features/goal/EffectiveGoal'
import { isProjectInstructionsFrontmatter } from '@/features/project/instructions/ProjectInstructionsConfig'
import type { Recipe } from '@/features/recipe/types'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { projectName } from '@/features/project/projectName'
import type { LinkCandidate } from './AiTaskLinkRows'

/**
 * What the add-task modal's goal, project and recipe rows offer. Only what
 * picking needs: the name, and for a goal the goals
 * above it, so two goals of the same name can be told apart. No status, due
 * date or contents: the rows are for picking, nothing more.
 */

export interface GoalCandidate extends LinkCandidate {
  file: TFile
}

/** Every goal, its parents as context; null while goals are off. */
export function goalCandidates(app: App, settings: TaskChuteSettings): GoalCandidate[] | null {
  const folder = goalFolderForUi(settings)
  if (!folder) return null
  let goals: GoalNote[]
  try {
    goals = new GoalRepository(app, folder).list()
  } catch (error) {
    console.warn('[AiTaskLinks] Could not list goals', error)
    return null
  }
  return goalNoteCandidates(goals)
}

/**
 * Goals as link-row candidates, each with the goals above it as context
 * ("Launch › Get students"), read from `all`; `offered` (default: all of
 * them) are the ones the row shows.
 */
export function goalNoteCandidates(all: readonly GoalNote[], offered: readonly GoalNote[] = all): GoalCandidate[] {
  const byPath = new Map(all.map((goal) => [goal.file.path, goal]))
  const pathNames = (goal: GoalNote): string[] => {
    const names: string[] = []
    const seen = new Set<string>()
    let parent = goal.parent ? byPath.get(goal.parent.path) : undefined
    while (parent && !seen.has(parent.file.path)) {
      seen.add(parent.file.path)
      names.unshift(parent.name)
      parent = parent.parent ? byPath.get(parent.parent.path) : undefined
    }
    return names
  }
  return offered.map((goal) => ({
    id: goal.file.path,
    file: goal.file,
    name: goal.name,
    context: pathNames(goal).join(' › ') || undefined,
  }))
}

/** Whether `goal` is `root` or sits somewhere under it. */
function isUnder(goal: TFile, root: TFile, parentOf: (goal: TFile) => TFile | null): boolean {
  const seen = new Set<string>()
  let current: TFile | null = goal
  while (current && !seen.has(current.path)) {
    if (current.path === root.path) return true
    seen.add(current.path)
    current = parentOf(current)
  }
  return false
}

export interface ProjectCandidate extends LinkCandidate {
  file: TFile
  /** The goal the project note links to. */
  goal: TFile
}

/** The projects linked to `goal` or to a goal under it. */
export function projectCandidates(
  app: App,
  settings: TaskChuteSettings,
  projectFolder: string | null,
  goal: TFile,
): ProjectCandidate[] {
  const folder = goalFolderForUi(settings)
  if (!folder || !projectFolder) return []
  const repository = new GoalRepository(app, folder)
  const parents = new Map(repository.list().map((note) => [note.file.path, note.parent]))
  const parentOf = (file: TFile) => parents.get(file.path) ?? null
  const out: ProjectCandidate[] = []
  for (const file of listFilesInFolder(app, projectFolder, { markdownOnly: true })) {
    const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter
    if (isProjectInstructionsFrontmatter(frontmatter)) continue
    const linked = readLinkedGoal(app, file.path, frontmatter, folder)
    if (!linked || !isUnder(linked, goal, parentOf)) continue
    out.push({ id: file.path, file, goal: linked, name: projectName(file.basename, frontmatter, settings.projectTitlePrefix ?? '') })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'ja'))
}

export interface RecipeCandidate extends LinkCandidate {
  recipe: Recipe
}

export function recipeCandidates(recipes: readonly Recipe[]): RecipeCandidate[] {
  return recipes.map((recipe) => ({ id: recipe.path, recipe, name: recipe.title }))
}
