import { ChangedElsewhereError } from '@/utils/changedElsewhere'
import type { App, TFile } from 'obsidian'
import type { CreateTaskFileOptions } from '@/features/core/services/TaskCreationService'
import { replaceBody } from '@/features/project/instructions/ProjectInstructionsStore'
import { goalNoteTemplate } from '../GoalConfig'
import { GoalRepository } from '../GoalRepository'
import { PURPOSE_HEADINGS, SUCCESS_LINE_HEADINGS } from '../GoalPath'
import { endsInOpenFence, fencedLines, headingLines } from '../MarkdownHeadings'
import { AI_PROPOSAL_UPDATE_KEYS, type AiProposal, type AiProposalUpdateKey } from './AiProposal'
import { StaleTargetError, type FileSnapshot } from './proposalDiff'

export class GoalBoundaryError extends ChangedElsewhereError {
  constructor() { super('Ambiguous goal section boundary') }
}

const notesHeadings = ['メモ', 'notes']
const namedSections = [...PURPOSE_HEADINGS, ...SUCCESS_LINE_HEADINGS, ...notesHeadings]

function possibleHeadings(lines: string[]) {
  // Legacy includes both the original and flat readings.
  return [...headingLines(lines), ...headingLines(lines, 'legacy'), ...headingLines(lines, 'strict')]
}

type ApplierApp = Pick<App, 'vault' | 'metadataCache' | 'fileManager'>

export interface AiProposalApplierDeps {
  app: ApplierApp
  /** Makes a TaskChute task note (TaskCreationService.createTaskFile). */
  createTask: (name: string, date: string, options: { link: NonNullable<CreateTaskFileOptions['link']>; memo?: string }) => Promise<TFile>
  /** The goal folder, where child goals go. */
  goalFolder: string
  /** The section headings of a new goal note (goalTemplateHeadings). */
  headings: { purpose: string; successLine: string; notes: string }
  /** Today as YYYY-MM-DD, for a task the AI gave no date. */
  today: () => string
  /** Saves a project's AI instructions (ProjectInstructionsStore.save), for `update.instructions`. */
  saveInstructions?: (project: TFile, text: string) => Promise<TFile | null | void>
  /** Runs inside vault.process, against the exact text about to be replaced. */
  checkProjectContent?: (current: string) => void
  /** The same for a goal's sections. */
  checkGoalContent?: (current: string) => void
  approvedGoal?: FileSnapshot
  isActive?: () => boolean
}

export function creationKey(kind: 'task' | 'goal', name: string): string {
  return kind + ':' + name.trim().toLowerCase()
}

export interface AiProposalApplyResult {
  created: TFile[]
  /** Proposal identities, independent of the actual filenames and of any unattempted items. */
  createdKeys: string[]
  /** What could not be made, by name and kind (the target note itself for its text), with why. The rest is still made. */
  failed: { kind: 'target' | 'task' | 'goal'; name: string; reason: string }[]
  /** Something was refused because its destination changed after it was approved. */
  stale?: boolean
  /** Log lines written into the target goal's body. */
  logged: number
  /** Parts of the target written from `update`. */
  readonly updated: number
  updatedFields: AiProposalUpdateKey[]
  /** Notes whose text was written (the target, its AGENTS.md), each once: the ones to show in a tab. */
  written: TFile[]
}

/** Section text cannot end its section: a line that would read as a heading (ATX or setext) is escaped. */
function sectionText(value: string): string {
  const lines = value.split('\n')
  // A closed fenced block is code and stays as written; an unclosed one would
  // swallow the rest of the note, so its lines are escaped like any other.
  const fenced = endsInOpenFence(lines) ? lines.map(() => false) : fencedLines(lines)
  return lines
    .map((line, index) =>
      fenced[index] ? line : line.replace(/^( {0,3})#/, '$1\\#').replace(/^( {0,3})(=+|-+)[ \t]*$/, '$1\\$2'),
    )
    .join('\n')
}

/** Puts `value` under the `## heading` line of a note made from goalNoteTemplate. */
export function fillSection(content: string, heading: string, value: string): string {
  if (!value) return content
  const text = sectionText(value)
  const lines = content.split('\n')
  const at = lines.findIndex((line) => line.trim() === `## ${heading}`)
  if (at < 0) return `${content.replace(/\n*$/, '\n')}\n## ${heading}\n\n${text}\n`
  lines.splice(at + 1, 0, '', text)
  return lines.join('\n')
}

/**
 * Replaces the text of the first section headed by one of `names` (any
 * level, case ignored) with `value`, up to the next heading of the same or a
 * higher level. Adds a missing section at the end unless a fence hides it or its new heading.
 */
export function replaceSection(content: string, names: readonly string[], fallback: string, value: string): string {
  const text = sectionText(value)
  const wanted = names.map((name) => name.toLowerCase())
  const lines = content.split('\n')
  const headings = headingLines(lines)
  const start = headings.find((heading) => wanted.includes(heading.text.toLowerCase()))
  const end = start && headings.find((heading) => heading.index > start.index && heading.level <= start.level)
  const to = end?.index ?? lines.length
  const section = start ? lines.slice(start.index + 1, to) : []
  const unclear = endsInOpenFence(section, true)
  const boundary = ({ level }: { level: number }) => start && (level === start.level || (unclear && level < start.level))
  // Earlier inline code can shift the legacy fence pairing, so check the section on its own too.
  const ambiguous = headingLines(lines, 'legacy').some(h => !start || h.index < start.index
    ? wanted.includes(h.text.toLowerCase())
    : h.index > start.index && h.index < to && boundary(h)) || headingLines(section, 'legacy').some(boundary)
  const crosses = start && possibleHeadings(lines).some(h => h.index > start.index && h.index < to && h.level === start.level)
  // Even a closed code example can contain a section the author meant to keep.
  const protectedNames = start ? namedSections : wanted
  const hidden = headingLines(start ? section : lines, 'raw').some(h => protectedNames.includes(h.text.toLowerCase()))
  if (ambiguous || crosses || hidden || (!start && endsInOpenFence(lines))) throw new GoalBoundaryError()
  if (!start) return `${content.replace(/\n*$/, '\n')}\n## ${fallback}\n\n${text}\n`
  lines.splice(start.index + 1, to - start.index - 1, '', text, '')
  return lines.join('\n')
}

/**
 * Adds log lines at the end of a goal note. When the note ends in its purpose
 * or success line section, they go under a notes heading of their own: in
 * that section they would read as part of it, and a later rewrite of the
 * section would delete them.
 */
function appendLog(content: string, notesHeading: string, lines: string): string {
  const last = headingLines(content.split('\n')).pop()?.text.toLowerCase()
  const sections = [...PURPOSE_HEADINGS, ...SUCCESS_LINE_HEADINGS].map((name) => name.toLowerCase())
  const heading = last !== undefined && sections.includes(last) ? `\n## ${notesHeading}\n` : ''
  if (heading && possibleHeadings(content.split('\n')).some(h => notesHeadings.includes(h.text.toLowerCase()))) {
    throw new GoalBoundaryError()
  }
  return `${content.replace(/\n*$/, '\n')}${heading}\n${lines}\n`
}

/** The log lines as they go at the end of the goal note: one dated bullet each. */
export function logLines(log: AiProposal['log']): string {
  return log.map((entry) => `- ${entry.date} ${entry.text.replace(/\s*\n\s*/g, ' ')}`).join('\n')
}

/**
 * Makes the notes a checked proposal asks for, linked to `target` (the goal
 * or project note the session was about), and writes its `update` into the
 * target: the body below the frontmatter, the AGENTS.md through the
 * instructions store, or a goal's sections. The plugin writes every note, so
 * their shape is TaskChute's own, not the AI's copy of it.
 *
 * One failed item does not stop the others.
 */
export async function applyAiProposal(
  deps: AiProposalApplierDeps,
  proposal: AiProposal,
  target: TFile,
): Promise<AiProposalApplyResult> {
  const { app } = deps
  const result: AiProposalApplyResult = {
    created: [], createdKeys: [], failed: [], logged: 0, written: [], updatedFields: [],
    get updated() { return this.updatedFields.length },
  }
  const wrote = (file: TFile | null | void) => {
    if (file && !result.written.includes(file)) result.written.push(file)
  }
  const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))
  const failTarget = (error: unknown) => {
    result.stale ||= error instanceof StaleTargetError
    result.failed.push({ kind: 'target', name: target.basename, reason: reason(error) })
  }
  const write = async (fields: AiProposalUpdateKey[], work: () => Promise<TFile | null | void>) => {
    try {
      wrote(await work())
      result.updatedFields.push(...fields)
    } catch (error) {
      failTarget(error)
    }
  }

  const update = proposal.update ?? {}
  // An approved section update and a later log append may share the same note.
  let expected = deps.approvedGoal?.raw
  const editGoal = async (change: (text: string) => string) => {
    let next = ''
    await app.vault.process(target, raw => {
      if (deps.isActive?.() === false || (deps.approvedGoal && (raw !== expected || target.path !== deps.approvedGoal.path))) {
        throw new StaleTargetError(target.path)
      }
      next = change(raw)
      return next
    })
    // Only once saved: a failed write leaves the note as it was.
    expected = next
  }
  if (proposal.target.kind === 'project') {
    const { content, instructions } = update
    if (content) {
      await write(['content'], async () => {
        await app.vault.process(target, (note) => {
          deps.checkProjectContent?.(note)
          return replaceBody(note, content)
        })
        return target
      })
    }
    if (instructions && !(deps.checkProjectContent && result.failed.length)) {
      const save = deps.saveInstructions
      await write(['instructions'], async () => {
        if (!save) throw new Error('No place to save the AI instructions')
        return save(target, instructions)
      })
    }
  } else if (update.purpose || update.successLine) {
    const { purpose, successLine } = update
    await write(AI_PROPOSAL_UPDATE_KEYS.goal.filter(field => update[field]), async () => {
      await editGoal((note) => {
        deps.checkGoalContent?.(note)
        let next = note
        if (purpose) next = replaceSection(next, PURPOSE_HEADINGS, deps.headings.purpose, purpose)
        if (successLine) next = replaceSection(next, SUCCESS_LINE_HEADINGS, deps.headings.successLine, successLine)
        return next
      })
      return target
    })
  }

  for (const task of proposal.tasks) {
    if (deps.isActive?.() === false) return result
    try {
      const file = await deps.createTask(task.name, task.date ?? deps.today(), {
        link: proposal.target.kind === 'project'
          ? { key: 'project', basename: target.basename }
          : { key: 'goal', note: target },
        memo: task.memo ?? undefined,
      })
      result.created.push(file)
      result.createdKeys.push(creationKey('task', task.name))
    } catch (error) {
      result.failed.push({ kind: 'task', name: task.name, reason: reason(error) })
    }
  }

  if (proposal.target.kind !== 'goal') return result

  const repository = new GoalRepository(app, deps.goalFolder)
  for (const goal of proposal.goals) {
    if (deps.isActive?.() === false) return result
    try {
      const purpose = fillSection(goalNoteTemplate(deps.headings), deps.headings.purpose, goal.purpose)
      const body = fillSection(purpose, deps.headings.successLine, goal.successLine)
      const file = await repository.create({ name: goal.name, parent: target, due: goal.due, headings: deps.headings, body })
      result.created.push(file)
      result.createdKeys.push(creationKey('goal', goal.name))
    } catch (error) {
      result.failed.push({ kind: 'goal', name: goal.name, reason: reason(error) })
    }
  }

  if (proposal.log.length > 0) {
    try {
      const lines = logLines(proposal.log)
      await editGoal((content) => appendLog(content, deps.headings.notes, lines))
      result.logged = proposal.log.length
      wrote(target)
    } catch (error) {
      failTarget(error)
    }
  }

  return result
}
