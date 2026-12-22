import { TFile } from 'obsidian'
import { readTaskCards } from '@/features/project/board/readTaskCards'
import { readProjectTasks } from '@/features/goal/GoalTreeData'
import type { TaskChutePluginLike } from '@/types'

jest.mock('@/features/goal/GoalTreeData', () => ({ readProjectTasks: jest.fn() }))
jest.mock('@/features/core/services/RunningTasksService', () => ({
  RunningTasksService: class {
    loadAll = () => Promise.resolve([])
  },
}))

const task = (path: string, isRoutine: boolean) => ({
  path, name: path, isRoutine, isToday: false, goalPath: null, goalSource: null, subtasks: [],
})

function plugin(loadDay: () => Promise<unknown>): TaskChutePluginLike {
  return {
    app: {
      vault: { getAbstractFileByPath: (path: string) => Object.assign(new TFile(), { path }) },
      metadataCache: { getFileCache: () => null },
    },
    dayStateService: { loadDay },
  } as unknown as TaskChutePluginLike
}

const columns = async (loadDay: () => Promise<unknown>) => {
  jest.mocked(readProjectTasks).mockReturnValue([task('weekly.md', true), task('other.md', true), task('once.md', false)])
  const cards = await readTaskCards(plugin(loadDay), { loggedRuns: () => Promise.resolve(new Map()) }, 'P.md', new Date())
  return cards.map((card) => card.column)
}

test("a routine with an extra row on today's list is on today, so it is not dated today as well", async () => {
  const extra = ['weekly.md', 'once.md'].map((originalPath) => ({ instanceId: originalPath, originalPath }))
  await expect(columns(() => Promise.resolve({ duplicatedInstances: extra }))).resolves.toEqual(['today', 'todo', 'todo'])
})

test('the cards are read also when the day cannot be', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  await expect(columns(() => Promise.reject(new Error('broken')))).resolves.toEqual(['todo', 'todo', 'todo'])
  warn.mockRestore()
})
