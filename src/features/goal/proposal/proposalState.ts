import type { App } from 'obsidian'
import { proposalRevisions } from './openWrittenNotes'

interface ProposalFileState {
  revisions: ReturnType<typeof proposalRevisions>
  queue: Promise<unknown>
  stopWatch?: () => void
  /** The text a watch took last. The list leaves any other one to the watch. */
  taken?: string
  /** Every run told this path. An earlier one may go on as a shell after the last one closed. */
  runs: Set<string>
  /** Failed reads of the record in a row, counted on when the CLI's watch hands over to the shell's. */
  misses: number
}

const proposalStates = new WeakMap<object, Map<string, ProposalFileState>>()

export function includeSessionWrites(app: App, path: string, recorded: Set<string>): Set<string> {
  const { revisions } = proposalStateFor(app, path)
  revisions.merge(recorded)
  return new Set(revisions.written())
}

/**
 * What has been written from a proposal file, and its write queue, per vault.
 */
export function proposalStateFor(app: App, proposalPath: string): ProposalFileState {
  let byPath = proposalStates.get(app)
  if (!byPath) {
    byPath = new Map()
    proposalStates.set(app, byPath)
  }
  let state = byPath.get(proposalPath)
  if (!state) {
    state = { revisions: proposalRevisions(), queue: Promise.resolve(), runs: new Set(), misses: 0 }
    byPath.set(proposalPath, state)
  }
  return state
}
