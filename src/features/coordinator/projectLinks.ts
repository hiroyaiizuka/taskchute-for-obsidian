import type { App } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'

const key = 'taskchute-plus.project-chat-ids'
export interface Link { path: string; subjectId: string; id: string; host: 'claude' | 'codex'; sessionId?: string; deleted?: true }

export function links(app: App): Link[] {
  const stored: unknown = app.loadLocalStorage(key)
  if (stored == null) return []
  if (!Array.isArray(stored)) throw new Error('Unreadable project chat index')
  return stored as Link[]
}

export function moveConversation(app: App, from: string, to?: string, manager?: TaskChutePluginLike['aiTaskManager']) {
  const all = links(app)
  const moved = all.filter(link => !link.deleted && (link.path === from || link.path.startsWith(from + '/')))
  for (const link of moved) {
    if (to) link.path = to + link.path.slice(from.length)
    else {
      link.deleted = true
      const run = manager?.getRun(link.id)
      if (run?.origin?.role !== 'coordinator' || run.origin.project !== link.path || run.host !== link.host) continue
      const chat = manager?.getConversation(link.id)
      chat?.stopReply()
      chat?.end()
    }
  }
  if (moved.length) app.saveLocalStorage(key, [...all.filter(item => !moved.includes(item)), ...moved])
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
      app.saveLocalStorage(key, [...all.filter(item => item.id !== next.id && (item.deleted || item.id !== active?.id)), next])
      return JSON.stringify(lookup(next.path)) === JSON.stringify(next)
    } catch { return false }
  }
  function choose(before: Link, fresh: boolean) {
    const next = fresh ? { path, host: before.host, subjectId: crypto.randomUUID(), id: crypto.randomUUID() } : { ...before }
    delete next.deleted
    return save(next, before, fresh) ? next : undefined
  }
  return { lookup, previous, save, choose }
}
