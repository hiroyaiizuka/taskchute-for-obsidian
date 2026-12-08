/**
 * A task's effective goal (LEV-421), decided in one place so the AI prompt
 * (LEV-425) and the goal tree (LEV-426) agree:
 *
 *   1. the task's own `goal`, when it points at a goal note
 *   2. otherwise the `goal` of the task's project
 *   3. otherwise none
 *
 * A task holds at most one goal. A `goal` link that leads nowhere counts as
 * not set, so the project's goal still applies.
 */
import { TFile, type App } from 'obsidian'
import { readWikilinkPath } from '@/utils/wikilink'
import { resolveTaskProjectFile } from '@/features/project/instructions/ProjectInstructionsProvider'

export const GOAL_LINK_KEY = 'goal'

export type EffectiveGoalSource = 'task' | 'project'

export interface EffectiveGoal<T> {
  goal: T
  source: EffectiveGoalSource
}

/** The pure rule. `null` means "no goal from this side". */
export function pickEffectiveGoal<T>(taskGoal: T | null, projectGoal: T | null): EffectiveGoal<T> | null {
  if (taskGoal !== null) return { goal: taskGoal, source: 'task' }
  if (projectGoal !== null) return { goal: projectGoal, source: 'project' }
  return null
}

type ResolverApp = Pick<App, 'vault' | 'metadataCache'>

/** The goal note a note's `goal` points at, or null (not set, gone, or not a goal). */
export function readLinkedGoal(
  app: ResolverApp,
  sourcePath: string,
  frontmatter: Record<string, unknown> | null | undefined,
  goalFolder: string,
): TFile | null {
  const linkpath = readWikilinkPath(frontmatter?.[GOAL_LINK_KEY])
  if (!linkpath) return null
  const dest = app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath)
  // An attachment such as [[Goals/plan.pdf]] is not a goal note.
  if (!(dest instanceof TFile) || dest.extension !== 'md') return null
  return dest.path.startsWith(`${goalFolder}/`) ? dest : null
}

/** A task's effective goal note, with where it came from. */
export function resolveTaskGoal(
  app: ResolverApp,
  taskPath: string,
  frontmatter: Record<string, unknown> | null | undefined,
  goalFolder: string,
): (EffectiveGoal<TFile> & { project: TFile | null }) | null {
  const own = readLinkedGoal(app, taskPath, frontmatter, goalFolder)
  const project = resolveTaskProjectFile(app, taskPath, frontmatter ?? undefined)
  const inherited = project
    ? readLinkedGoal(app, project.path, app.metadataCache.getFileCache(project)?.frontmatter, goalFolder)
    : null
  const effective = pickEffectiveGoal(own, inherited)
  return effective ? { ...effective, project } : null
}
