import { getFrontMatterInfo, parseYaml, type App, type TFile } from 'obsidian'
import { resolveTaskProjectFile } from './ProjectInstructionsProvider'

type TaskKey = 'project' | 'parent_task'
interface Move {
  target: TFile
  path: string
  key?: TaskKey
}

function wikiLinks(text: string) {
  return Array.from(text.matchAll(/\[\[([^\]#|\r\n]+)(?:[|#][^\]\r\n]*)?\]\]/g), match => ({
    value: match[0], destination: match[1], start: match.index + 2,
  }))
}

type Link = ReturnType<typeof wikiLinks>[number]

/** Preserve draft edits. Update only the same, still-unedited wikilinks from the saved body. */
export function followDraftLinks(draft: string, before: string, after: string): string {
  if (before && draft.startsWith(before)) return after + draft.slice(before.length)
  const original = wikiLinks(before)
  const updated = wikiLinks(after)
  const links = wikiLinks(draft)
  if (original.length !== updated.length || links.length !== original.length) return draft
  let result = draft
  for (let index = links.length - 1; index >= 0; index--) {
    const link = links[index]
    if (link.value !== original[index].value || link.destination === updated[index].destination) continue
    result = result.slice(0, link.start) + updated[index].destination + result.slice(link.start + link.destination.length)
  }
  return result
}

/** A matching string in the body must not stand in for a task's actual link field. */
function matchesField(app: App, file: TFile, text: string, link: Link, key: TaskKey, target: TFile): boolean {
  const { frontmatter } = getFrontMatterInfo(text)
  const line = frontmatter.split('\n').find(row => row.startsWith(key + ':'))
  if (!line || text.indexOf(frontmatter) + frontmatter.indexOf(line) + line.indexOf('[[') + 2 !== link.start) return false
  const fields = parseYaml(frontmatter) as Record<string, unknown>
  return fields[key] === link.value && (key !== 'project' || resolveTaskProjectFile(app, file.path, fields) === target)
}

/**
 * The editor moves several targets in sequence, but Obsidian may update their
 * links in one write. Record the original destinations before each move, and
 * accept a revision only if undoing these exact rewrites restores every byte.
 */
export class EditorRenameLinks {
  private readonly pending = new Map<TFile, { text: string; moves: Map<number, Move> }>()

  constructor(private readonly app: App) {}

  forget(file: TFile): void {
    this.pending.delete(file)
  }

  async remember(file: TFile, target: TFile, path: string, key?: TaskKey): Promise<void> {
    const version = file.stat?.mtime
    try {
      const text = await this.app.vault.read(file)
      if (file.stat?.mtime !== version) return
      const previous = this.pending.get(file)
      const earlier = previous && wikiLinks(previous.text)
      const moves = new Map<number, Move>()
      for (const [index, link] of wikiLinks(text).entries()) {
        // Refresh the baseline after our own title write without forgetting
        // the parent link that is still waiting for Obsidian to update it.
        const prior = previous?.moves.get(index)
        if (prior && earlier?.[index]?.value === link.value) moves.set(index, prior)
        if (this.app.metadataCache.getFirstLinkpathDest(link.destination, file.path) !== target) continue
        if (key && !matchesField(this.app, file, text, link, key, target)) continue
        moves.set(index, { target, path, key })
      }
      if (moves.size) this.pending.set(file, { text, moves })
    } catch {
      // No evidence for this move: a later revision will require a fresh edit.
    }
  }

  async verify(file: TFile) {
    const previous = this.pending.get(file)
    if (!previous) return null
    const version = file.stat?.mtime
    try {
      const text = await this.app.vault.read(file)
      if (file.stat?.mtime !== version || text === previous.text) return null
      const before = wikiLinks(previous.text)
      const after = wikiLinks(text)
      if (before.length !== after.length) return null
      const remaining = new Map(previous.moves)
      let restored = text
      let project: { value: string; projectPath: string } | undefined
      for (let index = after.length - 1; index >= 0; index--) {
        const link = after[index]
        if (link.destination === before[index].destination) continue
        const move = previous.moves.get(index)
        if (!move || move.target.path !== move.path || this.app.vault.getAbstractFileByPath(move.path) !== move.target
          || this.app.metadataCache.getFirstLinkpathDest(link.destination, file.path) !== move.target
          || (move.key && !matchesField(this.app, file, text, link, move.key, move.target))) return null
        if (move.key === 'project') project = { value: link.value, projectPath: move.path }
        restored = restored.slice(0, link.start) + before[index].destination + restored.slice(link.start + link.destination.length)
        remaining.delete(index)
      }
      if (restored !== previous.text) return null
      if (remaining.size) this.pending.set(file, { text, moves: remaining })
      else this.forget(file)
      return { before: previous.text, after: text, project }
    } catch {
      return null
    }
  }
}
