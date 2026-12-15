import { normalizePath } from 'obsidian'

/**
 * The folders under TaskChute/AI/ that the command center and the bots share
 * (LEV-505, LEV-502). Everything sits beside the project AI rooms
 * (`…/AI/Projects`), so a vault with a base folder keeps them together.
 */
export interface AiPathSource {
  getAiProjectsPath?: () => string
}

const FALLBACK_AI_ROOT = 'TaskChute/AI'

export function aiRootPath(paths: AiPathSource | null | undefined): string {
  const projects = paths?.getAiProjectsPath?.()
  if (!projects) return FALLBACK_AI_ROOT
  const cut = projects.lastIndexOf('/')
  return cut > 0 ? normalizePath(projects.slice(0, cut)) : FALLBACK_AI_ROOT
}

/** One note per item: the shared mailbox every screen and the CLI read. */
export function itemsFolderPath(paths: AiPathSource | null | undefined): string {
  return normalizePath(`${aiRootPath(paths)}/Items`)
}

/** A bot's own folder: SOUL.md, MEMORY.md, suggestions/, runs/. */
export function botFolderPath(paths: AiPathSource | null | undefined, botId: string): string {
  return normalizePath(`${aiRootPath(paths)}/Bots/${botId}`)
}
