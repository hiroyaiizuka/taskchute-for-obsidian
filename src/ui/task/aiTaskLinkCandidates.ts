import { TFile, type App } from 'obsidian'
import { t } from '@/i18n'
import type { TaskChuteSettings } from '@/types'
import { GoalRepository, type GoalNote } from '@/features/goal/GoalRepository'
import { goalFolderForUi } from '@/features/goal/GoalLinks'
import { extractSection } from '@/features/goal/GoalPath'
import { readLinkedGoal } from '@/features/goal/EffectiveGoal'
import { goalStatusLabel } from '@/features/goal/ui/GoalFormModal'
import { formatDue } from '@/features/goal/GoalTreeModel'
import {
  isProjectInstructionsFrontmatter,
  readProjectInstructionsLink,
} from '@/features/project/instructions/ProjectInstructionsConfig'
import type { Recipe } from '@/features/recipe/types'
import { listFilesInFolder } from '@/utils/vaultFiles'
import type { LinkCandidate } from './AiTaskLinkRows'

/**
 * What the add-task modal's goal, project and recipe rows offer (plan C,
 * 2026-12-02), each with the lines its search window shows on hover.
 */

const SUCCESS_LINE = ['達成ライン', 'success line', 'success criteria']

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
  const byPath = new Map(goals.map((goal) => [goal.file.path, goal]))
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
  return goals.map((goal) => {
    const above = pathNames(goal)
    const status = goalStatusLabel(goal.status)
    // Short, as on the goal tree: 12/10 this year, 2027/3/31 otherwise.
    const due = goal.due ? formatDue(goal.due, new Date()) : '—'
    return {
      id: goal.file.path,
      file: goal.file,
      name: goal.name,
      context: above.join(' › ') || undefined,
      summary: t('taskChuteView.addTask.links.goalSummary', '{status} · due {due}', { status, due }),
      preview: async () => {
        let successLine = ''
        try {
          successLine = extractSection(await app.vault.cachedRead(goal.file), SUCCESS_LINE)
        } catch {
          successLine = ''
        }
        return [
          [t('taskChuteView.addTask.links.successLine', 'Success line'), successLine],
          [t('taskChuteView.addTask.links.due', 'Due'), due],
          [t('taskChuteView.addTask.links.status', 'Status'), status],
          [t('taskChuteView.addTask.links.path', 'Path'), [...above, goal.name].join(' › ')],
        ]
      },
    }
  })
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
    const hasInstructions = readProjectInstructionsLink(frontmatter) !== null
    const instructions = hasInstructions
      ? t('taskChuteView.addTask.links.instructionsYes', 'Set. Handed to the AI first, on every run')
      : t('taskChuteView.addTask.links.instructionsNo', 'None')
    out.push({
      id: file.path,
      file,
      goal: linked,
      name: file.basename,
      summary: hasInstructions ? t('taskChuteView.addTask.links.instructionsShort', 'AI instructions set') : undefined,
      preview: () => [
        [t('taskChuteView.addTask.links.instructions', 'AI instructions'), instructions],
        [t('taskChuteView.addTask.links.goal', 'Goal'), linked.basename],
      ],
    })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'ja'))
}

export interface RecipeCandidate extends LinkCandidate {
  recipe: Recipe
}

export function recipeCandidates(recipes: readonly Recipe[]): RecipeCandidate[] {
  return recipes.map((recipe) => {
    const steps = t('taskChuteView.addTask.links.count', '{count}', { count: String(recipe.steps.length) })
    const checks = t('taskChuteView.addTask.links.count', '{count}', { count: String(recipe.qualityChecks.length) })
    return {
      id: recipe.path,
      recipe,
      name: recipe.title,
      summary: t('taskChuteView.addTask.links.recipeSummary', 'Steps {steps} · quality checks {checks}', { steps, checks }),
      preview: () => [
        [t('recipes.manager.goalLabel', 'Definition of done'), recipe.goal.trim()],
        [t('recipes.manager.stepsLabel', 'Steps'), recipe.steps.map((step, i) => `${i + 1}. ${step.text}`).join('\n')],
        [t('recipes.manager.qualityChecksLabel', 'Quality checks'), recipe.qualityChecks.map((check) => `・${check.text}`).join('\n')],
      ],
    }
  })
}
