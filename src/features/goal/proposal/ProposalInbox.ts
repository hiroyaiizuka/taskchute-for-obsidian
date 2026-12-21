import { normalizePath, type DataAdapter } from 'obsidian'

/**
 * Where an AI session leaves its proposal: one JSON file per session in a
 * folder TaskChute owns. A dot folder, so Obsidian does not list or index it;
 * the plugin reads it through the adapter and removes it once read.
 */
export const PROPOSAL_INBOX_FOLDER = '.taskchute/inbox'

/**
 * A new inbox file path (vault-relative) for one session. A session that is
 * a task names its taskId in it (LEV-607): the conversation is told this
 * path, so the conversation itself tells which task it belongs to.
 */
export function newProposalPath(now: number = Date.now(), random: () => number = Math.random, taskId?: string): string {
  const suffix = Math.floor(random() * 0x100000)
    .toString(16)
    .padStart(5, '0')
  const task = taskId ? `${taskId}-` : ''
  return normalizePath(`${PROPOSAL_INBOX_FOLDER}/proposal-${task}${now}-${suffix}.json`)
}

const TASK_PROPOSAL_NAME = /proposal-(tc-task-[0-9A-Za-z-]+?)-(\d+)-([0-9a-f]{5})\.json/

/**
 * The task a session's conversation belongs to, and the inbox file it was
 * told to write, from the proposal path in its text; null when it names none
 * (not a session, or one from before LEV-607). The folder it ran in plays no
 * part: only the file's name is read.
 */
export function findSessionProposal(conversation: string): { taskId: string; proposalPath: string } | null {
  const match = conversation.match(TASK_PROPOSAL_NAME)
  if (!match) return null
  return { taskId: match[1], proposalPath: normalizePath(`${PROPOSAL_INBOX_FOLDER}/${match[0]}`) }
}

/**
 * Beside a session's proposal file, what has been written from it (LEV-607).
 * Kept in a file, not only in memory, so a conversation reopened after
 * Obsidian restarts does not write again what its earlier run wrote. Not a
 * proposal file: the watch never reads it as one.
 */
export function writtenRecordPath(proposalPath: string): string {
  return proposalPath.replace(/\.json$/u, '.written.json')
}

type RecordAdapter = Pick<DataAdapter, 'exists' | 'read'> & Partial<Pick<DataAdapter, 'write'>>

/** What the record beside `proposalPath` holds; empty when there is none or it cannot be read. */
export async function readWrittenRecord(adapter: RecordAdapter, proposalPath: string): Promise<string[]> {
  const path = writtenRecordPath(proposalPath)
  try {
    if (!(await adapter.exists(path))) return []
    const parsed: unknown = JSON.parse(await adapter.read(path))
    return Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === 'string') : []
  } catch (error) {
    console.warn('[Goals] Could not read what the proposal already wrote', path, error)
    return []
  }
}

export async function saveWrittenRecord(adapter: RecordAdapter, proposalPath: string, keys: readonly string[]): Promise<void> {
  if (typeof adapter.write !== 'function') return
  const path = writtenRecordPath(proposalPath)
  try {
    await adapter.write(path, JSON.stringify(keys))
  } catch (error) {
    console.warn('[Goals] Could not record what the proposal wrote', path, error)
  }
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
  const stop = () => {
    stopped = true
    window.clearInterval(timer)
  }
  return stop
}
