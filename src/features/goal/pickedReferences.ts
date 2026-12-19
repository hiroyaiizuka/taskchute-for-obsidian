import { TFile, type App } from 'obsidian'
import type { TaskChuteSettings } from '@/types'
import { resolveTaskProjectFile } from '@/features/project/instructions/ProjectInstructionsProvider'
import { ProjectInstructionsStore } from '@/features/project/instructions/ProjectInstructionsStore'
import { RecipeReferencePolicyError, resolveExistingRecipeReference } from '@/features/recipe/services/RecipeReferencePolicy'
import { readLinkedGoal } from './EffectiveGoal'
import { getGoalFolderPath } from './GoalConfig'
import { collectGoalChain } from './GoalPath'
import { GoalRepository } from './GoalRepository'

export interface NoteRevision {
  readonly file: TFile
  readonly path: string
  readonly version: number | undefined
  current(): boolean
  wrote(version: number): void
}

export function noteRevision(app: App, file: TFile): NoteRevision {
  const { path } = file
  let version = file.stat?.mtime
  return {
    file,
    path,
    get version() {
      return version
    },
    current: () => file.path === path && file.stat?.mtime === version && app.vault.getAbstractFileByPath(path) === file,
    wrote(next: number) {
      version = next
    },
  }
}

export type PickedReferences = (() => boolean) & {
  adopt(path: string | null, version?: number): void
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
): PickedReferences {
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
  const originalInstructions = original[1]
  const instructionsRevision = originalInstructions && originalInstructions !== file ? noteRevision(app, originalInstructions) : null
  const otherRevisions = original.flatMap((note, index) => (index !== 1 && note && note !== file ? [noteRevision(app, note)] : []))
  let adopted: { path: string; version: number | undefined; file: TFile | null } | null = null

  const versionMatches = (mtime: number | undefined, expected: number | undefined): boolean =>
    expected === undefined || (mtime !== undefined && Math.abs(mtime - expected) <= 1)

  const adoptedCurrent = (latestInstructions: TFile | null): boolean => {
    if (!adopted) {
      return (!instructionsRevision || instructionsRevision.current()) && latestInstructions === originalInstructions
    }
    const currentFile = app.vault.getAbstractFileByPath(adopted.path)
    if (adopted.file) {
      if (currentFile !== adopted.file || adopted.file.path !== adopted.path) return false
      if (!versionMatches(adopted.file.stat?.mtime, adopted.version)) return false
    } else if (currentFile instanceof TFile) {
      if (!versionMatches(currentFile.stat?.mtime, adopted.version)) return false
    } else if (currentFile !== null) {
      return false
    }
    return latestInstructions === null || latestInstructions === originalInstructions || latestInstructions.path === adopted.path
  }

  const check = (): boolean => {
    if (getGoalFolderPath(settings) !== folder || !otherRevisions.every(note => note.current())) return false
    const latest = resolve()
    if (latest.length !== original.length) return false
    for (let index = 0; index < original.length; index += 1) {
      if (index === 1) continue
      if (latest[index] !== original[index]) return false
    }
    return adoptedCurrent(latest[1])
  }

  return Object.assign(check, {
    adopt(path: string | null, version?: number) {
      if (path === null) {
        adopted = null
        return
      }
      const listed = app.vault.getAbstractFileByPath(path)
      adopted = { path, version, file: listed instanceof TFile ? listed : null }
    },
  })
}
