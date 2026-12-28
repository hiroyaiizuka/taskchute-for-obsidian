/**
 * The parts of an issue or hypothesis note below its fields, each the text
 * under its own heading, up to the next heading of the same or a higher level.
 *
 * What is typed reads back as it was typed. A line of it that would end the
 * section gets a backslash in the note, and loses it again when it is read.
 *
 * Where headings and code are is known from the Markdown parser alone, in
 * {@link outline}. A rule of our own, line by line, misses code in a list or a
 * quote, and then takes the section below for a part of the one above.
 */
import { markdownLanguage } from '@codemirror/lang-markdown'
import { getFrontMatterInfo } from 'obsidian'
import type { IssueType } from './IssueConfig'

export type QuestionSectionKey = 'background' | 'answer'
export type HypothesisSectionKey = 'reason' | 'plan' | 'learning'
export type SectionKey = QuestionSectionKey | HypothesisSectionKey

/** The words a new note's headings get, in the language of the screen. */
export type TypeAndHeadings =
  | { type: 'question'; headings: Record<QuestionSectionKey, string> }
  | { type: 'hypothesis'; headings: Record<HypothesisSectionKey, string> }

/** In the order a new note has them. */
const SECTIONS: Record<IssueType, readonly SectionKey[]> = {
  question: ['background', 'answer'],
  hypothesis: ['reason', 'plan', 'learning'],
}

/** Heading names of each section, in every language the plugin writes. */
const HEADINGS: Record<SectionKey, readonly string[]> = {
  background: ['背景', 'background'],
  answer: ['答え', 'answer'],
  reason: ['なぜそう思うか', 'why we think so'],
  plan: ['何を試すか', 'what to try'],
  learning: ['学び', 'learnings'],
}

export function hasSection(type: IssueType, key: SectionKey): boolean {
  return SECTIONS[type].includes(key)
}

/** The body of a new note: each heading, with nothing under it yet. */
export function sectionsTemplate({ type, headings }: TypeAndHeadings): string {
  const words: Partial<Record<SectionKey, string>> = headings
  return SECTIONS[type].map((key) => `## ${words[key]}\n\n`).join('\n')
}

/** Each section the type has, with its text ('' when the note has no such section). */
export function readSections(content: string, type: IssueType): Partial<Record<SectionKey, string>> {
  const found = findSections(content, type)
  return Object.fromEntries(
    SECTIONS[type].map((key) => {
      const section = found.get(key)
      return [key, section ? unescapeHeadings(tidy(content.slice(section.from, section.to)), type, section.level) : '']
    }),
  )
}

/** Not written: what is typed, or what is left open in the note, could take another section with it. */
export class UnsettledSectionError extends Error {
  readonly name = 'UnsettledSectionError'

  constructor(readonly key: SectionKey) {
    super(`It is not certain where the section "${key}" ends`)
  }
}

/**
 * The note with one section's text replaced. Without that section, it gets one
 * at the end, under `heading`. Throws {@link UnsettledSectionError} rather than
 * change anything else in the note.
 */
export function writeSection(content: string, type: IssueType, key: SectionKey, value: string, heading: string): string {
  if (!isSettled(content, type, key)) throw new UnsettledSectionError(key)
  const written = withSection(content, type, key, value, heading)
  if (!changesOnly(content, written, type, key, value)) throw new UnsettledSectionError(key)
  return written
}

function withSection(content: string, type: IssueType, key: SectionKey, value: string, heading: string): string {
  const found = findSections(content, type)
  const section = found.get(key)
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  // At the end, it must not be a part of the section before it.
  const level = section?.level ?? Math.min(2, ...[...found.values()].map((each) => each.level))
  const text = escapeHeadings(asReadBack(value), type, level).split('\n')
  if (section) {
    const rest = content.slice(section.to)
    return content.slice(0, section.from).replace(/([^\n])$/, `$1${eol}`) + ['', ...text, ...(rest ? ['', ''] : [''])].join(eol) + rest
  }
  const before = content.replace(/[\r\n]*$/, '')
  const fence = outline(before.slice(bodyStart(before)), type).openFence
  return [before, ...(fence ? [fence] : []), '', `${'#'.repeat(level)} ${heading}`, '', ...text, ''].join(eol)
}

/** Whether `written` has `value` in the section, and all else as `content` has it. */
function changesOnly(content: string, written: string, type: IssueType, key: SectionKey, value: string): boolean {
  const start = bodyStart(content)
  if (bodyStart(written) !== start || written.slice(0, start) !== content.slice(0, start)) return false
  const [before, after] = [content, written].map((each) => readSections(each, type))
  return SECTIONS[type].every((each) => asReadBack(after[each] ?? '') === asReadBack((each === key ? value : before[each]) ?? ''))
}

/**
 * Whether the text of the section is sure to be its own. It is not when a line
 * that looks like the heading of a section is in something that is left open to
 * the end of the note. Nor when a section is found nowhere, but such a line for
 * it is, in a list item, HTML or code, where this write would remove it or add
 * a second one: a fence left open may be closed by the next one in the note.
 */
function isSettled(content: string, type: IssueType, key: SectionKey): boolean {
  const start = bodyStart(content)
  const { headings, openFrom } = outline(content.slice(start), type)
  const found = findSections(content, type)
  const section = found.get(key)
  return sectionLines(content.slice(start), type).every(({ from, key: named }) => {
    if (openFrom !== null && from >= openFrom) return false
    if (found.has(named) || headings.some((heading) => heading.from === from)) return true
    return named !== key && !(section && section.from <= start + from && start + from < section.to)
  })
}

/** How `value` reads once it is written: without blank lines around it, and with a fence left open closed. */
export function asReadBack(value: string): string {
  const text = tidy(value)
  const fence = outline(text).openFence
  return fence ? `${text}\n${fence}` : text
}

interface FoundSection {
  level: number
  /** Where its text starts and ends in the note. */
  from: number
  to: number
}

/** A heading inside another section is a part of that one, whatever its name. */
function findSections(content: string, type: IssueType): Map<SectionKey, FoundSection> {
  const start = bodyStart(content)
  const { headings } = outline(content.slice(start), type)
  const found = new Map<SectionKey, FoundSection>()
  let after = start
  for (const { level, text, from, to } of headings) {
    if (start + from < after) continue
    const key = sectionNamed(text, type)
    if (!key || found.has(key)) continue
    const next = headings.find((each) => each.from > from && each.level <= level)
    after = next ? start + next.from : content.length
    found.set(key, { level, from: start + to, to: after })
  }
  return found
}

function sectionNamed(text: string, type: IssueType): SectionKey | undefined {
  return SECTIONS[type].find((each) => HEADINGS[each].includes(text.trim().toLowerCase()))
}

/** Below the fields: a comment there can look like a heading. */
function bodyStart(content: string): number {
  const { exists, contentStart } = getFrontMatterInfo(content)
  return exists ? contentStart : 0
}

/** The first line keeps its indent. */
function tidy(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/^(?:[^\S\n]*\n)+/, '').trimEnd()
}

interface Heading {
  level: number
  text: string
  /** Its first line, and the line after it. */
  from: number
  to: number
  /** The line that makes it a heading, and is no longer one with a backslash. */
  mark: number
}

interface Outline {
  /** Those that can start or end a section: none in a list, a quote, HTML or code. */
  headings: Heading[]
  /** The line that closes the code block the text ends in, unless that is in a list or a quote, which end by themselves. */
  openFence: string | null
  /** Where the code, comment or HTML starts that nothing closes before the end of the text. */
  openFrom: number | null
}

type MarkdownNode = ReturnType<typeof markdownLanguage.parser.parse>['topNode']

/** HTML that goes on over blank lines until its end; any other ends at a blank line. */
const HTML_ENDS: readonly [start: RegExp, end: RegExp][] = [
  [/^<(?:script|pre|style)(?:\s|>|$)/i, /<\/(?:script|pre|style)>/i],
  [/^<!--/, /-->/],
  [/^<\?/, /\?>/],
  [/^<!\[CDATA\[/, /\]\]>/],
  [/^<![A-Z]/i, />/],
]

/**
 * `text` as Markdown. Every offset is one in `text`. An underlined line is a
 * heading only when it is the name of a section of `type`: a rule typed right
 * under a line stays one.
 */
function outline(text: string, type?: IssueType): Outline {
  // The parser knows neither Windows line ends nor `##` with a tab or a wide space after it.
  const source = text.replace(/\r\n/g, ' \n').replace(/^( {0,3}#{1,6})[^\S\n]/gm, '$1 ')
  const lineStart = (at: number) => source.lastIndexOf('\n', at - 1) + 1
  const nextLine = (at: number) => (source.indexOf('\n', at) + 1 || source.length)
  const found: Outline = { headings: [], openFence: null, openFrom: null }
  const top = markdownLanguage.parser.parse(source).topNode

  for (let node = top.firstChild; node; node = node.nextSibling) {
    const [, kind, level] = /^(ATX|Setext)Heading(\d)$/.exec(node.name) ?? []
    if (!kind) continue
    const written = source.slice(node.from, node.to)
    const words = kind === 'ATX' ? written.replace(/^#+/, '').replace(/(?:^|\s)#+\s*$/, '') : written.replace(/\n.*$/, '')
    if (kind === 'Setext' && !(type && sectionNamed(words, type))) continue
    found.headings.push({ level: Number(level), text: words.trim(), from: lineStart(node.from), to: nextLine(node.to), mark: lineStart(node.to) })
  }

  const isOpen = (node: MarkdownNode): boolean => {
    if (node.name === 'FencedCode') return node.getChildren('CodeMark').length === 1
    if (!/^(?:HTML|Comment|ProcessingInstruction)Block$/.test(node.name)) return false
    const written = source.slice(node.from, node.to)
    const end = HTML_ENDS.find(([start]) => start.test(written))?.[1]
    return end !== undefined && !end.test(written)
  }

  let last = top.lastChild
  const fence = last?.name === 'FencedCode' && isOpen(last) ? last.getChild('CodeMark') : null
  if (fence) found.openFence = source.slice(fence.from, fence.to)
  while (last && !isOpen(last)) last = last.lastChild
  if (last) found.openFrom = lineStart(last.from)
  return found
}

/** The lines written like the heading of a section, be they one or not. */
function sectionLines(text: string, type: IssueType): { from: number; key: SectionKey }[] {
  const lines = text.split('\n')
  let from = 0
  return lines.flatMap((line, index) => {
    const at = from
    from += line.length + 1
    const marked = /^\s*#{1,6}\s+(.*?)\s*#*\s*$/.exec(line)?.[1]
    const underlined = /^\s*(?:-+|=+)\s*$/.test(lines[index + 1] ?? '') ? line : undefined
    const key = sectionNamed(marked ?? underlined ?? '', type)
    return key ? [{ from: at, key }] : []
  })
}

function escapeHeadings(text: string, type: IssueType, level: number): string {
  return mapEndingLines(text, type, level, (line) => line.replace(/^ */, '$&\\'))
}

function unescapeHeadings(text: string, type: IssueType, level: number): string {
  return mapEndingLines(text, type, level, (line) => line.replace(/^( *)\\/, '$1'))
}

/** Changes the lines that are, but for backslashes before them, what makes a heading that ends a section of `level`. */
function mapEndingLines(text: string, type: IssueType, level: number, change: (line: string) => string): string {
  const lines = text.split('\n')
  const bare = lines.map((line, index) => {
    const isUnderline = index > 0 && sectionNamed(lines[index - 1], type) && /^ {0,3}\\+(?:-+|=+)\s*$/.test(line)
    return isUnderline || /^ {0,3}\\+#{1,6}(?:\s|$)/.test(line) ? line.replace(/^( *)\\+/, '$1') : line
  })
  const ending = new Set(outline(bare.join('\n'), type).headings.flatMap((heading) => (heading.level <= level ? [heading.mark] : [])))
  let at = 0
  return lines
    .map((line, index) => {
      const from = at
      at += bare[index].length + 1
      return ending.has(from) ? change(line) : line
    })
    .join('\n')
}
