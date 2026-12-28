import type { TFile } from 'obsidian'
import { ProjectCommentsWindow } from '@/features/project/ui/ProjectCommentsWindow'
import { DEFAULT_SETTINGS } from '@/settings'
import type { TaskChutePluginLike } from '@/types'

test('a new project screen hides the comments button by default', () => {
  const root = document.createElement('div')
  const comments = new ProjectCommentsWindow({
    root,
    plugin: { settings: { ...DEFAULT_SETTINGS } } as TaskChutePluginLike,
    getProject: () => ({ path: 'Projects/Course.md' }) as TFile,
    getCards: () => [],
    openCard: jest.fn(),
    reloadLists: jest.fn(),
  })
  expect(root.querySelector<HTMLButtonElement>('.taskchute-day-comments-button')?.hidden).toBe(true)
  comments.destroy()
})
