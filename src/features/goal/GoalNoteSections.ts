/**
 * The parts of a goal note the goal screen (LEV-504) shows and edits: its
 * purpose, success line and notes, each the text under its own heading.
 */
import { extractSection, PURPOSE_HEADINGS, SUCCESS_LINE_HEADINGS } from './GoalPath'
import { replaceSection } from './proposal/AiProposalApplier'

/** Heading names of the template's notes section, in every language the plugin writes. */
export const NOTES_HEADINGS = ['メモ', 'notes']

export type GoalSectionKey = 'purpose' | 'successLine' | 'notes'

export type GoalSections = Record<GoalSectionKey, string>

const HEADINGS: Record<GoalSectionKey, readonly string[]> = {
  purpose: PURPOSE_HEADINGS,
  successLine: SUCCESS_LINE_HEADINGS,
  notes: NOTES_HEADINGS,
}

/** Each section's text ('' when the note has no such section). */
export function readGoalSections(content: string): GoalSections {
  return {
    purpose: extractSection(content, HEADINGS.purpose),
    successLine: extractSection(content, HEADINGS.successLine),
    notes: extractSection(content, HEADINGS.notes),
  }
}

/**
 * The note with one section's text replaced by `value`. A note without that
 * section gets one at the end, under `heading` (the UI language's name).
 */
export function writeGoalSection(content: string, key: GoalSectionKey, value: string, heading: string): string {
  return replaceSection(content, HEADINGS[key], heading, value.trim())
}
