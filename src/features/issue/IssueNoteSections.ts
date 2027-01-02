/**
 * The parts of an issue or hypothesis note below its fields.
 *
 * A section starts after a line that is nothing but its name as a heading, and
 * goes on to the next such line or the end of the note. Nothing around the
 * line counts: in code, a list or HTML it starts a section all the same. So
 * what a save puts in can never move where another section starts: a line of
 * it that is such a name gets a backslash, and loses it again when it is read.
 *
 * Any other heading is a part of the section it is in, and shows there.
 */
import { getFrontMatterInfo } from 'obsidian'
import { parseFrontmatterFromContent } from '@/utils/taskFrontmatter'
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
      return [key, section ? unescapeNames(asReadBack(content.slice(section.from, section.to)), type) : '']
    }),
  )
}

/** What is wrong with the fields: nothing ends them, or they cannot be read. */
export type FieldsProblem = 'unclosed' | 'unreadable'

/**
 * Why no section of the note can be saved, or null. It goes by the fields
 * alone, which no save of a section changes: one that is fine stays fine.
 */
export function fieldsProblem(content: string): FieldsProblem | null {
  if (/^---[^\S\n]*(?:\n|$)/.test(content) && !fieldsOf(content).exists) return 'unclosed'
  return parseFrontmatterFromContent(content) ? null : 'unreadable'
}

/** Not written: see {@link fieldsProblem}. */
export class IssueFieldsBrokenError extends Error {
  readonly name = 'IssueFieldsBrokenError'

  constructor(readonly reason: FieldsProblem) {
    super(`The fields of the note are ${reason}`)
  }
}

/**
 * The note with one section's text replaced. Without that section, it gets one
 * at the end, under `heading`. Throws {@link IssueFieldsBrokenError}, and for
 * nothing else.
 */
export function writeSection(content: string, type: IssueType, key: SectionKey, value: string, heading: string): string {
  const problem = fieldsProblem(content)
  if (problem) throw new IssueFieldsBrokenError(problem)
  const section = findSections(content, type).get(key)
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const text = escapeNames(asReadBack(value), type).split('\n')
  if (!section) return [content.replace(/[\r\n]*$/, ''), '', `## ${heading}`, '', ...text, ''].join(eol)
  const start = content.slice(0, section.from).replace(/([^\n])$/, `$1${eol}`)
  const rest = content.slice(section.to)
  return start + ['', ...text, ...(rest ? ['', ''] : [''])].join(eol) + rest
}

/** How `value` reads once it is written: without blank lines around it. The first line keeps its indent. */
export function asReadBack(value: string): string {
  return value.replace(/\r\n?/g, '\n').replace(/^(?:[^\S\n]*\n)+/, '').trimEnd()
}

/** Where the text of a section starts and ends in the note. */
interface FoundSection {
  from: number
  to: number
}

/** Of two lines with the same name, the first one counts. */
function findSections(content: string, type: IssueType): Map<SectionKey, FoundSection> {
  const found = new Map<SectionKey, FoundSection>()
  const { exists, contentStart } = fieldsOf(content)
  let at = exists ? contentStart : 0
  let last: FoundSection | undefined
  for (const line of content.slice(at).split('\n')) {
    const key = sectionNamed(line, type)
    if (key && !found.has(key)) {
      if (last) last.to = at
      last = { from: Math.min(at + line.length + 1, content.length), to: content.length }
      found.set(key, last)
    }
    at += line.length + 1
  }
  return found
}

/** A note may end right after its fields, without a line break. */
function fieldsOf(content: string): ReturnType<typeof getFrontMatterInfo> {
  return getFrontMatterInfo(content.endsWith('\n') ? content : `${content}\n`)
}

/** The section that starts after `line`. */
function sectionNamed(line: string, type: IssueType): SectionKey | undefined {
  const heading = /^ {0,3}#{1,2}\s+(.*)$/.exec(line.trimEnd())?.[1]
  const name = heading?.replace(/#+$/, '').trimEnd().toLowerCase()
  return SECTIONS[type].find((key) => name !== undefined && HEADINGS[key].includes(name))
}

function escapeNames(text: string, type: IssueType): string {
  return mapNames(text, type, (line) => line.replace(/^ */, '$&\\'))
}

function unescapeNames(text: string, type: IssueType): string {
  return mapNames(text, type, (line) => line.replace(/^( *)\\/, '$1'))
}

/** Changes the lines that are, but for backslashes before them, the name of a section. */
function mapNames(text: string, type: IssueType, change: (line: string) => string): string {
  return text
    .split('\n')
    .map((line) => (sectionNamed(line.replace(/^( *)\\+/, '$1'), type) ? change(line) : line))
    .join('\n')
}
