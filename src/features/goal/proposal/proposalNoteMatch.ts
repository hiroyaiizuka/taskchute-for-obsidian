import { readWikilinkPath } from '@/utils/wikilink'
import { stripFrontmatter } from '@/features/project/instructions/ProjectInstructionsConfig'
import { parseFrontmatterRecord } from '@/features/project/instructions/roomFolder'
import { GOAL_PARENT_KEY, GOAL_DUE_KEY, goalFileName, goalName, goalNameFromInput, sanitizeGoalFileName } from '../GoalConfig'
import { PURPOSE_HEADINGS, SUCCESS_LINE_HEADINGS } from '../GoalPath'
import { fencedLines } from '../MarkdownHeadings'
import { AI_PROPOSAL_UPDATE_KEYS, type AiProposal, type AiProposalUpdateKey } from './AiProposal'
import { creationKey, fillSection, logLines } from './AiProposalApplier'
import { extractGoalSection } from './proposalDiff'
import { updateKey } from './openWrittenNotes'

export type Choice = { key: string; field: string } & (
  | { kind: 'update'; field: AiProposalUpdateKey; value: string }
  | { kind: 'task'; value: AiProposal['tasks'][number] }
  | { kind: 'goal'; value: AiProposal['goals'][number] }
  | { kind: 'log'; value: AiProposal['log'][number] }
)

export function choicesOf(proposal: AiProposal): Choice[] {
  const items: Choice[] = []
  for (const field of AI_PROPOSAL_UPDATE_KEYS[proposal.target.kind]) {
    const value = proposal.update?.[field]
    if (value) items.push({ kind: 'update', field, value, key: updateKey(field, value) })
  }
  proposal.tasks.forEach((value, i) => items.push({
    kind: 'task', value, field: 'task-' + i, key: creationKey('task', value.name),
  }))
  proposal.goals.forEach((value, i) => items.push({
    kind: 'goal', value, field: 'goal-' + i, key: creationKey('goal', value.name),
  }))
  proposal.log.forEach((value, i) => items.push({
    kind: 'log', value, field: 'log-' + i, key: 'log:' + logLines([value]),
  }))
  return items
}

export function isBrokenNote(raw: string): boolean {
  if (raw.includes('\u0000') || raw.includes('\uFFFD')) return true
  const parsed = parseFrontmatterRecord(raw)
  if (parsed.frontmatter === null) return true
  if (!parsed.exists && /^---[ \t]*(?:\r?\n|$)/u.test(raw)) return true
  return false
}

function normalizeText(value: string): string {
  return value.replace(/\r\n/gu, '\n').trim()
}

function sameSection(raw: string, headings: readonly string[], value: string): boolean {
  const current = extractGoalSection(raw, headings)
  const text = normalizeText(value)
  // Use the writer's escaping for Markdown headings inside a proposed section.
  return current === text || current === extractGoalSection(fillSection('', headings[0], text), headings)
}

export function matchesText(item: Extract<Choice, { kind: 'update' | 'log' }>, raw: string): boolean {
  if (item.kind === 'log') {
    const lines = stripFrontmatter(raw).split(/\r?\n/)
    const fenced = fencedLines(lines)
    const expected = logLines([item.value])
    return lines.some((line, i) => !fenced[i] && line.trimEnd() === expected)
  }
  if (item.field === 'purpose') return sameSection(raw, PURPOSE_HEADINGS, item.value)
  if (item.field === 'successLine') return sameSection(raw, SUCCESS_LINE_HEADINGS, item.value)
  return normalizeText(stripFrontmatter(raw)) === normalizeText(item.value)
}

export type Creation = Extract<Choice, { kind: 'task' | 'goal' }>

export function candidateName(item: Creation, basename: string): boolean {
  const name = item.value.name
  if (item.kind === 'task') {
    return basename === name || basename.replace(/ \(\d+\)$/u, '') === name
  }
  const base = sanitizeGoalFileName(goalFileName(name)) || 'Goal'
  return goalName(basename) === goalNameFromInput(name) || basename === base ||
    basename.replace(/ (?:[2-9]|\d{2,})$/u, '') === base
}

export function creationLink(item: Creation, kind: AiProposal['target']['kind'], raw: string): string | null {
  const { frontmatter } = parseFrontmatterRecord(raw)
  if (!frontmatter) return null
  if (item.kind === 'task') {
    const { name, date, memo } = item.value
    const body = normalizeText(stripFrontmatter(raw))
    const [title, ...rest] = body.split('\n')
    if (title !== '# ' + name || (date && frontmatter.target_date !== date)) return null
    if (memo && normalizeText(rest.join('\n')) !== normalizeText(memo)) return null
    return readWikilinkPath(frontmatter[kind])
  }
  const { purpose, successLine, due } = item.value
  if (due && frontmatter[GOAL_DUE_KEY] !== due) return null
  if (purpose && !sameSection(raw, PURPOSE_HEADINGS, purpose)) return null
  if (!sameSection(raw, SUCCESS_LINE_HEADINGS, successLine)) return null
  return readWikilinkPath(frontmatter[GOAL_PARENT_KEY])
}
