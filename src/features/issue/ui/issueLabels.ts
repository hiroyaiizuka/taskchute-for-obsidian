/** What the screens call the types, states and problems of issues and hypotheses. */
import { Notice } from 'obsidian'
import { t } from '@/i18n'
import { ChangedElsewhereError, changedElsewhereText } from '@/utils/changedElsewhere'
import type { HypothesisStatus, IssueType, QuestionStatus } from '../IssueConfig'
import { ISSUE_TITLE_MAX_CHARACTERS, IssueTitleError } from '../IssueFileName'
import { IssueMoveError } from '../IssueMove'
import { IssueFieldsBrokenError, type SectionKey, type TypeAndHeadings } from '../IssueNoteSections'
import { IssueMarkError } from '../IssueRefs'
import { IssueNameTakenError, IssueParentError } from '../IssueRepository'
import type { IssueNode, ParentProblem } from '../IssueTreeModel'

export const TYPE_EMOJI: Record<IssueType, string> = { question: '❓', hypothesis: '💡' }

export function typeLabel(type: IssueType): string {
  return type === 'question' ? t('issues.type.question', 'Issue') : t('issues.type.hypothesis', 'Hypothesis')
}

export function statusLabel(status: QuestionStatus | HypothesisStatus): string {
  return t(`issues.status.${status}`)
}

/** Why a note is at the top though it should be under another one; null when it is where it belongs. */
export function problemLabel({ issue, problem, parent }: IssueNode): string | null {
  const reason: ParentProblem['reason'] | 'none' | null = problem?.reason ?? (issue.type === 'hypothesis' && !parent ? 'none' : null)
  return reason && t(`issues.problem.${reason}`)
}

/** Draws a state as a pill. */
export function createStatusPill(parent: HTMLElement, status: QuestionStatus | HypothesisStatus): HTMLElement {
  return parent.createSpan({ cls: `issue-status is-${status}`, text: statusLabel(status) })
}

/** What a card calls a section, and what its heading in the note is. */
export function sectionHeading(key: SectionKey): string {
  return t(`issues.card.${key}`)
}

/** The type of a new note, with the headings it gets. */
export function newNoteOf(type: IssueType): TypeAndHeadings {
  return type === 'question'
    ? { type, headings: { background: sectionHeading('background'), answer: sectionHeading('answer') } }
    : { type, headings: { reason: sectionHeading('reason'), plan: sectionHeading('plan'), learning: sectionHeading('learning') } }
}

/** Tells why something was not written. What no words of ours explain is for the console too. */
export function sayRefused(error: unknown): void {
  const refusal = refusalText(error)
  if (!refusal) console.error('[Issues] Could not write', error)
  new Notice(refusal ?? t('issues.refused.failed', 'Could not save.'))
}

/** Why something was not written, in words; null for a failure that no words of ours explain. */
export function refusalText(error: unknown): string | null {
  if (error instanceof ChangedElsewhereError) return changedElsewhereText()
  if (error instanceof IssueTitleError) {
    return error.reason === 'empty'
      ? t('issues.refused.emptyTitle', 'Write a title.')
      : t('issues.refused.longTitle', 'The title is too long. Use up to {count} characters.', { count: ISSUE_TITLE_MAX_CHARACTERS })
  }
  if (error instanceof IssueNameTakenError) {
    return t('issues.refused.nameTaken', 'There is a note named "{name}" already.', { name: error.title })
  }
  if (error instanceof IssueFieldsBrokenError) return t(`issues.card.${error.reason}`)
  if (error instanceof IssueParentError || error instanceof IssueMoveError || error instanceof IssueMarkError) {
    return t('issues.refused.place', 'The notes changed meanwhile, so nothing was written there. Look at the list again.')
  }
  return null
}
