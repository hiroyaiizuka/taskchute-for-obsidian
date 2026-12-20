import type { App } from 'obsidian'
import { proposalRevisions } from './openWrittenNotes'

interface ProposalFileState {
  revisions: ReturnType<typeof proposalRevisions>
  queue: Promise<unknown>
  stopWatch?: () => void
  failedTaskProposal?: string
}

const proposalStates = new WeakMap<object, Map<string, ProposalFileState>>()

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
    state = { revisions: proposalRevisions(), queue: Promise.resolve() }
    byPath.set(proposalPath, state)
  }
  return state
}
