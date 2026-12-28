/**
 * The parts of an issue or hypothesis note below its fields, each the text
 * under its own heading, read and written as a goal note's are.
 */
import { extractSection } from '@/features/goal/GoalPath'
import { replaceSection } from '@/features/goal/proposal/AiProposalApplier'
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
  return Object.fromEntries(SECTIONS[type].map((key) => [key, extractSection(content, HEADINGS[key])]))
}

/** The note with one section's text replaced. Without that section, it gets one at the end, under `heading`. */
export function writeSection(content: string, key: SectionKey, value: string, heading: string): string {
  return replaceSection(content, HEADINGS[key], heading, value.trim())
}
