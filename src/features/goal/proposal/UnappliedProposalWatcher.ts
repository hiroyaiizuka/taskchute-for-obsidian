import type { DataAdapter } from 'obsidian'
import { t } from '@/i18n'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { projectsFolderOf } from '@/features/project/instructions/ProjectInstructionsStore'
import { getGoalFolderPath } from '../GoalConfig'
import { parseAiProposal, type AiProposal } from './AiProposal'
import { logLines } from './AiProposalApplier'
import { isProposalPath, isProposalWatched, PROPOSAL_INBOX_FOLDER } from './ProposalInbox'

type InboxReader = Pick<DataAdapter, 'exists' | 'list' | 'read' | 'stat'>

interface ProposalHost {
  app: {
    vault: {
      adapter: InboxReader
      getAbstractFileByPath(path: string): unknown
    }
  }
  settings: Parameters<typeof getGoalFolderPath>[0]
  pathManager: Parameters<typeof projectsFolderOf>[0]
  _notify(message: string, timeout: number): void
}

const DAY_MS = 24 * 60 * 60 * 1000
// Allow time to read the guidance and the wrapped vault-relative path.
const NOTICE_MS = 15_000

function hasUnchangedTarget(plugin: ProposalHost, target: AiProposal['target'], mtime: number): boolean {
  const age = Date.now() - mtime
  if (!Number.isFinite(age) || age < 0 || age > DAY_MS) return false
  const folder = target.kind === 'goal' ? getGoalFolderPath(plugin.settings) : projectsFolderOf(plugin.pathManager)
  if (!folder) return false
  const matches = listFilesInFolder(plugin.app, folder, { markdownOnly: true })
    .filter(file => file.basename === target.name)
  return matches.length === 1 && matches[0].stat.mtime > 0 && matches[0].stat.mtime <= mtime
}

// The keys saved by proposalRevisions in sessions that persist a written record.
// Updates are replacements and have no record key.
function fullyWritten(proposal: AiProposal, text: string): boolean {
  const record: unknown = JSON.parse(text)
  if (proposal.update || !Array.isArray(record) || !record.every(key => typeof key === 'string')) return false
  const keys = new Set(record)
  return proposal.tasks.every(task => keys.has('task:' + task.name.trim().toLowerCase()))
    && proposal.goals.every(goal => keys.has('goal:' + goal.name.trim().toLowerCase()))
    && proposal.log.every(line => keys.has('log:' + logLines([line])))
}

/** Observe abandoned proposals only. The session watch alone owns consumption. */
export function watchUnappliedProposals(plugin: ProposalHost): () => void {
  const { adapter } = plugin.app.vault
  // Compare exact contents: a rewrite may preserve both size and mtime.
  const notified = new Map<string, string>()
  let stopped = false
  let busy = false

  async function inspect(path: string): Promise<void> {
    const skip = () => stopped || isProposalWatched(adapter, path)
    if (skip()) return
    const text = await adapter.read(path)
    if (skip() || notified.get(path) === text) return
    // Leave incomplete JSON alone and try again on the next tick.
    const parsed = parseAiProposal(text)
    if (!parsed.ok) return
    const proposal = parsed.proposal
    if (!proposal.update && proposal.tasks.length + proposal.goals.length + proposal.log.length === 0) return

    let unapplied = false
    try {
      const record = path.replace(/\.json$/u, '.written.json')
      const hasRecord = await adapter.exists(record)
      if (skip()) return
      if (hasRecord) {
        if (fullyWritten(proposal, await adapter.read(record))) return
      } else {
        const stat = await adapter.stat(path)
        if (skip() || stat?.type === 'folder') return
        unapplied = stat?.type === 'file' && hasUnchangedTarget(plugin, proposal.target, stat.mtime)
      }
    } catch {
      // An unreadable record or missing timestamp cannot prove non-application.
    }
    if (skip()) return
    const stillPresent = await adapter.exists(path)
    if (!stillPresent || skip()) return
    const key = unapplied ? 'goals.proposal.unapplied' : 'goals.proposal.uncertain'
    plugin._notify(t(key, undefined, { name: proposal.target.name, path }), NOTICE_MS)
    notified.set(path, text)
  }

  async function scan(): Promise<void> {
    if (busy || stopped) return
    busy = true
    try {
      const exists = await adapter.exists(PROPOSAL_INBOX_FOLDER)
      if (stopped) return
      if (!exists) {
        notified.clear()
        return
      }
      const { files } = await adapter.list(PROPOSAL_INBOX_FOLDER)
      const paths = new Set(files.filter(isProposalPath))
      for (const path of notified.keys()) if (!paths.has(path)) notified.delete(path)
      for (const path of paths) {
        if (stopped) return
        try {
          await inspect(path)
        } catch {
          // A file may disappear between listing and reading. Continue with the others.
        }
      }
    } catch {
      // A temporarily unavailable inbox can be retried without creating it.
    } finally {
      busy = false
    }
  }

  const timer = window.setInterval(() => void scan(), 30_000)
  void scan()
  return () => {
    stopped = true
    window.clearInterval(timer)
    notified.clear()
  }
}
