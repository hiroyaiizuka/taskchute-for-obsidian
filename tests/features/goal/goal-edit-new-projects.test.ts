import { TFile } from 'obsidian'
import { openEditGoal } from '@/features/goal/registerGoalCommands'
import { GoalFormModal, type GoalFormValue } from '@/features/goal/ui/GoalFormModal'
import { setNoteGoal } from '@/features/goal/GoalLinks'
import { ProjectBoardService } from '@/services/projects'

jest.mock('@/features/goal/GoalLinks', () => ({ setNoteGoal: jest.fn(async () => undefined) }))
jest.mock('@/features/goal/GoalTreeData', () => ({ listProjectNotes: jest.fn(() => []) }))
jest.mock('@/features/goal/GoalRepository', () => ({
  GoalRepository: jest.fn().mockImplementation(() => ({
    list: () => [],
    read: () => ({ parent: null, status: 'todo', due: null }),
    selectableParents: () => [],
    update: jest.fn(async () => undefined),
  })),
}))
jest.mock('@/services/projects', () => ({ ProjectBoardService: jest.fn() }))

function file(path: string): TFile {
  return Object.assign(new TFile(), { path, basename: path.split('/').pop()!.replace(/\.md$/, ''), extension: 'md' })
}

describe('openEditGoal: projects made in the dialog', () => {
  test('a Save that failed after making a project reuses it when Save is pressed again', async () => {
    const goal = file('Goals/講座.md')
    const files = new Map<string, TFile>()
    const createProject = jest.fn(async ({ title }: { title: string }) => {
      const made = file(`Projects/${title}.md`)
      files.set(made.path, made)
      return { file: made }
    })
    ;(ProjectBoardService as unknown as jest.Mock).mockImplementation(() => ({ createProject }))
    let onSubmit: ((value: GoalFormValue) => Promise<void>) | null = null
    jest.spyOn(GoalFormModal.prototype, 'openWithFocus').mockImplementation(function (this: unknown) {
      onSubmit = (this as { options: { onSubmit: typeof onSubmit } }).options.onSubmit
    })
    const plugin = {
      app: { vault: { getAbstractFileByPath: (path: string) => files.get(path) ?? null } },
      settings: { goalFeatureEnabled: true, goalsFolder: 'Goals' },
      pathManager: {},
    }
    openEditGoal(plugin as never, goal)
    const linkGoal = setNoteGoal as jest.Mock
    // The second new project fails to link the first time.
    linkGoal.mockImplementationOnce(async () => undefined).mockImplementationOnce(async () => {
      throw new Error('locked')
    })
    const value = { parentPath: '', status: 'todo', due: null, projectPaths: [], newProjectNames: ['動画', '告知'] } as unknown as GoalFormValue
    await expect(onSubmit!(value)).rejects.toThrow('locked')
    await onSubmit!(value)
    expect(createProject.mock.calls.map(([input]) => input.title)).toEqual(['動画', '告知'])
  })
})
