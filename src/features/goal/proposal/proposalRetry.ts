import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex } from '@noble/hashes/utils'
import type { DataAdapter } from 'obsidian'
import { parseAiProposal, type AiProposal, type AiProposalUpdate } from './AiProposal'
import type { AiProposalApplyResult } from './AiProposalApplier'
import type { ProjectUpdateApproval } from './ProjectUpdateConfirmModal'

const fields = ['content', 'instructions'] as const
const digest = (text: string) => bytesToHex(sha256(text))

function sameProposal(text: string, previous: string): boolean {
  if (text === previous) return true
  const a = parseAiProposal(text)
  const b = parseAiProposal(previous)
  return a.ok && b.ok && JSON.stringify(a.proposal) === JSON.stringify(b.proposal)
}

/** The success record alone cannot distinguish a failed task from an unselected one. */
export function proposalRetry(adapter: DataAdapter, path: string, text: string, previous?: string) {
  const file = path + '.retry'
  const revision = digest(text)
  const resumed = previous !== undefined && sameProposal(text, previous)
  const original = resumed && previous !== text ? digest(previous) : revision
  const token = (item: string, source = revision) => digest(JSON.stringify([source, item]))
  const task = (name: string) => token('task:' + name)

  return {
    resumed,
    async read() {
      if (!await adapter.exists(file)) return null
      const failed = new Set((await adapter.read(file)).split('\n'))
      const matches = (item: string) => failed.has(token(item)) || (original !== revision && failed.has(token(item, original)))
      return (kept: AiProposal) => {
        const update: AiProposalUpdate = {}
        for (const field of fields) {
          if (kept.update?.[field] && matches(field)) update[field] = kept.update[field]
        }
        const tasks = kept.tasks.filter(item => matches('task:' + item.name))
        const deferred = tasks.length !== kept.tasks.length || kept.goals.length > 0 || kept.log.length > 0 ||
          Object.keys(update).length !== Object.keys(kept.update ?? {}).length
        return { proposal: { ...kept, tasks, goals: [], log: [], update }, deferred }
      }
    },
    async save(result: AiProposalApplyResult | null, retryFields?: ProjectUpdateApproval | AiProposalUpdate, remaining?: AiProposal) {
      // A selective save can leave earlier failures untouched. Keep only those still outstanding.
      const prior = remaining && (await this.read())?.(remaining).proposal
      const failed = new Set(prior?.tasks.map(item => task(item.name)))
      for (const item of result?.failed ?? []) {
        if (item.kind === 'task') failed.add(task(item.name))
      }
      for (const field of fields) {
        if ((prior?.update?.[field] || retryFields?.[field]) && !result?.updatedFields.includes(field)) {
          failed.add(token(field))
        }
      }
      if (failed.size) await adapter.write(file, [...failed].join('\n'))
      else if (await adapter.exists(file)) await adapter.remove(file)
    },
  }
}
