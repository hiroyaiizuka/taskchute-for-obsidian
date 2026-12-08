import { TFile, type WorkspaceLeaf } from 'obsidian'
import { GoalTreeView } from '@/features/goal/ui/GoalTreeView'
import { TaskEditModal } from '@/features/goal/ui/TaskEditModal'
import type { TreeTaskInput } from '@/features/goal/GoalTreeModel'
import type { TaskChutePluginLike } from '@/types'

describe('GoalTreeView: a task\'s ⋯ → Edit', () => {
  test('opens on the state written on the note, before the records have loaded', () => {
    const file = Object.assign(new TFile(), { path: 'Tasks/台本.md', basename: '台本', extension: 'md', stat: { ctime: 0 } })
    const app = {
      workspace: { on: jest.fn(), onLayoutReady: jest.fn() },
      vault: { on: jest.fn(), getAbstractFileByPath: (path: string) => (path === file.path ? file : null) },
      metadataCache: { on: jest.fn(), getFileCache: () => ({ frontmatter: { status: 'done' } }) },
      loadLocalStorage: () => null,
      saveLocalStorage: jest.fn(),
    }
    const plugin = { app, settings: { goalFeatureEnabled: true, goalsFolder: 'Goals' } } as unknown as TaskChutePluginLike
    const view = new GoalTreeView({ app } as unknown as WorkspaceLeaf, plugin)
    Object.assign(view, { app })
    let initialStatus: string | undefined
    jest.spyOn(TaskEditModal.prototype, 'open').mockImplementation(function (this: unknown) {
      initialStatus = (this as { options: { initial: { status: string } } }).options.initial.status
    })
    ;(view as unknown as { editTask: (task: TreeTaskInput) => void }).editTask({
      path: file.path,
      name: '台本',
      isToday: false,
    } as TreeTaskInput)
    expect(initialStatus).toBe('done')
  })
})
