import { t } from '@/i18n'
import { includeSessionWrites, proposalStateFor } from './proposalState'
import { parseAiProposal } from './AiProposal'
import {
  hasProposalReview, offeredProposals, registerReview, sessionOwnsProposal, isProposalPath, isProposalWatched, PROPOSAL_INBOX_FOLDER,
} from './ProposalInbox'
import { InstructionsNotReplaceableError } from './proposalDiff'
import {
  choicesOf, fresh, parseRecord, resolveTarget, ReviewError, UnappliedProposalImporter, type ProposalHost,
} from './UnappliedProposalImporter'
import { UnappliedProposalModal, type ImportStatus } from './UnappliedProposalModal'

const NOTICE_MS = 15_000

export function watchUnappliedProposals(plugin: ProposalHost): () => void {
  const { adapter } = plugin.app.vault
  // Compare exact contents: a rewrite may preserve both size and mtime.
  const notified = new Map<string, string>()
  offeredProposals.set(adapter, notified)
  let stopped = false
  let busy = false

  const modals = new Map<string, UnappliedProposalModal>()

  function offer(path: string, message: string): void {
    const fragment = createFragment()
    fragment.createDiv({ cls: 'taskchute-proposal-notice', text: message })
    const button = fragment.createEl('button', { cls: 'taskchute-proposal-review', text: t('goals.proposal.review') })
    // Let the click bubble so Obsidian dismisses the notice above the modal.
    button.addEventListener('click', () => void open(path))
    plugin._notify(fragment, NOTICE_MS)
  }

  async function open(path: string): Promise<void> {
    if (stopped || hasProposalReview(adapter, path) || sessionOwnsProposal(adapter, path)) return
    const importer = new UnappliedProposalImporter(plugin, path, () => !stopped)
    let superseded = false
    const unregister = registerReview(adapter, path, () => {
      if (modals.get(path)?.dismissForSession() === false) return false
      superseded = true
      return true
    })
    const finish = (status?: ImportStatus) => {
      unregister()
      modals.delete(path)
      if (stopped || !status) return
      if (status === 'unrecorded' || status === 'discarded') notified.delete(path)
      if (status === 'done' || status === 'unrecorded' || status === 'discarded') {
        plugin._notify(t(`goals.proposal.${status === 'done' ? 'imported' : status}`), NOTICE_MS)
      } else {
        const message = status instanceof ReviewError ? status.message : t(`goals.proposal.${status}`)
        offer(path, message + '\n' + path)
      }
    }
    let preview
    try {
      if (!importer.available()) throw new ReviewError(t('goals.proposal.busy'))
      if (!(await adapter.exists(path))) throw new ReviewError(t('goals.proposal.changed'))
      preview = await importer.preview()
    } catch (error) {
      preview = error instanceof ReviewError ? error.message
        : error instanceof InstructionsNotReplaceableError ? t('goals.proposalConfirm.notReplaceable', undefined, { path: error.path })
        : t('goals.proposal.unreadable')
    }
    if (stopped || superseded) return finish()
    if (!importer.available()) preview = t('goals.proposal.busy')
    const modal = new UnappliedProposalModal(importer, preview, finish)
    modals.set(path, modal)
    modal.open()
  }

  async function inspect(path: string): Promise<void> {
    const skip = () => stopped || hasProposalReview(adapter, path) || isProposalWatched(adapter, path)
    if (skip()) return
    const text = await adapter.read(path)
    const { stopWatch, taken } = proposalStateFor(plugin.app, path)
    if (skip() || notified.get(path) === text || (stopWatch && taken !== text)) return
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
      const keys = includeSessionWrites(plugin.app, path, parseRecord(hasRecord ? await adapter.read(record) : null))
      if (choicesOf(proposal).every(item => keys.has(item.key))) return
      if (!hasRecord && !keys.size) {
        const stat = await adapter.stat(path)
        if (skip() || stat?.type === 'folder') return
        unapplied = stat?.type === 'file' && fresh(stat.mtime, resolveTarget(plugin, proposal.target))
      }
    } catch {
      // An unreadable record or missing timestamp cannot prove non-application.
    }
    if (skip()) return
    const stillPresent = await adapter.exists(path)
    if (!stillPresent || skip()) return
    const key = unapplied ? 'goals.proposal.unapplied' : 'goals.proposal.uncertain'
    offer(path, t(key, undefined, { name: proposal.target.name, path }))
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
    // Saving modals still block session takeover until finish() unregisters them.
    for (const modal of modals.values()) modal.close()
    notified.clear()
  }
}
