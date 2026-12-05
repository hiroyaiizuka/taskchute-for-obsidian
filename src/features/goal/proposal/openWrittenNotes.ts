import type { App, TFile, WorkspaceLeaf } from 'obsidian'
import type { AiProposal } from './AiProposal'

type OpenNotesWorkspace = Pick<App['workspace'], 'getLeaf' | 'getLeavesOfType' | 'createLeafInParent'>

/** The leaf already showing `file`, if any. */
function leafShowing(workspace: OpenNotesWorkspace, file: TFile): WorkspaceLeaf | null {
  return (
    workspace.getLeavesOfType('markdown').find((leaf) => (leaf.view as { file?: TFile | null }).file?.path === file.path) ??
    null
  )
}

/**
 * Opens the notes a "Create with AI" session wrote, in tabs beside the goal
 * tree, so its terminal stays in view. The first goes in a split next to the
 * current leaf, the rest as tabs in that split. A note already open is left
 * where it is: it shows what was written by itself. Nothing takes the focus
 * from the terminal.
 */
export async function openWrittenNotes(workspace: OpenNotesWorkspace, files: readonly TFile[]): Promise<void> {
  let group: WorkspaceLeaf | null = null
  for (const file of files) {
    const open = leafShowing(workspace, file)
    if (open) {
      group ??= open
      continue
    }
    let leaf: WorkspaceLeaf
    const parent = group?.parent
    if (parent && typeof workspace.createLeafInParent === 'function') {
      const tabs = (parent as { children?: unknown[] }).children?.length ?? 0
      leaf = workspace.createLeafInParent(parent, tabs)
    } else {
      leaf = workspace.getLeaf('split', 'vertical')
    }
    await leaf.openFile(file, { active: false })
    group ??= leaf
  }
}

/**
 * Stands in for the confirm screen while a note made with AI is being
 * filled: keeps everything, except tasks, goals and log lines an earlier
 * proposal of the same session already made, so a revised proposal adds
 * only what is new. Updates to the note are kept: they replace, not add.
 */
export function keepNewProposalParts(): (proposal: AiProposal) => AiProposal {
  const seen = new Set<string>()
  const fresh = <T>(items: readonly T[], key: (item: T) => string): T[] =>
    items.filter((item) => {
      const id = key(item)
      if (seen.has(id)) return false
      seen.add(id)
      return true
    })
  return (proposal) => ({
    ...proposal,
    tasks: fresh(proposal.tasks, (task) => `task:${task.name.trim().toLowerCase()}`),
    goals: fresh(proposal.goals, (goal) => `goal:${goal.name.trim().toLowerCase()}`),
    log: fresh(proposal.log, (line) => `log:${line.date}\n${line.text.trim()}`),
  })
}
