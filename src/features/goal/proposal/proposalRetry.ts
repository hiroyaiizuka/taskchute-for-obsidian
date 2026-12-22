import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex } from '@noble/hashes/utils'
import type { DataAdapter } from 'obsidian'
import {
  AI_PROPOSAL_UPDATE_KEYS, parseAiProposal, type AiProposal, type AiProposalGoal, type AiProposalLog, type AiProposalTask, type AiProposalUpdateKey,
} from './AiProposal'
import type { AiProposalApplyResult } from './AiProposalApplier'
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

/** The success record alone cannot distinguish a failed or undecided item from an unselected one. */
export function proposalRetry(adapter: DataAdapter, path: string, text: string) {
  const file = path + '.retry'
  // The revision handled last. Quitting between polls can leave one that no session has taken.
  const handled = path + '.handled'
  const revision = digest(text)
  const token = (item: string) => digest(JSON.stringify([revision, item]))

  return {
    /** Whether some of it was neither written nor left out on purpose. */
    async undecided() {
      const parsed = parseAiProposal(text)
      if (parsed.ok && !itemsOf(proposalRevisions(await readWrittenRecord(adapter, path)).keepNew(parsed.proposal)).length) return false
      return await adapter.exists(file) || !await adapter.exists(handled) || await adapter.read(handled) !== revision
    },
    /** What an explicit resend may write of `kept`, or null when all of it was left out on purpose. */
    async read() {
      const pending = new Set(await adapter.exists(file) ? (await adapter.read(file)).split('\n') : [])
      const last = await adapter.exists(handled) ? await adapter.read(handled) : null
      return (kept: AiProposal) => {
        const left = (item: string) => pending.has(token(item))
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
        return last !== revision ? { proposal: kept, deferred: false } : null
      }
    },
    /** A field missing from `decision` still waits for one. `done` leaves nothing to resend. */
    async save(
      kept: AiProposal, result: AiProposalApplyResult | null,
      decision?: Partial<Record<AiProposalUpdateKey, boolean>>, done = false,
    ) {
      const failed = new Set(result?.failed.map(({ kind, name }) => kind + ':' + name))
      const items = [
        ...fieldsOf(kept).filter(field => !result?.updatedFields.includes(field) && decision?.[field] !== false),
        ...[...kept.tasks.map(taskItem), ...kept.goals.map(goalItem)].filter(item => failed.has(item)),
        ...(result?.logged ? [] : kept.log.map(logItem)),
      ]
      try {
        if (items.length) await adapter.write(file, items.map(token).join('\n'))
        else if (await adapter.exists(file)) await adapter.remove(file)
        await adapter.write(handled, done ? '' : revision)
      } catch (error) {
        console.warn('[Goals] Could not record what is left of the proposal', file, error)
      }
    },
  }
}
