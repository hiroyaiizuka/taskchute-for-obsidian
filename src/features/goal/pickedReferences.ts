import type { App, TFile } from 'obsidian'
import type { TaskChuteSettings } from '@/types'
import { resolveTaskProjectFile } from '@/features/project/instructions/ProjectInstructionsProvider'
import { ProjectInstructionsStore } from '@/features/project/instructions/ProjectInstructionsStore'
import { RecipeReferencePolicyError, resolveExistingRecipeReference } from '@/features/recipe/services/RecipeReferencePolicy'
import { readLinkedGoal } from './EffectiveGoal'
import { getGoalFolderPath } from './GoalConfig'
import { collectGoalChain } from './GoalPath'
import { GoalRepository } from './GoalRepository'

export function noteRevision(app: App, file: TFile) {
  const { path } = file
  const version = file.stat?.mtime
  return {
    file, path,
    current: () => file.path === path && file.stat?.mtime === version && app.vault.getAbstractFileByPath(path) === file,
  }
}

/**
 * Capture only the referenced notes that contribute to this launch. The caller
 * guards the selected note itself, including any changes it saves locally.
 * Compare the resolved chain too: a formerly missing link can start resolving
 * without changing the source note's version.
 */
export function capturePickedReferences(
  app: App, settings: Pick<TaskChuteSettings, 'goalsFolder'>, kind: 'task' | 'project' | 'goal', file: TFile,
  enabledRecipeFolder?: () => string | undefined,
): () => boolean {
  const folder = getGoalFolderPath(settings)
  const goals = new GoalRepository(app, folder ?? file.parent?.path ?? '')
  const store = new ProjectInstructionsStore(app)
  const fields = (note: TFile) => app.metadataCache.getFileCache(note)?.frontmatter
  const linkedGoal = (note: TFile) => folder ? readLinkedGoal(app, note.path, fields(note), folder) : null
  const linkedRecipe = () => {
    const reference: unknown = kind === 'task' && fields(file)?.recipe
    const recipeFolder = reference ? enabledRecipeFolder?.() : undefined
    if (!recipeFolder) return null
    try {
      return resolveExistingRecipeReference(reference, recipeFolder, app.vault).file
    } catch (error) {
      // Compare absence as well. The recipe provider reports invalid references at preflight.
      if (error instanceof RecipeReferencePolicyError) return null
      throw error
    }
  }
  const resolve = () => {
    const project = kind === 'task' ? resolveTaskProjectFile(app, file.path, fields(file)) : kind === 'project' ? file : null
    const goal = kind === 'goal' ? file : linkedGoal(file) ?? (project && project !== file ? linkedGoal(project) : null)
    const chain = goal ? collectGoalChain(goal, note => goals.read(note).parent) : []
    return [project, project && store.findNote(project), linkedRecipe(), ...chain]
  }
  const original = resolve()
  const revisions = original.flatMap(note => note && note !== file ? [noteRevision(app, note)] : [])
  return () => {
    if (getGoalFolderPath(settings) !== folder || !revisions.every(note => note.current())) return false
    const latest = resolve()
    return latest.length === original.length && latest.every((note, index) => note === original[index])
  }
}
