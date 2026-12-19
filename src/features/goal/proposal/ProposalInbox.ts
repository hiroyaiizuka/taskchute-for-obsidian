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

/** Whether `text` is complete JSON (a file the AI is still writing is not). */
function isCompleteJson(text: string): boolean {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

/**
 * Looks for the session's proposal file while the session runs. Each time it
 * appears as complete JSON it is read, removed and handed over, so a revised
 * proposal is seen too. A half-written file is left for the next look, unless
 * the session has ended. Returns a function that stops the watch.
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
        if (alive && !isCompleteJson(text)) return
        // Stopped while reading: keep the file, since nobody will get it now.
        if (stopped) return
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
  const paths = activeWatches.get(adapter) ?? new Map<string, number>()
  activeWatches.set(adapter, paths)
  paths.set(path, (paths.get(path) ?? 0) + 1)
  const stop = () => {
    if (stopped) return
    stopped = true
    window.clearInterval(timer)
    const remaining = (paths.get(path) ?? 1) - 1
    if (remaining) paths.set(path, remaining)
    else paths.delete(path)
  }
  return stop
}

const activeWatches = new WeakMap<object, Map<string, number>>()

export function isProposalWatched(adapter: object, path: string): boolean {
  return activeWatches.get(adapter)?.has(path) ?? false
}

export function isProposalPath(path: string): boolean {
  const prefix = PROPOSAL_INBOX_FOLDER + '/'
  return path.startsWith(prefix) && /^proposal-(?:tc-task-[0-9A-Za-z-]+-)?\d+-[0-9a-f]{5}\.json$/u.test(path.slice(prefix.length))
}
