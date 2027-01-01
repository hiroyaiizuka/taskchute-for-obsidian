import type { App } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import { ConversationStore } from '@/features/ai-task/chat/ConversationStore'

const key = 'taskchute-plus.project-chat-ids'
export interface Link { path: string; subjectId: string; id: string; host: 'claude' | 'codex'; sessionId?: string; deleted?: true }

const pending = new WeakMap<App['vault'], Link[]>()
type Rename = { from: string; to: string }
const lastRenames = new WeakMap<App['vault'], Map<string, Rename>>()

function merge(all: Link[], changes: Link[]) {
  const ids = new Set(changes.map(item => item.id))
  return [...all.filter(item => !ids.has(item.id)), ...changes.map(item => ({ ...item }))]
}

export function links(app: App): Link[] {
  const stored: unknown = app.loadLocalStorage(key) ?? []
  if (!Array.isArray(stored)) throw new Error('Unreadable project chat index')
  const changes = pending.get(app.vault)
  return changes ? merge(stored as Link[], changes) : stored as Link[]
}

function write(app: App, all: Link[]) {
  app.saveLocalStorage(key, all)
  const changes = pending.get(app.vault)
  if (!changes) return
  pending.delete(app.vault)
  try {
    if (JSON.stringify(links(app)) !== JSON.stringify(all)) throw new Error('Project chat index was not saved')
  } catch (error) {
    pending.set(app.vault, changes)
    throw error
  }
}

function unindexed(app: App, all: Link[]) {
  const probe = new ConversationStore(app.vault, app, () => undefined, () => true)
  const indexed = new Set(all.map(item => item.id))
  const found: Link[] = []
  for (const id of probe.list() ?? []) {
    if (indexed.has(id)) continue
    const result = probe.open(id)
    if (!('view' in result)) continue
    const { path, role, host, subjectId } = result.view.target
    if (role === 'coordinator' && (host === 'claude' || host === 'codex') && !all.some(item => item.path === path)) {
      found.push({ path, host, subjectId, id })
    }
  }
  probe.close()
  return found
}

export function moveConversation(app: App, from: string, to?: string, manager?: TaskChutePluginLike['aiTaskManager']) {
  const all = links(app)
  const known = all.concat(unindexed(app, all))
  const matches = (link: Link, path: string) => link.path === path || link.path.startsWith(path + '/')
  const moved = known.filter(link => (to || !link.deleted) && matches(link, from))
  const history = lastRenames.get(app.vault) ?? new Map<string, Rename>()
  const displaced = known.filter(link => {
    if (!to || link.deleted || !matches(link, to) || moved.includes(link)) return false
    const previous = history.get(link.id)
    const source = from + link.path.slice(to.length)
    return previous?.from !== source || previous.to !== link.path || moved.some(item => item.path === source)
  })
  if (!moved.length && !displaced.length) return
  lastRenames.set(app.vault, history)
  for (const link of displaced) link.deleted = true
  for (const link of moved) {
    if (to) {
      const path = to + link.path.slice(from.length)
      history.set(link.id, { from: link.path, to: path })
      link.path = path
    } else {
      link.deleted = true
      const run = manager?.getRun(link.id)
      if (run?.origin?.role !== 'coordinator' || run.origin.project !== link.path || run.host !== link.host) continue
      manager?.stopRun(link.id)
    }
  }
  const changes = [...displaced, ...moved]
  for (const link of changes) if (link.deleted) history.delete(link.id)
  pending.set(app.vault, merge(pending.get(app.vault) ?? [], changes))
  write(app, merge(all, changes))
}

export function projectLinks(app: App, path: string) {
  const lookup = (project = path) => links(app).find(item => !item.deleted && item.path === project)
  const previous = () => links(app).filter(item => item.deleted && item.path === path).reverse()
  function save(next: Link, before?: Link, archive = false) {
    try {
      const all = links(app)
      const active = all.find(item => !item.deleted && item.path === next.path)
      if (active?.id !== (before?.deleted ? undefined : before?.id)) return false
      if (before?.deleted && previous()[0]?.id !== before.id) return false
      if (active && archive) active.deleted = true
      write(app, [...all.filter(item => item.id !== next.id && (item.deleted || item.id !== active?.id)), next])
      return JSON.stringify(lookup(next.path)) === JSON.stringify(next)
    } catch { return false }
  }
  function choose(before: Link, fresh?: Link['host']) {
    const next = fresh ? { path, host: fresh, subjectId: crypto.randomUUID(), id: crypto.randomUUID() } : { ...before }
    delete next.deleted
    return save(next, before, !!fresh) ? next : undefined
  }
  let initial = lookup() ?? previous().at(0)
  if (!initial) {
    initial = unindexed(app, links(app)).find(item => item.path === path)
    if (initial) save(initial)
  }
  return { initial, lookup, previous, save, choose }
}
