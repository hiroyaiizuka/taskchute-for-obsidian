import { normalizePath, type DataAdapter } from 'obsidian'

/**
 * Where an AI session leaves its proposal: one JSON file per session in a
 * folder TaskChute owns. A dot folder, so Obsidian does not list or index it;
 * the plugin reads it through the adapter and removes it once read.
 */
export const PROPOSAL_INBOX_FOLDER = '.taskchute/inbox'

/** A new inbox file path (vault-relative) for one session. */
export function newProposalPath(now: number = Date.now(), random: () => number = Math.random): string {
  const suffix = Math.floor(random() * 0x100000)
    .toString(16)
    .padStart(5, '0')
  return normalizePath(`${PROPOSAL_INBOX_FOLDER}/proposal-${now}-${suffix}.json`)
}

type InboxAdapter = Pick<DataAdapter, 'exists' | 'read' | 'remove' | 'mkdir'>

export async function ensureProposalInbox(adapter: InboxAdapter): Promise<void> {
  if (!(await adapter.exists(PROPOSAL_INBOX_FOLDER))) await adapter.mkdir(PROPOSAL_INBOX_FOLDER)
}

export interface ProposalWatchOptions {
  adapter: InboxAdapter
  /** The inbox file (vault-relative) the session was told to write. */
  path: string
  /** False once the session has ended; the watch then looks one last time and stops. */
  isAlive: () => boolean
  /** Gets the file's text each time the AI writes it (it may write a revised one). */
  onProposal: (text: string) => void
  intervalMs?: number
}

/**
 * Looks for the session's proposal file while the session runs. Each time it
 * appears it is read, removed and handed over, so a revised proposal is seen
 * too. Returns a function that stops the watch.
 */
export function watchProposal(options: ProposalWatchOptions): () => void {
  const { adapter, path, isAlive, onProposal } = options
  let stopped = false
  let busy = false
  const check = async () => {
    if (stopped || busy) return
    busy = true
    const alive = isAlive()
    try {
      if (await adapter.exists(path)) {
        const text = await adapter.read(path)
        await adapter.remove(path)
        if (!stopped) onProposal(text)
      }
    } catch (error) {
      console.warn('[Goals] Could not read the AI proposal', error)
    } finally {
      busy = false
    }
    if (!alive) stop()
  }
  const timer = window.setInterval(() => void check(), options.intervalMs ?? 1500)
  const stop = () => {
    stopped = true
    window.clearInterval(timer)
  }
  return stop
}
