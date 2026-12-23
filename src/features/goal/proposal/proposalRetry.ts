import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex } from '@noble/hashes/utils'
import type { DataAdapter } from 'obsidian'
import {
  AI_PROPOSAL_UPDATE_KEYS, parseAiProposal,
  type AiProposal, type AiProposalGoal, type AiProposalLog, type AiProposalTask, type AiProposalUpdateKey,
} from './AiProposal'
import { creationKey, type AiProposalApplyResult } from './AiProposalApplier'
import { proposalRevisions } from './openWrittenNotes'
import { readWrittenRecord } from './ProposalInbox'

const digest = (text: string) => bytesToHex(sha256(text))
const taskItem = (task: AiProposalTask) => 'task:' + task.name
const goalItem = (goal: AiProposalGoal) => 'goal:' + goal.name
const logItem = (line: AiProposalLog) => 'log:' + line.date + ' ' + line.text

function fieldsOf(proposal: AiProposal): AiProposalUpdateKey[] {
  return AI_PROPOSAL_UPDATE_KEYS[proposal.target.kind].filter(field => proposal.update?.[field])
}

function itemsOf(proposal: AiProposal): string[] {
  return [...fieldsOf(proposal), ...proposal.tasks.map(taskItem), ...proposal.goals.map(goalItem), ...proposal.log.map(logItem)]
}

function revisionOf(text: string): string {
  const parsed = parseAiProposal(text)
  return digest(parsed.ok ? JSON.stringify(parsed.proposal) : text)
}

/** The success record alone cannot distinguish a failed or undecided item from an unselected one. */
export function proposalRetry(adapter: DataAdapter, path: string, text: string, previous?: string) {
  const file = path + '.retry'
  // The revision handled last. Quitting between polls can leave one that no session has taken.
  const handled = path + '.handled'
  const revision = revisionOf(text)
  const resumed = previous !== undefined && (previous === text || revisionOf(previous) === revision)
  // Earlier records used the exact JSON bytes. Accept them only for this same proposal.
  const sources = [revision, digest(text), ...(resumed ? [digest(previous)] : [])]
  const token = (item: string, source = revision) => digest(JSON.stringify([source, item]))
  const readPending = async () => {
    const pending = new Set(await adapter.exists(file) ? (await adapter.read(file)).split('\n') : [])
    return (item: string) => sources.some(source => pending.has(token(item, source)))
  }

  return {
    resumed,
    /** Whether some of it was neither written nor left out on purpose. */
    async undecided() {
      const parsed = parseAiProposal(text)
      if (parsed.ok && !itemsOf(proposalRevisions(await readWrittenRecord(adapter, path)).keepNew(parsed.proposal)).length) return false
      return await adapter.exists(file) || !await adapter.exists(handled) || !sources.includes(await adapter.read(handled))
    },
    /** What an explicit resend may write of `kept`, or null when all of it was left out on purpose. */
    async read() {
      const left = await readPending()
      const last = await adapter.exists(handled) ? await adapter.read(handled) : null
      return (kept: AiProposal) => {
        const all = itemsOf(kept)
        const items = all.filter(left)
        if (items.length) {
          const rest: AiProposal = {
            ...kept,
            update: Object.fromEntries(fieldsOf(kept).filter(left).map(field => [field, kept.update?.[field]])),
            tasks: kept.tasks.filter(task => left(taskItem(task))),
            goals: kept.goals.filter(goal => left(goalItem(goal))),
            log: kept.log.filter(line => left(logItem(line))),
          }
          return { proposal: rest, deferred: items.length !== all.length }
        }
        return last === null || !sources.includes(last) ? { proposal: kept, deferred: false } : null
      }
    },
    /** Call before a selective save, or a resend could make what was left unselected if noting it afterwards fails. */
    mark: () => adapter.write(handled, revision),
    /** Forget the choices made so far, so that asking for a discarded proposal again shows all that is unwritten. */
    async clear() {
      for (const name of [file, handled]) {
        try {
          if (await adapter.exists(name)) await adapter.remove(name)
        } catch (error) {
          console.warn('[Goals] Could not clear the choices made for the proposal', name, error)
        }
      }
    },
    /**
     * A field missing from `decision` still waits for one. `done` leaves nothing to resend.
     * After a selective save, `remaining` is all that is still unwritten: earlier leftovers in it are kept.
     */
    async save(
      kept: AiProposal, result: AiProposalApplyResult | null,
      decision?: Partial<Record<AiProposalUpdateKey, boolean>>, done = false, remaining?: AiProposal,
    ) {
      // Not only the failed ones: a plugin stopping midway never reaches the rest.
      const created = new Set(result?.createdKeys)
      const items = new Set([
        ...fieldsOf(kept).filter(field => !result?.updatedFields.includes(field) && decision?.[field] !== false),
        ...kept.tasks.filter(task => !created.has(creationKey('task', task.name))).map(taskItem),
        ...kept.goals.filter(goal => !created.has(creationKey('goal', goal.name))).map(goalItem),
        ...(result?.logged ? [] : kept.log.map(logItem)),
      ])
      try {
        if (remaining) for (const item of itemsOf(remaining).filter(await readPending())) items.add(item)
        if (items.size) await adapter.write(file, [...items].map(item => token(item)).join('\n'))
        else if (await adapter.exists(file)) await adapter.remove(file)
        await adapter.write(handled, done ? '' : revision)
      } catch (error) {
        console.warn('[Goals] Could not record what is left of the proposal', file, error)
      }
    },
  }
}
