import type { App, TFile } from 'obsidian'

/**
 * A link as it is written, cut where Obsidian cuts it when it writes the link
 * again after a rename: the path and the text may change, the rest stays.
 */
export interface Link {
  value: string
  start: number
  markdown: boolean
  /** The path to the note, as written. */
  destination: string
  /** A wikilink's alias, or a Markdown link's text. */
  label?: string
  /** The link without its path and its text. */
  frame: string
}

// The links Obsidian reads: [[path#heading|alias]], the `|` escaped in a table,
// and [text](path#heading "title"), the path bare or in angle brackets.
const WIKI = String.raw`\[\[([^\]#|\r\n]+?)(#[^\]|\r\n]*?)?(?:(\\?\|)([^\]\r\n]*))?\]\]`
const TEXT = String.raw`\[((?:[^\[\]\r\n]|\[[^\[\]\r\n]*\])*)\]`
const ANGLED = String.raw`<([^>#\r\n]+)(#[^>\r\n]*)?>`
const BARE = String.raw`((?:[^\s()#<>]|\([^\s()#<>]*\))+)(#(?:[^\s()]|\([^\s()]*\))*)?`
const TITLE = String.raw`(?:[ \t]+(?:"[^"\r\n]*"|'[^'\r\n]*'|\([^()\r\n]*\)))?`
const LINK = new RegExp(String.raw`${WIKI}|${TEXT}\(([ \t]*)(?:${ANGLED}|${BARE})(${TITLE}[ \t]*)\)`, 'g')
const CUT = '\0'

function decoded(text: string): string | null {
  try {
    return decodeURIComponent(text)
  } catch {
    return null
  }
}

export function internalLinks(text: string): Link[] {
  return Array.from(text.matchAll(LINK), match => {
    const [value, wiki, heading = '', separator, alias, shown, lead, angled, angledHeading, bare, bareHeading, tail] = match
    if (wiki !== undefined) {
      // Obsidian drops an empty alias along with its separator.
      const label = alias || undefined
      const frame = '[[' + CUT + heading + (label === undefined ? '' : separator + CUT) + ']]'
      return { value, start: match.index, markdown: false, destination: wiki, label, frame }
    }
    // Obsidian writes the heading again with its own escaping, so only what it reads as must match.
    const subpath = angledHeading ?? bareHeading ?? ''
    const path = CUT + (decoded(subpath) ?? subpath)
    const frame = '[' + CUT + '](' + lead + (angled === undefined ? path : '<' + path + '>') + tail + ')'
    return { value, start: match.index, markdown: true, destination: angled ?? bare, label: shown, frame }
  })
}

/** How a link is written: the same text in the same note resolves to the same file. */
export const notation = (link: Link) => (link.markdown ? 'markdown ' : 'wiki ') + link.destination

/** The path of a link as Obsidian reads it, or null when it cannot be read. */
function linkpath(link: Link): string | null {
  const path = link.markdown ? decoded(link.destination) : link.destination
  return path === null ? null : path.replace(/\xA0/g, ' ').trim().normalize('NFC')
}

export function pointsTo(app: App, file: TFile, link: Link, target: TFile): boolean {
  const path = linkpath(link)
  if (path === null || (link.markdown && (path.startsWith('//') || /[:\\?#\r\n]/.test(path)))) return false
  if (app.metadataCache.getFirstLinkpathDest(path, file.path) === target) return true
  // An explicit path also names its note in the vault itself, whatever the link index holds.
  if (!link.markdown || !/^\.{0,2}\//.test(path)) return false
  const parts = path.startsWith('/') ? [] : file.path.split('/').slice(0, -1)
  for (const part of path.split('/')) {
    if (part === '..') {
      if (!parts.pop()) return false
    } else if (part && part !== '.') parts.push(part)
  }
  const resolved = parts.join('/')
  return app.vault.getAbstractFileByPath(resolved) === target
}

const lastPart = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const withoutMd = (path: string) => (/[^/]\.md$/i.test(path) ? path.slice(0, -3) : path)

/** As Obsidian cuts a name: a dot that starts or ends it does not begin an extension. */
function withoutExtension(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot <= 0 || dot === name.length - 1 ? name : name.slice(0, dot)
}

/**
 * The text Obsidian gives `link` when it writes it again for the note at `to`:
 * the note's new name where the text was its old name, the same text otherwise.
 * A wikilink is named after its note only when it is written with a folder,
 * and its old name is read from all that comes before the `|`.
 */
function textAfterRename(link: Link, to: string): string | undefined {
  const text = link.label
  if (!text) return text
  if (!link.markdown) {
    const linktext = link.value.slice(2, link.value.indexOf('|'))
    return linktext.includes('/') && withoutExtension(lastPart(linktext)) === text.trim() ? withoutExtension(lastPart(to)) : text
  }
  const from = linkpath(link) ?? link.destination
  const shown = text.replace(/[\u00A0\u202F]/g, ' ').trim()
  if (shown === withoutMd(lastPart(from))) return withoutMd(lastPart(to))
  return shown.includes('/') && shown === withoutMd(from) ? withoutMd(to) : text
}

/** Whether `now` is `was` as Obsidian writes it again for a moved note. Its text may also stay as it was. */
export function follows(was: Link, now: Link): boolean {
  if (was.frame !== now.frame) return false
  if (was.label === now.label) return true
  const to = linkpath(now)
  return to !== null && now.label === textAfterRename(was, to)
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
    if (link.value !== original[index].value) continue
    result = result.slice(0, link.start) + updated[index].value + result.slice(link.start + link.value.length)
  }
  return result
}
