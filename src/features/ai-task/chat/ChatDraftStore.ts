import type { App } from 'obsidian'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import { AiRunSessionStateStore } from '../services/AiRunSessionStateStore'
import { AI_TASK_HOSTS, type AiTaskHost } from '../types'
import type { ChatConversation, ChatPhase } from './ChatConversation'
import { ChatThreadStore, moveOrigin, threadKey, type ChatOrigin, type ChatThread } from './ChatThreadStore'
import type { BlankChat } from './openChatTabs'

const STORAGE_KEY = 'taskchute-plus.ai-chat-drafts.v1'
type Storage = Pick<App, 'loadLocalStorage' | 'saveLocalStorage'>

/** Pass the tab itself. A new tab number is only unique within one pane. */
export interface DraftTab {
  id: string
  host: AiTaskHost
  runId?: string
  sessionId?: string
  blank?: BlankChat
  local?: DraftTab['conversation']
  conversation?: Partial<Pick<ChatConversation, 'host' | 'sessionId' | 'isBlank' | 'phase' | 'onChange'>>
  record?: { id: string; host?: string; origin?: ChatOrigin; taskPath?: string; sessionId?: string }
  item?: { id: string; host?: string }
  origin?: ChatOrigin
}

interface DraftRuns {
  draftGrant?(tab: object, grant: object): object | undefined
  getChatThreads(): Pick<ChatThreadStore, 'find'> | undefined
  liveRunOf(threadId: string): DraftTab['record']
  getConversation(runId: string): DraftTab['conversation']
}

/** Keep the latest successful result for the next edit. Closing needs no write. */
export type DraftResult =
  | { status: 'invalid' | 'unavailable' | 'conflict' }
  | {
      status: 'ok'
      text: string | null
      save(text: string): DraftResult
      clear(): DraftResult
      move(tab: DraftTab, rename?: { oldPath: string; path: string }): DraftResult
    }

type Address = {
  scope: string
  threadKey?: string
  key: string
} & ({ kind: 'new' | 'thread' } | { kind: 'run'; runId: string })

function present(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function temporary(host: string, id: string): boolean {
  const n = Number(id.split(':')[2])
  return Number.isSafeInteger(n) && n > 0 && id === `new:${host}:${n}`
}

// A task may change projects. Its thread keeps the original project, even on a new run.
function resumedTask(tab: DraftTab, runs?: DraftRuns): boolean {
  const { host, sessionId, conversation, record, origin } = tab
  if (!runs || !present(sessionId) || conversation?.isBlank !== false || conversation.host !== host ||
      conversation.sessionId !== sessionId || record?.host !== host || record.sessionId !== sessionId ||
      !present(record.id) || !present(record.taskPath) || !origin) return false
  const thread = runs.getChatThreads()?.find(host, sessionId)
  return thread === origin && present(thread.id) && thread.host === host && thread.sessionId === sessionId &&
    thread.id !== record.id && runs.liveRunOf(thread.id) === record && runs.getConversation(record.id) === conversation
}

function hasTaskNotes(app: Storage): app is Storage & Pick<App, 'vault' | 'metadataCache'> {
  return 'vault' in app && 'metadataCache' in app
}

function hasRunLookup(runs: DraftRuns): runs is DraftRuns & { getRun(id: string): DraftTab['record'] } {
  return 'getRun' in runs && typeof runs.getRun === 'function'
}

function hasResumeLookup(runs: DraftRuns): runs is DraftRuns & { isResumedChat(id: string): boolean } {
  return 'isResumedChat' in runs && typeof runs.isResumedChat === 'function'
}

// Both restored tasks and conversations resumed from history lack a run origin.
function matchesTaskThread(tab: DraftTab, app: Storage, runs?: DraftRuns): boolean {
  const { host, record, origin, conversation, sessionId } = tab
  if (!record || 'origin' in record || !origin || !runs || !present(record.id) ||
      !('status' in record) || !('mode' in record) || record.mode !== 'chat' ||
      !present(sessionId) || record.sessionId !== sessionId || record.host !== host ||
      !conversation?.phase || conversation.host !== host || conversation.sessionId !== sessionId ||
      conversation.isBlank !== false || tab.item || tab.blank || tab.local) return false
  const thread = runs.getChatThreads()?.find(host, sessionId)
  if (thread !== origin || !present(thread.id) || thread.host !== host || thread.sessionId !== sessionId ||
      !hasRunLookup(runs) || runs.getRun(record.id) !== record) return false

  const live = runs.liveRunOf(thread.id)
  if (record.status === 'interrupted') {
    // When a card opened history first, selecting its interrupted row reuses that tab.
    if (live || conversation.phase.kind !== 'ended' ||
        (tab.id !== record.id && tab.id !== threadKey(host, sessionId))) return false
  } else if (record.status !== 'running' || live !== record || conversation.phase.kind === 'ended' ||
             !hasResumeLookup(runs) || !runs.isResumedChat(record.id)) return false

  const taskId = 'taskId' in record ? record.taskId : undefined
  if (record.taskPath === '') {
    // resumeAgentSession continues the original thread without starting its task.
    if ('taskId' in record || thread.id === record.id) return false
  } else {
    if (record.status !== 'interrupted' || !hasTaskNotes(app) || !present(taskId) || !present(record.taskPath)) return false
    const file = app.vault.getFileByPath(record.taskPath)
    if (!file || extractTaskIdFromFrontmatter(app.metadataCache.getFileCache(file)?.frontmatter) !== taskId) return false
  }
  const saved = new AiRunSessionStateStore(app).load().find(entry => entry.record.id === record.id)?.record
  if (!saved || saved.status !== record.status || saved.mode !== 'chat' || saved.host !== host ||
      saved.sessionId !== sessionId || saved.taskId !== taskId || saved.taskPath !== record.taskPath) return false
  const kept = new ChatThreadStore(app).find(host, sessionId)
  // getConversation can create a replay. Consult it only for the displayed run after all other checks.
  return kept?.id === thread.id && kept.task === thread.task && kept.project === thread.project &&
    kept.bot === thread.bot && runs.getConversation(record.id) === conversation
}

function address(tab: DraftTab, app: Storage, owner?: string, runs?: DraftRuns, keyOrigin = tab.origin): Address | undefined {
  const { host, runId, origin, conversation, record } = tab
  // Restored tabs acquire their origin (including an explicit {}) in ChatView.tabOf.
  if (origin === undefined && (tab.record || tab.item)) return
  if (record && runId === undefined) {
    // blankTab gives the local composer a placeholder record until finishInput.
    if (!present(tab.id) || !temporary(host, tab.id) || record.id !== tab.id || record.host !== host ||
        !record.origin || record.taskPath !== '' || record.sessionId !== undefined ||
        !tab.local || tab.local !== conversation || conversation.host !== host || conversation.sessionId !== undefined ||
        tab.sessionId !== undefined || tab.item) return
  } else if (record && record.id !== runId) return
  const source = record?.origin
  // An incomplete tab origin must not bypass the task checks on a history run.
  if (runId !== undefined && !present(origin?.task) &&
      present(runs?.getChatThreads()?.find(host, conversation?.sessionId ?? tab.sessionId)?.task)) return
  if (present(record?.taskPath) || (runId !== undefined && present(origin?.task))) {
    // chatOriginOf omits project for an unassigned task, but always supplies the task.
    if (!record || !present(origin?.task) || ('project' in origin && !present(origin.project))) return
    if (record.taskPath !== '' && record.taskPath !== origin.task) return
    if (record.taskPath === '' || !source || ('status' in record && record.status === 'interrupted')) {
      if (owner !== undefined || origin.bot !== undefined || !matchesTaskThread(tab, app, runs)) return
    } else if (source.task !== record.taskPath || ('project' in source && !present(source.project))) return
  }
  if (source && source.bot !== origin?.bot) return
  if (source && source.project !== origin?.project && !resumedTask(tab, runs)) return
  if ([conversation, tab.record, tab.item].some(part => part?.host !== undefined && part.host !== host)) return
  if (tab.blank?.project !== undefined && tab.blank.project !== origin?.project) return
  if (tab.blank?.bot !== undefined && tab.blank.bot !== origin?.bot) return
  // Before the first prompt a reconnect replaces the session and stop forgets it.
  const blank = conversation?.isBlank ?? (tab.blank !== undefined)
  const session = blank ? undefined : conversation?.sessionId ?? tab.sessionId
  if (tab.item && tab.item.id !== session) return
  // Either pane can retain a provisional session ID when the live conversation detaches.
  if (!conversation && !tab.item && runId !== undefined && session !== undefined) return
  const parts = [owner, keyOrigin?.project, keyOrigin?.bot]
  if (!AI_TASK_HOSTS.includes(host) || parts.some(part => part !== undefined && !present(part))) return
  const scope = JSON.stringify([...parts, host])
  const key = (id: string) => JSON.stringify([...parts, host, id])
  if (session !== undefined) {
    if (!present(session) || (tab.sessionId !== undefined && tab.sessionId !== session)) return
    return { scope, key: key(threadKey(host, session)), kind: 'thread' }
  }
  if (runId !== undefined) {
    if (!present(runId)) return
    return { scope, key: key('run:' + runId), kind: 'run', runId }
  }
  if (present(tab.id) && temporary(host, tab.id)) return { scope, key: key(tab.id), kind: 'new' }
}

function validKey(key: string): boolean {
  let parts: unknown
  try {
    parts = JSON.parse(key)
  } catch {
    return false
  }
  if (!Array.isArray(parts) || parts.length !== 5 || JSON.stringify(parts) !== key ||
      parts.some(part => part !== null && !present(part))) return false
  const host = AI_TASK_HOSTS.find(name => name === parts[3])
  const id: unknown = parts[4]
  if (!host || !present(id)) return false
  const prefix = threadKey(host, '')
  return temporary(host, id) || (id.startsWith('run:') && present(id.slice(4))) ||
    (id.startsWith(prefix) && present(id.slice(prefix.length)))
}

/** Reject the whole write if it would replace a value we don't understand. */
function read(app: Storage): Map<string, string> | undefined {
  const value: unknown = app.loadLocalStorage(STORAGE_KEY)
  if (value === null || value === undefined) return new Map()
  if (Object.prototype.toString.call(value) !== '[object Object]' || typeof value !== 'object') return
  const drafts = new Map<string, string>()
  for (const [key, text] of Object.entries(value)) {
    if (!validKey(key) || typeof text !== 'string' || !text) return
    drafts.set(key, text)
  }
  return drafts
}

// Only the manager can bind an issued continuation to this selection.
// A thread-only draft does not identify its writer and cannot be adopted.
const continued = new WeakMap<object, { key: string; threadKey: string; saved?: string }>()
const writers = new WeakSet<object>()

function continuationKey(thread: ChatThread, id: string): string {
  return JSON.stringify([null, thread.project, null, thread.host, id])
}

// The manager has already verified the selected thread and the resumed run.
// Reading occupancy must not open an editor or consume either selection.
export function recoveryDraftSlotsEmpty(app: Storage, thread: ChatThread, runId: string): boolean {
  if (busy.has(app) || thread.bot || thread.goal || !present(thread.id) || !present(thread.sessionId) || !present(runId)) return false
  try {
    const drafts = read(app)
    return !!drafts && [threadKey(thread.host, thread.sessionId), 'run:' + thread.id, 'run:' + runId].every(id => {
      const key = continuationKey(thread, id)
      return validKey(key) && !drafts.has(key)
    })
  } catch {
    return false
  }
}

export function continuedDraftVersion(thread: ChatThread, runId: string, restored?: Storage): object | undefined {
  const slot = continuationKey(thread, 'run:' + runId)
  const original = continuationKey(thread, threadKey(thread.host, thread.sessionId))
  const version = {}
  try {
    const drafts = restored ? read(restored) : undefined
    const saved = drafts?.get(slot)
    if (restored && (!saved || drafts?.has(original))) return
    continued.set(version, { key: slot, threadKey: original, saved })
    return version
  } catch {
    return
  }
}

// All views of this vault edit the same key. Neither tabs nor edit generations go to disk.
type Revision = WeakMap<DraftTab, { text: string | null; rejected?: () => boolean }>
const edits = new WeakMap<Storage, Map<string, Revision>>()
const busy = new WeakSet<Storage>()

// One selection opens one editor, even if another view constructs a new store.
const opened = new WeakSet<object>()

// One refusal can go through several sign-in screens. A new attempt ends that right.
const pendingPrompts = new WeakSet<ChatPhase>()

function watchPrompt(tab: DraftTab) {
  const { conversation, runId, sessionId } = tab
  const phase = conversation?.phase
  if (phase?.kind !== 'working' || !conversation?.onChange || conversation.isBlank !== false ||
      conversation.host !== tab.host || !present(runId) || tab.id !== runId ||
      !present(sessionId) || conversation.sessionId !== sessionId) return
  if (!pendingPrompts.has(phase)) {
    pendingPrompts.add(phase)
    const stop = conversation.onChange(() => {
      if (conversation.phase === phase || conversation.phase?.kind === 'signIn') return
      stop()
      pendingPrompts.delete(phase)
    })
  }
  return () => {
    const now = conversation.phase
    return tab.conversation === conversation && tab.id === runId && tab.runId === runId &&
      tab.sessionId === sessionId && conversation.sessionId === sessionId && conversation.isBlank === true &&
      now?.kind === 'signIn' && pendingPrompts.has(phase)
  }
}

export class ChatDraftStore {
  private readonly current: Map<string, Revision>

  /** Without a Bot owner, this is the right sidebar. */
  constructor(private readonly app: Storage, private readonly owner?: string, private readonly runs?: DraftRuns) {
    this.current = edits.get(app) ?? new Map<string, Revision>()
    edits.set(app, this.current)
  }

  open(tab: DraftTab, grant?: object): DraftResult {
    return this.access(() => {
      if (!grant || typeof grant !== 'object' || opened.has(grant)) return { status: 'invalid' }
      const version = this.runs?.draftGrant?.(tab, grant)
      if (!version || typeof version !== 'object' || opened.has(version)) return { status: 'invalid' }
      let expired = false
      const owns = () => {
        if (expired) return false
        try {
          if (this.runs?.draftGrant?.(tab, grant) === version) return true
        } catch {
          // An unavailable controller cannot confirm the current screen.
        }
        expired = true
        return false
      }
      let at = address(tab, this.app, this.owner, this.runs)
      if (!at || !owns()) return { status: 'invalid' }
      const drafts = read(this.app)
      if (!drafts) return { status: 'invalid' }
      const binding = continued.get(version)
      if (binding) {
        const existing = drafts.get(binding.key)
        if (!tab.record || at.kind !== 'thread' || binding.threadKey !== at.key || drafts.has(at.key) ||
            (binding.saved ? existing !== binding.saved : existing && !writers.has(tab.record))) return { status: 'invalid' }
        at = { ...at, key: binding.key, threadKey: at.key }
      }
      const text = drafts.get(at.key) ?? null
      // Opening an empty slot cannot prove ownership of a later write by another window.
      const previous = this.current.get(at.key)?.get(tab)
      if (at.kind === 'new' && text !== null && previous?.text !== text) return { status: 'conflict' }
      if (!owns()) return { status: 'conflict' }
      opened.add(grant)
      opened.add(version)
      return this.edit(tab, at, text, owns, previous?.text === text ? previous.rejected : undefined)
    })
  }

  private edit(tab: DraftTab, at: Address, text: string | null, owns: () => boolean, rejected?: () => boolean): DraftResult {
    const { runId, conversation, record } = tab
    const origin = { project: tab.origin?.project, bot: tab.origin?.bot }
    const revision: Revision = new WeakMap([[tab, { text, rejected }]])
    this.current.set(at.key, revision)
    const current = () => this.current.get(at.key) === revision && owns()
    const update = (body: string | null, to: Address, via?: string): DraftResult => this.access(() => {
      if (at.kind === 'thread' && (tab.runId !== runId || tab.conversation !== conversation || tab.record !== record)) return { status: 'conflict' }
      if (!current() ||
          address(tab, this.app, this.owner, this.runs)?.key !== (to.threadKey ?? to.key)) return { status: 'conflict' }
      const drafts = read(this.app)
      if (!drafts) return { status: 'invalid' }
      if (at.threadKey && drafts.has(at.threadKey)) return { status: 'conflict' }
      if ((drafts.get(at.key) ?? null) !== text) return { status: 'conflict' }
      if ((at.key !== to.key && drafts.has(to.key)) || (via && drafts.has(via))) return { status: 'conflict' }
      drafts.delete(at.key)
      if (body !== null) drafts.set(to.key, body)
      if (!current()) return { status: 'conflict' }
      this.app.saveLocalStorage(STORAGE_KEY, drafts.size ? Object.fromEntries(drafts) : null)
      const saved = read(this.app)
      if (!saved || saved.size !== drafts.size || [...drafts].some(([key, value]) => saved.get(key) !== value)) {
        return { status: 'unavailable' }
      }
      if (at.threadKey && record) writers.add(record)
      this.current.delete(at.key)
      if (via) this.current.delete(via)
      if (!owns()) return { status: 'conflict' }
      return this.edit(tab, to, body, owns, body !== null && to.kind === 'thread' ? watchPrompt(tab) : undefined)
    })
    return {
      status: 'ok',
      get text() { return current() ? text : null },
      save: body => typeof body === 'string' ? update(body === '' ? null : body, at) : { status: 'invalid' },
      clear: () => update(null, at),
      move: (next, rename) => {
        if (at.threadKey || next !== tab || !current()) return { status: 'conflict' }
        const to = address(next, this.app, this.owner, this.runs)
        if (!to) return { status: 'conflict' }
        if (rename) {
          const { oldPath, path } = rename
          const moved = { ...origin }
          if (!present(oldPath) || !present(path) || oldPath === path ||
              !moveOrigin(moved, oldPath, path) || moved.project !== next.origin?.project ||
              moved.bot !== next.origin?.bot || address(next, this.app, this.owner, this.runs, origin)?.key !== at.key) {
            return { status: 'conflict' }
          }
          return update(text, to)
        }
        if (at.scope !== to.scope) return { status: 'conflict' }
        if (to.kind === 'run' && rejected?.()) return update(text, to)
        // finishInput can assign both IDs before the next edit. Check the run in the same write.
        if (at.kind === 'new' && to.kind === 'thread' && next.runId === next.id &&
            next.conversation?.isBlank === false && next.conversation.sessionId === next.sessionId) {
          const run = address({ ...next, sessionId: undefined, conversation: undefined }, this.app, this.owner)
          if (run?.kind === 'run') return update(text, to, run.key)
        }
        const start = at.kind === 'new' && to.kind === 'run'
        const resume = at.kind === 'run' && to.kind === 'thread' && next.runId === at.runId
        return start || resume ? update(text, to) : { status: 'conflict' }
      },
    }
  }

  private access(action: () => DraftResult): DraftResult {
    if (busy.has(this.app)) return { status: 'conflict' }
    busy.add(this.app)
    try {
      return action()
    } catch {
      return { status: 'unavailable' }
    } finally {
      busy.delete(this.app)
    }
  }
}
