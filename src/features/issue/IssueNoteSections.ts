/**
 * The parts of an issue or hypothesis note below its fields, each the text
 * under its own heading, up to the next heading of the same or a higher level.
 *
 * What is typed reads back as it was typed. A line of it that would end the
 * section gets a backslash in the note, and loses it again when it is read.
 */
import { getFrontMatterInfo } from 'obsidian'
import { endsInOpenFence, fencedLines, headingLines } from '@/features/goal/MarkdownHeadings'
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
      return [key, section ? unescapeHeadings(tidy(content.slice(section.from, section.to)), section.level) : '']
    }),
  )
}

/** The note with one section's text replaced. Without that section, it gets one at the end, under `heading`. */
export function writeSection(content: string, type: IssueType, key: SectionKey, value: string, heading: string): string {
  const found = findSections(content, type)
  const section = found.get(key)
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  // At the end, it must not be a part of the section before it.
  const level = section?.level ?? Math.min(2, ...[...found.values()].map((each) => each.level))
  const text = escapeHeadings(asReadBack(value), level).split('\n')
  if (section) {
    const rest = content.slice(section.to)
    return content.slice(0, section.from).replace(/([^\n])$/, `$1${eol}`) + ['', ...text, ...(rest ? ['', ''] : [''])].join(eol) + rest
  }
  const before = content.replace(/[\r\n]*$/, '')
  const fence = closingFence(linesOf(before.slice(bodyStart(before))))
  return [before, ...(fence ? [fence] : []), '', `${'#'.repeat(level)} ${heading}`, '', ...text, ''].join(eol)
}

/** How `value` reads once it is written: without blank lines around it, and with a fence left open closed. */
export function asReadBack(value: string): string {
  const text = tidy(value)
  const fence = closingFence(text.split('\n'))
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
  const lines = content.slice(start).split('\n')
  const offsets = [start]
  for (const line of lines) offsets.push(Math.min(offsets[offsets.length - 1] + line.length + 1, content.length))
  const headings = headingLines(withRealFences(linesOf(content.slice(start))))
  const found = new Map<SectionKey, FoundSection>()
  let after = 0
  for (const { index, level, text } of headings) {
    if (index < after) continue
    const key = SECTIONS[type].find((each) => !found.has(each) && HEADINGS[each].includes(text.toLowerCase()))
    if (!key) continue
    after = headings.find((next) => next.index > index && next.level <= level)?.index ?? lines.length
    found.set(key, { level, from: offsets[index + 1], to: offsets[after] })
  }
  return found
}

/** Below the fields: a comment there can look like a heading. */
function bodyStart(content: string): number {
  const { exists, contentStart } = getFrontMatterInfo(content)
  return exists ? contentStart : 0
}

function linesOf(text: string): string[] {
  return text.split(/\r?\n/)
}

/** The first line keeps its indent. */
function tidy(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/^(?:[^\S\n]*\n)+/, '').trimEnd()
}

function escapeHeadings(text: string, level: number): string {
  return mapEndingLines(text, level, (line) => `\\${line}`)
}

function unescapeHeadings(text: string, level: number): string {
  return mapEndingLines(text, level, (line) => line.replace(/^\\/, ''))
}

/** Changes the lines outside code that are, but for backslashes before them, a heading that ends a section of `level`. */
function mapEndingLines(text: string, level: number, change: (line: string) => string): string {
  const lines = text.split('\n')
  const fenced = fencedLines(withRealFences(lines))
  const ends = (line: string) => headingLines([line.replace(/^\\+/, '')]).some((heading) => heading.level <= level)
  return lines.map((line, index) => (!fenced[index] && ends(line) ? change(line) : line)).join('\n')
}

/** The line that closes the code block `lines` leave open, or null. Open, it would take in the sections after it. */
function closingFence(lines: readonly string[]): string | null {
  const real = withRealFences(lines)
  if (!endsInOpenFence(real)) return null
  const fences = real.flatMap((line) => /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1] ?? [])
  return fences.find((fence) => !endsInOpenFence([...real, fence])) ?? null
}

/**
 * `lines` to look for code blocks in, with a blank line for each that the
 * shared reading would take for a fence and Markdown does not: code in one
 * line (```npm run dev```), and a fence with a word after it inside a block.
 */
function withRealFences(lines: readonly string[]): string[] {
  const real: string[] = []
  for (const line of lines) {
    const [, fence, rest] = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(line) ?? []
    const isCode = fence?.startsWith('`') && rest.includes('`')
    const hasWord = fence && /[^ \t]/.test(rest)
    real.push(isCode || (hasWord && endsInOpenFence(real)) ? '' : line)
  }
  return real
}
