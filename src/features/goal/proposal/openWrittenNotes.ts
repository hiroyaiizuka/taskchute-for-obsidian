import type { App, TFile, WorkspaceLeaf } from 'obsidian'
import type { AiProposal, AiProposalGoal, AiProposalLog, AiProposalTask } from './AiProposal'
import { logLines, type AiProposalApplyResult } from './AiProposalApplier'

type OpenNotesWorkspace = Pick<App['workspace'], 'getLeaf' | 'getLeavesOfType' | 'createLeafInParent' | 'createLeafBySplit'>

/** The leaf already showing `file`, if any. */
function leafShowing(workspace: OpenNotesWorkspace, file: TFile): WorkspaceLeaf | null {
  return (
    workspace.getLeavesOfType('markdown').find((leaf) => (leaf.view as { file?: TFile | null }).file?.path === file.path) ??
    null
  )
}

/** Leaves openWrittenNotes made, so a later session's notes join them as tabs instead of a split of their own. */
const openedHere = new WeakSet<WorkspaceLeaf>()

/**
 * Opens the notes a session wrote the text of, in tabs beside the goal tree,
 * so its terminal stays in view. The first goes in a split next to `beside`
 * (the goal tree's leaf, wherever the person is now), the rest as tabs in
 * that split; while a split made by an earlier call is still open, they all
 * go there as tabs, so the screen does not gain a column per note. A note already open is left where it is and is not where the
 * others go: it shows what was written by itself. Nothing takes the focus
 * from the terminal.
 */
export async function openWrittenNotes(
  workspace: OpenNotesWorkspace,
  files: readonly TFile[],
  beside: WorkspaceLeaf | null,
): Promise<void> {
  let group: WorkspaceLeaf | null =
    workspace.getLeavesOfType('markdown').find((leaf) => openedHere.has(leaf)) ?? null
  for (const file of files) {
    // Already open (maybe in a pane of its own elsewhere): it shows the new text by itself.
    if (leafShowing(workspace, file)) continue
    let leaf: WorkspaceLeaf
    const parent = group?.parent
    if (parent && typeof workspace.createLeafInParent === 'function') {
      const tabs = (parent as { children?: unknown[] }).children?.length ?? 0
      leaf = workspace.createLeafInParent(parent, tabs)
    } else if (beside) {
      leaf = workspace.createLeafBySplit(beside, 'vertical')
    } else {
      leaf = workspace.getLeaf('split', 'vertical')
    }
    openedHere.add(leaf)
    await leaf.openFile(file, { active: false })
    group ??= leaf
  }
}

/**
 * Stands in for the confirm screen while a note made with AI is being
 * filled. `keepNew` keeps everything except tasks, goals and log lines an
 * earlier proposal of the same session already wrote, so a revised proposal
 * adds only what is new; `remember` records what was written, after the
 * write, so what failed is tried again. Updates to the note are always kept:
 * they replace, not add.
 */
export function proposalRevisions(seed: Iterable<string> = []): {
  keepNew: (proposal: AiProposal) => AiProposal
  remember: (kept: AiProposal, result: AiProposalApplyResult) => void
  /** What has been written so far, to keep across a restart and pass back as `seed`. */
  written: () => string[]
} {
  const written = new Set<string>(seed)
  const taskKey = (task: AiProposalTask) => `task:${task.name.trim().toLowerCase()}`
  const goalKey = (goal: AiProposalGoal) => `goal:${goal.name.trim().toLowerCase()}`
  // The line as it is written into the note, so a change only in line breaks is the same line.
  const logKey = (line: AiProposalLog) => `log:${logLines([line])}`
  return {
    keepNew: (proposal) => ({
      ...proposal,
      tasks: proposal.tasks.filter((task) => !written.has(taskKey(task))),
      goals: proposal.goals.filter((goal) => !written.has(goalKey(goal))),
      log: proposal.log.filter((line) => !written.has(logKey(line))),
    }),
    remember: (kept, result) => {
      const failed = (kind: 'task' | 'goal') =>
        new Set(result.failed.filter((item) => item.kind === kind).map((item) => item.name))
      const failedTasks = failed('task')
      const failedGoals = failed('goal')
      for (const task of kept.tasks) if (!failedTasks.has(task.name)) written.add(taskKey(task))
      for (const goal of kept.goals) if (!failedGoals.has(goal.name)) written.add(goalKey(goal))
      if (result.logged > 0) for (const line of kept.log) written.add(logKey(line))
    },
    written: () => [...written],
  }
}
