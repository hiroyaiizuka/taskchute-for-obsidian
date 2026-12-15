import { getFrontMatterInfo, parseYaml, type App, type TFile } from 'obsidian'
import { resolveTaskProjectFile } from './ProjectInstructionsProvider'

type TaskKey = 'project' | 'parent_task'
interface Move {
  target: TFile
  path: string
  key?: TaskKey
}

// Keep the original byte range of the path only. Labels, fragments and
// everything surrounding a rewritten link must still match after the move.
function internalLinks(text: string) {
  const pattern = /\[\[([^\]#|\r\n]+)(?:[|#][^\]\r\n]*)?\]\]|\[[^\]\r\n]*\]\((?:<([^>#\r\n]+)(?:#[^>\r\n]*)?>|([^\s()#<>]+)(?:#[^\s()]*)?)(?:[ \t]+"[^"\r\n]*")?\)/g
  return Array.from(text.matchAll(pattern), match => {
    const [value, wiki, angled, plain] = match
    const offset = wiki ? 2 : value.indexOf('](') + (angled ? 3 : 2)
    return { value, destination: wiki ?? angled ?? plain, start: match.index + offset, markdown: !wiki }
  })
}

type Link = ReturnType<typeof internalLinks>[number]

function pointsTo(app: App, file: TFile, link: Link, target: TFile): boolean {
  if (!link.markdown) return app.metadataCache.getFirstLinkpathDest(link.destination, file.path) === target
  let path: string
  try {
    path = decodeURIComponent(link.destination)
  } catch {
    return false
  }
  if (path.startsWith('//') || /[:\\?#\r\n]/.test(path)) return false
  const parts = path.startsWith('/') ? [] : file.path.split('/').slice(0, -1)
  for (const part of path.split('/')) {
    if (part === '..') {
      if (!parts.pop()) return false
    } else if (part && part !== '.') parts.push(part)
  }
  const resolved = parts.join('/')
  return app.vault.getAbstractFileByPath(resolved) === target
}

/** Preserve draft edits. Update only the same, still-unedited links from the saved body. */
export function followDraftLinks(draft: string, before: string, after: string): string {
  if (before && draft.startsWith(before)) return after + draft.slice(before.length)
  const original = internalLinks(before)
  const updated = internalLinks(after)
  const links = internalLinks(draft)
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
      const earlier = previous && internalLinks(previous.text)
      const { contentStart } = getFrontMatterInfo(text)
      const moves = new Map<number, Move>()
      for (const [index, link] of internalLinks(text).entries()) {
        // Refresh the baseline after our own title write without forgetting
        // the parent link that is still waiting for Obsidian to update it.
        const prior = previous?.moves.get(index)
        if (prior && earlier?.[index]?.value === link.value) moves.set(index, prior)
        if (!pointsTo(this.app, file, link, target)) continue
        if (link.start < contentStart) {
          if (key && matchesField(this.app, file, text, link, key, target)) moves.set(index, { target, path, key })
        } else {
          moves.set(index, { target, path })
        }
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
      const before = internalLinks(previous.text)
      const after = internalLinks(text)
      if (before.length !== after.length) return null
      const remaining = new Map(previous.moves)
      let restored = text
      let project: { value: string; projectPath: string } | undefined
      for (let index = after.length - 1; index >= 0; index--) {
        const link = after[index]
        if (link.destination === before[index].destination) continue
        const move = previous.moves.get(index)
        if (!move || move.target.path !== move.path || this.app.vault.getAbstractFileByPath(move.path) !== move.target
          || !pointsTo(this.app, file, link, move.target)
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
