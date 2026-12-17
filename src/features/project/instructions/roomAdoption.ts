import type { App, TFile } from 'obsidian'
import { stripFrontmatter } from './ProjectInstructionsConfig'
import { entryIn, findOnDisk, parentPath } from './roomFiles'
import { ROOM_INSTRUCTIONS_FILE, folderState, isFolderClaimed, isRoomPath, otherClaims } from './roomFolder'

type AdoptionApp = Pick<App, 'vault' | 'metadataCache' | 'fileManager'>

/** Normalizes CRLF/CR line endings to LF (matching HTML `<textarea>.value`). */
export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

/** An unlinked room folder's non-empty AGENTS.md shown in the project edit dialog before linking. */
export interface UnlinkedRoomInstructions {
  folder: string
  agentsPath: string
  rawContent: string
  text: string
  mtime: number | undefined
  /** True when the folder came from the project's own broken link rather than a same-name folder. */
  fromBrokenLink: boolean
}

/** Thrown when an unlinked AGENTS.md changed outside the edit dialog before saving. */
export class InstructionsChangedError extends Error {
  readonly name = 'InstructionsChangedError'
}

/**
 * Finds an unlinked room folder that belongs to no other project (first the
 * folder named by a broken link under `root`, else `<root>/<name>`) when its
 * AGENTS.md already holds text. Null when none exists or it is empty.
 */
export async function findUnlinkedRoomInstructions(
  app: AdoptionApp,
  project: TFile,
  {
    root,
    name,
    link,
    projectsFolder,
  }: { root: string; name: string; link: string | null; projectsFolder?: string | null },
): Promise<UnlinkedRoomInstructions | null> {
  const claims = await otherClaims(app, project, root, projectsFolder)
  let candidate: string | null = null
  let fromBrokenLink = false
  const left = link ? parentPath(link) : ''
  if (isRoomPath(root, `${left}/${ROOM_INSTRUCTIONS_FILE}`)) {
    const state = await folderState(app, claims, left, false)
    if (state === 'usable') {
      candidate = left
      fromBrokenLink = true
    }
  }
  if (!candidate) {
    const sameName = `${root}/${name}`
    if ((await folderState(app, claims, sameName, false)) === 'usable') candidate = sameName
  }
  if (!candidate) return null
  const entry = await findOnDisk(app, candidate)
  if (!entry?.folder) return null
  const agents = await entryIn(app, entry.path, ROOM_INSTRUCTIONS_FILE)
  if (!agents || agents.folder) return null
  const { adapter } = app.vault
  const [rawContent, stat] = await Promise.all([adapter.read(agents.path), adapter.stat(agents.path)])
  const text = stripFrontmatter(normalizeLineEndings(rawContent)).trim()
  if (!text) return null
  return { folder: entry.path, agentsPath: agents.path, rawContent, text, mtime: stat?.mtime, fromBrokenLink }
}

/**
 * Verifies the unlinked AGENTS.md has not changed or been claimed since the
 * edit dialog opened. Throws {@link InstructionsChangedError} if it has.
 */
export async function assertUnlinkedRoomUnchanged(
  app: AdoptionApp,
  project: TFile,
  root: string,
  candidate: UnlinkedRoomInstructions,
  projectsFolder?: string | null,
): Promise<void> {
  const claims = await otherClaims(app, project, root, projectsFolder)
  if (isFolderClaimed(claims, candidate.folder)) {
    throw new InstructionsChangedError(`AI room was claimed by another project: ${candidate.folder}`)
  }
  const { adapter } = app.vault
  const stat = await adapter.stat(candidate.agentsPath)
  if (!stat || stat.type !== 'file') {
    throw new InstructionsChangedError(`AGENTS.md is no longer present: ${candidate.agentsPath}`)
  }
  const currentRaw = await adapter.read(candidate.agentsPath)
  if (currentRaw !== candidate.rawContent || (candidate.mtime !== undefined && Math.abs(stat.mtime - candidate.mtime) > 1)) {
    throw new InstructionsChangedError(`AGENTS.md changed externally: ${candidate.agentsPath}`)
  }
}
