import { normalizePath, type DataAdapter } from 'obsidian'

/**
 * Where an AI session leaves its proposal: one JSON file per session in a
 * folder TaskChute owns. A dot folder, so Obsidian does not list or index it;
 * the plugin removes it after the session handles it.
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

/** Never treat an unreadable record as permission to repeat or overwrite its writes. */
export async function readWrittenRecord(adapter: RecordAdapter, proposalPath: string): Promise<string[]> {
  const path = writtenRecordPath(proposalPath)
  if (!(await adapter.exists(path))) return []
  const parsed: unknown = JSON.parse(await adapter.read(path))
  if (!Array.isArray(parsed) || !parsed.every(key => typeof key === 'string')) throw new Error('Invalid proposal record')
  return parsed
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

type InboxAdapter = Pick<DataAdapter, 'exists' | 'read' | 'remove' | 'mkdir'> & Partial<Pick<DataAdapter, 'stat'>>

export async function ensureProposalInbox(adapter: InboxAdapter): Promise<void> {
  if (!(await adapter.exists(PROPOSAL_INBOX_FOLDER))) await adapter.mkdir(PROPOSAL_INBOX_FOLDER)
}

export interface ProposalWatchOptions {
  adapter: InboxAdapter
  /** The inbox file (vault-relative) the session was told to write. */
  path: string
  /** False once the session has ended; the watch then looks one last time and stops. */
  isAlive: () => boolean
  /** Call consume after handling this revision. Interrupted reviews leave it in the inbox. */
  onProposal: (text: string, consume: () => Promise<void>, retry: boolean) => void
  canRetry?: () => boolean
  /** An unfinished proposal already present when the conversation resumes. */
  previous?: string
  previousMtime?: number
  beforeTake?: () => Promise<void>
  /** False when others may handle what this watch has left alone. */
  exclusive?: boolean
  onStop?: (previous?: string, previousMtime?: number) => void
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
 * Deliver each revision once, even while a confirmation is open. A half-written
 * file waits for the next poll unless the session has ended.
 */
export function watchProposal(options: ProposalWatchOptions): () => void {
  const { adapter, path, isAlive, onProposal, exclusive = true } = options
  let stopped = false
  let previous = options.previous
  let previousMtime = options.previousMtime
  let busy = false
  const check = async () => {
    if (stopped || busy) return
    busy = true
    const alive = isAlive()
    try {
      if (await adapter.exists(path)) {
        const text = await adapter.read(path)
        const mtime = (await adapter.stat?.(path))?.mtime
        const retry = text === previous && previousMtime !== undefined && mtime !== undefined &&
          mtime !== previousMtime && options.canRetry?.() === true
        if (text === previous && !retry) {
          previousMtime = mtime
          if (!alive) stop()
          return
        }
        if (alive && !isCompleteJson(text)) return
        if (options.beforeTake) await options.beforeTake()
        if (stopped) return
        previous = text
        previousMtime = mtime
        onProposal(text, async () => {
          if (previous !== text || await adapter.read(path) !== text) return
          await adapter.remove(path)
          previous = undefined
        }, retry)
      } else previous = undefined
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
  if (exclusive) paths.set(path, (paths.get(path) ?? 0) + 1)
  const stop = () => {
    if (stopped) return
    stopped = true
    window.clearInterval(timer)
    if (exclusive) {
      const remaining = (paths.get(path) ?? 1) - 1
      if (remaining) paths.set(path, remaining)
      else paths.delete(path)
    }
    options.onStop?.(previous, previousMtime)
  }
  return stop
}

// A new plugin bundle must see the old one's claims until its last record write finishes.
interface InboxClaims {
  activeWatches: WeakMap<object, Map<string, number>>
  sessions: WeakMap<object, Map<string, number>>
  reviews: WeakMap<object, Map<string, () => boolean>>
}
const claimsKey = Symbol.for('taskchute-plus.proposalClaims')
const host = window as Window & { [claimsKey]?: InboxClaims }
const { activeWatches, sessions, reviews } = host[claimsKey] ??= {
  activeWatches: new WeakMap<object, Map<string, number>>(),
  sessions: new WeakMap<object, Map<string, number>>(),
  reviews: new WeakMap<object, Map<string, () => boolean>>(),
}

export function hasProposalReview(adapter: object, path: string): boolean {
  return reviews.get(adapter)?.has(path) ?? false
}

export function registerReview(adapter: object, path: string, dismiss: () => boolean): () => void {
  const entries = reviews.get(adapter) ?? new Map<string, () => boolean>()
  reviews.set(adapter, entries)
  const review = () => dismiss()
  entries.set(path, review)
  return () => {
    if (entries.get(path) === review) entries.delete(path)
  }
}

/** What the person was last told is waiting, by path. A conversation taking it over makes that news again. */
export const offeredProposals = new WeakMap<object, Map<string, string>>()

export function claimSession(adapter: object, path: string): (() => void) | null {
  if (reviews.get(adapter)?.get(path)?.() === false) return null
  offeredProposals.get(adapter)?.delete(path)
  const paths = sessions.get(adapter) ?? new Map<string, number>()
  sessions.set(adapter, paths)
  paths.set(path, (paths.get(path) ?? 0) + 1)
  return () => {
    const remaining = (paths.get(path) ?? 1) - 1
    if (remaining) paths.set(path, remaining)
    else paths.delete(path)
  }
}

export function sessionOwnsProposal(adapter: object, path: string): boolean {
  return sessions.get(adapter)?.has(path) ?? false
}

export function isProposalWatched(adapter: object, path: string): boolean {
  return sessionOwnsProposal(adapter, path) || activeWatches.get(adapter)?.has(path) === true
}

export function isProposalPath(path: string): boolean {
  const prefix = PROPOSAL_INBOX_FOLDER + '/'
  return path.startsWith(prefix) && /^proposal-(?:tc-task-[0-9A-Za-z-]+-)?\d+-[0-9a-f]{5}\.json$/u.test(path.slice(prefix.length))
}
