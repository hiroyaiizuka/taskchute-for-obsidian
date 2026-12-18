import { TFile, getFrontMatterInfo, normalizePath, parseYaml, type App } from 'obsidian'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { readProjectInstructionsLink } from './ProjectInstructionsConfig'
import { entryIn, findOnDisk, foldPath, parentPath } from './roomFiles'

/** Which folder a project without a room gets, and whose folders the others are. */

export const ROOM_INSTRUCTIONS_FILE = 'AGENTS.md'

const FOLDED_INSTRUCTIONS_STEM = foldPath(ROOM_INSTRUCTIONS_FILE).replace(/\.md$/i, '')

type FolderApp = Pick<App, 'vault' | 'metadataCache' | 'fileManager'>

/** Project notes linked here (mapped to the folded target link path): the metadata cache may be behind. */
const linkedHere = new Map<TFile, string>()

export function rememberLinked(project: TFile, targetPath: string): void {
  linkedHere.set(project, foldPath(linkPathOf(targetPath)))
}

export function wasLinkedHere(project: TFile, targetPath?: string): boolean {
  const remembered = linkedHere.get(project)
  if (remembered === undefined) return false
  return targetPath === undefined ? true : remembered === foldPath(linkPathOf(targetPath))
}

/** A path as a link holds it, normalized without leading/trailing slashes or `.md`. */
export function linkPathOf(path: string): string {
  const trimmed = path.trim()
  if (!trimmed) return ''
  return normalizePath(trimmed).replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.md$/i, '')
}

/** Parses YAML frontmatter defensively; returns `null` for malformed or non-object YAML. */
export function parseFrontmatterRecord(content: string): {
  exists: boolean
  contentStart: number
  frontmatter: Record<string, unknown> | null
} {
  const { exists, frontmatter, contentStart } = getFrontMatterInfo(content)
  if (!exists || frontmatter.trim() === '') return { exists, contentStart, frontmatter: {} }
  try {
    const parsed: unknown = parseYaml(frontmatter)
    if (parsed === null || parsed === undefined) return { exists, contentStart, frontmatter: {} }
    if (typeof parsed !== 'object' || Array.isArray(parsed)) return { exists, contentStart, frontmatter: null }
    return { exists, contentStart, frontmatter: parsed as Record<string, unknown> }
  } catch {
    return { exists, contentStart, frontmatter: null }
  }
}

/** Whether `path` is the AGENTS.md of a folder under `root` (not one in the root itself). */
export function isRoomPath(root: string, path: string): boolean {
  const start = `${foldPath(root)}/`
  const rest = foldPath(path).startsWith(start) ? foldPath(path).slice(start.length) : ''
  return rest.endsWith(`/${foldPath(ROOM_INSTRUCTIONS_FILE)}`)
}

export async function readLinkOnDisk(app: FolderApp, file: TFile): Promise<string | null> {
  const { frontmatter } = parseFrontmatterRecord(await app.vault.read(file))
  return readProjectInstructionsLink(frontmatter)
}

/**
 * The folder for a project without a room: the one its broken link names
 * while it is still there, else `<name>`, `<name> 2`, … under `root` – the
 * first that no other note points into.
 *
 * With `blank`, a folder whose AGENTS.md has text is passed over. A numbered
 * one with text always is: its name says nothing about whose it was.
 */
export async function pickRoomFolder(
  app: FolderApp,
  project: TFile,
  {
    root,
    name,
    link,
    blank,
    projectsFolder,
  }: { root: string; name: string; link: string | null; blank: boolean; projectsFolder?: string | null },
): Promise<string> {
  const claims = await otherClaims(app, project, root, projectsFolder)

  const left = link ? parentPath(link) : ''
  if (isRoomPath(root, `${left}/${ROOM_INSTRUCTIONS_FILE}`) && (await folderState(app, claims, left, blank)) === 'usable') {
    return left
  }
  for (let n = 1; ; n += 1) {
    const folder = n === 1 ? `${root}/${name}` : `${root}/${name} ${n}`
    if ((await folderState(app, claims, folder, blank || n > 1)) !== 'taken') return folder
  }
}

function claimTargetsFolder(claim: string, inside: string): boolean {
  if (!claim) return false
  if (claim.startsWith(inside)) return true
  const dir = parentPath(claim.slice(1))
  return dir.length > 0 && inside.endsWith(`/${dir}/`)
}

function claimMayTargetExistingFolder(claim: string, inside: string): boolean {
  return !claim || claim === `/${FOLDED_INSTRUCTIONS_STEM}` || claimTargetsFolder(claim, inside)
}

/** Whether any claim in `claims` targets or may target the existing `folder`. */
export function isFolderClaimed(claims: readonly string[], folder: string): boolean {
  const inside = foldPath(`/${folder}/`)
  return claims.some((claim) => claimMayTargetExistingFolder(claim, inside))
}

export async function folderState(
  app: FolderApp, claims: readonly string[], folder: string, blank: boolean,
): Promise<'missing' | 'usable' | 'taken'> {
  const inside = foldPath(`/${folder}/`)
  if (claims.some((claim) => claimTargetsFolder(claim, inside))) return 'taken'
  const entry = await findOnDisk(app, folder)
  if (!entry) return 'missing'
  // An unreadable note ('') or a short link that leads nowhere ("[[AGENTS]]") may have meant this folder.
  if (!entry.folder || claims.some((claim) => claimMayTargetExistingFolder(claim, inside))) return 'taken'
  const agents = await entryIn(app, entry.path, ROOM_INSTRUCTIONS_FILE)
  if (!agents) return 'usable'
  if (agents.folder) return 'taken'
  return blank && (await app.vault.adapter.read(agents.path)).trim() ? 'taken' : 'usable'
}

function normalizeScanFolder(folder: string | null | undefined): string | null {
  const trimmed = folder?.trim()
  if (!trimmed) return null
  const normalized = normalizePath(trimmed).replace(/\/+$/, '')
  return normalized || '/'
}

/**
 * Where the other notes' instructions links point, as folded `/path`s: to the
 * file, or as written when it is gone. Uses Obsidian's link index, configured
 * project notes (or siblings, non-recursively at vault root) and recently
 * linked notes (avoiding full-vault enumeration).
 * A note that cannot be read may point anywhere, which '' stands for.
 */
export async function otherClaims(
  app: FolderApp,
  project: TFile,
  root: string,
  projectsFolder?: string | null,
): Promise<string[]> {
  const cleanRoot = normalizePath(root).replace(/^\/+|\/+$/g, '')
  const foldedRoot = cleanRoot ? `${foldPath(cleanRoot)}/` : ''
  const candidates = new Set<TFile>()
  const addByPath = (path: string) => {
    if (path === project.path) return
    const file = app.vault.getAbstractFileByPath(path)
    if (file instanceof TFile) candidates.add(file)
  }

  for (const file of linkedHere.keys()) {
    if (app.vault.getAbstractFileByPath(file.path) !== file) {
      linkedHere.delete(file)
      continue
    }
    if (file !== project) candidates.add(file)
  }

  const scanFolder = (folder: string) => {
    const recursive = folder !== '/'
    for (const file of listFilesInFolder(app, folder, { markdownOnly: true, recursive })) {
      if (file !== project) candidates.add(file)
    }
  }
  const configuredProjects = normalizeScanFolder(projectsFolder)
  if (configuredProjects) scanFolder(configuredProjects)
  const parentFolder = project.parent ? (normalizeScanFolder(project.parent.path) ?? '/') : null
  const parentCovered =
    parentFolder !== null &&
    configuredProjects !== null &&
    (parentFolder === configuredProjects ||
      (configuredProjects !== '/' && parentFolder.startsWith(`${configuredProjects}/`)))
  if (parentFolder && !parentCovered) scanFolder(parentFolder)

  for (const [sourcePath, targets] of Object.entries(app.metadataCache.resolvedLinks ?? {})) {
    if (sourcePath === project.path) continue
    if (Object.keys(targets).some((target) => foldPath(target).startsWith(foldedRoot))) addByPath(sourcePath)
  }

  for (const [sourcePath, targets] of Object.entries(app.metadataCache.unresolvedLinks ?? {})) {
    if (sourcePath === project.path) continue
    const relevant = Object.keys(targets).some((link) => {
      const folded = foldPath(linkPathOf(link))
      if (!folded) return false
      if (!folded.includes('/') || (foldedRoot && folded.startsWith(foldedRoot))) return true
      const dir = parentPath(folded)
      const parentDir = parentPath(dir)
      return !parentDir || `/${foldedRoot}`.endsWith(`/${parentDir}/`)
    })
    if (relevant) addByPath(sourcePath)
  }

  const claims: string[] = []
  for (const file of candidates) {
    const cache = app.metadataCache.getFileCache(file)
    let link: string | null
    try {
      if (cache && !linkedHere.has(file)) {
        link = readProjectInstructionsLink(cache.frontmatter)
      } else {
        link = await readLinkOnDisk(app, file)
        if (cache && readProjectInstructionsLink(cache.frontmatter) === link) linkedHere.delete(file)
      }
    } catch {
      claims.push('')
      continue
    }
    if (!link) continue
    const dest = app.metadataCache.getFirstLinkpathDest(link, file.path)
    const normalized = linkPathOf(dest?.path ?? link)
    if (!normalized) continue
    claims.push(foldPath(`/${normalized}`))
  }
  return claims
}
