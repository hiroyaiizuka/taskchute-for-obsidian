import { TFile, getFrontMatterInfo, parseYaml, type App } from 'obsidian'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { readProjectInstructionsLink } from './ProjectInstructionsConfig'
import { entryIn, findOnDisk, foldPath, parentPath } from './roomFiles'

/** Which folder a project without a room gets, and whose folders the others are. */

export const ROOM_INSTRUCTIONS_FILE = 'AGENTS.md'

type FolderApp = Pick<App, 'vault' | 'metadataCache' | 'fileManager'>

/** Project notes linked here: the metadata cache may be behind, so their link is read from disk. */
const linkedHere = new Set<TFile>()

export function rememberLinked(project: TFile): void {
  linkedHere.add(project)
}

/** A path as a link holds it, without `.md`. */
export function linkPathOf(path: string): string {
  return path.replace(/\.md$/i, '')
}

/** Whether `path` is the AGENTS.md of a folder under `root` (not one in the root itself). */
export function isRoomPath(root: string, path: string): boolean {
  const start = `${foldPath(root)}/`
  const rest = foldPath(path).startsWith(start) ? foldPath(path).slice(start.length) : ''
  return rest.endsWith(`/${foldPath(ROOM_INSTRUCTIONS_FILE)}`)
}

export async function readLinkOnDisk(app: FolderApp, file: TFile): Promise<string | null> {
  const { frontmatter } = getFrontMatterInfo(await app.vault.read(file))
  return readProjectInstructionsLink(parseYaml(frontmatter) as Record<string, unknown> | null)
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
  { root, name, link, blank }: { root: string; name: string; link: string | null; blank: boolean },
): Promise<string> {
  const claims = await otherClaims(app, project, root)

  const left = link ? parentPath(link) : ''
  if (isRoomPath(root, `${left}/${ROOM_INSTRUCTIONS_FILE}`) && (await folderState(app, claims, left, blank)) === 'usable') {
    return left
  }
  for (let n = 1; ; n += 1) {
    const folder = n === 1 ? `${root}/${name}` : `${root}/${name} ${n}`
    if ((await folderState(app, claims, folder, blank || n > 1)) !== 'taken') return folder
  }
}

export async function folderState(
  app: FolderApp, claims: readonly string[], folder: string, blank: boolean,
): Promise<'missing' | 'usable' | 'taken'> {
  const inside = foldPath(`/${folder}/`)
  if (claims.some((claim) => claim.startsWith(inside))) return 'taken'
  const entry = await findOnDisk(app, folder)
  if (!entry) return 'missing'
  // A short link that leads nowhere ("[[AGENTS]]") may have meant this folder.
  if (!entry.folder || claims.some((claim) => `${inside}agents`.endsWith(claim))) return 'taken'
  const agents = await entryIn(app, entry.path, ROOM_INSTRUCTIONS_FILE)
  if (!agents) return 'usable'
  if (agents.folder) return 'taken'
  return blank && (await app.vault.adapter.read(agents.path)).trim() ? 'taken' : 'usable'
}

/**
 * Where the other notes' instructions links point, as folded `/path`s: to the
 * file, or as written when it is gone. Uses Obsidian's link index, sibling
 * project notes and recently linked notes (avoiding full-vault enumeration).
 * A note that cannot be read may point anywhere, which '' stands for.
 */
export async function otherClaims(app: FolderApp, project: TFile, root: string): Promise<string[]> {
  const foldedRoot = `${foldPath(root)}/`
  const candidates = new Set<TFile>()
  const addByPath = (path: string) => {
    if (path === project.path) return
    const file = app.vault.getAbstractFileByPath(path)
    if (file instanceof TFile) candidates.add(file)
  }

  for (const file of linkedHere) {
    if (app.vault.getAbstractFileByPath(file.path) !== file) {
      linkedHere.delete(file)
      continue
    }
    if (file !== project) candidates.add(file)
  }

  if (project.parent) {
    for (const file of listFilesInFolder(app, project.parent.path, { markdownOnly: true })) {
      if (file !== project) candidates.add(file)
    }
  }

  for (const [sourcePath, targets] of Object.entries(app.metadataCache.resolvedLinks ?? {})) {
    if (sourcePath === project.path) continue
    if (Object.keys(targets).some((target) => foldPath(target).startsWith(foldedRoot))) addByPath(sourcePath)
  }

  for (const [sourcePath, targets] of Object.entries(app.metadataCache.unresolvedLinks ?? {})) {
    if (sourcePath === project.path) continue
    const relevant = Object.keys(targets).some((link) => {
      const folded = foldPath(linkPathOf(link))
      return folded.startsWith(foldedRoot) || !folded.includes('/')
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
    claims.push(foldPath(`/${dest?.path ?? linkPathOf(link)}`))
  }
  return claims
}
