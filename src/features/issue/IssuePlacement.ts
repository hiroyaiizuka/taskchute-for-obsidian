/**
 * Puts notes whose parent was written by hand, as a link with no mark, under
 * it, many at once. First a list to show, and then only what was shown.
 */
import type { TFile } from 'obsidian'
import { readWikilinkPath } from '@/utils/wikilink'
import { fileAt, inTurn, resolveLink, type IssueApp } from './IssueNoteFiles'
import { readFreshNotes, type IssueNote } from './IssueNoteReader'
import { isReplaced, nameKey, newRef, PARENT_REF, readId, writeRef } from './IssueRefs'
import { buildIssueTree } from './IssueTreeModel'

/** A note that could go under the issue it names. All of it is what the person agreed to. */
export interface IssuePlacement {
  path: string
  /** Its parent as written. */
  link: string
  parentPath: string
  parentFile: TFile
  /** The mark of that one; null when it has none yet, and only its file tells it from another. */
  parentId: string | null
}

export interface IssuePlacementResult {
  placed: IssuePlacement[]
  /** Not written: `changed` is no longer what was shown, and `failed` could not be written. */
  left: ({ placement: IssuePlacement; reason: 'changed' } | { placement: IssuePlacement; reason: 'failed'; error: unknown })[]
}

/**
 * The notes that only one issue can be meant by: no other note has the name.
 * Left out are those that would be at the top all the same, in a loop or
 * under a hypothesis.
 */
export function listPlacements(app: IssueApp, notes: readonly IssueNote[]): IssuePlacement[] {
  const byName = new Map<string, IssueNote[]>()
  for (const note of notes) byName.set(nameKey(note.path), [...(byName.get(nameKey(note.path)) ?? []), note])

  const placements = new Map<string, IssuePlacement>()
  for (const { path, parent, parentProblem } of notes) {
    if (!parent || parentProblem?.reason !== 'unconfirmed') continue
    const [named, another] = byName.get(nameKey(parent.link)) ?? []
    // To Obsidian the link may lead to a note outside the folder.
    if (!named || another || (resolveLink(app, parent.link, path) ?? named.file) !== named.file) continue
    placements.set(path, { path, link: parent.link, parentPath: named.path, parentFile: named.file, parentId: named.id })
  }
  const { byPath } = buildIssueTree(
    notes.map((note) => {
      const placement = placements.get(note.path)
      return placement ? { ...note, parentPath: placement.parentPath, parentProblem: null } : note
    }),
  )
  return [...placements.values()].filter(({ path }) => byPath.get(path)?.parent)
}

/**
 * Writes the placements given and no others, each looked at once more just
 * before: one that is not as it was shown is left. One that fails does not
 * stop the rest.
 */
export function placeIssues(app: IssueApp, folder: string, placements: readonly IssuePlacement[]): Promise<IssuePlacementResult> {
  return inTurn(app, async () => {
    const result: IssuePlacementResult = { placed: [], left: [] }
    /** The marks given here, to parents that had none when they were shown. */
    const given = new Map<string, string>()
    for (const placement of placements) {
      try {
        if (await place(app, folder, placement, given)) result.placed.push(placement)
        else result.left.push({ placement, reason: 'changed' })
      } catch (error) {
        result.left.push(isReplaced(error) ? { placement, reason: 'changed' } : { placement, reason: 'failed', error })
      }
    }
    return result
  })
}

async function place(app: IssueApp, folder: string, shown: IssuePlacement, given: Map<string, string>): Promise<boolean> {
  const now = listPlacements(app, (await readFreshNotes(app, folder)).notes).find(({ path }) => path === shown.path)
  const [file, parent] = [fileAt(app, shown.path), fileAt(app, shown.parentPath)]
  const parentId = shown.parentId ?? given.get(shown.parentPath) ?? null
  const isAsShown =
    now?.link === shown.link &&
    now.parentPath === shown.parentPath &&
    now.parentId === parentId &&
    (shown.parentId !== null || now.parentFile === shown.parentFile)
  if (!file || !parent || !isAsShown) return false

  const ref = await newRef(app, folder, { file: shown.parentId === null ? shown.parentFile : parent, id: parentId })
  if (shown.parentId === null) given.set(shown.parentPath, ref.id)
  let isPlaced = false
  await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
    if (readWikilinkPath(frontmatter[PARENT_REF.link]) !== shown.link || readId(frontmatter[PARENT_REF.id]) !== null) return
    writeRef(app, frontmatter, PARENT_REF, ref, file.path)
    isPlaced = true
  })
  return isPlaced
}
