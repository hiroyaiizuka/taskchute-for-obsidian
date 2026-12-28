import { ChangedElsewhereError } from '@/utils/changedElsewhere'
import { TFile, type App } from 'obsidian'
import { assertProjectGoalAsShown, saveProjectGoal } from '@/features/project/instructions/projectGoalField'
import { setNoteGoal } from '@/features/goal/GoalLinks'

jest.mock('@/features/goal/GoalLinks', () => ({
  goalFolderForUi: () => 'Goals',
  setNoteGoal: jest.fn(async () => {}),
}))

function makeFile(path: string): TFile {
  const file = new TFile()
  file.path = path
  file.basename = path.split('/').pop()!.replace(/\.md$/, '')
  file.extension = 'md'
  return file
}

const project = makeFile('Projects/講座サイト.md')
const goal = makeFile('Goals/講座ローンチ.md')

function createApp(projectFrontmatter: Record<string, unknown>): App {
  const files = new Map([[goal.path, goal]])
  return {
    vault: { getAbstractFileByPath: (path: string) => files.get(path) ?? null },
    metadataCache: {
      getFileCache: () => ({ frontmatter: projectFrontmatter }),
      getFirstLinkpathDest: (linkpath: string) => (linkpath === goal.basename ? goal : null),
    },
  } as unknown as App
}

const settings = {} as Parameters<typeof saveProjectGoal>[1]

describe('saveProjectGoal', () => {
  beforeEach(() => jest.mocked(setNoteGoal).mockClear())

  test('no goal field (undefined) leaves the goal alone', async () => {
    await saveProjectGoal(createApp({ goal: '[[講座ローンチ]]' }), settings, project, undefined)
    expect(setNoteGoal).not.toHaveBeenCalled()
  })

  test('a chosen goal that no longer exists leaves the link alone', async () => {
    await saveProjectGoal(createApp({ goal: '[[講座ローンチ]]' }), settings, project, 'Goals/旧い名前.md')
    expect(setNoteGoal).not.toHaveBeenCalled()
  })

  test('"No goal" (null) removes the link', async () => {
    await saveProjectGoal(createApp({ goal: '[[講座ローンチ]]' }), settings, project, null)
    expect(setNoteGoal).toHaveBeenCalledWith(expect.anything(), project, null)
  })

  test('a new goal is linked', async () => {
    await saveProjectGoal(createApp({}), settings, project, goal.path)
    expect(setNoteGoal).toHaveBeenCalledWith(expect.anything(), project, goal)
  })

  test('the same goal changes nothing', async () => {
    await saveProjectGoal(createApp({ goal: '[[講座ローンチ]]' }), settings, project, goal.path)
    expect(setNoteGoal).not.toHaveBeenCalled()
  })

  test('moved to a goal elsewhere since the dialog opened: stays when not changed in it, stops when changed', async () => {
    const app = createApp({ goal: '[[講座ローンチ]]' })
    await saveProjectGoal(app, settings, project, null, null)
    await expect(saveProjectGoal(app, settings, project, 'Goals/本.md', null)).rejects.toBeInstanceOf(ChangedElsewhereError)
    expect(() => assertProjectGoalAsShown(app, settings, project, 'Goals/本.md', null)).toThrow(ChangedElsewhereError)
    expect(setNoteGoal).not.toHaveBeenCalled()
  })
})
