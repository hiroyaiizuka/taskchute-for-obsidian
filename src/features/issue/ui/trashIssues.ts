/** Deleting issues and hypotheses from a screen: how many go is said first, and it can be taken back after. */
import { Notice, type App } from 'obsidian'
import { t } from '@/i18n'
import { permanentDeleteWarning } from '@/features/goal/ui/trashWording'
import { showUndoNotice } from '@/ui/components/undoNotice'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import type { IssueNote } from '../IssueNoteReader'
import type { IssueRepository } from '../IssueRepository'
import { IssueTrashError, type IssueTrashBackup } from '../IssueTrash'
import { subtree, type IssueNode, type TreeIssue } from '../IssueTreeModel'
import { refusalText, TYPE_EMOJI } from './issueLabels'

/** More names than this do not help anyone decide. */
const NAMES_SHOWN = 10

export interface TrashHost {
  app: App
  repository: IssueRepository
  /** Where a restore looks for the tasks of a note that gets another name. */
  taskFolder: string
  /** Something went to the trash, or came back. */
  onChanged: () => void
}

/** Asks, then trashes a note with everything under it. */
export async function askAndTrashIssue(host: TrashHost, node: IssueNode): Promise<void> {
  const below = subtree(node).slice(1)
  await askAndTrash(host, [node, ...below], {
    title: t('issues.trash.title', 'Delete "{name}"?', { name: node.issue.title }),
    description:
      below.length === 0
        ? ''
        : `${t('issues.trash.below', 'What is under it goes too: {count}', { count: below.length })}\n${namesOf(below)}`,
  })
}

/** Asks, then trashes every lost hypothesis, also those the filter hides. One that is not lost any more by then stays. */
export async function askAndTrashLost(host: TrashHost, lost: readonly IssueNode[]): Promise<void> {
  await askAndTrash(host, lost, {
    title: t('issues.trash.lostTitle', 'Delete all lost hypotheses ({count})?', { count: lost.length }),
    description: namesOf(lost),
    isStillWanted: isLost,
  })
}

export function lostHypotheses(nodes: Iterable<IssueNode>): IssueNode[] {
  return [...nodes].filter(({ issue }) => isLost(issue))
}

function isLost(issue: TreeIssue): boolean {
  return issue.type === 'hypothesis' && issue.status === 'lost'
}

async function askAndTrash(
  host: TrashHost,
  nodes: readonly IssueNode[],
  { title, description, isStillWanted }: { title: string; description: string; isStillWanted?: (note: IssueNote) => boolean },
): Promise<void> {
  const { app, repository, taskFolder, onChanged } = host
  const isSure = await showConfirmModal(app, {
    title,
    message: permanentDeleteWarning(app) ?? '',
    description: description || undefined,
    confirmText: t('issues.trash.confirm', 'Delete'),
    cancelText: t('common.cancel', 'Cancel'),
    destructive: true,
  })
  if (!isSure) return
  try {
    const backup = await repository.trash(nodes.map(({ issue }) => issue.file), taskFolder, isStillWanted)
    if (backup.issues.length > 0) offerUndo(host, backup, t('issues.trash.done', 'Deleted {count}', { count: backup.issues.length }))
    else sayNotDeleted()
  } catch (error) {
    if (error instanceof IssueTrashError && error.backup.issues.length > 0) {
      const done = { count: error.backup.issues.length, all: nodes.length }
      offerUndo(host, error.backup, t('issues.trash.partly', 'Deleted {count} of {all}, then it stopped.', done))
    } else {
      console.warn('[Issues] Could not delete', error)
      sayNotDeleted(refusalText(error))
    }
  }
  onChanged()
}

function sayNotDeleted(reason: string | null = null): void {
  new Notice(reason ?? t('issues.trash.failed', 'Could not delete. The notes may have changed meanwhile.'))
}

function offerUndo(host: TrashHost, backup: IssueTrashBackup, message: string): void {
  showUndoNotice(message, () => void undo(host, backup))
}

/** The same backup goes on from where a restore stopped. */
async function undo(host: TrashHost, backup: IssueTrashBackup): Promise<void> {
  try {
    const { missingIssues, unsureIssues } = await host.repository.restore(backup)
    if (missingIssues.length > 0) {
      new Notice(t('issues.trash.missing', 'Could not bring back {count}.', { count: missingIssues.length }))
    }
    if (unsureIssues.length > 0) {
      new Notice(
        t('issues.trash.unsure', 'Look at what these are linked to once more:\n{names}', {
          names: unsureIssues.map((path) => path.replace(/^.*\/|\.md$/g, '')).join('\n'),
        }),
      )
    }
  } catch (error) {
    console.warn('[Issues] Could not bring every note back', error)
    offerUndo(host, backup, t('issues.trash.undoFailed', 'Not everything is back yet. Try once more.'))
  }
  host.onChanged()
}

function namesOf(nodes: readonly IssueNode[]): string {
  const names = nodes.slice(0, NAMES_SHOWN).map(({ issue }) => `${TYPE_EMOJI[issue.type]} ${issue.title}`)
  const rest = nodes.length - names.length
  return [...names, ...(rest > 0 ? [t('issues.trash.rest', 'and {count} more', { count: rest })] : [])].join('\n')
}
