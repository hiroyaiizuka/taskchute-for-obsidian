import type { App } from 'obsidian'
import { proposalRevisions } from './openWrittenNotes'

interface ProposalFileState {
  revisions: ReturnType<typeof proposalRevisions>
  queue: Promise<unknown>
  stopWatch?: () => void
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
    state = { revisions: proposalRevisions(), queue: Promise.resolve() }
    byPath.set(proposalPath, state)
  }
  return state
}
