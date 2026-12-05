/**
 * Project AI instructions (LEV-419): the standing rules a person writes for a
 * project's AI tasks. They live in an instructions note next to the project
 * note, so no new folder is added to the vault.
 *
 * - The project note points at it: `ai_instructions: "[[<name> の指示]]"`.
 *   Which note belongs to which project is decided by that link, never by the
 *   file name; the name is only for people.
 * - The instructions note is marked `taskchute_kind: project-instructions`,
 *   so every project list leaves it out.
 * - When the wanted name is taken by another note, " 2", " 3", … is added.
 */

import { readWikilinkPath } from '@/utils/wikilink'

export const PROJECT_INSTRUCTIONS_LINK_KEY = 'ai_instructions'
export const TASKCHUTE_KIND_KEY = 'taskchute_kind'
export const PROJECT_INSTRUCTIONS_KIND = 'project-instructions'

/** Whether this frontmatter marks a project instructions note. */
export function isProjectInstructionsFrontmatter(
  frontmatter: Record<string, unknown> | null | undefined,
): boolean {
  return frontmatter?.[TASKCHUTE_KIND_KEY] === PROJECT_INSTRUCTIONS_KIND
}

/**
 * The link path a project note holds for its instructions note, or null.
 * Accepts `[[path]]`, `[[path|alias]]`, `[[path#heading]]` and a bare path.
 */
export function readProjectInstructionsLink(
  frontmatter: Record<string, unknown> | null | undefined,
): string | null {
  return readWikilinkPath(frontmatter?.[PROJECT_INSTRUCTIONS_LINK_KEY])
}

/** The base name (no extension) the instructions note of `projectBasename` wants. */
export function instructionsNoteBaseName(projectBasename: string, suffix: string): string {
  return `${projectBasename}${suffix}`
}

/**
 * The first free `<folder>/<base>.md`, then `<base> 2.md`, `<base> 3.md`, ….
 * `isTaken` says whether a path already holds a note other than `ownPath`.
 */
export function pickFreeNotePath(
  folder: string,
  base: string,
  isTaken: (path: string) => boolean,
): string {
  const prefix = folder ? `${folder}/` : ''
  let candidate = `${prefix}${base}.md`
  for (let n = 2; isTaken(candidate); n += 1) {
    candidate = `${prefix}${base} ${n}.md`
  }
  return candidate
}

/** The note body without its frontmatter block. */
export function stripFrontmatter(content: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(content)
  return match ? content.slice(match[0].length) : content
}

/** The first free `<root>/<name>`, then `<name> 2`, `<name> 3`, …. */
export function pickFreeFolderPath(
  root: string,
  name: string,
  isTaken: (path: string) => boolean,
): string {
  const prefix = root ? `${root}/` : ''
  let candidate = `${prefix}${name}`
  for (let n = 2; isTaken(candidate); n += 1) {
    candidate = `${prefix}${name} ${n}`
  }
  return candidate
}

/** The frontmatter's inner lines ('' when none) and the body after it. */
export function splitFrontmatter(content: string): { frontmatter: string; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(content)
  if (!match) return { frontmatter: '', body: content }
  return { frontmatter: match[1], body: content.slice(match[0].length) }
}
