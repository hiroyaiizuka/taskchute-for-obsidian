import type { TAbstractFile } from 'obsidian'
import { isAiTaskFeatureAvailable } from '@/features/ai-task/availability'
import { chatsToShow } from '@/features/ai-task/chat/chatsToShow'
import { threadKey, type ChatThread } from '@/features/ai-task/chat/ChatThreadStore'
import type { ChatItem } from '@/features/ai-task/chat/ChatTranscript'
import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { ACTIVE_STATUSES } from '@/features/ai-task/services/taskRunOwner'
import type { TaskChutePluginLike } from '@/types'
import { THREAD_GROUPS } from './projectThreads'
import { bindActions, type ThreadAction, type ThreadActionResult } from './threadActions'
import { ThreadListStore, type ThreadList, type ThreadRow } from './threadList'
import { lastReply, threadSources, type ThreadInput, type ThreadRun, type ThreadSource } from './threadSources'

// A sign-in may leave two sessions for one chat. Only a matching run can choose between them.
function sessions(manager: AiTaskManager, threads: ChatThread[]): ThreadInput['local'] {
  const groups = new Map<string, ChatThread[]>()
  for (const thread of threads) {
    const rows = groups.get(thread.id) ?? []
    rows.push(thread)
    groups.set(thread.id, rows)
  }
  return [...groups.values()].flatMap((rows): ThreadInput['local'] => {
    const first = rows[0]
    if (rows.length === 1 || rows.some(t => t.host !== first.host || t.project !== first.project ||
      t.task !== first.task || t.role !== first.role || t.goal !== first.goal || t.bot !== first.bot ||
      t.startedAt !== first.startedAt)) return rows
    const matching = rows.filter(t => {
      const run = manager.liveRunOf(t.id, t.sessionId)
      return run?.host === t.host && run.sessionId === t.sessionId
    })
    if (matching.length === 1) return matching
    if (first.startedAt === undefined) return rows
    return [{ ...first, sessionId: undefined, sessions: rows.map(t => t.sessionId) }]
  })
}

function snapshot(
  plugin: TaskChutePluginLike, project: string, manager: AiTaskManager, previous?: ReadonlySet<ThreadRun['record']>,
): ThreadInput {
  const threads = manager.getChatThreads()
  const local = sessions(manager, threads?.list() ?? [])
  const runs: ThreadRun[] = []
  const records = manager.getRuns()
  for (const record of records) {
    const { id, host, sessionId, origin } = record
    const thread = threads?.find(host, sessionId)
    const chatId = thread?.id ?? id
    const live = record.mode === 'chat' && (thread?.project ?? origin?.project) === project &&
      !thread?.bot && !origin?.bot && thread?.role !== 'coordinator' && origin?.role !== 'coordinator'
      ? manager.getConversation(id) : undefined
    const active = thread && manager.liveRunOf(chatId, sessionId)
    const resumed = !!live && !!thread && chatId !== id && active === record &&
      manager.isResumedFromThread(id, live, thread) &&
      !records.some(other => other !== record && other.host === host && other.sessionId === sessionId &&
        ACTIVE_STATUSES.has(other.status))
    const restored = !!live && !!thread && chatId !== id && !active && record.status === 'interrupted' &&
      manager.isResumedFromThread(id, live, thread)
    // After a stop liveRunOf is empty. Only the records already superseded at the click stay historical.
    runs.push({ chatId, record, live, resumed, restored,
      previous: active ? active !== record : !!previous?.has(record) && !ACTIVE_STATUSES.has(record.status) })
  }
  return { project, local, shared: chatsToShow(plugin), runs }
}

async function historyFor(manager: AiTaskManager, only: Set<string>, current: () => boolean) {
  const index = manager.getSessionHistory()
  if (!index || !only.size) return []
  const { history, folder } = index
  await history.refresh()
  if (!current()) return []
  const { items } = await history.page({ folder, only, limit: only.size + 1 })
  const missing = new Set(only)
  for (const item of items) missing.delete(threadKey(item.host, item.id))
  if (missing.size && current()) {
    const archived = await history.page({ folder, only: missing, archived: true, limit: missing.size + 1 })
    items.push(...archived.items)
  }
  return current() ? items : []
}

export type { ThreadAction } from './threadActions'
type Binding = {
  plugin: TaskChutePluginLike
  source: ThreadSource
  current: () => boolean
  superseded: () => boolean
  actions: ReturnType<typeof bindActions>
}
const bindings = new WeakMap<ThreadRow, Binding>()

/** A modal may outlive a list revision, but cannot transfer consent to a different turn or choice. */
export function sameThreadAction(
  plugin: TaskChutePluginLike, project: string, before: ThreadRow, after: ThreadRow,
): boolean {
  const a = bindings.get(before)
  const b = bindings.get(after)
  if (!a || !b || a.plugin !== plugin || b.plugin !== plugin || before.chat.project !== project ||
      after.chat.project !== project || a.actions.store !== b.actions.store || a.actions.shown !== b.actions.shown) return false
  try {
    return !!b.actions.current() && a.actions.unchanged()
  } catch { return false }
}

export async function applyThreadAction(
  plugin: TaskChutePluginLike, project: string, row: ThreadRow, action: ThreadAction,
): Promise<ThreadActionResult> {
  const binding = bindings.get(row)
  if (!binding || binding.plugin !== plugin || row.chat.project !== project) return 'stale'
  return binding.actions.apply(action)
}

/** Null means a newer list is taking over this same chat. Undefined means no verified history. */
export async function readThreadItems(
  plugin: TaskChutePluginLike, project: string, row: ThreadRow,
): Promise<readonly ChatItem[] | undefined | null> {
  const binding = bindings.get(row)
  const manager = plugin.aiTaskManager
  if (!manager || !binding || binding.plugin !== plugin || project !== row.chat.project) return
  const { sessionId, live } = binding.source
  const { id, host, startedAt, role, task } = row.chat
  const sameOwner = () => {
    const fresh = threadSources(snapshot(plugin, project, manager)).find(s => s.chat.id === id)
    return fresh?.chat.host === host && fresh.chat.startedAt === startedAt && fresh.chat.role === role &&
      fresh.chat.task === task && fresh.sessionId === sessionId && fresh.live === live
  }
  const staleResult = () => binding.superseded() && sameOwner() ? null : undefined
  try {
    if (!binding.current()) return staleResult()
    if (!sameOwner()) return
    if (live?.items.length) return live.items
    if (!sessionId) return
    const found = await historyFor(manager, new Set([threadKey(host, sessionId)]), binding.current).catch(() => [])
    if (!binding.current()) return staleResult()
    if (found.length !== 1 || found[0].host !== host || found[0].id !== sessionId || !sameOwner()) return
    const past = await manager.readPastChat(found[0]).catch(() => null)
    if (!binding.current()) return staleResult()
    if (past?.session.host === host && past.session.id === sessionId && sameOwner()) return past.items ?? undefined
  } catch { return }
}

export function watchProjectThreads(
  plugin: TaskChutePluginLike, project: string, onList: (list: ThreadList) => void, onError: () => void,
): () => void {
  const { app: { vault }, aiTaskManager: manager, sharedChats, pathManager } = plugin
  if (!manager || !pathManager.getAiPath || !pathManager.getAiLogsPath) {
    onError()
    return () => undefined
  }
  const paths = {
    getAiPath: pathManager.getAiPath.bind(pathManager),
    getAiLogsPath: pathManager.getAiLogsPath.bind(pathManager),
    ensureFolderExists: (path: string) => pathManager.ensureFolderExists(path),
  }
  const file = vault.getAbstractFileByPath(project)
  const available = () => plugin.app.vault === vault && plugin.pathManager === pathManager &&
    plugin.aiTaskManager === manager && plugin.sharedChats === sharedChats &&
    plugin.aiTaskLifecycleActive !== false && isAiTaskFeatureAvailable(plugin) && vault.getAbstractFileByPath(project) === file
  let input: ThreadInput
  let revision = 0
  let disposed = false
  const store = new ThreadListStore(vault, paths, () => input)
  const previews = new Map<string, string | undefined>()

  const update = async (turn: number) => {
    if (!available()) throw new Error('Project chats unavailable')
    input = snapshot(plugin, project, manager)
    const list = await store.read()
    const sources = store.sources()
    const current = () => !disposed && revision === turn && available() && store.sources() === sources
    const superseded = () => !disposed && revision !== turn && available()
    if (!list || !sources || !current()) return
    const previous = new Set(input.runs.filter(run => run.previous).map(run => run.record))
    const missing = new Map<string, string>()
    let publication = 0
    const publish = () => {
      if (!current()) return
      const shown = ++publication
      const groups = { ...list.groups }
      for (const group of THREAD_GROUPS) {
        groups[group] = list.groups[group].map(row => {
          const source = sources.get(row)
          if (!source) return row
          const { id, host, startedAt, updatedAt } = row.chat
          if (!row.summary && source.sessionId && !source.live?.items.length) {
            const session = threadKey(host, source.sessionId)
            const key = JSON.stringify([id, session, startedAt, updatedAt])
            if (!previews.has(key)) missing.set(session, key)
            const summary = previews.get(key)
            if (summary) row = Object.freeze({ ...row, summary })
          }
          const actions = bindActions(plugin, store, row, source, {
            current: () => shown === publication && current(), refresh,
            latest: () => !disposed && available() && file
              ? threadSources(snapshot(plugin, project, manager, previous)).find(s => s.chat.id === id) : undefined,
          })
          bindings.set(row, { plugin, source, current, superseded, actions })
          return row
        })
      }
      onList({ ...list, groups })
    }
    publish()
    // A slow history must not hold up questions, counts or permission requests.
    if (!missing.size || !current()) return
    const items = await historyFor(manager, new Set(missing.keys()), current).catch(() => [])
    let changed = false
    for (const [session, key] of missing) {
      if (!current()) return
      const matches = items.filter(item => threadKey(item.host, item.id) === session)
      if (matches.length !== 1) continue
      const past = await manager.readPastChat(matches[0]).catch(() => null)
      if (!current()) return
      if (!past || threadKey(past.session.host, past.session.id) !== session) continue
      const summary = lastReply(past.items ?? [])
      previews.set(key, summary)
      if (summary) changed = true
    }
    if (changed) publish()
  }

  function refresh() {
    if (disposed) return
    const turn = ++revision
    void update(turn).catch(() => {
      if (!disposed && revision === turn) onError()
    })
  }
  const affects = (path: string) => [project, 'TaskChute/AI/Items', paths.getAiPath() + '/Chats/marks', paths.getAiLogsPath()]
    .some(folder => path === folder || path.startsWith(folder + '/') || folder.startsWith(path + '/'))
  const heard = (file: TAbstractFile) => { if (affects(file.path)) refresh() }
  const refs = [vault.on('create', heard), vault.on('modify', heard), vault.on('delete', heard),
    vault.on('rename', (file, from) => { if (affects(from) || affects(file.path)) refresh() })]
  const offRuns = manager.onChange(refresh)
  const offShared = sharedChats?.onChange(refresh)
  refresh()
  return () => {
    disposed = true
    offRuns()
    offShared?.()
    for (const ref of refs) vault.offref(ref)
  }
}
