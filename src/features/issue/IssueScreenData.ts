/**
 * What the issue screen shows, read at once from Obsidian's cache: the tree,
 * the names of the goals and projects, and how many tasks each note has.
 */
import { TFile, type App } from 'obsidian'
import type { PathManagerLike, TaskChuteSettings } from '@/types'
import { readLinkedGoal } from '@/features/goal/EffectiveGoal'
import { getGoalFolderPath, goalName } from '@/features/goal/GoalConfig'
import { projectName } from '@/features/project/projectName'
import { peekTaskFolder } from '@/services/folderNames'
import { listFilesInFolder } from '@/utils/vaultFiles'
import type { GoalOfProject, OwnLink } from './IssueLinks'
import { fileAt } from './IssueNoteFiles'
import type { IssueNote } from './IssueNoteReader'
import { cachedIds, followRef, TASK_REF } from './IssueRefs'
import type { IssueRepository } from './IssueRepository'
import { buildIssueTree, type IssueTree } from './IssueTreeModel'

export interface IssueScreenData {
  tree: IssueTree
  /** The notes of the tree by their paths, as they are shown: what a write is given to compare with. */
  notes: ReadonlyMap<string, IssueNote>
  goalOf: GoalOfProject
  /** The name people see for a goal or project. */
  nameOf: (link: OwnLink) => string
  taskCount: (path: string) => number
}

export interface IssueScreenHost {
  app: App
  settings: TaskChuteSettings
  pathManager: PathManagerLike
}

export function readIssueScreen(host: IssueScreenHost, folder: string, repository: IssueRepository): IssueScreenData {
  const { app, settings } = host
  const list = repository.list()
  const goalFolder = getGoalFolderPath(settings)
  const fieldsOf = (file: TFile) => app.metadataCache.getFileCache(file)?.frontmatter
  const counts = countTasks(host, folder)
  return {
    tree: buildIssueTree(list),
    notes: new Map(list.map((note) => [note.path, note])),
    goalOf: (path) => {
      const project = fileAt(app, path)
      return project && goalFolder ? (readLinkedGoal(app, path, fieldsOf(project), goalFolder)?.path ?? null) : null
    },
    nameOf: ({ kind, path }) => {
      const file = fileAt(app, path)
      if (!file) return path
      return kind === 'goal' ? goalName(file.basename) : projectName(file.basename, fieldsOf(file), settings.projectTitlePrefix ?? '')
    },
    taskCount: (path) => counts.get(path) ?? 0,
  }
}

/** How many tasks name each note, by the same rule as `readTaskIssue`. */
function countTasks({ app, pathManager }: IssueScreenHost, folder: string): ReadonlyMap<string, number> {
  const counts = new Map<string, number>()
  const taskFolder = peekTaskFolder(pathManager)
  if (!taskFolder) return counts
  const ids = cachedIds(app, folder)
  for (const task of listFilesInFolder(app, taskFolder, { markdownOnly: true })) {
    const path = followRef(ids, app.metadataCache.getFileCache(task)?.frontmatter, TASK_REF)?.path
    if (path) counts.set(path, (counts.get(path) ?? 0) + 1)
  }
  return counts
}
