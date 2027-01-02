import { TFile, getLinkpath, type App } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import { chatsToShow } from '@/features/ai-task/chat/chatsToShow'
import type { SharedChat } from '@/features/ai-task/chat/SharedChatStore'
import { goalFolderForUi } from '@/features/goal/GoalLinks'
import { GOAL_LINK_KEY } from '@/features/goal/EffectiveGoal'
import { PARENT_TASK_KEY } from '@/features/goal/GoalConfig'
import { isFileInFolder, listFilesInFolder } from '@/utils/vaultFiles'
import { readWikilinkPath } from '@/utils/wikilink'
import {
  PROJECT_INSTRUCTIONS_LINK_KEY,
  isProjectInstructionsFrontmatter,
  readProjectInstructionsLink,
} from '../instructions/ProjectInstructionsConfig'
import { aiRoomsRoot } from '../instructions/ProjectInstructionsStore'
import { ROOM_INSTRUCTIONS_FILE, isRoomPath } from '../instructions/roomFolder'

/** The project note's list of pinned files, as links. */
export const PINNED_KEY = 'pinned'

/** How a file belongs to the project. */
export type MaterialRelation = 'embed' | 'link' | 'property' | 'backlink' | 'folder'

/** The chat that wrote a file last. */
export type MaterialWriter = Pick<SharedChat, 'id' | 'name' | 'host'>
export type MaterialKind = 'note' | 'image' | 'code' | 'file'

export interface Material {
  file: TFile
  kind: MaterialKind
  pinned: boolean
  /** The note it was found from; null for a file only pinned, or in the project's folder. */
  from: TFile | null
  relation: MaterialRelation | null
  /** Only of a file that a chat of the project wrote. */
  writer?: MaterialWriter
}

type MaterialsPlugin = Pick<TaskChutePluginLike, 'app' | 'pathManager' | 'settings' | 'licenseManager' | 'sharedChats'>

/** Properties that hold TaskChute's own links. */
const OWN_LINK_KEYS = new Set([
  'project',
  'project_path',
  'recipe',
  GOAL_LINK_KEY,
  PARENT_TASK_KEY,
  PROJECT_INSTRUCTIONS_LINK_KEY,
  PINNED_KEY,
])
/** What the AI is given with the project, not what was made or gathered in it. */
const ROOM_FILES = new Set(['agents.md', 'claude.md', 'memory.md', 'memory.json'])
const IMAGES = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'avif', 'bmp', 'heic'])
const CODE = new Set(['html', 'css', 'js', 'mjs', 'ts', 'tsx', 'jsx', 'json', 'py', 'rb', 'go', 'rs', 'java', 'sh', 'yml', 'yaml', 'xml', 'sql'])
/** The project note's log is a list of links to its days. */
const DAY_LINK = /^(?:.*\/)?\d{4}-\d{2}-\d{2}$/u

function kindOf(file: TFile): MaterialKind {
  const extension = file.extension.toLowerCase()
  if (extension === 'md') return 'note'
  if (IMAGES.has(extension)) return 'image'
  return CODE.has(extension) ? 'code' : 'file'
}

/**
 * The files the project's chats wrote (LEV-423), then those one step from the
 * project (LEV-424): in or linked from its note
 * and its tasks' notes, linking to them, or in the project's own folder.
 * TaskChute's own notes are left out. Newest first.
 */
export function readMaterials(
  plugin: MaterialsPlugin,
  project: TFile,
  taskPaths: readonly string[],
): Material[] {
  const { app } = plugin
  const tasks = taskPaths.flatMap((path) => {
    const file = app.vault.getAbstractFileByPath(path)
    return file instanceof TFile ? [file] : []
  })
  const isOwnNote = ownNotes(plugin, project, tasks)
  const found = new Map<string, Material>()
  for (const [path, writer] of writersOf(chatsToShow(plugin), project.path)) {
    const file = app.vault.getAbstractFileByPath(path)
    if (!(file instanceof TFile) || isOwnNote(file)) continue
    found.set(path, { file, kind: kindOf(file), pinned: false, from: null, relation: null, writer })
  }
  const add = (file: TFile | null, from: TFile | null, relation: MaterialRelation | null) => {
    if (!file || found.has(file.path) || isOwnNote(file)) return
    found.set(file.path, { file, kind: kindOf(file), pinned: false, from, relation })
  }

  for (const source of [project, ...tasks]) {
    const cache = app.metadataCache.getFileCache(source)
    const target = (link: string) => app.metadataCache.getFirstLinkpathDest(getLinkpath(link), source.path)
    for (const { link } of cache?.embeds ?? []) add(target(link), source, 'embed')
    for (const { link } of cache?.links ?? []) {
      if (source !== project || !DAY_LINK.test(getLinkpath(link))) add(target(link), source, 'link')
    }
    for (const { key, link } of cache?.frontmatterLinks ?? []) {
      // A property with a list of links has them as "key.0", "key.1", …
      if (!OWN_LINK_KEYS.has(key.split('.')[0])) add(target(link), source, 'property')
    }
  }
  for (const file of filesInRoom(plugin, project)) add(file, null, 'folder')
  const sources = [project, ...tasks]
  for (const [path, targets] of Object.entries(app.metadataCache.resolvedLinks)) {
    const to = sources.find((source) => targets[source.path])
    if (!to) continue
    const file = app.vault.getAbstractFileByPath(path)
    if (file instanceof TFile) add(file, to, 'backlink')
  }

  for (const file of pinnedFiles(app, project)) {
    const known = found.get(file.path)
    if (known) known.pinned = true
    else found.set(file.path, { file, kind: kindOf(file), pinned: true, from: null, relation: null })
  }
  return [...found.values()].sort(
    (a, b) => b.file.stat.mtime - a.file.stat.mtime || a.file.path.localeCompare(b.file.path),
  )
}

/** The files of the project's chats, by path, each with the chat that wrote it last. */
function writersOf(chats: readonly SharedChat[], project: string): Map<string, SharedChat> {
  const written = chats
    .filter((chat) => chat.project === project)
    .flatMap((chat) => chat.outputs.map(({ path, at }) => ({ path, at, chat })))
    .sort((left, right) => left.at - right.at)
  return new Map(written.map(({ path, chat }) => [path, chat]))
}

/** Whether a note is one TaskChute keeps: a task, a goal, a log, a recipe, the project itself or its instructions. */
function ownNotes(plugin: MaterialsPlugin, project: TFile, tasks: readonly TFile[]): (file: TFile) => boolean {
  const { app, pathManager, settings } = plugin
  const own = new Set([project.path, ...tasks.map((task) => task.path)])
  const folders = [
    pathManager.peekGroupFolderPath ? pathManager.peekGroupFolderPath('task') : pathManager.getTaskFolderPath(),
    pathManager.peekGroupFolderPath ? pathManager.peekGroupFolderPath('log') : pathManager.getLogDataPath(),
    pathManager.peekGroupFolderPath ? pathManager.peekGroupFolderPath('review') : pathManager.getReviewDataPath(),
    pathManager.getAiLogsPath?.(),
    pathManager.getRecipeFolderPath?.(),
    goalFolderForUi(settings),
    // The vault itself as one of them would leave nothing.
  ].filter((folder): folder is string => Boolean(folder) && folder !== '/')
  const isRoomFile = ({ name, parent }: TFile) =>
    ROOM_FILES.has(name.toLowerCase()) && isRoomPath(aiRoomsRoot(pathManager), `${parent?.path ?? ''}/${ROOM_INSTRUCTIONS_FILE}`)
  return (file) =>
    own.has(file.path) ||
    isRoomFile(file) ||
    (file.extension === 'md' &&
      (folders.some((folder) => isFileInFolder(file, folder)) ||
        isProjectInstructionsFrontmatter(app.metadataCache.getFileCache(file)?.frontmatter)))
}

/** What is in the project's own folder, the one its AGENTS.md is in. */
function filesInRoom({ app, pathManager }: MaterialsPlugin, project: TFile): TFile[] {
  const link = readProjectInstructionsLink(app.metadataCache.getFileCache(project)?.frontmatter)
  const instructions = link ? app.metadataCache.getFirstLinkpathDest(link, project.path) : null
  if (!instructions?.parent || !isRoomPath(aiRoomsRoot(pathManager), instructions.path)) return []
  return listFilesInFolder(app, instructions.parent.path)
}

function pinnedLinks(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  return typeof value === 'string' && value ? [value] : []
}

/** The file a pin names: by its whole path, whatever characters are in it, or as a link written by hand. */
function pinnedFile(app: Pick<App, 'vault' | 'metadataCache'>, project: TFile, value: unknown): TFile | null {
  const link = readWikilinkPath(value)
  if (typeof value !== 'string' || !link) return null
  const path = /^\[\[(.*)\]\]$/u.exec(value.trim())?.[1] ?? value.trim()
  for (const exact of [path, `${path}.md`]) {
    const file = app.vault.getAbstractFileByPath(exact)
    if (file instanceof TFile) return file
  }
  return app.metadataCache.getFirstLinkpathDest(link, project.path)
}

function pinnedFiles(app: Pick<App, 'vault' | 'metadataCache'>, project: TFile): TFile[] {
  return pinnedLinks(app.metadataCache.getFileCache(project)?.frontmatter?.[PINNED_KEY]).flatMap(
    (value) => pinnedFile(app, project, value) ?? [],
  )
}

/** Pins a file to the project, or takes its pin off. */
export async function setPinned(
  app: Pick<App, 'vault' | 'fileManager' | 'metadataCache'>,
  project: TFile,
  file: TFile,
  pinned: boolean,
): Promise<void> {
  await app.fileManager.processFrontMatter(project, (frontmatter: Record<string, unknown>) => {
    const value = frontmatter[PINNED_KEY]
    if (value !== undefined && value !== null && typeof value !== 'string' && !Array.isArray(value)) {
      throw new Error(`"${PINNED_KEY}" already holds something else`)
    }
    const links = pinnedLinks(value).filter((entry) => pinnedFile(app, project, entry)?.path !== file.path)
    // The whole path: a file of the same name made later must not take the pin.
    if (pinned) links.push(`[[${file.extension === 'md' ? file.path.slice(0, -'.md'.length) : file.path}]]`)
    if (links.length > 0) frontmatter[PINNED_KEY] = links
    else delete frontmatter[PINNED_KEY]
  })
}
