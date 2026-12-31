import { TFile } from 'obsidian'
import { goalName } from '@/features/goal/GoalConfig'
import { goalFolderForUi } from '@/features/goal/GoalLinks'
import { GoalRepository } from '@/features/goal/GoalRepository'
import { readLinkedGoal, resolveTaskGoal } from '@/features/goal/EffectiveGoal'
import { listOpenProjects } from '@/features/project/openProjects'
import { peekTaskFolder } from '@/services/folderNames'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import type { TaskChutePluginLike } from '@/types'
import { listFilesInFolder } from '@/utils/vaultFiles'
import type { Bot } from './botTypes'

type ScopePlugin = Pick<TaskChutePluginLike, 'app' | 'settings' | 'pathManager'>

/** The notes of the projects a Bot looks after; those that are gone are left out. */
export function projectsOf(plugin: ScopePlugin, bot: Pick<Bot, 'projects'>): TFile[] {
  if (bot.projects === 'all') return listOpenProjects(plugin.app, plugin.pathManager)
  return bot.projects.flatMap((path) => {
    const file = plugin.app.vault.getAbstractFileByPath(path)
    return file instanceof TFile ? [file] : []
  })
}

export interface TopGoal {
  path: string
  name: string
}

/** Finds the goal at the top of the one a note is for. */
export class TopGoals {
  private readonly folder: string | null
  private readonly parents: ReadonlyMap<string, string | null>

  constructor(private readonly plugin: ScopePlugin) {
    this.folder = goalFolderForUi(plugin.settings)
    const goals = this.folder ? new GoalRepository(plugin.app, this.folder).list() : []
    this.parents = new Map(goals.map((goal) => [goal.file.path, goal.parent?.path ?? null]))
  }

  /** The top goals of these projects, by name. */
  of(projects: readonly TFile[]): TopGoal[] {
    const paths = new Set(projects.flatMap((project) => this.ofNote(project) ?? []))
    return [...paths]
      .map((path) => ({ path, name: goalName(path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, '')) }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  /** The top goal of a goal, project or task note. */
  ofNote(file: TFile): string | null {
    if (!this.folder) return null
    if (this.parents.has(file.path)) return this.top(file.path)
    const { app, pathManager } = this.plugin
    const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter
    const taskFolder = peekTaskFolder(pathManager)
    const goal = taskFolder !== null && file.path.startsWith(`${taskFolder}/`)
      ? resolveTaskGoal(app, file.path, frontmatter, this.folder)?.goal
      : readLinkedGoal(app, file.path, frontmatter, this.folder)
    return goal ? this.top(goal.path) : null
  }

  private top(path: string): string {
    const seen = new Set<string>()
    let current = path
    // Goals that are each other's parents have no top.
    while (!seen.has(current)) {
      seen.add(current)
      const parent = this.parents.get(current)
      if (!parent) return current
      current = parent
    }
    return path
  }
}

/** What a question is about: a note by its path, or a task by its id. */
export function findTarget(plugin: ScopePlugin, target: string): TFile | null {
  const { app, pathManager } = plugin
  const file = app.vault.getAbstractFileByPath(target)
  if (file instanceof TFile) return file
  const taskFolder = peekTaskFolder(pathManager)
  if (taskFolder === null) return null
  return (
    listFilesInFolder(app, taskFolder, { markdownOnly: true }).find(
      (task) => extractTaskIdFromFrontmatter(app.metadataCache.getFileCache(task)?.frontmatter) === target,
    ) ?? null
  )
}
