import type { Component } from 'obsidian'
import { ChatList, type ActiveChat } from '@/features/ai-task/ui/chat/ChatList'
import { FoldedProjects } from '@/features/ai-task/ui/chat/foldedProjects'
import { listOpenProjects, notifyProjectOrderChange, watchPinnedProjects } from '@/features/project/openProjects'
import type { TaskChutePluginLike } from '@/types'

jest.mock('obsidian', () => ({
  ...jest.requireActual<Record<string, unknown>>('obsidian'),
  SearchComponent: class {
    setPlaceholder(): this { return this }
    onChange(): this { return this }
    getValue(): string { return '' }
  },
}))

function vault(order: string[]) {
  const files = ['a.md', 'b.md', 'p.md', 'silent.md', 'old.md'].map((path) => ({ path: 'Projects/' + path }))
  const dispose = jest.fn<void, [() => void]>()
  const plugin = {
    app: {
      loadLocalStorage: jest.fn(),
      vault: {
        on: jest.fn(),
        getAbstractFileByPath: () => ({ children: files }),
        getFileByPath: (path: string) => files.find((file) => file.path === path),
      },
      metadataCache: { getFileCache: ({ path }: { path: string }) => ({ frontmatter: { status: path === 'Projects/old.md' ? 'done' : 'todo' } }) },
    },
    settings: { projectOrder: order, pinnedProjects: ['Projects/p.md'] },
    pathManager: { getProjectFolderPath: () => 'Projects' },
    saveSettings: jest.fn(),
    registerEvent: jest.fn(),
    register: dispose,
  } as unknown as TaskChutePluginLike & Component
  watchPinnedProjects(plugin)
  const chat = (startedAt: number, place: { project?: string; goal?: string }): ActiveChat => ({
    ...place, runId: String(startedAt), title: String(startedAt), state: 'idle', host: 'codex', startedAt, onScreen: true, snippet: '',
  })
  const list = new ChatList(document.body.createDiv(), {
    active: () => [
      chat(1, { project: 'Projects/p.md' }), chat(2, { project: 'Projects/b.md' }), chat(3, { project: 'Projects/a.md' }),
      chat(4, { goal: 'first' }), chat(5, { goal: 'last' }), chat(6, { project: 'Projects/old.md' }),
    ],
    folded: new FoldedProjects(plugin.app),
    projectName: (path) => path, goalName: (path) => path,
    history: () => undefined, known: () => new Map(), elsewhere: () => [], selected: () => ({}), screenName: () => undefined,
    openActive: jest.fn(), openPast: jest.fn(), openElsewhere: jest.fn(), close: jest.fn(), create: jest.fn(),
    createIn: jest.fn(), createForGoal: jest.fn(), chooseProject: jest.fn(),
  })
  list.render()
  const notes = () => Array.from(list.el.querySelectorAll<HTMLElement>('[data-note]'), (el) => el.dataset.note)
  return { plugin, list, notes, unload: dispose.mock.calls[0][0] }
}

test('open projects precede chat-only completed projects, goals stay recent first and the bot picker stays alphabetical', () => {
  const a = 'Projects/a.md'
  const b = 'Projects/b.md'
  const p = 'Projects/p.md'
  const old = 'Projects/old.md'
  const first = vault([b, a, p, 'Projects/silent.md'])
  const other = vault([a, b, p])
  expect(first.notes()).toEqual(['last', 'first', p, b, a, old])
  expect(other.notes()).toEqual(['last', 'first', p, a, b, old])
  const { plugin } = first
  expect(listOpenProjects(plugin.app, plugin.pathManager).map((file) => file.path)).toEqual([a, b, p, 'Projects/silent.md'])
  plugin.settings = { ...plugin.settings, projectOrder: [a, b], pinnedProjects: [b] }
  notifyProjectOrderChange(plugin.app)
  expect(first.notes()).toEqual(['last', 'first', b, p, a, old])
  expect(other.notes()).toEqual(['last', 'first', p, a, b, old])
  expect(plugin.saveSettings).not.toHaveBeenCalled()
  first.list.destroy()
  plugin.settings.pinnedProjects = []
  notifyProjectOrderChange(plugin.app)
  expect(first.notes()).toEqual(['last', 'first', b, p, a, old])
  first.unload()
  expect(new FoldedProjects(plugin.app).projectComparator()).toBeUndefined()
  other.list.destroy()
  other.unload()
})
