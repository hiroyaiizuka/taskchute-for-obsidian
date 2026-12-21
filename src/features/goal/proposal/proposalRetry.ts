import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex } from '@noble/hashes/utils'
import type { DataAdapter } from 'obsidian'
import type { AiProposal, AiProposalUpdate } from './AiProposal'
import type { AiProposalApplyResult } from './AiProposalApplier'
import type { ProjectUpdateApproval } from './ProjectUpdateConfirmModal'

const fields = ['content', 'instructions'] as const
const digest = (text: string) => bytesToHex(sha256(text))

/** The success record alone cannot distinguish a failed task from an unselected one. */
export function proposalRetry(adapter: DataAdapter, path: string, text: string) {
  const file = path + '.retry'
  const revision = digest(text)
  const token = (item: string) => digest(JSON.stringify([revision, item]))
  const task = (name: string) => token('task:' + name)

  return {
    async read() {
      if (!await adapter.exists(file)) return null
      const failed = new Set((await adapter.read(file)).split('\n'))
      return (kept: AiProposal) => {
        const update: AiProposalUpdate = {}
        for (const field of fields) {
          if (kept.update?.[field] && failed.has(token(field))) update[field] = kept.update[field]
        }
        const tasks = kept.tasks.filter(item => failed.has(task(item.name)))
        const deferred = tasks.length !== kept.tasks.length || kept.goals.length > 0 || kept.log.length > 0 ||
          Object.keys(update).length !== Object.keys(kept.update ?? {}).length
        return { proposal: { ...kept, tasks, goals: [], log: [], update }, deferred }
      }
    },
    async save(result: AiProposalApplyResult | null, selected?: ProjectUpdateApproval, interrupted?: AiProposalUpdate) {
      const failed = (result?.failed ?? []).filter(item => item.kind === 'task').map(item => task(item.name))
      for (const field of fields) {
        if ((selected?.[field] || interrupted?.[field]) && !result?.updatedFields.includes(field)) failed.push(token(field))
      }
      if (failed.length) await adapter.write(file, failed.join('\n'))
      else if (await adapter.exists(file)) await adapter.remove(file)
    },
  }
}
