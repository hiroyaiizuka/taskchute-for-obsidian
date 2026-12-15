import { getFrontMatterInfo, parseYaml, type App, type TFile } from 'obsidian'
import { resolveTaskProjectFile } from './ProjectInstructionsProvider'
import { follows, internalLinks, notation, pointsTo, type Link } from './linkRewrites'

/** A note the editor moved, and the path it moved to. */
interface Move {
  target: TFile
  path: string
}

type Fields = Record<string, unknown>

const isRecord = (value: unknown): value is Fields => Object.prototype.toString.call(value) === '[object Object]'

// Obsidian rewrites a link in the body in place, but one in a property by
// writing the whole block again, as the editor's own property writes do.
// So the body is compared byte for byte and the properties as data.
function split(text: string) {
  const info = getFrontMatterInfo(text)
  return { head: text.slice(0, info.contentStart), yaml: info.exists ? info.frontmatter : '', body: text.slice(info.contentStart) }
}

function readFields(yaml: string): Fields | null {
  try {
    const fields: unknown = yaml.trim() ? parseYaml(yaml) : {}
    return fields == null ? {} : isRecord(fields) ? fields : null
  } catch {
    return null
  }
}

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return (value as unknown[]).flatMap(strings)
  return isRecord(value) ? Object.values(value).flatMap(strings) : []
}

function noteLinks(text: string): Link[] {
  const { yaml, body } = split(text)
  return [...strings(readFields(yaml)).flatMap(internalLinks), ...internalLinks(body)]
}

const together = (results: (Move[] | null)[]) => results.includes(null) ? null : (results as Move[][]).flat()

const sameScalar = (was: unknown, now: unknown) =>
  Object.is(was, now) || (was instanceof Date && now instanceof Date && was.getTime() === now.getTime())

/** The moves that turn the property `was` into `now`, or null when it changed in any other way. */
function followedValue(was: unknown, now: unknown, follow: (was: string, now: string) => Move[] | null): Move[] | null {
  if (typeof was === 'string' && typeof now === 'string') return follow(was, now)
  if (Array.isArray(was) && Array.isArray(now)) {
    const items = now as unknown[]
    return was.length === items.length ? together((was as unknown[]).map((item, index) => followedValue(item, items[index], follow))) : null
  }
  if (isRecord(was) && isRecord(now)) {
    return together([...new Set([...Object.keys(was), ...Object.keys(now)])].map(key => followedValue(was[key], now[key], follow)))
  }
  return sameScalar(was, now) ? [] : null
}

interface Accepted {
  text: string
  /** How each link to a moved note is written, until Obsidian has rewritten it. */
  moves: Map<string, Move>
  /** The properties the editor has written itself since `text`. */
  written: Map<string, string>
}

/**
 * The editor moves notes, and Obsidian then rewrites the links to them: in a
 * property or in the body, in any link format, before or after the editor's
 * own writes to the same note. For each open note this keeps the text the
 * editor last accepted, and accepts a later one only if every difference is a
 * link that pointed to a moved note and points to it still, or a property the
 * editor wrote itself.
 */
export class EditorRenameLinks {
  private readonly pending = new Map<TFile, Accepted>()

  constructor(private readonly app: App) {}

  forget(file: TFile): void {
    this.pending.delete(file)
  }

  /** Before `target` moves to `path`: `file` is as the editor accepts it, and may link to it. */
  async remember(file: TFile, target: TFile, path: string): Promise<void> {
    const version = file.stat?.mtime
    try {
      const text = await this.app.vault.read(file)
      if (file.stat?.mtime !== version) return
      const moves = new Map(this.pending.get(file)?.moves)
      for (const link of noteLinks(text)) {
        if (pointsTo(this.app, file, link, target)) moves.set(notation(link), { target, path })
      }
      this.accept(file, text, moves)
    } catch {
      // No evidence for this move: a later revision will require a fresh edit.
    }
  }

  /** The editor has just set these properties of `file` itself. */
  wrote(file: TFile, fields: Record<string, string>): void {
    const accepted = this.pending.get(file)
    if (accepted) for (const [key, value] of Object.entries(fields)) accepted.written.set(key, value)
  }

  async verify(file: TFile) {
    const accepted = this.pending.get(file)
    if (!accepted) return null
    const version = file.stat?.mtime
    try {
      const text = await this.app.vault.read(file)
      if (file.stat?.mtime !== version || text === accepted.text) return null
      const before = split(accepted.text)
      const after = split(text)
      const follow = (was: string, now: string) => this.followed(file, was, now, accepted.moves)
      if (!follow(before.body, after.body)) return null
      let project: { value: string; projectPath: string } | undefined
      if (before.head !== after.head || accepted.written.size) {
        const was = readFields(before.yaml)
        const now = readFields(after.yaml)
        if (!was || !now) return null
        // Someone else writing the same properties another way is not the editor's change.
        let ours = accepted.written.size > 0
        for (const key of new Set([...Object.keys(was), ...Object.keys(now), ...accepted.written.keys()])) {
          if (accepted.written.has(key)) {
            if (now[key] !== accepted.written.get(key)) return null
            continue
          }
          const used = followedValue(was[key], now[key], follow)
          if (!used) return null
          if (!used.length) continue
          ours = true
          const value = now[key]
          if (key === 'project' && typeof value === 'string' && resolveTaskProjectFile(this.app, file.path, now) === used[0].target) {
            project = { value, projectPath: used[0].path }
          }
        }
        if (!ours) return null
      }
      this.accept(file, text, accepted.moves)
      return { before: accepted.text, after: text, project }
    } catch {
      return null
    }
  }

  /** `text` is the note as the editor accepts it. A move whose link is no longer written there is done. */
  private accept(file: TFile, text: string, moves: Map<string, Move>): void {
    const written = new Set(noteLinks(text).map(notation))
    const waiting = new Map([...moves].filter(([key]) => written.has(key)))
    if (waiting.size) this.pending.set(file, { text, moves: waiting, written: new Map() })
    else this.pending.delete(file)
  }

  /** The moves that turn the links of `before` into those of `after`, or null when anything else differs. */
  private followed(file: TFile, before: string, after: string, moves: Map<string, Move>): Move[] | null {
    if (before === after) return []
    const was = internalLinks(before)
    const now = internalLinks(after)
    if (was.length !== now.length) return null
    const used: Move[] = []
    let restored = after
    for (let index = now.length - 1; index >= 0; index--) {
      const [old, link] = [was[index], now[index]]
      if (link.value === old.value) continue
      const move = moves.get(notation(old))
      if (!move || move.target.path !== move.path || this.app.vault.getAbstractFileByPath(move.path) !== move.target
        || !follows(old, link) || !pointsTo(this.app, file, link, move.target)) return null
      used.push(move)
      restored = restored.slice(0, link.start) + old.value + restored.slice(link.start + link.value.length)
    }
    return restored === before ? used : null
  }
}
