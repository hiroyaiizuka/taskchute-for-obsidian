import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex } from '@noble/hashes/utils'
import type { DataAdapter } from 'obsidian'
import {
  AI_PROPOSAL_UPDATE_KEYS, parseAiProposal,
  type AiProposal, type AiProposalGoal, type AiProposalLog, type AiProposalTask, type AiProposalUpdateKey,
} from './AiProposal'
import type { AiProposalApplyResult } from './AiProposalApplier'

const digest = (text: string) => bytesToHex(sha256(text))
const taskItem = (task: AiProposalTask) => 'task:' + task.name
const goalItem = (goal: AiProposalGoal) => 'goal:' + goal.name
const logItem = (line: AiProposalLog) => 'log:' + line.date + ' ' + line.text

function revisionOf(text: string): string {
  const parsed = parseAiProposal(text)
  return digest(parsed.ok ? JSON.stringify(parsed.proposal) : text)
}

function fieldsOf(proposal: AiProposal): AiProposalUpdateKey[] {
  return AI_PROPOSAL_UPDATE_KEYS[proposal.target.kind].filter(field => proposal.update?.[field])
}

function itemsOf(proposal: AiProposal): string[] {
  return [...fieldsOf(proposal), ...proposal.tasks.map(taskItem), ...proposal.goals.map(goalItem), ...proposal.log.map(logItem)]
}

/** The success record alone cannot distinguish a failed or undecided item from an unselected one. */
export function proposalRetry(adapter: DataAdapter, path: string, text: string, previous?: string) {
  const file = path + '.retry'
  // The revision handled last. Quitting between polls can leave one that no session has taken.
  const handled = path + '.handled'
  const revision = revisionOf(text)
  const resumed = previous !== undefined && (previous === text || revisionOf(previous) === revision)
  // Earlier records used the exact JSON bytes. Accept them only for this same proposal.
  const sources = [revision, digest(text), ...(resumed && previous !== text ? [digest(previous)] : [])]
  const token = (item: string, source = revision) => digest(JSON.stringify([source, item]))
  const readLeft = async () => {
    const pending = new Set(await adapter.exists(file) ? (await adapter.read(file)).split('\n') : [])
    return (item: string) => sources.some(source => pending.has(token(item, source)))
  }
  const write = async (items: string[], revisionHandled: string) => {
    try {
      if (items.length) await adapter.write(file, items.map(item => token(item)).join('\n'))
      else if (await adapter.exists(file)) await adapter.remove(file)
      await adapter.write(handled, revisionHandled)
    } catch (error) {
      console.warn('[Goals] Could not record what is left of the proposal', file, error)
    }
  }

  return {
    /** The conversation was opened again with this same proposal still there. */
    resumed,
    /** What an explicit resend may write of `kept`, or null when all of it was left out on purpose. */
    async read() {
      const left = await readLeft()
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
    /** A field missing from `decision` still waits for one. `done` leaves nothing to resend. */
    async save(
      kept: AiProposal, result: AiProposalApplyResult | null,
      decision?: Partial<Record<AiProposalUpdateKey, boolean>>, done = false,
    ) {
      await write(leftOf(kept, result).filter(item => decision?.[item as AiProposalUpdateKey] !== false), done ? '' : revision)
    },
    /**
     * After only `selected` was written by hand: what failed of it, and what an
     * earlier try could not make of `remaining`. A text left out was seen and declined.
     */
    async saveSelected(selected: AiProposal, result: AiProposalApplyResult, remaining: AiProposal) {
      const left = await readLeft()
      await write([...new Set([...itemsOf({ ...remaining, update: undefined }).filter(left), ...leftOf(selected, result)])], revision)
    },
  }
}

/** What was to be written and was not. */
function leftOf(kept: AiProposal, result: AiProposalApplyResult | null): string[] {
  const failed = new Set(result?.failed.map(({ kind, name }) => kind + ':' + name))
  return [
    ...fieldsOf(kept).filter(field => !result?.updatedFields.includes(field)),
    ...[...kept.tasks.map(taskItem), ...kept.goals.map(goalItem)].filter(item => failed.has(item)),
    ...(result?.logged ? [] : kept.log.map(logItem)),
  ]
}
