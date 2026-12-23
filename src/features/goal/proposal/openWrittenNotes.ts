import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex } from '@noble/hashes/utils'
import type { App, TFile, WorkspaceLeaf } from 'obsidian'
import { AI_PROPOSAL_UPDATE_KEYS, type AiProposal, type AiProposalGoal, type AiProposalLog, type AiProposalTask, type AiProposalUpdateKey } from './AiProposal'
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

export function updateKey(field: AiProposalUpdateKey, value: string): string {
  return 'update:' + field + ':' + bytesToHex(sha256(value))
}

/** Remember only successful writes, and of an updated field only the latest, so an earlier text can be proposed again. */
export function proposalRevisions(seed: Iterable<string> = []): {
  merge: (keys: Iterable<string>) => void
  keepNew: (proposal: AiProposal) => AiProposal
  remember: (kept: AiProposal, result: AiProposalApplyResult) => void
  /** What has been written so far, to keep across a restart and pass back as `seed`. */
  written: () => string[]
} {
  const written = new Set<string>()
  // A record that could not be saved still names these. They must not come back from it.
  const replaced = new Set<string>()
  const add = (key: string) => {
    const field = /^update:\w+:/u.exec(key)?.[0]
    const earlier = field ? [...written].filter(old => old !== key && old.startsWith(field)) : []
    for (const old of earlier) {
      written.delete(old)
      replaced.add(old)
    }
    replaced.delete(key)
    written.add(key)
  }
  for (const key of seed) add(key)
  const taskKey = (task: AiProposalTask) => `task:${task.name.trim().toLowerCase()}`
  const goalKey = (goal: AiProposalGoal) => `goal:${goal.name.trim().toLowerCase()}`
  // The line as it is written into the note, so a change only in line breaks is the same line.
  const logKey = (line: AiProposalLog) => `log:${logLines([line])}`
  const newUpdates = (proposal: AiProposal) => {
    if (!proposal.update) return
    const update = { ...proposal.update }
    for (const field of AI_PROPOSAL_UPDATE_KEYS[proposal.target.kind]) {
      const value = update[field]
      if (value && written.has(updateKey(field, value))) delete update[field]
    }
    return update
  }
  return {
    merge: keys => { for (const key of keys) if (!replaced.has(key)) add(key) },
    keepNew: (proposal) => ({
      ...proposal,
      update: newUpdates(proposal),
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
      for (const field of result.updatedFields) {
        const value = kept.update?.[field]
        if (value) add(updateKey(field, value))
      }
    },
    written: () => [...written],
  }
}
