import type { App } from 'obsidian'
import { bootstrapPlugin } from '@/app/bootstrap'
import { ConversationStore } from '@/features/ai-task/chat/ConversationStore'
import { SharedChatStore } from '@/features/ai-task/chat/SharedChatStore'
import { ChatView } from '@/features/ai-task/ui/chat/ChatView'
import { links, moveConversation, projectLinks, type Link } from '@/features/coordinator/projectLinks'
import { VIEW_TYPE_BOT, type TaskChutePlugin } from '@/types'

jest.mock('@/app/serviceFactory', () => ({
  initializeServices: async () => ({ pathManager: { dispose: jest.fn() } }),
}))
jest.mock('@/features/license', () => ({ createLicenseManager: jest.fn() }))

const index = 'taskchute-plus.project-chat-ids'
const records = 'taskchute-plus.conversations.v1'
const link = (id: string, path: string): Link => ({ id, path, host: 'claude', subjectId: 'subject-' + id })

function device(...initial: Link[]) {
  const disk = new Map([[index, JSON.stringify(initial)]])
  const state = { fault: 'none' }
  const app = {
    vault: {},
    loadLocalStorage: (key: string): unknown => JSON.parse(disk.get(key) ?? 'null'),
    saveLocalStorage(key: string, value: unknown) {
      if (key !== index && key !== records) throw new Error('Unexpected storage key')
      if (key === index && state.fault === 'throw') throw new Error('index full')
      if (key !== index || state.fault !== 'drop') disk.set(key, JSON.stringify(value))
    },
  } as unknown as App
  return { app, state, saved: (): Link[] => JSON.parse(disk.get(index)!) }
}

const renames = [
  ['A.md', 'B.md', ''],
  ['A', 'B', '/nested/Project.md'],
]

test.each(renames)('moving %s onto %s archives a live destination whose deletion went unnoticed', (from, to, suffix) => {
  const a = link('a', from + suffix)
  const b = { ...link('b', to + suffix), sessionId: 'old' }
  const old = { ...link('old', a.path), deleted: true as const }
  const neighbor = link('other', to + '2' + suffix)
  const { app, saved } = device(a, old, b, neighbor)
  moveConversation(app, from, to)
  const moved = projectLinks(app, b.path)
  expect(moved.lookup()).toEqual({ ...a, path: b.path })
  expect(moved.previous()).toEqual([{ ...old, path: b.path }, { ...b, deleted: true }])
  expect(projectLinks(app, a.path).initial).toBeUndefined()
  expect(saved()).toContainEqual(neighbor)
  expect(saved()).toEqual(links(app))
})

test.each(renames)('moving %s without a conversation onto %s still retires the old link', (from, to, suffix) => {
  const old = link('b', to + suffix)
  const neighbor = link('other', to + '2' + suffix)
  const { app, saved } = device(old, neighbor)
  moveConversation(app, from, to)
  const moved = projectLinks(app, old.path)
  expect(moved.lookup()).toBeUndefined()
  expect(moved.previous()).toEqual([{ ...old, deleted: true }])
  expect(saved()).toEqual([neighbor, { ...old, deleted: true }])
})

test.each(renames)('moving %s without a conversation onto %s also retires an unindexed draft', (from, to, suffix) => {
  const { app, saved } = device()
  const old = link('b', to + suffix)
  const store = new ConversationStore(app.vault, app, chatId => ({
    chatId, path: old.path, host: old.host, subjectId: old.subjectId, role: 'coordinator', sessionId: null, history: 'h0',
  }), () => true)
  expect(store.reserve(old.subjectId, { text: 'old B' }, undefined, old.id).status).toBe('editable')
  store.close()
  const original = app.loadLocalStorage(records)
  expect(saved()).toEqual([])
  moveConversation(app, from, to)
  const moved = projectLinks(app, old.path)
  expect(moved.lookup()).toBeUndefined()
  expect(moved.previous()).toEqual([{ ...old, deleted: true }])
  expect(saved()).toEqual(moved.previous())
  expect(app.loadLocalStorage(records)).toEqual(original)
})

test.each(['throw', 'drop'])('pending renames and deletions survive a failed index write (%s)', fault => {
  const a = link('a', 'A.md')
  const b = link('b', 'B.md')
  const { app, state, saved } = device(a, b)
  state.fault = fault
  const move = (from: string, to?: string) => {
    expect(() => moveConversation(app, from, to)).toThrow(/index/)
  }
  move(a.path, b.path)
  expect(projectLinks(app, a.path).initial).toBeUndefined()
  expect(projectLinks(app, b.path).lookup()?.id).toBe('a')
  expect(projectLinks(app, b.path).previous()).toEqual([{ ...b, deleted: true }])
  move(b.path, 'C.md')
  move('C.md')
  const expected = [b, a].map(item => ({ ...item, path: 'C.md', deleted: true }))
  expect(links(app)).toEqual(expected)
  expect(projectLinks(app, 'C.md').lookup()).toBeUndefined()
  expect(projectLinks(app, 'C.md').initial?.id).toBe('a')
  expect(saved()).toEqual([a, b])
  const fresh = link('new', 'A.md')
  expect(projectLinks(app, a.path).save(fresh)).toBe(false)
  expect(links(app)).toEqual(expected)
  state.fault = 'none'
  expect(projectLinks(app, a.path).save(fresh)).toBe(true)
  expect(saved()).toEqual([...expected, fresh])
  expect(links(app)).toEqual(saved())
})

test('a subsequent move persists pending paths without overwriting unrelated index changes', () => {
  const a = link('a', 'A.md')
  const other = link('x', 'X.md')
  const { app, state, saved } = device(a)
  state.fault = 'throw'
  expect(() => moveConversation(app, a.path, 'B.md')).toThrow('index full')
  expect(links(device(a).app)).toEqual([a])
  state.fault = 'none'
  app.saveLocalStorage(index, [a, other])
  moveConversation(app, other.path, 'Y.md')
  expect(saved()).toEqual([{ ...a, path: 'B.md' }, { ...other, path: 'Y.md' }])
  app.saveLocalStorage(index, [a, other])
  expect(links(app)).toEqual([a, other])
})

test('an index error is logged without interrupting tab and shared chat renames or deletion', async () => {
  const { app, state } = device(link('a', 'A.md'))
  type Listener = (file: { path: string }, oldPath?: string) => void
  const listeners = new Map<string, Listener>()
  Object.assign(app.vault, { on: (event: string, fn: Listener) => listeners.set(event, fn) })
  Object.assign(app, { metadataCache: { on: jest.fn() }, workspace: { onLayoutReady: jest.fn() } })
  const registered = new Error('chat listeners registered')
  const log = jest.fn()
  const plugin = {
    app, settings: { projectCommentsEnabled: false }, pathManager: {}, _log: log,
    register: jest.fn(), registerEvent: jest.fn(), addSettingTab: jest.fn(),
    registerView(type: string) { if (type === VIEW_TYPE_BOT) throw registered },
  } as unknown as TaskChutePlugin
  await expect(bootstrapPlugin(plugin)).rejects.toBe(registered)
  log.mockClear()
  const tabs = jest.spyOn(ChatView, 'renameRightTabs').mockImplementation(() => {})
  const shared = jest.spyOn(SharedChatStore.prototype, 'rename').mockResolvedValue(undefined)
  state.fault = 'throw'
  try {
    listeners.get('rename')!({ path: 'B.md' }, 'A.md')
    expect(tabs).toHaveBeenCalledWith(app, 'A.md', 'B.md')
    expect(shared).toHaveBeenCalledWith('A.md', 'B.md')
    expect(projectLinks(app, 'B.md').lookup()?.id).toBe('a')
    listeners.get('delete')!({ path: 'B.md' })
    expect(projectLinks(app, 'B.md').initial?.deleted).toBe(true)
    expect(log).toHaveBeenCalledTimes(2)
  } finally {
    jest.restoreAllMocks()
  }
})
